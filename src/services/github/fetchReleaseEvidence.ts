/**
 * NOVA-6801 AC4: release evidence for the deploy lane card, read from the cpt-artifacts manifests.
 *
 * The manifest is the canonical record of what an environment runs (cpt-standards deploy-and-release-flow.md,
 * "Which source answers what is deployed in env X"). A Deploy Version run's head SHA is the `development` tip at
 * dispatch time, not the artifact, so nothing here reads a run.
 *
 * Failure never reaches the board: any error leaves the evidence out, and the last good read is kept.
 */
import type { GitHubAppTokenScope } from '@/lib/githubAppAuth';
import type { LaneReleaseEvidence } from '@/types/github/GitHubDeployStatus';
import type { DeployLaneKey } from '@/utils/githubDeployEnvironment';

const ARTIFACTS_OWNER = 'CPT-Group';
const ARTIFACTS_REPO = 'cpt-artifacts';

/** Its own token: contents read on cpt-artifacts only, so the deploy-status token keeps its narrow scope. */
export const RELEASE_EVIDENCE_TOKEN_SCOPE: GitHubAppTokenScope = {
  repositories: [ARTIFACTS_REPO],
  permissions: { contents: 'read', metadata: 'read' },
};

/** Monitored repo -> manifest component directory. P2P and the NuGet libraries publish no cpt-artifacts manifest. */
export const MANIFEST_COMPONENT_BY_REPO: Readonly<Record<string, string>> = {
  'cpt-internal-tools': 'ui',
  'cpt-azure-functions-api': 'azf',
  'cpt-ef-postgres-migrations': 'ef',
};

/** Lanes that have manifests (dev deploys by Dev Fast Deploy and writes none), and their directory names. */
export const MANIFEST_DIR_BY_LANE: Readonly<Partial<Record<DeployLaneKey, string>>> = {
  tst: 'tst',
  stg: 'stg',
  prod: 'prd',
};

/** Five minutes: manifests change once per deploy, and 9 lanes x 2 reads must stay well inside the hourly budget. */
const RELEASE_EVIDENCE_TTL_MS = 5 * 60_000;

/**
 * A lane's last good evidence is kept through failed reads for at most this long, then dropped. A long read outage would
 * otherwise show an old artifact as deployed after a newer one shipped.
 */
const RELEASE_EVIDENCE_MAX_STALE_MS = 30 * 60_000;

const FULL_SHA = /^[0-9a-f]{40}$/;

/** How many manifest-publish commits to look back through for the newest deployed record. */
const MANIFEST_COMMITS_WINDOW = 10;

export type ReleaseEvidenceByRepo = Record<string, Partial<Record<DeployLaneKey, LaneReleaseEvidence>>>;

/**
 * The artifact SHA a manifest-publish commit names, e.g. `ui(stg): publish manifest for cpt-internal-tools-<sha>`.
 * Only the first line is read, and only a full 40-character SHA for this repo counts: anything else is null.
 */
export function manifestShaFromCommitMessage(message: string | null | undefined, repo: string): string | null {
  const firstLine = (message ?? '').split('\n')[0] ?? '';
  const escaped = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = firstLine.match(new RegExp(`(?:^|\\s)${escaped}-([0-9a-f]{40})(?:\\.json)?\\s*$`));
  return match?.[1] ?? null;
}

/**
 * Evidence from one parsed manifest. Null unless its `git_sha` is the SHA the publish commit named, so a manifest
 * for some other artifact can never be shown against this lane.
 */
export function evidenceFromManifest(manifest: unknown, expectedSha: string): LaneReleaseEvidence | null {
  if (!manifest || typeof manifest !== 'object') return null;
  const record = manifest as {
    git_sha?: unknown;
    metadata?: { promotedByWorkflow?: unknown } | null;
    declared_flag_keys?: unknown;
  };
  const gitSha = typeof record.git_sha === 'string' ? record.git_sha.trim().toLowerCase() : '';
  if (!FULL_SHA.test(gitSha) || gitSha !== expectedSha.toLowerCase()) return null;
  const promotedBy = record.metadata?.promotedByWorkflow;
  // Only metadata.promotedByWorkflow tells a deploy record from a build-only one; promoted_envs and source_workflow
  // read the same on both (deploy-and-release-flow.md, PROOF 2).
  const deployed = typeof promotedBy === 'string' && promotedBy.trim().length > 0;
  if (!deployed) return { artifactShaShort: gitSha.slice(0, 7), state: 'built' };
  // The flag count describes the artifact the environment RUNS, so only a deployed record carries it.
  const flags = record.declared_flag_keys;
  return {
    artifactShaShort: gitSha.slice(0, 7),
    state: 'deployed',
    runningSha: gitSha,
    ...(Array.isArray(flags) ? { declaredFlagCount: flags.length } : {}),
  };
}

/** Where `atlas-release` writes one stack manifest per release, `v<major>.<minor>.<patch>.json`. */
const RELEASES_DIR = 'manifests/atlas-releases';

/** How many of the newest releases to read for the versions the lanes run. */
const RELEASES_WINDOW = 5;

const RELEASE_FILE = /^v(\d+)\.(\d+)\.(\d+)\.json$/;

/** `[major, minor, patch]` of a release manifest's file name, or null for anything else (e.g. `.finalize-ready`). */
export function releaseFileVersion(name: unknown): [number, number, number] | null {
  const match = typeof name === 'string' ? name.match(RELEASE_FILE) : null;
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Newest first: the release file names in a directory listing, highest version first. Other entries are dropped. */
export function newestReleaseFiles(listing: unknown, limit: number = RELEASES_WINDOW): string[] {
  if (!Array.isArray(listing)) return [];
  const files = listing
    .map((entry) => (entry && typeof entry === 'object' ? (entry as { name?: unknown }).name : undefined))
    .map((name) => ({ name, version: releaseFileVersion(name) }))
    .filter((f): f is { name: string; version: [number, number, number] } => f.version !== null);
  files.sort((a, b) => b.version[0] - a.version[0] || b.version[1] - a.version[1] || b.version[2] - a.version[2]);
  return files.slice(0, limit).map((f) => f.name);
}

/**
 * `component:sha -> version` for one release manifest (`{ atlas_version, components: { ui: { git_sha } } }`). Only a
 * full SHA and an `x.y.z` version count; anything malformed adds nothing.
 */
export function releaseVersionEntries(manifest: unknown): Array<[string, string]> {
  if (!manifest || typeof manifest !== 'object') return [];
  const record = manifest as { atlas_version?: unknown; components?: unknown };
  const version = typeof record.atlas_version === 'string' ? record.atlas_version.trim() : '';
  if (!/^\d+\.\d+\.\d+$/.test(version) || !record.components || typeof record.components !== 'object') return [];
  const out: Array<[string, string]> = [];
  for (const [component, value] of Object.entries(record.components as Record<string, unknown>)) {
    const sha = value && typeof value === 'object' ? (value as { git_sha?: unknown }).git_sha : undefined;
    const full = typeof sha === 'string' ? sha.trim().toLowerCase() : '';
    if (FULL_SHA.test(full)) out.push([`${component}:${full}`, version]);
  }
  return out;
}

function headers(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'cpt-tv',
  };
}

async function readManifest(token: string, dir: string, repo: string, sha: string): Promise<LaneReleaseEvidence | null> {
  const fileUrl =
    `https://api.github.com/repos/${ARTIFACTS_OWNER}/${ARTIFACTS_REPO}/contents/` +
    `${dir}/${repo}-${sha}.json`;
  const fileRes = await fetch(fileUrl, {
    headers: { ...headers(token), Accept: 'application/vnd.github.raw+json' },
    cache: 'no-store',
  });
  if (!fileRes.ok) return null;
  return evidenceFromManifest(await fileRes.json(), sha);
}

async function fetchLaneEvidence(
  token: string,
  repo: string,
  component: string,
  envDir: string
): Promise<LaneReleaseEvidence | null> {
  const dir = `manifests/${component}/${envDir}`;
  const commitsUrl =
    `https://api.github.com/repos/${ARTIFACTS_OWNER}/${ARTIFACTS_REPO}/commits` +
    `?path=${encodeURIComponent(dir)}&per_page=${MANIFEST_COMMITS_WINDOW}`;
  const commitsRes = await fetch(commitsUrl, { headers: headers(token), cache: 'no-store' });
  if (!commitsRes.ok) return null;
  const commits = (await commitsRes.json()) as Array<{ commit?: { message?: string } }>;
  if (!Array.isArray(commits)) return null;
  const shas = commits.map((c) => manifestShaFromCommitMessage(c?.commit?.message, repo));
  const newestSha = shas[0];
  if (!newestSha) return null;

  const newest = await readManifest(token, dir, repo, newestSha);
  if (!newest || newest.state === 'deployed') return newest;

  // The newest RECORD is build-only: TST Build Artifact writes it before Deploy Version runs, so the environment is
  // still on the newest DEPLOYED record. Walk back to it so the card does not hide what is running.
  const seen = new Set<string>([newestSha]);
  for (const sha of shas.slice(1)) {
    if (!sha || seen.has(sha)) continue;
    seen.add(sha);
    const older = await readManifest(token, dir, repo, sha);
    if (older?.state === 'deployed') {
      return {
        ...newest,
        deployedShaShort: older.artifactShaShort,
        runningSha: older.runningSha,
        ...(older.declaredFlagCount !== undefined ? { declaredFlagCount: older.declaredFlagCount } : {}),
      };
    }
  }
  return newest;
}

/** Read every lane with a manifest. A lane that cannot be read is left out; it never throws per lane. */
export async function fetchReleaseEvidence(token: string, repos: readonly string[]): Promise<ReleaseEvidenceByRepo> {
  const jobs: Array<Promise<[string, DeployLaneKey, LaneReleaseEvidence | null]>> = [];
  for (const repo of repos) {
    const component = MANIFEST_COMPONENT_BY_REPO[repo];
    if (!component) continue;
    for (const [lane, envDir] of Object.entries(MANIFEST_DIR_BY_LANE) as Array<[DeployLaneKey, string]>) {
      jobs.push(
        fetchLaneEvidence(token, repo, component, envDir)
          .catch(() => null)
          .then((evidence) => [repo, lane, evidence])
      );
    }
  }
  const out: ReleaseEvidenceByRepo = {};
  for (const [repo, lane, evidence] of await Promise.all(jobs)) {
    if (!evidence) continue;
    (out[repo] ??= {})[lane] = evidence;
  }
  if (Object.keys(out).length === 0) return out;

  // The ATLAS version each lane runs. A failed read leaves versions out; it never drops the evidence.
  const versions = await fetchReleaseVersions(token).catch(() => new Map<string, string>());
  for (const [repo, lanes] of Object.entries(out)) {
    const component = MANIFEST_COMPONENT_BY_REPO[repo];
    for (const evidence of Object.values(lanes)) {
      const version = evidence?.runningSha ? versions.get(`${component}:${evidence.runningSha}`) : undefined;
      if (evidence && version) evidence.atlasVersion = version;
    }
  }
  return out;
}

/** `component:sha -> version` from the newest release manifests. The newest release that names an artifact wins. */
async function fetchReleaseVersions(token: string): Promise<Map<string, string>> {
  const listUrl = `https://api.github.com/repos/${ARTIFACTS_OWNER}/${ARTIFACTS_REPO}/contents/${RELEASES_DIR}`;
  const listRes = await fetch(listUrl, { headers: headers(token), cache: 'no-store' });
  if (!listRes.ok) return new Map();
  const versions = new Map<string, string>();
  for (const name of newestReleaseFiles(await listRes.json())) {
    const fileRes = await fetch(`${listUrl}/${name}`, {
      headers: { ...headers(token), Accept: 'application/vnd.github.raw+json' },
      cache: 'no-store',
    });
    if (!fileRes.ok) continue;
    for (const [key, version] of releaseVersionEntries(await fileRes.json())) {
      if (!versions.has(key)) versions.set(key, version);
    }
  }
  return versions;
}

type LaneReadTimes = Record<string, Partial<Record<DeployLaneKey, number>>>;

let cache: { evidence: ReleaseEvidenceByRepo; readAtMs: LaneReadTimes; fetchedAtMs: number } | null = null;

/**
 * Per lane: the fresh read where there is one, otherwise the last good read while it is younger than
 * RELEASE_EVIDENCE_MAX_STALE_MS. Merged per lane, not per repo, so one refused lane never hides a sibling's fresh read.
 */
function mergeWithKept(
  fresh: ReleaseEvidenceByRepo,
  nowMs: number
): { evidence: ReleaseEvidenceByRepo; readAtMs: LaneReadTimes } {
  const evidence: ReleaseEvidenceByRepo = {};
  const readAtMs: LaneReadTimes = {};
  const repos = new Set([...Object.keys(cache?.evidence ?? {}), ...Object.keys(fresh)]);
  for (const repo of repos) {
    const lanes = new Set([
      ...Object.keys(cache?.evidence[repo] ?? {}),
      ...Object.keys(fresh[repo] ?? {}),
    ]) as Set<DeployLaneKey>;
    for (const lane of lanes) {
      const read = fresh[repo]?.[lane];
      const kept = cache?.evidence[repo]?.[lane];
      const keptAt = cache?.readAtMs[repo]?.[lane];
      if (read) {
        (evidence[repo] ??= {})[lane] = read;
        (readAtMs[repo] ??= {})[lane] = nowMs;
      } else if (kept && keptAt !== undefined && nowMs - keptAt <= RELEASE_EVIDENCE_MAX_STALE_MS) {
        (evidence[repo] ??= {})[lane] = kept;
        (readAtMs[repo] ??= {})[lane] = keptAt;
      }
    }
  }
  return { evidence, readAtMs };
}
let inFlight: Promise<ReleaseEvidenceByRepo> | null = null;

/** Test hook. */
export function clearReleaseEvidenceCache(): void {
  cache = null;
  inFlight = null;
}

/**
 * Cached read. `getToken` is only called when the cache is stale. A refused token (the installation cannot see
 * cpt-artifacts) or a lane whose own read fails (403, rate limit, network) keeps that lane's last good evidence for up to
 * RELEASE_EVIDENCE_MAX_STALE_MS, then shows nothing. Manifests are never deleted, so a lane missing from a fresh read is
 * a failed read.
 */
export async function getReleaseEvidence(
  getToken: () => Promise<string>,
  repos: readonly string[],
  nowMs: number = Date.now()
): Promise<ReleaseEvidenceByRepo> {
  if (cache && nowMs - cache.fetchedAtMs <= RELEASE_EVIDENCE_TTL_MS) return cache.evidence;
  if (inFlight) return inFlight;
  inFlight = (async (): Promise<ReleaseEvidenceByRepo> => {
    try {
      const fresh = await fetchReleaseEvidence(await getToken(), repos);
      cache = { ...mergeWithKept(fresh, nowMs), fetchedAtMs: nowMs };
      return cache.evidence;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error('[deploy-status] release evidence unavailable:', detail.slice(0, 200));
      // Keep the last good evidence within the stale limit (or none) and retry only after the TTL, so a refused token
      // is not re-minted on every 20 s board refresh. Never block the board on this.
      cache = { ...mergeWithKept({}, nowMs), fetchedAtMs: nowMs };
      return cache.evidence;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}
