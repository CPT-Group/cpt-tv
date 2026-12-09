import { NextRequest, NextResponse } from 'next/server';

import { NO_STORE } from '@/lib/tvAccess';
import { RATE_LIMITS, badRequest, clientKey, isRateLimited, readJsonBody, requireAdmin, tooManyRequestsResponse } from '@/lib/tvAccessServer';
import { approvePairing, normalizeUserCode, sanitizeScreenName } from '@/lib/tvPairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/tv-auth/admin/approve  { code, name? } (admin): approves a waiting TV under the given name (default: the screen it asked
 * from). Its next poll receives the session cookie.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  if (await isRateLimited(RATE_LIMITS.approve, clientKey(request))) return tooManyRequestsResponse(RATE_LIMITS.approve);
  const body = await readJsonBody(request);
  const code = normalizeUserCode(typeof body?.code === 'string' ? body.code : null);
  if (!code) return badRequest('That is not a pairing code.');
  const rawName = typeof body?.name === 'string' ? body.name : '';
  const name = rawName.trim() === '' ? null : sanitizeScreenName(rawName);
  if (rawName.trim() !== '' && name === null) return badRequest('Name: letters, digits, spaces, - and _ only, up to 40 characters.');
  const enrolled = await approvePairing(code, name);
  if (!enrolled) {
    return NextResponse.json({ ok: false, message: 'No TV is waiting with that code (it may have expired).' }, { status: 404, headers: NO_STORE });
  }
  return NextResponse.json({ ok: true, screen: enrolled }, { headers: NO_STORE });
}
