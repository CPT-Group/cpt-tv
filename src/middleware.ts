import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import { SECURITY_HEADERS } from '@/lib/securityHeaders';
import { canViewBySignature, requireTvSessionSignature, screenFromTvPath } from '@/lib/tvAccess';

/**
 * cpt-tv authenticator: the ONLY paths a caller that is not a paired TV (or signed-in admin) may reach. Everything else under /api
 * is a data route and needs a session.
 */
const OPEN_API_PREFIXES = ['/api/time', '/api/tv-auth/'] as const;

const isOpenApi = (pathname: string): boolean =>
  OPEN_API_PREFIXES.some((p) => pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`));

/** Dashboard pages: an unpaired caller sees the pairing screen there instead. */
const isDashboardPage = (pathname: string): boolean => pathname === '/' || pathname === '/tv' || pathname.startsWith('/tv/');

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // cpt-tv authenticator. The data routes run on server-side tokens (Jira, GitHub), so none answers a caller without a TV or admin
  // session. The route handlers call the full guard (signature + still enrolled); this is the net for a route nobody remembered.
  if ((pathname === '/api' || pathname.startsWith('/api/')) && !isOpenApi(pathname)) {
    const denied = await requireTvSessionSignature(request);
    if (!denied) return NextResponse.next();
    for (const { key, value } of SECURITY_HEADERS) denied.headers.set(key, value);
    return denied;
  }

  // A TV that is not paired yet sees the pairing screen in place of the dashboard, at the same URL, so it reloads into the dashboard
  // once an admin approves its code at /pair. A signed-in admin phone sees the dashboard.
  if (isDashboardPage(pathname)) {
    if (await canViewBySignature(request.headers.get('cookie'))) return NextResponse.next();
    const pairing = request.nextUrl.clone();
    pairing.pathname = '/tv-pair';
    pairing.search = '';
    pairing.searchParams.set('screen', screenFromTvPath(pathname));
    const response = NextResponse.rewrite(pairing);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/', '/tv', '/tv/:path*', '/api/:path*'],
};
