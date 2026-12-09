import { jwtVerify, SignJWT } from 'jose';

import { readCookieValue } from '@/lib/cookies';

/**
 * cpt-tv authenticator: the sign-in that lets an office TV (and nobody else) read the dashboard's Jira routes.
 *
 * The Jira routes run on a server-side token, so anything that can reach them can read Jira. A request must carry a signed
 * `tv-session` cookie. A TV gets one by pairing: it shows a short code, an admin approves that code on a phone at /pair, and the
 * TV's next poll receives the cookie (see src/lib/tvPairing.ts). Nothing is ever typed on the TV.
 *
 * Two server-only env values, both required, both at least {@link MIN_SECRET_LENGTH} characters, or every route FAILS CLOSED (503):
 *  - TV_SESSION_SECRET  signs the TV and admin cookies. Rotating it revokes every TV and every admin phone at once.
 *  - TV_ADMIN_KEY       what an admin pastes once on the phone at /pair. Rotating it signs out every admin phone (TVs stay paired).
 *
 * This module is imported by the middleware (edge runtime), so it uses only jose and WebCrypto, never `node:crypto` or Netlify Blobs.
 * The middleware can therefore check a cookie's SIGNATURE only; the route handlers also check that the screen is still enrolled
 * (src/lib/tvAccessServer.ts), which is what makes a single screen revocable.
 */

export const TV_SESSION_SECRET_ENV = 'TV_SESSION_SECRET';
export const TV_ADMIN_KEY_ENV = 'TV_ADMIN_KEY';
export const TV_SESSION_COOKIE = 'tv-session';
export const TV_ADMIN_COOKIE = 'tv-admin';

/** Long enough that guessing is not a real attack. */
export const MIN_SECRET_LENGTH = 32;
/** A TV stays paired for a year; revoking it at /pair or rotating the secret ends it sooner. */
export const TV_SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 365;
/** An admin phone stays signed in for 90 days. */
export const ADMIN_SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 90;

const TV_SUBJECT = 'tv';
const ADMIN_SUBJECT = 'tv-admin';

function readConfig(): { secret: string; adminKey: string } | null {
  const secret = process.env[TV_SESSION_SECRET_ENV] ?? '';
  const adminKey = process.env[TV_ADMIN_KEY_ENV] ?? '';
  if (secret.length < MIN_SECRET_LENGTH || adminKey.length < MIN_SECRET_LENGTH) return null;
  return { secret, adminKey };
}

export function isTvAccessConfigured(): boolean {
  return readConfig() !== null;
}

/** The configured admin key, for the admin sign-in route to compare against. Null when not configured. */
export function getTvAdminKey(): string | null {
  return readConfig()?.adminKey ?? null;
}

async function fingerprint(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const encodeSecret = (secret: string): Uint8Array => new TextEncoder().encode(secret);

export interface TvSessionClaims {
  /** The enrolled-screen id: what /pair lists and revokes. */
  screenId: string;
  /** The screen the TV asked for when it paired, e.g. `conference-room`. Informational. */
  screen: string;
}

export async function createTvSessionToken(claims: TvSessionClaims): Promise<string | null> {
  const config = readConfig();
  if (!config) return null;
  return new SignJWT({ sub: TV_SUBJECT, scr: claims.screen })
    .setProtectedHeader({ alg: 'HS256' })
    .setJti(claims.screenId)
    .setIssuedAt()
    .setExpirationTime(`${String(TV_SESSION_MAX_AGE_SEC)}s`)
    .sign(encodeSecret(config.secret));
}

/** The claims of a validly SIGNED, unexpired TV cookie, or null. Does not check enrolment (edge-safe). */
export async function readTvSession(cookieHeader: string | null): Promise<TvSessionClaims | null> {
  const config = readConfig();
  if (!config) return null;
  const token = readCookieValue(cookieHeader, TV_SESSION_COOKIE);
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, encodeSecret(config.secret), { algorithms: ['HS256'] });
    if (payload.sub !== TV_SUBJECT || typeof payload.jti !== 'string' || payload.jti.length === 0) return null;
    return { screenId: payload.jti, screen: typeof payload.scr === 'string' ? payload.scr : '' };
  } catch {
    return null;
  }
}

export async function createAdminSessionToken(): Promise<string | null> {
  const config = readConfig();
  if (!config) return null;
  return new SignJWT({ sub: ADMIN_SUBJECT, kh: await fingerprint(config.adminKey) })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${String(ADMIN_SESSION_MAX_AGE_SEC)}s`)
    .sign(encodeSecret(config.secret));
}

/** True for a validly signed admin cookie issued under the CURRENT admin key (rotating the key signs every phone out). */
export async function hasValidAdminSession(cookieHeader: string | null): Promise<boolean> {
  const config = readConfig();
  if (!config) return false;
  const token = readCookieValue(cookieHeader, TV_ADMIN_COOKIE);
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, encodeSecret(config.secret), { algorithms: ['HS256'] });
    return payload.sub === ADMIN_SUBJECT && payload.kh === (await fingerprint(config.adminKey));
  } catch {
    return false;
  }
}

export const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export function notConfiguredResponse(): Response {
  return Response.json(
    { ok: false, message: 'TV access is not configured. Access denied (fail closed).' },
    { status: 503, headers: NO_STORE },
  );
}

export function signInRequiredResponse(): Response {
  return Response.json({ ok: false, message: 'Sign-in required.' }, { status: 401, headers: NO_STORE });
}

/**
 * 401 for a TV whose session is over (its screen was revoked at /pair, or its cookie no longer verifies). It also clears the TV cookie:
 * the edge middleware checks the signature only, so without this a revoked TV reloads into the same dashboard and the same refusal
 * for ever (found by [Z] on 15acbaa).
 */
export function tvSessionEndedResponse(): Response {
  const secure = tvSessionCookieOptions().secure ? '; Secure' : '';
  return Response.json(
    { ok: false, message: 'Sign-in required.' },
    { status: 401, headers: { ...NO_STORE, 'Set-Cookie': `${TV_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}` } },
  );
}

/** 503 when the enrolment check itself failed (e.g. Blobs unreachable). Refuses (fail closed) but keeps the cookie: a blip must not unpair every TV. */
export function enrolmentUnavailableResponse(): Response {
  return Response.json({ ok: false, message: 'Could not check this TV right now; try again shortly.' }, { status: 503, headers: NO_STORE });
}

/**
 * True when the caller may VIEW the dashboards: a validly signed TV cookie, or a signed-in admin phone (an admin never has to pair the
 * phone itself to look at a screen). Signature only (edge-safe); route handlers also check the TV is still enrolled.
 */
export async function canViewBySignature(cookieHeader: string | null): Promise<boolean> {
  if ((await readTvSession(cookieHeader)) !== null) return true;
  return hasValidAdminSession(cookieHeader);
}

/**
 * The middleware's guard (edge): the refusal to send, or null when the caller holds a validly signed TV or admin cookie.
 * 503 when not configured, 401 otherwise. Route handlers use requireTvSession (src/lib/tvAccessServer.ts), which also checks enrolment.
 */
export async function requireTvSessionSignature(request: Request): Promise<Response | null> {
  if (!isTvAccessConfigured()) return notConfiguredResponse();
  if (await canViewBySignature(request.headers.get('cookie'))) return null;
  return signInRequiredResponse();
}

interface CookieOptions {
  httpOnly: true;
  sameSite: 'lax' | 'strict';
  path: string;
  maxAge: number;
  secure: boolean;
}

export function tvSessionCookieOptions(): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', path: '/', maxAge: TV_SESSION_MAX_AGE_SEC, secure: process.env.NODE_ENV === 'production' };
}

/** Strict: the admin cookie is never sent on a request started by another site (CSRF). */
export function adminSessionCookieOptions(): CookieOptions {
  return { httpOnly: true, sameSite: 'strict', path: '/', maxAge: ADMIN_SESSION_MAX_AGE_SEC, secure: process.env.NODE_ENV === 'production' };
}

/** A screen name taken from a /tv path: slug characters only, or `tv` for the bare /tv page. */
export function sanitizeScreen(screen: string | null | undefined): string {
  if (screen && /^[A-Za-z0-9_-]{1,64}$/.test(screen)) return screen;
  return 'tv';
}

/** The screen a /tv path names: `/tv/conference-room` -> `conference-room`, `/tv` -> `tv`. */
export function screenFromTvPath(pathname: string): string {
  const match = /^\/tv\/([^/]+)/.exec(pathname);
  return sanitizeScreen(match ? match[1] : null);
}
