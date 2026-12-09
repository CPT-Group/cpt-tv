import { NextRequest, NextResponse } from 'next/server';

import { NO_STORE, hasValidAdminSession, isTvAccessConfigured } from '@/lib/tvAccess';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** GET /api/tv-auth/admin/session: whether this phone is signed in to /pair (and whether TV access is configured at all). */
export async function GET(request: NextRequest): Promise<Response> {
  const configured = isTvAccessConfigured();
  const admin = configured && (await hasValidAdminSession(request.headers.get('cookie')));
  return NextResponse.json({ ok: true, configured, admin }, { headers: NO_STORE });
}
