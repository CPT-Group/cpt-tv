import { NextRequest, NextResponse } from 'next/server';

import { NO_STORE } from '@/lib/tvAccess';
import { badRequest, readJsonBody, requireAdmin } from '@/lib/tvAccessServer';
import { revokeScreen } from '@/lib/tvPairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** POST /api/tv-auth/admin/revoke  { id } (admin): unpairs one TV. Its Jira calls are refused from the next request. */
export async function POST(request: NextRequest): Promise<Response> {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const body = await readJsonBody(request);
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!/^[0-9a-f-]{36}$/.test(id)) return badRequest('id is required.');
  const removed = await revokeScreen(id);
  return NextResponse.json({ ok: removed }, { status: removed ? 200 : 404, headers: NO_STORE });
}
