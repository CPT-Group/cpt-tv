import { NextRequest, NextResponse } from 'next/server';

import { NO_STORE, TV_SESSION_COOKIE } from '@/lib/tvAccess';
import { requireTvSession } from '@/lib/tvAccessServer';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/tv-auth/status
 * A paired TV checks this now and then. When its screen was revoked at /pair (or the secret was rotated) the cookie is cleared, so the
 * TV's next reload lands on the pairing screen instead of a dashboard whose Jira widgets stay empty.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const denied = await requireTvSession(request);
  if (!denied) return NextResponse.json({ ok: true, paired: true }, { headers: NO_STORE });
  const response = NextResponse.json({ ok: false, paired: false }, { status: denied.status, headers: NO_STORE });
  if (denied.status === 401) response.cookies.set(TV_SESSION_COOKIE, '', { path: '/', maxAge: 0 });
  return response;
}
