import { NextRequest, NextResponse } from 'next/server';

import { NO_STORE, TV_ADMIN_COOKIE } from '@/lib/tvAccess';
import { isSameOrigin } from '@/lib/tvAccessServer';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** POST /api/tv-auth/admin/logout: signs this phone out of /pair. */
export async function POST(request: NextRequest): Promise<Response> {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ ok: false, message: 'Cross-site request refused.' }, { status: 403, headers: NO_STORE });
  }
  const response = NextResponse.json({ ok: true }, { headers: NO_STORE });
  response.cookies.set(TV_ADMIN_COOKIE, '', { path: '/', maxAge: 0 });
  return response;
}
