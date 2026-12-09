import { NextResponse } from 'next/server';

import { DASHBOARD_ROSTER } from '@/config/dashboardRoster';
import { requireTvSession } from '@/lib/tvAccessServer';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/roster: the team roster (Jira account IDs and display names) for a paired TV or signed-in admin.
 * The roster is server-only (`DASHBOARD_ROSTER`); this is the only way the browser gets it. Anyone else: 401, no roster.
 */
export async function GET(request: Request): Promise<Response> {
  const denied = await requireTvSession(request);
  if (denied) return denied;
  return NextResponse.json({ ok: true, roster: DASHBOARD_ROSTER }, { headers: { 'Cache-Control': 'private, no-store' } });
}
