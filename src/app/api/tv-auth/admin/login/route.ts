import { NextRequest, NextResponse } from 'next/server';

import { sharedSecretMatches } from '@/lib/sharedSecret';
import {
  NO_STORE,
  TV_ADMIN_COOKIE,
  adminSessionCookieOptions,
  createAdminSessionToken,
  getTvAdminKey,
  notConfiguredResponse,
} from '@/lib/tvAccess';
import { RATE_LIMITS, clientKey, isRateLimited, isSameOrigin, readJsonBody, tooManyRequestsResponse } from '@/lib/tvAccessServer';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/tv-auth/admin/login  { key }
 * Signs a phone in to /pair with TV_ADMIN_KEY (pasted once from a password manager). Sets an HttpOnly, SameSite=Strict admin cookie
 * for 90 days. Rate limited per caller and in total, so the key cannot be guessed online.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const expected = getTvAdminKey();
  if (expected === null) return notConfiguredResponse();
  if (!isSameOrigin(request)) {
    return NextResponse.json({ ok: false, message: 'Cross-site request refused.' }, { status: 403, headers: NO_STORE });
  }
  if (await isRateLimited(RATE_LIMITS.adminLogin, clientKey(request))) return tooManyRequestsResponse(RATE_LIMITS.adminLogin);
  if (await isRateLimited(RATE_LIMITS.adminLoginGlobal, 'all')) return tooManyRequestsResponse(RATE_LIMITS.adminLoginGlobal);

  const body = await readJsonBody(request);
  const provided = typeof body?.key === 'string' ? body.key.trim() : null;
  if (!sharedSecretMatches(provided, expected)) {
    return NextResponse.json({ ok: false, message: 'That key is not right.' }, { status: 401, headers: NO_STORE });
  }
  const token = await createAdminSessionToken();
  if (token === null) return notConfiguredResponse();
  const response = NextResponse.json({ ok: true }, { headers: NO_STORE });
  response.cookies.set(TV_ADMIN_COOKIE, token, adminSessionCookieOptions());
  return response;
}
