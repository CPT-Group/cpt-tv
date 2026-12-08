import { NextRequest, NextResponse } from 'next/server';

import { NO_STORE, TV_SESSION_COOKIE, isTvAccessConfigured, notConfiguredResponse, tvSessionCookieOptions } from '@/lib/tvAccess';
import { RATE_LIMITS, badRequest, clientKey, isRateLimited, readJsonBody, tooManyRequestsResponse } from '@/lib/tvAccessServer';
import { pollPairing } from '@/lib/tvPairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/tv-auth/poll  { deviceCode }
 * cpt-tv authenticator, step 3 (the TV): `pending` until an admin approves the code at /pair, then `approved` with the TV session cookie
 * set on this response (once: the code cannot be collected again), or `expired`.
 */
export async function POST(request: NextRequest): Promise<Response> {
  if (!isTvAccessConfigured()) return notConfiguredResponse();
  if (await isRateLimited(RATE_LIMITS.poll, clientKey(request))) return tooManyRequestsResponse(RATE_LIMITS.poll);
  const body = await readJsonBody(request);
  const deviceCode = body?.deviceCode;
  if (typeof deviceCode !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(deviceCode)) return badRequest('deviceCode is required.');
  try {
    const result = await pollPairing(deviceCode);
    if (result.status !== 'approved') return NextResponse.json({ ok: true, status: result.status }, { headers: NO_STORE });
    const response = NextResponse.json({ ok: true, status: 'approved' }, { headers: NO_STORE });
    response.cookies.set(TV_SESSION_COOKIE, result.token, tvSessionCookieOptions());
    return response;
  } catch (error) {
    console.error('[tv-auth] poll failed', error instanceof Error ? error.message : 'unknown');
    return NextResponse.json({ ok: false, message: 'Could not check pairing.' }, { status: 500, headers: NO_STORE });
  }
}
