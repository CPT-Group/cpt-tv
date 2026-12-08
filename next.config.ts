import type { NextConfig } from "next";

// A production Netlify build must carry the roster (see src/config/dashboardRoster.ts): without it
// every Jira widget would silently show nobody. Netlify sets NETLIFY=true and CONTEXT=production.
if (process.env.NETLIFY === 'true' && process.env.CONTEXT === 'production' && !process.env.NEXT_PUBLIC_DASHBOARD_ROSTER?.trim()) {
  throw new Error('NEXT_PUBLIC_DASHBOARD_ROSTER is not set on the Netlify site; refusing a production build.');
}

const nextConfig: NextConfig = {
  // These dashboards are for office screens; no search engine should index them.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }],
      },
    ];
  },
  // Work around a known Next.js 16 + React 19 framework bug where the built-in
  // `/_global-error` and `/_not-found` pages fail static prerender with
  //   "TypeError: Cannot read properties of null (reading 'useContext')"
  // when the root layout uses any `'use client'` provider tree. The error
  // originates in Next's own compiled chunks, not in our code; Vercel has
  // acknowledged the class of issue (see vercel/next.js#84994 and related).
  //
  // `experimental.prerenderEarlyExit: false` lets Next demote a failing
  // prerender to dynamic rendering instead of aborting the whole build - the
  // same behaviour you get from `next build --debug-prerender`. At runtime the
  // page simply SSRs on demand, which is fine for an error/404 page.
  experimental: {
    prerenderEarlyExit: false,
  },
};

export default nextConfig;
