/**
 * NOVA-6801 AC4: the lane card's release evidence comes from the cpt-artifacts manifest and from nothing else.
 * No network: global fetch is stubbed with a fake cpt-artifacts. Run: `npm run test:release-evidence`.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  RELEASE_EVIDENCE_TOKEN_SCOPE,
  clearReleaseEvidenceCache,
  evidenceFromManifest,
  fetchReleaseEvidence,
  getReleaseEvidence,
  manifestShaFromCommitMessage,
  newestReleaseFiles,
  releaseVersionEntries,
} from '@/services/github/fetchReleaseEvidence';
import { attachLaneSmoke, clearLaneSmokeCache, runIdFromLogUrl, smokeFromJobs } from '@/services/github/fetchLaneSmoke';
import {
  releaseEvidenceDescription,
  releaseEvidenceText,
  releaseReadinessDescription,
  releaseReadinessText,
} from '@/utils/releaseEvidenceText';
import {
  JIRA_LANE_STATUS,
  attachTeamLaneCounts,
  clearJiraLaneCountsCache,
  getJiraLaneCounts,
  jiraLaneJql,
} from '@/services/jira/fetchJiraLaneCounts';
import { countIssues } from '@/services/api/jiraService';
import { toPublicDeployRow } from '@/utils/publicDeployStatus';
import type { GitHubDeployWorkflowStatus } from '@/types/github/GitHubDeployStatus';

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
    assert.deepEqual(evidenceFromManifest(m, SHA), { artifactShaShort: '4729871', state: 'deployed', runningSha: SHA });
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
        stg: { artifactShaShort: '4729871', state: 'deployed', runningSha: SHA },
        prod: { artifactShaShort: 'ad75c7f', state: 'deployed', runningSha: OTHER },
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
      runningSha: OTHER,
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
    assert.deepEqual(evidence['cpt-internal-tools']?.stg, { artifactShaShort: '4729871', state: 'deployed', runningSha: SHA });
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

describe('ATLAS version (NOVA-6801 AC4)', () => {
  beforeEach(() => {
    routes = new Map();
    calls = [];
    stubFetch();
    clearReleaseEvidenceCache();
  });

  function releases(files: Array<[string, unknown]>): void {
    routes.set('/repos/CPT-Group/cpt-artifacts/contents/manifests/atlas-releases', {
      status: 200,
      body: [{ name: 'v1.0.57.finalize-ready' }, ...files.map(([name]) => ({ name }))],
    });
    for (const [name, body] of files) {
      routes.set(`/repos/CPT-Group/cpt-artifacts/contents/manifests/atlas-releases/${name}`, { status: 200, body });
    }
  }

  it('orders release files by version, not by name, and drops other entries', () => {
    const listing = ['v1.0.9.json', 'v1.0.58.json', 'v1.0.10.json', 'v1.0.58.finalize-ready', 'README.md', 'v2.0.0.json'].map(
      (name) => ({ name })
    );
    assert.deepEqual(newestReleaseFiles(listing, 3), ['v2.0.0.json', 'v1.0.58.json', 'v1.0.10.json']);
    assert.deepEqual(newestReleaseFiles(null), []);
  });

  it('reads component:sha -> version, refusing a short SHA or a bad version', () => {
    assert.deepEqual(releaseVersionEntries({ atlas_version: '1.0.58', components: { ui: { git_sha: SHA.toUpperCase() } } }), [
      [`ui:${SHA}`, '1.0.58'],
    ]);
    assert.deepEqual(releaseVersionEntries({ atlas_version: '1.0.58', components: { ui: { git_sha: '4729871' } } }), []);
    assert.deepEqual(releaseVersionEntries({ atlas_version: 'next', components: { ui: { git_sha: SHA } } }), []);
    assert.deepEqual(releaseVersionEntries(null), []);
  });

  it('a lane running a released artifact shows that release; a lane running another artifact shows none', async () => {
    commits('ui', 'prd', `ui(prd): publish manifest for cpt-internal-tools-${SHA}`);
    manifest('ui', 'prd', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: { promotedByWorkflow: 'Deploy Version' } });
    commits('ui', 'stg', `ui(stg): publish manifest for cpt-internal-tools-${OTHER}`);
    manifest('ui', 'stg', 'cpt-internal-tools', OTHER, { git_sha: OTHER, metadata: { promotedByWorkflow: 'Deploy Version' } });
    releases([
      ['v1.0.58.json', { atlas_version: '1.0.58', components: { ui: { git_sha: SHA }, azf: { git_sha: OTHER } } }],
      ['v1.0.57.json', { atlas_version: '1.0.57', components: { ui: { git_sha: SHA } } }],
    ]);
    const evidence = await fetchReleaseEvidence('token', ['cpt-internal-tools']);
    assert.equal(evidence['cpt-internal-tools']?.prod?.atlasVersion, '1.0.58', 'the newest release naming it wins');
    assert.equal(evidence['cpt-internal-tools']?.stg?.atlasVersion, undefined, 'azf at OTHER is not ui at OTHER');
  });

  it('a build-only lane takes the version of the artifact it runs, never of the one only built', async () => {
    commits('ui', 'tst', `ui(tst): publish manifest for cpt-internal-tools-${SHA}`, `ui(tst): publish manifest for cpt-internal-tools-${OTHER}`);
    manifest('ui', 'tst', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: {} });
    manifest('ui', 'tst', 'cpt-internal-tools', OTHER, { git_sha: OTHER, metadata: { promotedByWorkflow: 'Deploy Version' } });
    releases([
      ['v1.0.59.json', { atlas_version: '1.0.59', components: { ui: { git_sha: SHA } } }],
      ['v1.0.58.json', { atlas_version: '1.0.58', components: { ui: { git_sha: OTHER } } }],
    ]);
    const evidence = await fetchReleaseEvidence('token', ['cpt-internal-tools']);
    assert.equal(evidence['cpt-internal-tools']?.tst?.atlasVersion, '1.0.58');
  });

  it('an unreadable release list leaves the version out and keeps the evidence', async () => {
    commits('ui', 'prd', `ui(prd): publish manifest for cpt-internal-tools-${SHA}`);
    manifest('ui', 'prd', 'cpt-internal-tools', SHA, { git_sha: SHA, metadata: { promotedByWorkflow: 'Deploy Version' } });
    const evidence = await fetchReleaseEvidence('token', ['cpt-internal-tools']);
    assert.deepEqual(evidence['cpt-internal-tools']?.prod, { artifactShaShort: '4729871', state: 'deployed', runningSha: SHA });
  });
});

describe('lane smoke (NOVA-6801 AC4)', () => {
  const RUN = 51205764124;
  beforeEach(() => {
    routes = new Map();
    calls = [];
    stubFetch();
    clearLaneSmokeCache();
  });

  function deployment(repo: string, env: string, sha: string, id: number, logUrl: string): void {
    routes.set(`/repos/CPT-Group/${repo}/deployments?sha=${sha}&environment=${env}&per_page=1`, { status: 200, body: [{ id }] });
    routes.set(`/repos/CPT-Group/${repo}/deployments/${id}/statuses?per_page=10`, {
      status: 200,
      body: [{ state: 'success', log_url: logUrl }],
    });
  }

  function jobs(repo: string, runId: number, list: unknown[], runStatus: string = 'completed'): void {
    routes.set(`/repos/CPT-Group/${repo}/actions/runs/${runId}`, { status: 200, body: { id: runId, status: runStatus } });
    routes.set(`/repos/CPT-Group/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`, { status: 200, body: { jobs: list } });
  }

  const ok = (name: string): unknown => ({ name, status: 'completed', conclusion: 'success' });

  it('smokeFromJobs: passed, failed, running and none', () => {
    const resolve = ok('API HTTP Smoke (stg) / Resolve Environment');
    assert.equal(smokeFromJobs([resolve, ok('API HTTP Smoke (stg) / API smoke (stg)'), ok('Deploy (stg)')]), 'passed');
    assert.equal(
      smokeFromJobs([resolve, { name: 'Post-Deploy Health Check (stg) / health-check', status: 'completed', conclusion: 'failure' }]),
      'failed'
    );
    assert.equal(smokeFromJobs([resolve, { name: 'API HTTP Smoke (stg) / API smoke (stg)', status: 'in_progress', conclusion: '' }]), 'running');
    assert.equal(smokeFromJobs([resolve, { name: 'API HTTP Smoke (stg) / API smoke (stg)', status: 'completed', conclusion: 'skipped' }]), 'none');
    assert.equal(smokeFromJobs([ok('Verify migration state (stg)'), ok('Deploy (stg)')]), 'none', 'EF has no smoke job');
    assert.equal(smokeFromJobs(undefined), 'none');
  });

  it('runIdFromLogUrl accepts only a run of the same repo', () => {
    const url = `https://github.com/CPT-Group/cpt-internal-tools/actions/runs/${RUN}`;
    assert.equal(runIdFromLogUrl(url, 'cpt-internal-tools'), RUN);
    assert.equal(runIdFromLogUrl(`${url}/job/1`, 'cpt-internal-tools'), RUN);
    assert.equal(runIdFromLogUrl(url, 'cpt-azure-functions-api'), null);
    assert.equal(runIdFromLogUrl(`https://github.com/CPT-Group/cpt-internal-tools-x/actions/runs/${RUN}`, 'cpt-internal-tools'), null);
    assert.equal(runIdFromLogUrl(null, 'cpt-internal-tools'), null);
  });

  it('finds the run from the Deployment at the RUNNING artifact (prod -> prd), and never from a built-only one', async () => {
    deployment('cpt-internal-tools', 'prd', SHA, 7, `https://github.com/CPT-Group/cpt-internal-tools/actions/runs/${RUN}`);
    jobs('cpt-internal-tools', RUN, [ok('API HTTP Smoke (prd) / API smoke (prd)')]);
    const evidence = {
      'cpt-internal-tools': {
        prod: { artifactShaShort: '4729871', state: 'deployed' as const, runningSha: SHA },
        tst: { artifactShaShort: 'ad75c7f', state: 'built' as const },
      },
    };
    const out = await attachLaneSmoke('token', evidence, 0);
    assert.equal(out['cpt-internal-tools']?.prod?.smoke, 'passed');
    assert.equal(out['cpt-internal-tools']?.tst?.smoke, undefined, 'no running artifact: nothing looked up');
    assert.ok(!('smoke' in evidence['cpt-internal-tools'].prod), 'input not modified');
    assert.ok(!calls.some((url) => url.includes(OTHER)));
  });

  it('a completed run\'s result is kept; a running one is read again after the recheck interval', async () => {
    deployment('cpt-internal-tools', 'stg', SHA, 8, `https://github.com/CPT-Group/cpt-internal-tools/actions/runs/${RUN}`);
    jobs('cpt-internal-tools', RUN, [{ name: 'API HTTP Smoke (stg) / API smoke (stg)', status: 'in_progress', conclusion: null }], 'in_progress');
    const evidence = { 'cpt-internal-tools': { stg: { artifactShaShort: '4729871', state: 'deployed' as const, runningSha: SHA } } };
    assert.equal((await attachLaneSmoke('token', evidence, 0))['cpt-internal-tools']?.stg?.smoke, 'running');
    jobs('cpt-internal-tools', RUN, [ok('API HTTP Smoke (stg) / API smoke (stg)')]);
    calls = [];
    assert.equal((await attachLaneSmoke('token', evidence, 60_000))['cpt-internal-tools']?.stg?.smoke, 'running', 'within recheck');
    assert.equal(calls.length, 0);
    assert.equal((await attachLaneSmoke('token', evidence, 3 * 60_000))['cpt-internal-tools']?.stg?.smoke, 'passed');
    calls = [];
    assert.equal((await attachLaneSmoke('token', evidence, 4 * 60_000))['cpt-internal-tools']?.stg?.smoke, 'passed');
    assert.equal(calls.length, 0, 'within the Deployment recheck, a completed run is not read again');
    assert.equal((await attachLaneSmoke('token', evidence, 60 * 60_000))['cpt-internal-tools']?.stg?.smoke, 'passed');
    assert.ok(!calls.some((url) => url.includes('/actions/')), 'the same run is never read again once completed');
  });

  it('an in-progress run is not final even when every job that exists has passed ([K2] L2)', async () => {
    deployment('cpt-internal-tools', 'stg', SHA, 8, `https://github.com/CPT-Group/cpt-internal-tools/actions/runs/${RUN}`);
    // The reusable smoke workflow's jobs do not exist yet; only its setup job has run.
    jobs('cpt-internal-tools', RUN, [ok('API HTTP Smoke (stg) / Resolve Environment'), ok('Deploy (stg)')], 'in_progress');
    const evidence = { 'cpt-internal-tools': { stg: { artifactShaShort: '4729871', state: 'deployed' as const, runningSha: SHA } } };
    assert.equal((await attachLaneSmoke('token', evidence, 0))['cpt-internal-tools']?.stg?.smoke, 'running');
    jobs('cpt-internal-tools', RUN, [
      ok('API HTTP Smoke (stg) / Resolve Environment'),
      { name: 'API HTTP Smoke (stg) / API smoke (stg)', status: 'completed', conclusion: 'failure' },
    ]);
    assert.equal((await attachLaneSmoke('token', evidence, 3 * 60_000))['cpt-internal-tools']?.stg?.smoke, 'failed');
    assert.equal(smokeFromJobs([ok('Deploy (stg)')], false), 'running');
    assert.equal(smokeFromJobs([{ name: 'API HTTP Smoke (stg) / API smoke (stg)', status: 'completed', conclusion: 'failure' }], false), 'failed');
  });

  it('a lane that moves to a new artifact shows that artifact\'s smoke at once ([K2] L3)', async () => {
    const OTHER_RUN = RUN + 1;
    deployment('cpt-internal-tools', 'stg', SHA, 8, `https://github.com/CPT-Group/cpt-internal-tools/actions/runs/${RUN}`);
    jobs('cpt-internal-tools', RUN, [ok('API HTTP Smoke (stg) / API smoke (stg)')]);
    deployment('cpt-internal-tools', 'stg', OTHER, 9, `https://github.com/CPT-Group/cpt-internal-tools/actions/runs/${OTHER_RUN}`);
    jobs('cpt-internal-tools', OTHER_RUN, [{ name: 'API HTTP Smoke (stg) / API smoke (stg)', status: 'completed', conclusion: 'failure' }]);
    const at = (sha: string) => ({ 'cpt-internal-tools': { stg: { artifactShaShort: sha.slice(0, 7), state: 'deployed' as const, runningSha: sha } } });
    assert.equal((await attachLaneSmoke('token', at(SHA), 0))['cpt-internal-tools']?.stg?.smoke, 'passed');
    assert.equal((await attachLaneSmoke('token', at(OTHER), 10_000))['cpt-internal-tools']?.stg?.smoke, 'failed');
  });

  it('a re-deploy of the same artifact is seen once the Deployment is looked up again ([K2] L1)', async () => {
    const REDEPLOY_RUN = RUN + 2;
    deployment('cpt-internal-tools', 'stg', SHA, 8, `https://github.com/CPT-Group/cpt-internal-tools/actions/runs/${RUN}`);
    jobs('cpt-internal-tools', RUN, [ok('API HTTP Smoke (stg) / API smoke (stg)')]);
    const evidence = { 'cpt-internal-tools': { stg: { artifactShaShort: '4729871', state: 'deployed' as const, runningSha: SHA } } };
    assert.equal((await attachLaneSmoke('token', evidence, 0))['cpt-internal-tools']?.stg?.smoke, 'passed');
    deployment('cpt-internal-tools', 'stg', SHA, 10, `https://github.com/CPT-Group/cpt-internal-tools/actions/runs/${REDEPLOY_RUN}`);
    jobs('cpt-internal-tools', REDEPLOY_RUN, [{ name: 'API HTTP Smoke (stg) / API smoke (stg)', status: 'completed', conclusion: 'failure' }]);
    assert.equal((await attachLaneSmoke('token', evidence, 6 * 60_000))['cpt-internal-tools']?.stg?.smoke, 'failed');
  });

  it('a missing Deployment, a status with no run link, or a 403 leaves smoke out', async () => {
    const evidence = { 'cpt-internal-tools': { stg: { artifactShaShort: '4729871', state: 'deployed' as const, runningSha: SHA } } };
    assert.equal((await attachLaneSmoke('token', evidence, 0))['cpt-internal-tools']?.stg?.smoke, undefined);
    clearLaneSmokeCache();
    deployment('cpt-internal-tools', 'stg', SHA, 9, 'not a url');
    assert.equal((await attachLaneSmoke('token', evidence, 0))['cpt-internal-tools']?.stg?.smoke, undefined);
    clearLaneSmokeCache();
    deployment('cpt-internal-tools', 'stg', SHA, 9, `https://github.com/CPT-Group/cpt-internal-tools/actions/runs/${RUN}`);
    routes.set(`/repos/CPT-Group/cpt-internal-tools/actions/runs/${RUN}`, { status: 200, body: { status: 'completed' } });
    routes.set(`/repos/CPT-Group/cpt-internal-tools/actions/runs/${RUN}/jobs?filter=latest&per_page=100`, { status: 403, body: {} });
    assert.equal((await attachLaneSmoke('token', evidence, 0))['cpt-internal-tools']?.stg?.smoke, undefined);
  });

  it('a lane with no Deployment yet is looked up again after 2 min, not on every refresh ([K] LOW)', async () => {
    const evidence = { 'cpt-internal-tools': { stg: { artifactShaShort: '4729871', state: 'deployed' as const, runningSha: SHA } } };
    assert.equal((await attachLaneSmoke('token', evidence, 0))['cpt-internal-tools']?.stg?.smoke, undefined);
    assert.ok(calls.length > 0);
    calls = [];
    assert.equal((await attachLaneSmoke('token', evidence, 60_000))['cpt-internal-tools']?.stg?.smoke, undefined);
    assert.equal(calls.length, 0, 'within 2 min the missing Deployment is not looked up again');
    deployment('cpt-internal-tools', 'stg', SHA, 9, `https://github.com/CPT-Group/cpt-internal-tools/actions/runs/${RUN}`);
    jobs('cpt-internal-tools', RUN, [ok('API HTTP Smoke (stg) / API smoke (stg)')]);
    assert.equal((await attachLaneSmoke('token', evidence, 3 * 60_000))['cpt-internal-tools']?.stg?.smoke, 'passed');
  });
});

describe('lane chip text (NOVA-6801 AC4)', () => {
  it('names the artifact, then the version and the smoke when known', () => {
    assert.equal(releaseEvidenceText({ artifactShaShort: '4729871', state: 'deployed' }), '4729871');
    assert.equal(
      releaseEvidenceText({ artifactShaShort: '4729871', state: 'deployed', atlasVersion: '1.0.58', smoke: 'passed' }),
      '4729871 · v1.0.58 · smoke ✓'
    );
    assert.equal(
      releaseEvidenceText({ artifactShaShort: '4729871', state: 'built', deployedShaShort: 'ad75c7f', smoke: 'failed' }),
      'ad75c7f deployed · 4729871 built · smoke ✗'
    );
    assert.equal(releaseEvidenceText({ artifactShaShort: '4729871', state: 'deployed', smoke: 'none' }), '4729871');
  });

  it('describes both halves of a built lane in words ([K2] LOW 3)', () => {
    const text = releaseEvidenceDescription({ artifactShaShort: '4729871', state: 'built', deployedShaShort: 'ad75c7f', smoke: 'running' });
    assert.match(text, /4729871 is built/);
    assert.match(text, /runs ad75c7f/);
    assert.match(text, /still running/);
  });
});

describe('public feed', () => {
  it('sends release evidence without the full artifact SHA', () => {
    const row = {
      repo: 'cpt-internal-tools',
      releaseEvidence: { stg: { artifactShaShort: '4729871', state: 'deployed', runningSha: SHA, atlasVersion: '1.0.58', smoke: 'passed' } },
    } as unknown as GitHubDeployWorkflowStatus;
    const out = toPublicDeployRow(row);
    assert.deepEqual(out.releaseEvidence, { stg: { artifactShaShort: '4729871', state: 'deployed', atlasVersion: '1.0.58', smoke: 'passed' } });
    assert.ok(!JSON.stringify(out).includes(SHA));
  });
});

describe('declared flags (NOVA-6801 AC4 field 8)', () => {
  beforeEach(() => {
    routes = new Map();
    calls = [];
    stubFetch();
    clearReleaseEvidenceCache();
  });

  it('counts declared_flag_keys on a deployed record only', () => {
    const keys = ['a', 'b', 'c'];
    assert.equal(
      evidenceFromManifest({ git_sha: SHA, declared_flag_keys: keys, metadata: { promotedByWorkflow: 'Deploy Version' } }, SHA)
        ?.declaredFlagCount,
      3
    );
    assert.equal(evidenceFromManifest({ git_sha: SHA, declared_flag_keys: keys, metadata: {} }, SHA)?.declaredFlagCount, undefined);
    assert.equal(
      evidenceFromManifest({ git_sha: SHA, declared_flag_keys: 'a,b', metadata: { promotedByWorkflow: 'Deploy Version' } }, SHA)
        ?.declaredFlagCount,
      undefined
    );
  });

  it('a build-only lane shows the count of the artifact it runs', async () => {
    commits('ui', 'tst', `ui(tst): publish manifest for cpt-internal-tools-${SHA}`, `ui(tst): publish manifest for cpt-internal-tools-${OTHER}`);
    manifest('ui', 'tst', 'cpt-internal-tools', SHA, { git_sha: SHA, declared_flag_keys: ['a', 'b', 'c', 'd'], metadata: {} });
    manifest('ui', 'tst', 'cpt-internal-tools', OTHER, {
      git_sha: OTHER,
      declared_flag_keys: ['a', 'b'],
      metadata: { promotedByWorkflow: 'Deploy Version' },
    });
    const evidence = await fetchReleaseEvidence('token', ['cpt-internal-tools']);
    assert.equal(evidence['cpt-internal-tools']?.tst?.declaredFlagCount, 2);
  });
});

describe('team-wide Jira lane counts (NOVA-6801 AC4 field 9)', () => {
  beforeEach(() => clearJiraLaneCountsCache());

  it('pins the JIRA LANES statuses and their JQL', () => {
    assert.deepEqual(JIRA_LANE_STATUS, { tst: 'Dev Review', stg: 'QA', prod: 'UAT' });
    assert.equal(jiraLaneJql('QA'), 'project = NOVA AND status = "QA"');
  });

  it('reads each lane once per 5 min, keeps a failed lane for at most 30 min', async () => {
    const asked: string[] = [];
    let fail = false;
    const counter = async (jql: string): Promise<number> => {
      asked.push(jql);
      if (fail && jql.includes('"QA"')) throw new Error('jira down');
      return jql.includes('Dev Review') ? 2 : jql.includes('"QA"') ? 21 : 55;
    };
    assert.deepEqual(await getJiraLaneCounts(counter, 0), {
      tst: { status: 'Dev Review', count: 2 },
      stg: { status: 'QA', count: 21 },
      prod: { status: 'UAT', count: 55 },
    });
    assert.equal(asked.length, 3);
    await getJiraLaneCounts(counter, 60_000);
    assert.equal(asked.length, 3, 'within 5 min nothing is read again');
    fail = true;
    assert.equal((await getJiraLaneCounts(counter, 6 * 60_000)).stg?.count, 21, 'a failed read keeps the last good count');
    const late = await getJiraLaneCounts(counter, 31 * 60_000);
    assert.equal(late.stg, undefined, 'older than 30 min: no count');
    assert.equal(late.tst?.count, 2);
  });

  it('a counter that always fails leaves every lane out', async () => {
    assert.deepEqual(await getJiraLaneCounts(async () => Promise.reject(new Error('no creds')), 0), {});
  });

  it('attaches the count to every repo\'s lane without modifying the input', () => {
    const evidence = {
      'cpt-internal-tools': { stg: { artifactShaShort: '4729871', state: 'deployed' as const } },
      'cpt-azure-functions-api': { stg: { artifactShaShort: 'ad75c7f', state: 'deployed' as const } },
    };
    const out = attachTeamLaneCounts(evidence, { stg: { status: 'QA', count: 21 } });
    assert.deepEqual(out['cpt-internal-tools']?.stg?.teamLane, { status: 'QA', count: 21 });
    assert.deepEqual(out['cpt-azure-functions-api']?.stg?.teamLane, { status: 'QA', count: 21 });
    assert.ok(!('teamLane' in evidence['cpt-internal-tools'].stg));
  });
});

describe('second lane chip (NOVA-6801 AC4 fields 8 and 9)', () => {
  it('a zero count is shown, not hidden ([K] C8)', () => {
    assert.equal(
      evidenceFromManifest({ git_sha: SHA, declared_flag_keys: [], metadata: { promotedByWorkflow: 'Deploy Version' } }, SHA)
        ?.declaredFlagCount,
      0
    );
    const zero = { artifactShaShort: '4729871', state: 'deployed' as const, declaredFlagCount: 0, teamLane: { status: 'QA', count: 0 } };
    assert.equal(releaseReadinessText(zero), '0 flags declared in build · 0 in QA team-wide');
    assert.match(releaseReadinessDescription(zero) ?? '', /declares 0 feature flags/);
  });

  it('labels the flag count as declared and the Jira count as team-wide', () => {
    const e = { artifactShaShort: '4729871', state: 'deployed' as const, declaredFlagCount: 64, teamLane: { status: 'QA', count: 21 } };
    assert.equal(releaseReadinessText(e), '64 flags declared in build · 21 in QA team-wide');
    const words = releaseReadinessDescription(e) ?? '';
    assert.match(words, /declared in build, not a count of flags enabled/);
    assert.match(words, /team-wide, 21 NOVA tickets are in QA/);
    assert.equal(releaseReadinessText({ artifactShaShort: 'ad75c7f', state: 'deployed', teamLane: { status: 'UAT', count: 0 } }), '0 in UAT team-wide');
    assert.equal(releaseReadinessText({ artifactShaShort: 'ad75c7f', state: 'deployed' }), null);
    assert.equal(releaseReadinessDescription({ artifactShaShort: 'ad75c7f', state: 'deployed' }), null);
  });

  it('the public feed keeps both fields', () => {
    const row = {
      repo: 'cpt-internal-tools',
      releaseEvidence: {
        prod: { artifactShaShort: '4729871', state: 'deployed', runningSha: SHA, declaredFlagCount: 64, teamLane: { status: 'UAT', count: 55 } },
      },
    } as unknown as GitHubDeployWorkflowStatus;
    assert.deepEqual(toPublicDeployRow(row).releaseEvidence?.prod, {
      artifactShaShort: '4729871',
      state: 'deployed',
      declaredFlagCount: 64,
      teamLane: { status: 'UAT', count: 55 },
    });
  });
});

describe('countIssues ([K] C7)', () => {
  const saved = { ...process.env };
  let bodies: unknown[];
  let seen: Array<{ url: string; body: string }>;
  beforeEach(() => {
    process.env.JIRA_BASE_URL = 'https://jira.test';
    process.env.JIRA_SERVICE_EMAIL = 'svc@example.test';
    process.env.JIRA_SERVICE_TOKEN = 'test-token';
    seen = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url).host !== 'jira.test') throw new Error(`Unexpected network call in test: ${url}`);
      seen.push({ url, body: String(init?.body ?? '') });
      return new Response(JSON.stringify(bodies.shift()), { status: 200 });
    }) as typeof fetch;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it('posts the JQL to approximate-count and returns the count', async () => {
    bodies = [{ count: 21 }, { count: 0 }];
    assert.equal(await countIssues('project = NOVA AND status = "QA"'), 21);
    assert.equal(seen[0]?.url, 'https://jira.test/rest/api/3/search/approximate-count');
    assert.deepEqual(JSON.parse(seen[0]?.body ?? '{}'), { jql: 'project = NOVA AND status = "QA"' });
    assert.equal(await countIssues('x'), 0, 'zero is a count');
  });

  it('refuses a missing, non-integer, negative or non-number count', async () => {
    bodies = [{}, { count: 1.5 }, { count: -1 }, { count: '3' }, null];
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(countIssues('x'), /no count/);
    }
  });
});
