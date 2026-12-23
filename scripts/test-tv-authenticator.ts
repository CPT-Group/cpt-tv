/**
 * cpt-tv authenticator tests: NO /api/jira/* route answers a caller that is not a paired TV, and the pairing flow (TV shows a short code,
 * admin approves it on a phone, TV collects its cookie) does what it says and nothing more.
 *
 * Ported from the old internal-dashboard PR #2 (26 tests: the session guard, the middleware net, the route sweep), with the long-key
 * /tv-enroll link replaced by device-code pairing.
 *
 * No network: global fetch is stubbed and any call to Jira is recorded, so "refused" is proven by NO Jira call being made. The Netlify
 * Blobs store is replaced by an in-memory one. No real credentials are used: every value below is a dummy.
 *
 * Run: npm run test:tv-auth
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { SignJWT } from 'jose';
import { NextRequest } from 'next/server';

const DUMMY_JIRA_HOST = 'jira.route-test.invalid';
const SECRET = 'tv-test-session-secret-0123456789abcdef0123456789abcdef';
const ADMIN_KEY = 'tv-test-admin-key-0123456789abcdef0123456789abcdef';
const OTHER_SECRET = 'a-completely-different-session-secret-0123456789abcdef';
const TEST_ACCOUNT = 'test-account-1';

process.env.JIRA_BASE_URL = `https://${DUMMY_JIRA_HOST}`;
process.env.KYLE_EMAIL = 'route-test@example.invalid';
process.env.KYLE_JIRA_TOKEN = 'route-test-dummy-token';
process.env.DASHBOARD_ROSTER = JSON.stringify({
  team: [{ accountId: TEST_ACCOUNT, displayName: 'Test Person' }],
  coreOrder: [TEST_ACCOUNT],
  officeCards: { finance: { label: 'Test Office Label', name: 'Test Office Holder', title: 'Test Office Title' } },
});
delete process.env.JIRA_IMPEDIMENTS_TEAMS_WEBHOOK_URL;

const jiraCalls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (new URL(url).host !== DUMMY_JIRA_HOST) throw new Error(`Unexpected network call in test: ${new URL(url).host}`);
  jiraCalls.push(url);
  return Response.json({ issues: [], isLast: true, values: [] });
}) as typeof fetch;

async function main(): Promise<void> {
  // Imported after the env above is set: the roster and Jira config are read at module load.
  const tvAccess = await import('../src/lib/tvAccess');
  const store = await import('../src/lib/tvAuthStore');
  const pairing = await import('../src/lib/tvPairing');
  const server = await import('../src/lib/tvAccessServer');
  const { config: middlewareConfig, middleware } = await import('../src/middleware');
  const { GET: jiraSearchGET } = await import('../src/app/api/jira/search/route');
  const { GET: jiraTransitionsGET } = await import('../src/app/api/jira/transitions/route');
  const { GET: jiraWorklogsTodayGET } = await import('../src/app/api/jira/worklogs-today/route');
  const { GET: deployStatusGET } = await import('../src/app/api/github/deploy-status/route');
  const { GET: rosterGET } = await import('../src/app/api/roster/route');
  const rosterConfig = await import('../src/config/dashboardRoster');
  const novaTeam = await import('../src/constants/NOVA_TEAM');
  const namedQueryConstants = await import('../src/constants/JIRA_NAMED_QUERIES');
  const { POST: startPOST } = await import('../src/app/api/tv-auth/start/route');
  const { POST: pollPOST } = await import('../src/app/api/tv-auth/poll/route');
  const { GET: statusGET } = await import('../src/app/api/tv-auth/status/route');
  const { POST: loginPOST } = await import('../src/app/api/tv-auth/admin/login/route');
  const { GET: pendingGET } = await import('../src/app/api/tv-auth/admin/pending/route');
  const { POST: approvePOST } = await import('../src/app/api/tv-auth/admin/approve/route');
  const { GET: screensGET } = await import('../src/app/api/tv-auth/admin/screens/route');
  const { POST: revokePOST } = await import('../src/app/api/tv-auth/admin/revoke/route');

  const { TV_SESSION_SECRET_ENV, TV_ADMIN_KEY_ENV, TV_SESSION_COOKIE, TV_ADMIN_COOKIE } = tvAccess;

  let memory = store.createMemoryTvAuthStore();
  const configure = (): void => {
    process.env[TV_SESSION_SECRET_ENV] = SECRET;
    process.env[TV_ADMIN_KEY_ENV] = ADMIN_KEY;
  };
  const unconfigure = (): void => {
    delete process.env[TV_SESSION_SECRET_ENV];
    delete process.env[TV_ADMIN_KEY_ENV];
  };

  let passed = 0;
  const test = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
    jiraCalls.length = 0;
    memory = store.createMemoryTvAuthStore();
    store.setTvAuthStoreForTest(memory);
    configure();
    await fn();
    passed += 1;
    console.log(`ok ${name}`);
  };

  const HOST = 'localhost';
  const req = (pathAndQuery: string, cookie?: string): NextRequest =>
    new NextRequest(`http://${HOST}${pathAndQuery}`, cookie ? { headers: { cookie } } : undefined);
  const post = (pathAndQuery: string, body: unknown, headers: Record<string, string> = {}): NextRequest =>
    new NextRequest(`http://${HOST}${pathAndQuery}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', host: HOST, origin: `http://${HOST}`, ...headers },
    });
  const cookieFrom = (res: Response): string => (res.headers.get('set-cookie') ?? '').split(';')[0];

  const ROUTES: ReadonlyArray<{ name: string; call: (cookie?: string) => Promise<Response> }> = [
    { name: 'search', call: (c) => jiraSearchGET(req('/api/jira/search?query=operational-open', c)) },
    { name: 'transitions', call: (c) => jiraTransitionsGET(req('/api/jira/transitions?keys=CM-1', c)) },
    { name: 'worklogs-today', call: (c) => jiraWorklogsTodayGET(req(`/api/jira/worklogs-today?accountIds=${TEST_ACCOUNT}`, c)) },
  ];
  /** Data routes that are not Jira: same guard, but nothing to count, so they are checked by status only. */
  const OTHER_DATA_ROUTES: ReadonlyArray<{ name: string; call: (cookie?: string) => Promise<Response> }> = [
    { name: 'github deploy-status', call: (c) => deployStatusGET(req('/api/github/deploy-status', c)) },
    { name: 'roster', call: (c) => rosterGET(req('/api/roster', c)) },
  ];

  /** A paired TV's cookie, made the way production makes one: an enrolled screen plus a token naming it. */
  const pairedCookie = async (screen = 'dev-corner-one'): Promise<{ cookie: string; screenId: string }> => {
    const started = await pairing.startPairing(screen);
    const enrolled = await pairing.approvePairing(pairing.normalizeUserCode(started.userCode) ?? '');
    assert.ok(enrolled, 'approve worked');
    const polled = await pairing.pollPairing(started.deviceCode);
    assert.equal(polled.status, 'approved');
    return { cookie: `${TV_SESSION_COOKIE}=${polled.status === 'approved' ? polled.token : ''}`, screenId: enrolled.id };
  };

  const adminCookie = async (): Promise<string> => {
    const token = await tvAccess.createAdminSessionToken();
    assert.ok(token);
    return `${TV_ADMIN_COOKIE}=${token}`;
  };

  const forged = (secret: string, claims: Record<string, unknown>, expiresIn: string | number): Promise<string> =>
    new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime(expiresIn).sign(new TextEncoder().encode(secret));

  // ── 1. every Jira route refuses a caller that is not a paired TV, and makes NO Jira call ─────────────────────────────────
  for (const route of ROUTES) {
    await test(`${route.name}: no cookie -> 401 and no Jira call`, async () => {
      const res = await route.call();
      assert.equal(res.status, 401);
      assert.equal(jiraCalls.length, 0);
      const body = (await res.json()) as { ok?: boolean; message?: string };
      assert.equal(body.ok, false);
      assert.match(body.message ?? '', /sign-in required/i);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    });

    await test(`${route.name}: a paired TV is answered (the control: the refusal above is the gate)`, async () => {
      const { cookie } = await pairedCookie();
      const res = await route.call(cookie);
      assert.notEqual(res.status, 401);
      assert.notEqual(res.status, 503);
      assert.ok(jiraCalls.length > 0, 'the route reached Jira');
    });

    await test(`${route.name}: not configured -> 503 and no Jira call, even with a cookie (fail closed)`, async () => {
      const { cookie } = await pairedCookie();
      unconfigure();
      const res = await route.call(cookie);
      assert.equal(res.status, 503);
      assert.equal(jiraCalls.length, 0);
    });

    await test(`${route.name}: garbage, forged, wrong-secret, expired, wrong-subject, admin and unenrolled cookies are all refused`, async () => {
      const { cookie: good, screenId } = await pairedCookie();
      const token = good.split('=')[1];
      const bad = [
        `${TV_SESSION_COOKIE}=not-a-jwt`,
        `${TV_SESSION_COOKIE}=`,
        `other=${token}`, // right token, wrong cookie name
        `${TV_SESSION_COOKIE}=${await forged(OTHER_SECRET, { sub: 'tv', jti: screenId }, '1h')}`, // another secret
        `${TV_SESSION_COOKIE}=${await forged(SECRET, { sub: 'tv', jti: screenId }, Math.floor(Date.now() / 1000) - 60)}`, // expired
        `${TV_SESSION_COOKIE}=${await forged(SECRET, { sub: 'someone-else', jti: screenId }, '1h')}`, // not a TV token
        `${TV_SESSION_COOKIE}=${await forged(SECRET, { sub: 'tv' }, '1h')}`, // no screen id
        `${TV_SESSION_COOKIE}=${await forged(SECRET, { sub: 'tv', jti: '00000000-0000-4000-8000-000000000000' }, '1h')}`, // never enrolled
        `${TV_SESSION_COOKIE}=${(await adminCookie()).split('=')[1]}`, // an ADMIN token is not a TV token
      ];
      for (const cookie of bad) {
        const res = await route.call(cookie);
        assert.equal(res.status, 401, `refused: ${cookie.slice(0, 40)}`);
      }
      assert.equal(jiraCalls.length, 0);
    });
  }

  await test('a signed-in admin phone can VIEW: every data route and every dashboard page, without pairing itself', async () => {
    const admin = await adminCookie();
    for (const route of [...ROUTES, ...OTHER_DATA_ROUTES]) assert.notEqual((await route.call(admin)).status, 401, route.name);
    assert.ok(jiraCalls.length > 0, 'the Jira routes were reached');
    for (const p of ['/', '/tv', '/tv/conference-room']) {
      const res = await middleware(req(p, admin));
      assert.equal(res.headers.get('x-middleware-rewrite'), null, p);
    }
    for (const p of ['/api/jira/search?query=operational-open', '/api/github/deploy-status']) {
      assert.notEqual((await middleware(req(p, admin))).status, 401, p);
    }
  });

  for (const route of OTHER_DATA_ROUTES) {
    await test(`${route.name}: no cookie -> 401; paired TV answered; not configured -> 503`, async () => {
      assert.equal((await route.call()).status, 401);
      const { cookie } = await pairedCookie();
      assert.notEqual((await route.call(cookie)).status, 401);
      unconfigure();
      assert.equal((await route.call(cookie)).status, 503);
    });
  }

  // ── 2. revocation ───────────────────────────────────────────────────────────────────────────────────────────────────────
  await test('revoking one screen refuses that TV only; the other TV keeps working', async () => {
    const a = await pairedCookie('conference-room');
    const b = await pairedCookie('trevor');
    assert.equal(await pairing.revokeScreen(a.screenId), true);
    assert.equal((await ROUTES[0].call(a.cookie)).status, 401);
    assert.notEqual((await ROUTES[0].call(b.cookie)).status, 401);
  });

  await test('rotating the session secret revokes every TV', async () => {
    const { cookie } = await pairedCookie();
    process.env[TV_SESSION_SECRET_ENV] = OTHER_SECRET;
    assert.equal((await ROUTES[0].call(cookie)).status, 401);
  });

  await test('weak values count as not configured (short secret, short admin key)', async () => {
    process.env[TV_SESSION_SECRET_ENV] = 'short';
    assert.equal(tvAccess.isTvAccessConfigured(), false);
    configure();
    process.env[TV_ADMIN_KEY_ENV] = 'short';
    assert.equal(tvAccess.isTvAccessConfigured(), false);
    assert.equal(await tvAccess.createTvSessionToken({ screenId: 'x', screen: 'tv' }), null);
    assert.equal((await ROUTES[0].call()).status, 503);
  });

  await test('the enrolment store failing refuses the TV (fail closed, 503) but KEEPS its cookie, so a Blobs blip does not unpair it', async () => {
    const { cookie } = await pairedCookie();
    store.setTvAuthStoreForTest({
      get: () => Promise.reject(new Error('blobs down')),
      set: () => Promise.reject(new Error('blobs down')),
      delete: () => Promise.reject(new Error('blobs down')),
      list: () => Promise.reject(new Error('blobs down')),
    });
    const res = await ROUTES[0].call(cookie);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('set-cookie'), null, 'cookie kept');
    assert.equal((await statusGET(req('/api/tv-auth/status', cookie))).status, 503, 'the watcher does not reload on a 503');
    assert.equal(jiraCalls.length, 0);
  });

  await test('a TV cookie that no longer verifies (forged, expired or old secret) gets 401 that clears it, on every data route', async () => {
    const clears = new RegExp(`^${TV_SESSION_COOKIE}=;.*Max-Age=0`, 'i');
    for (const route of [...ROUTES, ...OTHER_DATA_ROUTES]) {
      const res = await route.call(`${TV_SESSION_COOKIE}=not-a-valid-token`);
      assert.equal(res.status, 401, `${route.name} refuses`);
      assert.match(res.headers.get('set-cookie') ?? '', clears, `${route.name} clears the bad cookie`);
    }
  });

  await test('a revoked TV gets 401 from EVERY data route and the 401 clears its cookie (no reload loop on /tv)', async () => {
    const admin = await adminCookie();
    const tv = await pairedCookie('conference-room');
    assert.equal((await revokePOST(post('/api/tv-auth/admin/revoke', { id: tv.screenId }, { cookie: admin }))).status, 200);
    const clears = new RegExp(`^${TV_SESSION_COOKIE}=;.*Max-Age=0`, 'i');
    for (const route of [...ROUTES, ...OTHER_DATA_ROUTES]) {
      const res = await route.call(tv.cookie);
      assert.equal(res.status, 401, `${route.name} refuses`);
      assert.match(res.headers.get('set-cookie') ?? '', clears, `${route.name} clears the TV cookie`);
    }
  });

  // ── 3. pairing: the TV side ─────────────────────────────────────────────────────────────────────────────────────────────
  await test('start: a short unambiguous code plus a long device code; not configured -> 503', async () => {
    const res = await startPOST(post('/api/tv-auth/start', { screen: 'conference-room' }));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { userCode: string; deviceCode: string; expiresAt: number; interval: number };
    assert.match(body.userCode, /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{3}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{3}$/);
    assert.ok(body.deviceCode.length >= 40, 'device code is long');
    assert.ok(body.expiresAt - Date.now() <= pairing.PAIRING_TTL_MS && body.expiresAt > Date.now());
    assert.equal(res.headers.get('set-cookie'), null, 'starting sets no cookie');
    unconfigure();
    assert.equal((await startPOST(post('/api/tv-auth/start', { screen: 'x' }))).status, 503);
  });

  await test('poll: pending until approved, then the cookie once; the code cannot be collected twice', async () => {
    const started = (await (await startPOST(post('/api/tv-auth/start', { screen: 'julie' }))).json()) as { userCode: string; deviceCode: string };
    const pending = await pollPOST(post('/api/tv-auth/poll', { deviceCode: started.deviceCode }));
    assert.equal(((await pending.json()) as { status: string }).status, 'pending');
    assert.equal(pending.headers.get('set-cookie'), null);

    const admin = await adminCookie();
    const approved = await approvePOST(post('/api/tv-auth/admin/approve', { code: started.userCode.toLowerCase() }, { cookie: admin }));
    assert.equal(approved.status, 200, 'approve accepts any case and the dash');

    const collected = await pollPOST(post('/api/tv-auth/poll', { deviceCode: started.deviceCode }));
    assert.equal(((await collected.json()) as { status: string }).status, 'approved');
    const setCookie = collected.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.startsWith(`${TV_SESSION_COOKIE}=`));
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=lax/i);
    assert.match(setCookie, /Max-Age=\d+/i);

    const again = await pollPOST(post('/api/tv-auth/poll', { deviceCode: started.deviceCode }));
    assert.equal(((await again.json()) as { status: string }).status, 'expired');
    assert.equal(again.headers.get('set-cookie'), null);

    // The round trip the TVs do: that cookie opens every Jira route.
    for (const route of ROUTES) assert.notEqual((await route.call(cookieFrom(collected))).status, 401, route.name);
  });

  await test('poll: a wrong or malformed device code gets nothing (the short code alone is useless)', async () => {
    const started = await pairing.startPairing('jackie');
    await pairing.approvePairing(pairing.normalizeUserCode(started.userCode) ?? '');
    for (const deviceCode of ['x'.repeat(43), started.userCode, '', '../../etc', 'a'.repeat(200)]) {
      const res = await pollPOST(post('/api/tv-auth/poll', { deviceCode }));
      assert.equal(res.headers.get('set-cookie'), null, deviceCode);
    }
  });

  await test('expiry: an expired code cannot be approved or collected', async () => {
    const t0 = Date.now();
    const started = await pairing.startPairing('trevor', t0);
    const code = pairing.normalizeUserCode(started.userCode) ?? '';
    const later = t0 + pairing.PAIRING_TTL_MS + 1;
    assert.equal(await pairing.getPendingPairing(code, later), null);
    assert.equal(await pairing.approvePairing(code, null, later), null);
    assert.equal((await pairing.pollPairing(started.deviceCode, later)).status, 'expired');
  });

  await test('codes: normalize accepts case, dashes and spaces, and refuses ambiguous characters', () => {
    assert.equal(pairing.normalizeUserCode('k7p-4qx'), 'K7P4QX');
    assert.equal(pairing.normalizeUserCode(' K7P 4QX '), 'K7P4QX');
    for (const bad of ['K7P-4Q', 'K7P-4QXX', 'O7P-4QX', 'I7P-4QX', '17P-4QX', '07P-4QX', 'L7P-4QX', 'U7P-4QX', '', null]) {
      assert.equal(pairing.normalizeUserCode(bad), null, String(bad));
    }
    assert.equal(pairing.USER_CODE_ALPHABET.length, 30);
  });

  await test('start: the screen name is slug characters only', async () => {
    const started = await pairing.startPairing('<script>');
    const view = await pairing.getPendingPairing(pairing.normalizeUserCode(started.userCode) ?? '');
    assert.equal(view?.screen, 'tv');
    assert.equal(tvAccess.screenFromTvPath('/tv/conference-room'), 'conference-room');
    assert.equal(tvAccess.screenFromTvPath('/tv'), 'tv');
  });

  // ── 4. pairing: the admin side ──────────────────────────────────────────────────────────────────────────────────────────
  await test('admin: approve, pending, screens and revoke all refuse a caller without the admin cookie', async () => {
    const started = await pairing.startPairing('conference-room');
    const tv = await pairedCookie('trevor');
    const anon = [
      await approvePOST(post('/api/tv-auth/admin/approve', { code: started.userCode })),
      await approvePOST(post('/api/tv-auth/admin/approve', { code: started.userCode }, { cookie: tv.cookie })), // a TV is not an admin
      await pendingGET(req(`/api/tv-auth/admin/pending?code=${started.userCode}`)),
      await screensGET(req('/api/tv-auth/admin/screens')),
      await revokePOST(post('/api/tv-auth/admin/revoke', { id: tv.screenId })),
    ];
    for (const res of anon) assert.equal(res.status, 401);
    assert.equal((await pairing.getPendingPairing(pairing.normalizeUserCode(started.userCode) ?? ''))?.screen, 'conference-room', 'still pending');
    assert.equal(await pairing.isScreenEnrolled(tv.screenId), true, 'not revoked');
  });

  await test('admin login: the right key sets a Strict HttpOnly cookie; wrong keys do not', async () => {
    for (const key of ['wrong', '', `${ADMIN_KEY}x`, ADMIN_KEY.slice(0, -1)]) {
      const res = await loginPOST(post('/api/tv-auth/admin/login', { key }));
      assert.equal(res.status, 401, key);
      assert.equal(res.headers.get('set-cookie'), null, key);
    }
    const ok = await loginPOST(post('/api/tv-auth/admin/login', { key: ADMIN_KEY }));
    assert.equal(ok.status, 200);
    const setCookie = ok.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.startsWith(`${TV_ADMIN_COOKIE}=`));
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=strict/i);
    assert.equal((await screensGET(req('/api/tv-auth/admin/screens', cookieFrom(ok)))).status, 200);
  });

  await test('admin login: rate limited per caller (429 before the key is even compared)', async () => {
    let last = 0;
    for (let i = 0; i < server.RATE_LIMITS.adminLogin.limit + 1; i += 1) {
      last = (await loginPOST(post('/api/tv-auth/admin/login', { key: 'wrong' }, { 'x-nf-client-connection-ip': '203.0.113.9' }))).status;
    }
    assert.equal(last, 429);
    const blocked = await loginPOST(post('/api/tv-auth/admin/login', { key: ADMIN_KEY }, { 'x-nf-client-connection-ip': '203.0.113.9' }));
    assert.equal(blocked.status, 429, 'even the right key waits out the window');
    const other = await loginPOST(post('/api/tv-auth/admin/login', { key: ADMIN_KEY }, { 'x-nf-client-connection-ip': '203.0.113.10' }));
    assert.equal(other.status, 200, 'another caller is not blocked');
  });

  await test("admin login: the limit is per caller, so other callers' attempts do not affect the right key", async () => {
    for (let i = 0; i < 60; i += 1) {
      const wrong = await loginPOST(post('/api/tv-auth/admin/login', { key: 'wrong' }, { 'x-nf-client-connection-ip': `198.51.100.${String(i)}` }));
      assert.equal(wrong.status, 401, `attempt ${String(i)}`);
    }
    const ok = await loginPOST(post('/api/tv-auth/admin/login', { key: ADMIN_KEY }, { 'x-nf-client-connection-ip': '203.0.113.20' }));
    assert.equal(ok.status, 200);
  });

  await test('headers: every path refuses framing by other sites and limits referrer and device access', async () => {
    const { default: nextConfig } = await import('../next.config');
    const rules = (await nextConfig.headers?.()) ?? [];
    const all = new Map(rules.filter((r) => r.source === '/:path*').flatMap((r) => r.headers).map((h) => [h.key.toLowerCase(), h.value]));
    assert.equal(all.get('content-security-policy'), "frame-ancestors 'self'");
    assert.equal(all.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(all.get('referrer-policy'), 'same-origin');
    assert.equal(all.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
    assert.equal(all.get('x-content-type-options'), 'nosniff');
    assert.match(all.get('x-robots-tag') ?? '', /noindex/);
  });

  await test("headers: the middleware's own refusals (401 and 503) carry the same headers as every page", async () => {
    const { default: nextConfig } = await import('../next.config');
    const wanted = ((await nextConfig.headers?.()) ?? []).filter((r) => r.source === '/:path*').flatMap((r) => r.headers);
    assert.ok(wanted.length >= 6, 'the config still declares the headers');
    const refused = [await middleware(req('/api/jira/search')), await middleware(req('/api/roster'))];
    unconfigure();
    refused.push(await middleware(req('/api/jira/search')));
    configure();
    assert.deepEqual(refused.map((r) => r.status), [401, 401, 503]);
    for (const res of refused) for (const h of wanted) assert.equal(res.headers.get(h.key), h.value, `${String(res.status)} ${h.key}`);
  });

  await test('store: only preview, branch and local builds leave the live store; anything else keeps it, so paired TVs stay paired', async () => {
    for (const live of ['production', '', undefined, 'something-new']) assert.equal(store.tvAuthStoreName(live), 'tv-auth', String(live));
    for (const other of ['deploy-preview', 'branch-deploy', 'dev']) assert.equal(store.tvAuthStoreName(other), 'tv-auth-preview', other);
    const { default: nextConfig } = await import('../next.config');
    assert.equal(typeof nextConfig.env?.TV_DEPLOY_CONTEXT, 'string', 'the build context reaches the server bundle');
    const source = readFileSync(path.join(process.cwd(), 'src', 'lib', 'tvAuthStore.ts'), 'utf8');
    assert.ok(source.includes('getStore({ name: tvAuthStoreName(process.env.TV_DEPLOY_CONTEXT),'), 'the real store is opened with the chosen name');
  });

  await test('start: rate limited per caller', async () => {
    let last = 0;
    for (let i = 0; i < server.RATE_LIMITS.start.limit + 1; i += 1) {
      last = (await startPOST(post('/api/tv-auth/start', { screen: 'x' }, { 'x-nf-client-connection-ip': '203.0.113.20' }))).status;
    }
    assert.equal(last, 429);
  });

  await test('admin: cross-site requests are refused even with the admin cookie (CSRF)', async () => {
    const admin = await adminCookie();
    const started = await pairing.startPairing('jackie');
    for (const origin of ['https://evil.example', 'null']) {
      const res = await approvePOST(post('/api/tv-auth/admin/approve', { code: started.userCode }, { cookie: admin, origin }));
      assert.equal(res.status, 403, origin);
    }
    const noOrigin = new NextRequest(`http://${HOST}/api/tv-auth/admin/approve`, {
      method: 'POST',
      body: JSON.stringify({ code: started.userCode }),
      headers: { 'content-type': 'application/json', host: HOST, cookie: admin },
    });
    assert.equal((await approvePOST(noOrigin)).status, 403);
    assert.equal((await loginPOST(post('/api/tv-auth/admin/login', { key: ADMIN_KEY }, { origin: 'https://evil.example' }))).status, 403);
  });

  await test('admin: rotating the admin key signs the phone out (TVs stay paired)', async () => {
    const admin = await adminCookie();
    const tv = await pairedCookie();
    process.env[TV_ADMIN_KEY_ENV] = `${ADMIN_KEY}-rotated`;
    assert.equal((await screensGET(req('/api/tv-auth/admin/screens', admin))).status, 401);
    assert.notEqual((await ROUTES[0].call(tv.cookie)).status, 401);
  });

  await test('admin: list and revoke through the routes; status clears a revoked TV cookie', async () => {
    const admin = await adminCookie();
    const tv = await pairedCookie('conference-room');
    const listed = (await (await screensGET(req('/api/tv-auth/admin/screens', admin))).json()) as { screens: { id: string; screen: string }[] };
    assert.deepEqual(listed.screens.map((s) => s.screen), ['conference-room']);
    assert.equal((await statusGET(req('/api/tv-auth/status', tv.cookie))).status, 200);
    assert.equal((await revokePOST(post('/api/tv-auth/admin/revoke', { id: tv.screenId }, { cookie: admin }))).status, 200);
    const status = await statusGET(req('/api/tv-auth/status', tv.cookie));
    assert.equal(status.status, 401);
    assert.match(status.headers.get('set-cookie') ?? '', new RegExp(`^${TV_SESSION_COOKIE}=;`));
  });

  await test('approve: the admin names the TV; a bad name is refused; the name and last-seen show in the list', async () => {
    const admin = await adminCookie();
    const started = await pairing.startPairing('dev-corner-one');
    const bad = await approvePOST(post('/api/tv-auth/admin/approve', { code: started.userCode, name: '<b>x</b>' }, { cookie: admin }));
    assert.equal(bad.status, 400);
    const ok = await approvePOST(post('/api/tv-auth/admin/approve', { code: started.userCode, name: ' NOVA  Daily ' }, { cookie: admin }));
    assert.equal(ok.status, 200);
    const listed = (await (await screensGET(req('/api/tv-auth/admin/screens', admin))).json()) as {
      screens: { id: string; name: string; screen: string; lastSeen: number }[];
    };
    assert.equal(listed.screens[0].name, 'NOVA Daily');
    assert.equal(listed.screens[0].screen, 'dev-corner-one');
    const t0 = listed.screens[0].lastSeen;
    assert.ok(t0 > 0);
    assert.equal(await pairing.touchEnrolledScreen(listed.screens[0].id, t0 + 1000), true);
    assert.equal((await pairing.listEnrolledScreens())[0].lastSeen, t0, 'not rewritten on every call');
    assert.equal(await pairing.touchEnrolledScreen(listed.screens[0].id, t0 + pairing.LAST_SEEN_EVERY_MS), true);
    assert.equal((await pairing.listEnrolledScreens())[0].lastSeen, t0 + pairing.LAST_SEEN_EVERY_MS, 'updated after the interval');
  });

  await test('poll: rate limited per caller per minute, sized for a building of TVs', async () => {
    assert.ok(server.RATE_LIMITS.poll.limit * (60_000 / server.RATE_LIMITS.poll.windowMs) >= 6 * 12, '6 TVs every 5 s fit');
    const started = await pairing.startPairing('x');
    let last = 0;
    for (let i = 0; i < server.RATE_LIMITS.poll.limit + 1; i += 1) {
      last = (await pollPOST(post('/api/tv-auth/poll', { deviceCode: started.deviceCode }, { 'x-nf-client-connection-ip': '203.0.113.30' }))).status;
    }
    assert.equal(last, 429);
  });

  await test('roster: only a paired TV or admin gets it; anyone else gets no names or ids', async () => {
    const anon = await rosterGET(req('/api/roster'));
    assert.equal(anon.status, 401);
    const refused = await anon.text();
    assert.ok(!refused.includes(TEST_ACCOUNT) && !refused.includes('Test Office'));
    const { cookie } = await pairedCookie();
    for (const c of [cookie, await adminCookie()]) {
      const res = await rosterGET(req('/api/roster', c));
      assert.equal(res.status, 200);
      const body = (await res.json()) as { roster: { team: { accountId: string }[]; officeCards?: unknown } };
      assert.deepEqual(body.roster.officeCards, { finance: { label: 'Test Office Label', name: 'Test Office Holder', title: 'Test Office Title' } });
      assert.deepEqual(body.roster.team.map((m) => m.accountId), [TEST_ACCOUNT]);
      assert.match(res.headers.get('cache-control') ?? '', /no-store/);
    }
  });

  await test('roster: applying a roster rebuilds the team and office collections IN PLACE (what the browser does)', () => {
    const coreRef = novaTeam.NOVA_CORE_DEVS;
    const idsRef = novaTeam.NOVA_TEAM_ACCOUNT_IDS;
    const officeRef = namedQueryConstants.JIRA_OFFICE_ASSIGNEE_ACCOUNT_IDS;
    const original = JSON.parse(JSON.stringify(rosterConfig.DASHBOARD_ROSTER)) as typeof rosterConfig.DASHBOARD_ROSTER;
    rosterConfig.applyDashboardRoster({
      ...rosterConfig.emptyDashboardRoster(),
      team: [{ accountId: 'browser-a', displayName: 'Browser A' }, { accountId: 'browser-b', displayName: 'Browser B' }],
      coreOrder: ['browser-b', 'browser-a'],
      coreExcluded: ['browser-a'],
      offices: { jackie: 'browser-a', julie: '' },
      officeCards: { finance: { label: 'Browser Label', name: 'Browser Holder', title: 'Browser Title' } },
    });
    assert.deepEqual(rosterConfig.DASHBOARD_ROSTER.officeCards.finance, { label: 'Browser Label', name: 'Browser Holder', title: 'Browser Title' });
    assert.equal(novaTeam.NOVA_CORE_DEVS, coreRef, 'same array object');
    assert.deepEqual(coreRef.map((m) => m.accountId), ['browser-b']);
    assert.ok(idsRef.has('browser-a') && !idsRef.has(TEST_ACCOUNT));
    assert.deepEqual([...officeRef], ['browser-a']);
    assert.equal(namedQueryConstants.getOfficeAccountId('jackie'), 'browser-a');
    assert.equal(novaTeam.isNovaTeamMember('browser b'), true);
    rosterConfig.applyDashboardRoster(original);
    assert.deepEqual(coreRef.map((m) => m.accountId), [TEST_ACCOUNT]);
    assert.equal(rosterConfig.DASHBOARD_ROSTER.officeCards.finance.name, 'Test Office Holder');
    assert.deepEqual(rosterConfig.parseDashboardRoster('{"officeCards":{"finance":{"name":7}}}').officeCards.finance, { label: '', name: '', title: '' });
    assert.deepEqual(rosterConfig.parseDashboardRoster(''), rosterConfig.emptyDashboardRoster(), 'an empty parse is not the live object');
  });

  await test("rate-limit key: Netlify's client-IP header wins; a spoofed X-Forwarded-For cannot dodge or share a bucket", () => {
    const keyOf = (headers: Record<string, string>): string => server.clientKey(new Request('http://localhost/', { headers }));
    const nf = { 'x-nf-client-connection-ip': '203.0.113.40' };
    assert.equal(keyOf({ ...nf, 'x-forwarded-for': '198.51.100.1' }), keyOf({ ...nf, 'x-forwarded-for': '198.51.100.2' }));
    assert.equal(keyOf({ ...nf, 'x-forwarded-for': '198.51.100.1' }), keyOf(nf));
    assert.notEqual(keyOf({ 'x-nf-client-connection-ip': '203.0.113.41', 'x-forwarded-for': '198.51.100.1' }), keyOf({ ...nf, 'x-forwarded-for': '198.51.100.1' }));
    assert.equal(keyOf({ 'x-forwarded-for': '198.51.100.7, 192.0.2.1' }), keyOf({ 'x-forwarded-for': '198.51.100.7' }), 'fallback: first hop');
  });

  await test('approve: a code approves once; a second approve is 404 and enrols no second screen', async () => {
    const admin = await adminCookie();
    const started = await pairing.startPairing('dev-corner-one');
    const first = await approvePOST(post('/api/tv-auth/admin/approve', { code: started.userCode }, { cookie: admin }));
    assert.equal(first.status, 200);
    const second = await approvePOST(post('/api/tv-auth/admin/approve', { code: started.userCode }, { cookie: admin }));
    assert.equal(second.status, 404);
    assert.equal((await pairing.listEnrolledScreens()).length, 1);
  });

  await test('store: a Blobs call that never settles fails fast instead of hanging the function', async () => {
    const started = Date.now();
    await assert.rejects(store.withDeadline('get', new Promise(() => undefined), 50), /timed out/);
    assert.ok(Date.now() - started < 1000);
    assert.equal(await store.withDeadline('get', Promise.resolve(7), 50), 7);
    assert.ok(store.BLOBS_OPERATION_TIMEOUT_MS < 30_000, 'gives up well inside the 30 s function limit');
  });

  // ── 5. the middleware ───────────────────────────────────────────────────────────────────────────────────────────────────
  await test('middleware: an anonymous data request is refused before any route runs (every /api path but the open set)', async () => {
    for (const p of [
      '/api/jira/search?query=operational-open',
      '/api/jira/transitions?keys=CM-1',
      '/api/jira/a-route-added-next-year',
      '/api/jira/',
      '/api/github/deploy-status',
      '/api/a-route-added-next-year',
      '/api/timex',
      '/api',
    ]) {
      const res = await middleware(req(p));
      assert.equal(res.status, 401, p);
    }
    assert.equal(jiraCalls.length, 0);
  });

  await test('middleware: a paired TV passes; unconfigured fails closed (503)', async () => {
    const { cookie } = await pairedCookie();
    const ok = await middleware(req('/api/jira/search?query=operational-open', cookie));
    assert.notEqual(ok.status, 401);
    assert.notEqual(ok.status, 503);
    assert.equal(ok.headers.get('x-middleware-rewrite'), null);
    unconfigure();
    assert.equal((await middleware(req('/api/jira/search?query=operational-open', cookie))).status, 503);
  });

  await test('middleware: an unpaired dashboard page (/, /tv, /tv/*) is rewritten to the pairing screen; a paired one is not', async () => {
    for (const p of ['/', '/tv', '/tv/conference-room', '/tv/trevor']) {
      const res = await middleware(req(p));
      const rewrite = res.headers.get('x-middleware-rewrite') ?? '';
      assert.ok(rewrite.includes('/tv-pair'), `${p} -> ${rewrite}`);
      assert.equal(new URL(rewrite).searchParams.get('screen'), tvAccess.screenFromTvPath(p));
    }
    const { cookie } = await pairedCookie();
    const paired = await middleware(req('/tv/conference-room', cookie));
    assert.equal(paired.headers.get('x-middleware-rewrite'), null);
  });

  await test('middleware: /pair and the tv-auth routes are not TV-gated; a retired /api path is gated like any other', async () => {
    assert.equal((await middleware(req('/api/cursor-analytics'))).status, 401); // the old Cursor analytics API is gone: no carve-out left
    for (const p of ['/pair', '/tv-pair?screen=x', '/api/tv-auth/start', '/api/tv-auth/admin/session', '/api/time']) {
      const res = await middleware(req(p));
      assert.notEqual(res.status, 401, p);
      assert.equal(res.headers.get('x-middleware-rewrite'), null, p);
    }
  });

  await test('middleware matcher: it is invoked for every /api path and the dashboard pages', () => {
    const matcher = middlewareConfig.matcher as string[];
    for (const m of ['/', '/api/:path*', '/tv', '/tv/:path*']) {
      assert.ok(matcher.includes(m), m);
    }
  });

  // ── 6. nobody can add a Jira route that forgets the guard ──────────────────────────────────────────────────────────────
  await test('every route.ts under src/app/api calls requireTvSession, except the open set', () => {
    const root = path.resolve(__dirname, '../src/app/api');
    const exempt = (file: string): boolean => /[\\/]api[\\/](time|tv-auth)[\\/]/.test(file);
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (entry === 'route.ts') files.push(full);
      }
    };
    walk(root);
    const guarded = files.filter((f) => !exempt(f));
    assert.ok(guarded.length >= 4, `found the data routes (${guarded.length})`);
    assert.ok(files.length - guarded.length >= 10, 'the exemption matched the open routes, not nothing');
    for (const file of guarded) {
      assert.match(readFileSync(file, 'utf8'), /requireTvSession\(/, `${path.relative(root, file)} calls requireTvSession`);
    }
  });

  await test('every admin route under src/app/api/tv-auth/admin calls requireAdmin (login, logout and session excepted)', () => {
    const root = path.resolve(__dirname, '../src/app/api/tv-auth/admin');
    const open = new Set(['login', 'logout', 'session']);
    const dirs = readdirSync(root).filter((d) => statSync(path.join(root, d)).isDirectory());
    assert.ok(dirs.length >= 7, `found the admin routes (${dirs.length})`);
    for (const dir of dirs) {
      if (open.has(dir)) continue;
      assert.match(readFileSync(path.join(root, dir, 'route.ts'), 'utf8'), /requireAdmin\(/, `${dir} calls requireAdmin`);
    }
  });

  store.setTvAuthStoreForTest(null);
  console.log(`\n${passed} tests passed`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
