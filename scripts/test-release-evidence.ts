/**
 * NOVA-6801 AC4: the lane card's release evidence comes from the cpt-artifacts manifest and from nothing else.
 * No network: global fetch is stubbed with a fake cpt-artifacts. Run: `npm run test:release-evidence`.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  RELEASE_EVIDENCE_TOKEN_SCOPE,
  clearReleaseEvidenceCache,
  evidenceFromManifest,
  fetchReleaseEvidence,
  getReleaseEvidence,
  manifestShaFromCommitMessage,
} from '@/services/github/fetchReleaseEvidence';

const SHA = '47298711859eca5387709d9518e2ac4b07cb444c';
const OTHER = 'ad75c7f02b3b769cccf7446c4d350f73c400b0d0';

describe('manifestShaFromCommitMessage', () => {
  it('reads the artifact SHA from a manifest-publish commit for this repo', () => {
    assert.equal(manifestShaFromCommitMessage(`ui(stg): publish manifest for cpt-internal-tools-${SHA}`, 'cpt-internal-tools'), SHA);
  });
  it('reads only the first line', () => {
    assert.equal(manifestShaFromCommitMessage(`chore: tidy\n\ncpt-internal-tools-${SHA}`, 'cpt-internal-tools'), null);
  });
  it('refuses another repo, a short SHA, and nothing', () => {
    assert.equal(manifestShaFromCommitMessage(`azf(stg): publish manifest for cpt-azure-functions-api-${SHA}`, 'cpt-internal-tools'), null);
    assert.equal(manifestShaFromCommitMessage('ui(stg): publish manifest for cpt-internal-tools-4729871', 'cpt-internal-tools'), null);
    assert.equal(manifestShaFromCommitMessage(undefined, 'cpt-internal-tools'), null);
  });
});

describe('evidenceFromManifest', () => {
  it('a deploy record (metadata.promotedByWorkflow) is deployed', () => {
    const m = { git_sha: SHA, promoted_envs: ['tst', 'stg'], metadata: { promotedByWorkflow: 'Deploy Version' } };
    assert.deepEqual(evidenceFromManifest(m, SHA), { artifactShaShort: '4729871', state: 'deployed' });
  });
  it('a build-only record is built, even though promoted_envs and source_workflow look promoted', () => {
    const m = { git_sha: SHA, promoted_envs: ['tst'], source_workflow: 'TST Build Artifact', metadata: {} };
    assert.deepEqual(evidenceFromManifest(m, SHA), { artifactShaShort: '4729871', state: 'built' });
  });
  it('a manifest for a different artifact is refused, not shown against the lane', () => {
    assert.equal(evidenceFromManifest({ git_sha: OTHER, metadata: { promotedByWorkflow: 'Deploy Version' } }, SHA), null);
  });
  it('a malformed manifest is refused', () => {
    assert.equal(evidenceFromManifest(null, SHA), null);
    assert.equal(evidenceFromManifest({ git_sha: '4729871' }, SHA), null);
  });
});

type Route = { status: number; body: unknown };
let routes: Map<string, Route>;
let calls: string[];

function stubFetch(): void {
  globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    const parsed = new URL(url);
    if (parsed.host !== 'api.github.com') throw new Error(`Unexpected network call in test: ${parsed.host}`);
    const key = decodeURIComponent(parsed.pathname + parsed.search);
    const route = routes.get(key);
    if (!route) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(route.body), { status: route.status });
  }) as typeof fetch;
}

function commits(component: string, env: string, ...messages: string[]): void {
  routes.set(`/repos/CPT-Group/cpt-artifacts/commits?path=manifests/${component}/${env}&per_page=10`, {
    status: 200,
    body: messages.map((message) => ({ commit: { message } })),
  });
}

function manifest(component: string, env: string, repo: string, sha: string, body: unknown): void {
  routes.set(`/repos/CPT-Group/cpt-artifacts/contents/manifests/${component}/${env}/${repo}-${sha}.json`, { status: 200, body });
}

describe('fetchReleaseEvidence', () => {
  beforeEach(() => {
    routes = new Map();
    calls = [];
    stubFetch();
    clearReleaseEvidenceCache();
  });

  it('maps tst/stg/prd manifests onto the tst/stg/prod lanes, and reads no repo without manifests', async () => {
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${SHA}`);
    manifest('ui', 'stg', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: { promotedByWorkflow: 'Deploy Version' } });
    commits('ui', 'prd', `ui(prd): publish manifest for cpt-internal-tools-${OTHER}`);
    manifest('ui', 'prd', 'cpt-internal-tools', OTHER, { git_sha: OTHER, metadata: { promotedByWorkflow: 'Deploy Version' } });
    commits('ui', 'tst', `ui(tst): publish manifest for cpt-internal-tools-${SHA}`);
    manifest('ui', 'tst', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: {} });

    const evidence = await fetchReleaseEvidence('token', ['cpt-internal-tools', 'cpt-group-p2p-go-service']);
    assert.deepEqual(evidence, {
      'cpt-internal-tools': {
        tst: { artifactShaShort: '4729871', state: 'built' },
        stg: { artifactShaShort: '4729871', state: 'deployed' },
        prod: { artifactShaShort: 'ad75c7f', state: 'deployed' },
      },
    });
    assert.ok(calls.every((url) => url.includes('/repos/CPT-Group/cpt-artifacts/')), 'only cpt-artifacts is read');
  });

  it('a build-only newest record also names the newest DEPLOYED artifact, which is what the env runs', async () => {
    const THIRD = 'e78a9db8e1efd82baf9b4b1014d1ea60ffc20d1c';
    commits(
      'ui',
      'tst',
      `ui(tst): publish manifest for cpt-internal-tools-${SHA}`,
      `ui(tst): publish manifest for cpt-internal-tools-${OTHER}`,
      `ui(tst): publish manifest for cpt-internal-tools-${THIRD}`
    );
    manifest('ui', 'tst', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: {} });
    manifest('ui', 'tst', 'cpt-internal-tools', OTHER, { git_sha: OTHER, metadata: { promotedByWorkflow: 'Deploy Version' } });
    manifest('ui', 'tst', 'cpt-internal-tools', THIRD, { git_sha: THIRD, metadata: { promotedByWorkflow: 'Deploy Version' } });

    const evidence = await fetchReleaseEvidence('token', ['cpt-internal-tools']);
    assert.deepEqual(evidence['cpt-internal-tools']?.tst, {
      artifactShaShort: '4729871',
      state: 'built',
      deployedShaShort: 'ad75c7f',
    });
    assert.ok(!calls.some((url) => url.includes(THIRD)), 'stops at the first deployed record');
  });

  it('a build-only newest record with no deployed record in the window names none', async () => {
    commits('ui', 'tst', `ui(tst): publish manifest for cpt-internal-tools-${SHA}`, `ui(tst): publish manifest for cpt-internal-tools-${OTHER}`);
    manifest('ui', 'tst', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: {} });
    manifest('ui', 'tst', 'cpt-internal-tools', OTHER, { git_sha: OTHER, metadata: {} });
    const evidence = await fetchReleaseEvidence('token', ['cpt-internal-tools']);
    assert.deepEqual(evidence['cpt-internal-tools']?.tst, { artifactShaShort: '4729871', state: 'built' });
  });

  it('a deployed newest record reads no older manifest', async () => {
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${SHA}`, `ui(stg): publish manifest for cpt-internal-tools-${OTHER}`);
    manifest('ui', 'stg', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: { promotedByWorkflow: 'Deploy Version' } });
    manifest('ui', 'stg', 'cpt-internal-tools', OTHER, { git_sha: OTHER, metadata: { promotedByWorkflow: 'Deploy Version' } });
    const evidence = await fetchReleaseEvidence('token', ['cpt-internal-tools']);
    assert.deepEqual(evidence['cpt-internal-tools']?.stg, { artifactShaShort: '4729871', state: 'deployed' });
    assert.ok(!calls.some((url) => url.includes(OTHER)), 'no older manifest read');
  });

  it('a lane whose manifest cannot be read is left out, not guessed', async () => {
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${SHA}`);
    const evidence = await fetchReleaseEvidence('token', ['cpt-internal-tools']);
    assert.deepEqual(evidence, {});
  });
});

describe('getReleaseEvidence', () => {
  beforeEach(() => {
    routes = new Map();
    calls = [];
    stubFetch();
    clearReleaseEvidenceCache();
  });

  it('a refused token gives no evidence, and is not retried until the TTL passes', async () => {
    let mints = 0;
    const refused = async (): Promise<string> => {
      mints += 1;
      throw new Error('GitHub 422');
    };
    assert.deepEqual(await getReleaseEvidence(refused, ['cpt-internal-tools'], 1_000), {});
    assert.deepEqual(await getReleaseEvidence(refused, ['cpt-internal-tools'], 2_000), {});
    assert.equal(mints, 1);
    await getReleaseEvidence(refused, ['cpt-internal-tools'], 1_000 + 6 * 60_000);
    assert.equal(mints, 2);
  });

  it('keeps the last good evidence when a later read fails', async () => {
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${SHA}`);
    manifest('ui', 'stg', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: { promotedByWorkflow: 'Deploy Version' } });
    const good = await getReleaseEvidence(async () => 'token', ['cpt-internal-tools'], 0);
    const later = await getReleaseEvidence(
      async () => {
        throw new Error('rate limit');
      },
      ['cpt-internal-tools'],
      10 * 60_000
    );
    assert.deepEqual(later, good);
    assert.equal(good['cpt-internal-tools']?.stg?.artifactShaShort, '4729871');
  });
});

describe('getReleaseEvidence lane failures ([K2] finding)', () => {
  beforeEach(() => {
    routes = new Map();
    calls = [];
    stubFetch();
    clearReleaseEvidenceCache();
  });

  it('a lane read that fails (403, rate limit) keeps that lane\'s last good evidence', async () => {
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${SHA}`);
    manifest('ui', 'stg', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: { promotedByWorkflow: 'Deploy Version' } });
    const good = await getReleaseEvidence(async () => 'token', ['cpt-internal-tools'], 0);
    assert.equal(good['cpt-internal-tools']?.stg?.artifactShaShort, '4729871');

    // The token still mints, but every cpt-artifacts read is now refused.
    routes = new Map();
    const later = await getReleaseEvidence(async () => 'token', ['cpt-internal-tools'], 10 * 60_000);
    assert.equal(later['cpt-internal-tools']?.stg?.artifactShaShort, '4729871');
  });

  it('a lane that now reads newer evidence replaces the old one', async () => {
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${SHA}`);
    manifest('ui', 'stg', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: { promotedByWorkflow: 'Deploy Version' } });
    await getReleaseEvidence(async () => 'token', ['cpt-internal-tools'], 0);
    routes = new Map();
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${OTHER}`);
    manifest('ui', 'stg', 'cpt-internal-tools', OTHER, { git_sha: OTHER, metadata: { promotedByWorkflow: 'Deploy Version' } });
    const later = await getReleaseEvidence(async () => 'token', ['cpt-internal-tools'], 10 * 60_000);
    assert.equal(later['cpt-internal-tools']?.stg?.artifactShaShort, 'ad75c7f');
  });

  it('one lane failing keeps only THAT lane; a sibling lane of the same repo still updates ([K2] M4)', async () => {
    commits('ui', 'tst', `ui(tst): publish manifest for cpt-internal-tools-${SHA}`);
    manifest('ui', 'tst', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: { promotedByWorkflow: 'Deploy Version' } });
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${SHA}`);
    manifest('ui', 'stg', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: { promotedByWorkflow: 'Deploy Version' } });
    await getReleaseEvidence(async () => 'token', ['cpt-internal-tools'], 0);

    // Same refresh: tst is refused, stg has moved on.
    routes = new Map();
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${OTHER}`);
    manifest('ui', 'stg', 'cpt-internal-tools', OTHER, { git_sha: OTHER, metadata: { promotedByWorkflow: 'Deploy Version' } });
    const later = await getReleaseEvidence(async () => 'token', ['cpt-internal-tools'], 10 * 60_000);
    assert.equal(later['cpt-internal-tools']?.tst?.artifactShaShort, '4729871', 'tst keeps its last good value');
    assert.equal(later['cpt-internal-tools']?.stg?.artifactShaShort, 'ad75c7f', 'stg shows the fresh read');
  });

  it('a kept value older than the stale limit is dropped, not shown as current ([K2] LOW 1)', async () => {
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${SHA}`);
    manifest('ui', 'stg', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: { promotedByWorkflow: 'Deploy Version' } });
    await getReleaseEvidence(async () => 'token', ['cpt-internal-tools'], 0);
    routes = new Map();
    const at25 = await getReleaseEvidence(async () => 'token', ['cpt-internal-tools'], 25 * 60_000);
    assert.equal(at25['cpt-internal-tools']?.stg?.artifactShaShort, '4729871', 'still within 30 min of the last good read');
    const at35 = await getReleaseEvidence(async () => 'token', ['cpt-internal-tools'], 35 * 60_000);
    assert.equal(at35['cpt-internal-tools']?.stg, undefined, 'over 30 min since the last good read: show nothing');
  });

  it('a refused TOKEN keeps the last good read within the stale limit, then shows nothing', async () => {
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${SHA}`);
    manifest('ui', 'stg', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: { promotedByWorkflow: 'Deploy Version' } });
    await getReleaseEvidence(async () => 'token', ['cpt-internal-tools'], 0);
    const refused = async (): Promise<string> => {
      throw new Error('installation cannot see cpt-artifacts');
    };
    const at25 = await getReleaseEvidence(refused, ['cpt-internal-tools'], 25 * 60_000);
    assert.equal(at25['cpt-internal-tools']?.stg?.artifactShaShort, '4729871');
    const at35 = await getReleaseEvidence(refused, ['cpt-internal-tools'], 35 * 60_000);
    assert.equal(at35['cpt-internal-tools']?.stg, undefined);
  });
});

describe('RELEASE_EVIDENCE_TOKEN_SCOPE', () => {
  it('asks for cpt-artifacts contents and metadata, read only', () => {
    assert.deepEqual([...RELEASE_EVIDENCE_TOKEN_SCOPE.repositories], ['cpt-artifacts']);
    assert.deepEqual({ ...RELEASE_EVIDENCE_TOKEN_SCOPE.permissions }, { contents: 'read', metadata: 'read' });
  });
});
