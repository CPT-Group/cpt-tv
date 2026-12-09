import { NextRequest, NextResponse } from 'next/server';

import { NO_STORE } from '@/lib/tvAccess';
import { requireAdmin } from '@/lib/tvAccessServer';
import { listEnrolledScreens } from '@/lib/tvPairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** GET /api/tv-auth/admin/screens (admin): every paired TV, for the list on /pair. */
export async function GET(request: NextRequest): Promise<Response> {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  return NextResponse.json({ ok: true, screens: await listEnrolledScreens() }, { headers: NO_STORE });
}
