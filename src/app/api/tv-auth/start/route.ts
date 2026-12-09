import { NextRequest, NextResponse } from 'next/server';

import { NO_STORE, isTvAccessConfigured, notConfiguredResponse, sanitizeScreen } from '@/lib/tvAccess';
import { RATE_LIMITS, clientKey, isRateLimited, readJsonBody, tooManyRequestsResponse } from '@/lib/tvAccessServer';
import { startPairing } from '@/lib/tvPairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/tv-auth/start  { screen }
 * cpt-tv authenticator, step 1 (the TV): issues a short user code to show and a long device code to poll with. See src/lib/tvPairing.ts.
 */
export async function POST(request: NextRequest): Promise<Response> {
  if (!isTvAccessConfigured()) return notConfiguredResponse();
  if (await isRateLimited(RATE_LIMITS.start, clientKey(request))) return tooManyRequestsResponse(RATE_LIMITS.start);
  const body = await readJsonBody(request);
  const screen = sanitizeScreen(typeof body?.screen === 'string' ? body.screen : null);
  try {
    const started = await startPairing(screen);
    return NextResponse.json({ ok: true, ...started }, { headers: NO_STORE });
  } catch (error) {
    console.error('[tv-auth] start failed', error instanceof Error ? error.message : 'unknown');
    return NextResponse.json({ ok: false, message: 'Could not start pairing.' }, { status: 500, headers: NO_STORE });
  }
}
