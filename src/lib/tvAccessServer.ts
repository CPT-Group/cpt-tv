import { createHash } from 'node:crypto';

import {
  NO_STORE,
  hasValidAdminSession,
  isTvAccessConfigured,
  notConfiguredResponse,
  enrolmentUnavailableResponse,
  readTvSession,
  signInRequiredResponse,
  tvSessionEndedResponse,
} from '@/lib/tvAccess';
import { getTvAuthStore } from '@/lib/tvAuthStore';
import { touchEnrolledScreen } from '@/lib/tvPairing';

/**
 * Route-handler side of the cpt-tv authenticator (node runtime): the full TV guard, the admin guard, same-origin checks and rate limits.
 */

/**
 * Guard for every data route handler (Jira, GitHub): the refusal to send, or null when the caller is a paired TV whose screen is still
 * enrolled (not revoked at /pair), or a signed-in admin phone. 503 when not configured or when the enrolment check fails (the cookie is
 * kept, so a Blobs blip does not unpair the TV); 401 otherwise, and that 401 clears the TV cookie. Call it FIRST, before any
 * upstream call is made.
 */
export async function requireTvSession(request: Request): Promise<Response | null> {
  if (!isTvAccessConfigured()) return notConfiguredResponse();
  const cookieHeader = request.headers.get('cookie');
  const session = await readTvSession(cookieHeader);
  if (!session) return (await hasValidAdminSession(cookieHeader)) ? null : tvSessionEndedResponse();
  let enrolled: boolean;
  try {
    enrolled = await touchEnrolledScreen(session.screenId);
  } catch (error) {
    console.error('[tv-auth] enrolment lookup failed; refusing (fail closed, 503, cookie kept)', error instanceof Error ? error.message : 'unknown');
    return enrolmentUnavailableResponse();
  }
  return enrolled ? null : tvSessionEndedResponse();
}

/**
 * Guard for the admin routes: a valid admin cookie AND, for state-changing methods, a same-origin request.
 * The admin cookie is SameSite=Strict already; the Origin check is a second, independent CSRF defence.
 */
export async function requireAdmin(request: Request): Promise<Response | null> {
  if (!isTvAccessConfigured()) return notConfiguredResponse();
  if (request.method !== 'GET' && !isSameOrigin(request)) {
    return Response.json({ ok: false, message: 'Cross-site request refused.' }, { status: 403, headers: NO_STORE });
  }
  if (await hasValidAdminSession(request.headers.get('cookie'))) return null;
  return signInRequiredResponse();
}

/** True when the request's Origin header names this site (the host the request was sent to). */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  const host = request.headers.get('host') ?? request.headers.get('x-forwarded-host') ?? new URL(request.url).host;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** The caller's IP, hashed (the store never holds a raw address). Netlify sets x-nf-client-connection-ip. */
export function clientKey(request: Request): string {
  const ip =
    request.headers.get('x-nf-client-connection-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown';
  return createHash('sha256').update(ip, 'utf8').digest('hex').slice(0, 32);
}

export interface RateLimit {
  bucket: string;
  limit: number;
  windowMs: number;
}

/** Office TVs share one public IP, so the per-IP limits leave room for every screen in the building. */
export const RATE_LIMITS = {
  // 6 TVs restarting a few times each; a code lasts 10 minutes, so a TV left on the pairing screen starts about once per 10 min.
  start: { bucket: 'start', limit: 30, windowMs: 10 * 60 * 1000 },
  // 6 TVs polling every 5 s is 72 a minute; 200 leaves room for more screens and reloads.
  poll: { bucket: 'poll', limit: 200, windowMs: 60 * 1000 },
  // Per caller only: the key is at least 32 characters, so no limit shared by all callers is needed against online guessing.
  adminLogin: { bucket: 'admin-login', limit: 5, windowMs: 15 * 60 * 1000 },
  approve: { bucket: 'approve', limit: 30, windowMs: 10 * 60 * 1000 },
} as const satisfies Record<string, RateLimit>;

interface Window {
  start: number;
  count: number;
}

/**
 * Fixed-window counter in the store, one record per (bucket, caller). Counts this attempt and returns true when it is over the limit.
 * Not atomic (two simultaneous requests can both read the same count), which can let a burst exceed the limit by a request or two;
 * that is fine for slowing a guesser down. Fails OPEN on a store error so a Blobs hiccup does not lock the TVs out.
 */
export async function isRateLimited(rule: RateLimit, caller: string, now = Date.now()): Promise<boolean> {
  const key = `ratelimit/${rule.bucket}/${caller}`;
  try {
    const store = getTvAuthStore();
    const current = await store.get<Window>(key);
    const window: Window = current && now - current.start < rule.windowMs ? { ...current, count: current.count + 1 } : { start: now, count: 1 };
    await store.set(key, window);
    return window.count > rule.limit;
  } catch (error) {
    console.error('[tv-auth] rate-limit store failed; allowing', error instanceof Error ? error.message : 'unknown');
    return false;
  }
}

export function tooManyRequestsResponse(rule: RateLimit): Response {
  return Response.json(
    { ok: false, message: 'Too many attempts. Try again later.' },
    { status: 429, headers: { ...NO_STORE, 'Retry-After': String(Math.ceil(rule.windowMs / 1000)) } },
  );
}

/** Reads a small JSON body; null when it is missing, too large or not an object. */
export async function readJsonBody(request: Request, maxBytes = 2048): Promise<Record<string, unknown> | null> {
  try {
    const text = await request.text();
    if (text.length > maxBytes) return null;
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function badRequest(message: string): Response {
  return Response.json({ ok: false, message }, { status: 400, headers: NO_STORE });
}
