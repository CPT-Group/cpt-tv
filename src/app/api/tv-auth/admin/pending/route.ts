import { NextRequest, NextResponse } from 'next/server';

import { NO_STORE } from '@/lib/tvAccess';
import { RATE_LIMITS, badRequest, clientKey, isRateLimited, requireAdmin, tooManyRequestsResponse } from '@/lib/tvAccessServer';
import { getPendingPairing, normalizeUserCode } from '@/lib/tvPairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** GET /api/tv-auth/admin/pending?code=K7P-4QX (admin): which screen is asking, before the admin approves it. */
export async function GET(request: NextRequest): Promise<Response> {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  if (await isRateLimited(RATE_LIMITS.approve, clientKey(request))) return tooManyRequestsResponse(RATE_LIMITS.approve);
  const code = normalizeUserCode(request.nextUrl.searchParams.get('code'));
  if (!code) return badRequest('That is not a pairing code.');
  const pending = await getPendingPairing(code);
  if (!pending) {
    return NextResponse.json({ ok: false, message: 'No TV is waiting with that code (it may have expired).' }, { status: 404, headers: NO_STORE });
  }
  return NextResponse.json({ ok: true, pending }, { headers: NO_STORE });
}
