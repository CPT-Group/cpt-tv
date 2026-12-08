import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import {
  getCursorAnalyticsSessionFromCookieHeader,
  isCursorAnalyticsAuthRequired,
  isCursorAnalyticsAuthedFromCookieHeader,
  sessionHasCursorAnalyticsPermission,
} from '@/lib/cursorAnalyticsAuth';
import { canViewBySignature, requireTvSessionSignature, screenFromTvPath } from '@/lib/tvAccess';

/**
 * cpt-tv authenticator: the ONLY paths a caller that is not a paired TV (or signed-in admin) may reach. Everything else under /api
 * is a data route and needs a session; Cursor analytics has its own Entra gate below.
 */
const OPEN_API_PREFIXES = ['/api/time', '/api/tv-auth/'] as const;
const OWN_GATE_API_PREFIX = '/api/cursor-analytics';

const isOpenApi = (pathname: string): boolean =>
  OPEN_API_PREFIXES.some((p) => pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`));

/** Dashboard pages: an unpaired caller sees the pairing screen there instead. */
const isDashboardPage = (pathname: string): boolean => pathname === '/' || pathname === '/tv' || pathname.startsWith('/tv/');

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // cpt-tv authenticator. The data routes run on server-side tokens (Jira, GitHub), so none answers a caller without a TV or admin
  // session. The route handlers call the full guard (signature + still enrolled); this is the net for a route nobody remembered.
  if ((pathname === '/api' || pathname.startsWith('/api/')) && !isOpenApi(pathname) && !pathname.startsWith(OWN_GATE_API_PREFIX)) {
    const denied = await requireTvSessionSignature(request);
    return denied ?? NextResponse.next();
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

  if (!pathname.startsWith('/cursor-analytics') && !pathname.startsWith('/api/cursor-analytics')) {
    return NextResponse.next();
  }

  if (pathname === '/api/cursor-analytics/auth') {
    return NextResponse.next();
  }

  if (!isCursorAnalyticsAuthRequired()) {
    if (pathname.startsWith('/api/cursor-analytics')) {
      return NextResponse.json(
        {
          ok: false,
          message: 'Cursor analytics Entra auth is not configured. Access denied (fail closed).',
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (pathname.startsWith('/cursor-analytics')) {
      if (pathname === '/cursor-analytics/login') {
        return NextResponse.next();
      }
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = '/cursor-analytics/login';
      loginUrl.searchParams.set('next', pathname);
      loginUrl.searchParams.set('error', 'misconfigured');
      return NextResponse.redirect(loginUrl);
    }
    return NextResponse.next();
  }

  const cookieHeader = request.headers.get('cookie');
  const authed = await isCursorAnalyticsAuthedFromCookieHeader(cookieHeader);
  if (authed) {
    return NextResponse.next();
  }

  const session = await getCursorAnalyticsSessionFromCookieHeader(cookieHeader);
  const deniedMessage = session
    ? 'Signed in but missing dashboard.cursorAnalytics.view permission.'
    : 'Microsoft Entra sign-in required.';

  if (pathname.startsWith('/api/cursor-analytics')) {
    return NextResponse.json(
      { ok: false, message: deniedMessage },
      { status: session ? 403 : 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (pathname.startsWith('/cursor-analytics')) {
    if (pathname === '/cursor-analytics/login') {
      return NextResponse.next();
    }
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = '/cursor-analytics/login';
    loginUrl.searchParams.set('next', pathname);
    if (session && !sessionHasCursorAnalyticsPermission(session)) {
      loginUrl.searchParams.set('error', 'forbidden');
    }
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/', '/tv', '/tv/:path*', '/api/:path*', '/cursor-analytics/:path*'],
};
