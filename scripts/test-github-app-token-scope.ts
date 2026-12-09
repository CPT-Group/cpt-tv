/**
 * The GitHub App token is minted down-scoped: named repositories, read-only permissions, and refused if
 * GitHub grants more than was asked. Run: `npm run test:app-token-scope` (tsx, so `@/` paths resolve).
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  DEPLOY_STATUS_TOKEN_SCOPE,
  GITHUB_DEPLOY_WORKFLOW_MONITORS,
  LIVE_DEPLOY_WORKFLOW_MONITORS,
} from '@/constants/GITHUB_DEPLOY_MONITORS';
import {
  assertGrantedPermissionsWithinScope,
  assertGrantedWithinScope,
  buildInstallationTokenRequestBody,
  clearGitHubAppTokenCache,
  getGitHubAppInstallationToken,
  type GitHubAppTokenScope,
} from '@/lib/githubAppAuth';

const TICKER_PERMISSIONS = { actions: 'read', deployments: 'read', metadata: 'read' };

describe('DEPLOY_STATUS_TOKEN_SCOPE', () => {
  it('asks for exactly actions, deployments and metadata, read only', () => {
    assert.deepEqual({ ...DEPLOY_STATUS_TOKEN_SCOPE.permissions }, TICKER_PERMISSIONS);
  });

  it('names every live monitored repo and no placeholder', () => {
    const live = LIVE_DEPLOY_WORKFLOW_MONITORS.map((m) => m.repo).sort();
    assert.deepEqual([...DEPLOY_STATUS_TOKEN_SCOPE.repositories].sort(), live);
    assert.equal(live.length, 5);
    const placeholders = GITHUB_DEPLOY_WORKFLOW_MONITORS.filter((m) => 'placeholder' in m).map((m) => m.repo);
    for (const repo of placeholders) assert.ok(!DEPLOY_STATUS_TOKEN_SCOPE.repositories.includes(repo));
  });

  it('only names repos of the installation owner (repositories are bare names)', () => {
    for (const m of LIVE_DEPLOY_WORKFLOW_MONITORS) assert.equal(m.owner, 'CPT-Group');
  });
});

describe('buildInstallationTokenRequestBody', () => {
  it('sorts and de-duplicates repositories', () => {
    const body = buildInstallationTokenRequestBody({
      repositories: ['b', 'a', 'b', ' a '],
      permissions: { metadata: 'read' },
    });
    assert.deepEqual(body, { repositories: ['a', 'b'], permissions: { metadata: 'read' } });
  });

  it('refuses an empty repository list (GitHub would read that as every repo)', () => {
    assert.throws(() => buildInstallationTokenRequestBody({ repositories: [], permissions: { metadata: 'read' } }));
    assert.throws(() => buildInstallationTokenRequestBody({ repositories: [' '], permissions: { metadata: 'read' } }));
  });

  it('refuses no permissions, and any permission that is not read', () => {
    assert.throws(() => buildInstallationTokenRequestBody({ repositories: ['a'], permissions: {} }));
    const writeScope = { repositories: ['a'], permissions: { contents: 'write' } } as unknown as GitHubAppTokenScope;
    assert.throws(() => buildInstallationTokenRequestBody(writeScope), /only request read/);
  });
});

describe('assertGrantedPermissionsWithinScope', () => {
  const requested = buildInstallationTokenRequestBody(DEPLOY_STATUS_TOKEN_SCOPE);

  it('accepts exactly what was asked, or less', () => {
    assert.doesNotThrow(() => assertGrantedPermissionsWithinScope({ ...TICKER_PERMISSIONS }, requested));
    assert.doesNotThrow(() => assertGrantedPermissionsWithinScope({ metadata: 'read' }, requested));
  });

  it('refuses an extra permission, a write level, or no permissions field', () => {
    assert.throws(() => assertGrantedPermissionsWithinScope({ ...TICKER_PERMISSIONS, contents: 'read' }, requested));
    assert.throws(() => assertGrantedPermissionsWithinScope({ ...TICKER_PERMISSIONS, actions: 'write' }, requested));
    assert.throws(() => assertGrantedPermissionsWithinScope(undefined, requested));
  });
});

describe('assertGrantedWithinScope (repositories)', () => {
  const requested = buildInstallationTokenRequestBody(DEPLOY_STATUS_TOKEN_SCOPE);
  const permissions = { ...TICKER_PERMISSIONS };
  const named = (names: readonly string[]) => names.map((name) => ({ name }));

  it('accepts the requested repositories, or fewer', () => {
    assert.doesNotThrow(() =>
      assertGrantedWithinScope({ permissions, repository_selection: 'selected', repositories: named(requested.repositories) }, requested)
    );
    assert.doesNotThrow(() =>
      assertGrantedWithinScope({ permissions, repository_selection: 'selected', repositories: named(requested.repositories.slice(0, 1)) }, requested)
    );
  });

  it('refuses an extra repository, selection "all", or no repository list', () => {
    const extra = named([...requested.repositories, 'cpt-infra']);
    assert.throws(() => assertGrantedWithinScope({ permissions, repository_selection: 'selected', repositories: extra }, requested), /not requested/);
    assert.throws(() => assertGrantedWithinScope({ permissions, repository_selection: 'all', repositories: named(requested.repositories) }, requested), /not limited/);
    assert.throws(() => assertGrantedWithinScope({ permissions, repository_selection: 'selected' }, requested), /missing repositories/);
  });
});

describe('getGitHubAppInstallationToken', () => {
  const realFetch = globalThis.fetch;
  const savedEnv = { ...process.env };
  let calls: { url: string; init: RequestInit }[] = [];
  let grant: Record<string, string> = { ...TICKER_PERMISSIONS };
  let grantedRepos: string[] = [];

  beforeEach(() => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    process.env.GITHUB_APP_ID = '12345';
    process.env.GITHUB_APP_INSTALLATION_ID = '67890';
    process.env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    calls = [];
    grant = { ...TICKER_PERMISSIONS };
    grantedRepos = [...DEPLOY_STATUS_TOKEN_SCOPE.repositories];
    clearGitHubAppTokenCache();
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(
        JSON.stringify({
          token: `tok-${calls.length}`,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          permissions: grant,
          repository_selection: 'selected',
          repositories: grantedRepos.map((name) => ({ name })),
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    process.env = { ...savedEnv };
    clearGitHubAppTokenCache();
  });

  it('POSTs the scoped body to the installation access_tokens endpoint', async () => {
    const token = await getGitHubAppInstallationToken(DEPLOY_STATUS_TOKEN_SCOPE);
    assert.equal(token, 'tok-1');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.github.com/app/installations/67890/access_tokens');
    assert.equal(calls[0].init.method, 'POST');
    const body = JSON.parse(String(calls[0].init.body));
    assert.deepEqual(body.permissions, TICKER_PERMISSIONS);
    assert.deepEqual(body.repositories, [...DEPLOY_STATUS_TOKEN_SCOPE.repositories].sort());
    assert.equal((calls[0].init.headers as Record<string, string>)['Content-Type'], 'application/json');
  });

  it('refuses a token that comes back wider than requested, and does not cache it', async () => {
    grant = { ...TICKER_PERMISSIONS, contents: 'write' };
    await assert.rejects(getGitHubAppInstallationToken(DEPLOY_STATUS_TOKEN_SCOPE), /more than requested/);
    grant = { ...TICKER_PERMISSIONS };
    assert.equal(await getGitHubAppInstallationToken(DEPLOY_STATUS_TOKEN_SCOPE), 'tok-2');
  });

  it('refuses a token that covers a repository that was not requested', async () => {
    grantedRepos = [...DEPLOY_STATUS_TOKEN_SCOPE.repositories, 'cpt-infra'];
    await assert.rejects(getGitHubAppInstallationToken(DEPLOY_STATUS_TOKEN_SCOPE), /not requested/);
  });

  it('caches per scope: the same scope reuses, a different scope mints its own', async () => {
    await getGitHubAppInstallationToken(DEPLOY_STATUS_TOKEN_SCOPE);
    await getGitHubAppInstallationToken(DEPLOY_STATUS_TOKEN_SCOPE);
    assert.equal(calls.length, 1);
    grant = { metadata: 'read' };
    grantedRepos = ['cpt-internal-tools'];
    await getGitHubAppInstallationToken({ repositories: ['cpt-internal-tools'], permissions: { metadata: 'read' } });
    assert.equal(calls.length, 2);
  });
});
