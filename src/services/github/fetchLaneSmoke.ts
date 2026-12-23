/**
 * NOVA-6801 AC4: the smoke result for the artifact each deploy lane runs.
 *
 * The run is found from the artifact, never from a run's head SHA (a Deploy Version dispatch carries the `development`
 * tip): the GitHub Deployment recorded at the artifact SHA for that environment (record-deployment, NOVA-6176) carries
 * the Deploy Version run as its status `log_url`, and that run's smoke and health-check jobs give the result.
 *
 * A finished result never changes, so it is kept per artifact; only a running or unreadable one is read again. Any read
 * failure leaves the smoke out. Nothing here can fail the board.
 */
import type { LaneSmokeResult } from '@/types/github/GitHubDeployStatus';
import type { DeployLaneKey } from '@/utils/githubDeployEnvironment';
import { MANIFEST_DIR_BY_LANE, type ReleaseEvidenceByRepo } from '@/services/github/fetchReleaseEvidence';

const OWNER = 'CPT-Group';

/** The jobs that test a deployed environment: `API HTTP Smoke (stg) / ...`, `Post-Deploy Health Check (stg) / ...`. */
const SMOKE_JOB = /\b(smoke|health check)\b/i;

/** Conclusions that mean the check did not pass. */
const NOT_PASSED = new Set(['failure', 'timed_out', 'cancelled', 'startup_failure', 'action_required']);

/** A running or unreadable result is read again after this long; a finished one is kept. */
const SMOKE_RECHECK_MS = 2 * 60_000;

/** The result from a run's jobs. Decided by `status` first: an unfinished job's `conclusion` is null or empty. */
export function smokeFromJobs(jobs: unknown): LaneSmokeResult {
  if (!Array.isArray(jobs)) return 'none';
  const checks = jobs.filter(
    (job): job is { name: string; status?: unknown; conclusion?: unknown } =>
      !!job && typeof job === 'object' && typeof (job as { name?: unknown }).name === 'string' && SMOKE_JOB.test((job as { name: string }).name)
  );
  if (checks.length === 0) return 'none';
  if (checks.some((job) => job.status !== 'completed')) return 'running';
  if (checks.some((job) => typeof job.conclusion === 'string' && NOT_PASSED.has(job.conclusion))) return 'failed';
  // Every check must have run and passed. A skipped check (e.g. the health check after a failed deploy step) is not a
  // pass, even when its setup job ("Resolve Environment") succeeded.
  return checks.every((job) => job.conclusion === 'success') ? 'passed' : 'none';
}

/** The Actions run id in a Deployment status `log_url`, only for a run of this repo. */
export function runIdFromLogUrl(logUrl: unknown, repo: string): number | null {
  if (typeof logUrl !== 'string') return null;
  const escaped = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = logUrl.match(new RegExp(`^https://github\\.com/${OWNER}/${escaped}/actions/runs/(\\d+)(?:[/?#]|$)`));
  return match ? Number(match[1]) : null;
}

function headers(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'cpt-tv',
  };
}

async function readJson(token: string, url: string): Promise<unknown> {
  const res = await fetch(url, { headers: headers(token), cache: 'no-store' });
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  return res.json();
}

/** Deployment at the artifact SHA -> its run -> the run's smoke jobs. Null when any link is missing or unreadable. */
export async function fetchLaneSmoke(token: string, repo: string, envDir: string, sha: string): Promise<LaneSmokeResult | null> {
  const api = `https://api.github.com/repos/${OWNER}/${repo}`;
  const deployments = await readJson(
    token,
    `${api}/deployments?sha=${encodeURIComponent(sha)}&environment=${encodeURIComponent(envDir)}&per_page=1`
  );
  const deploymentId = Array.isArray(deployments) ? (deployments[0] as { id?: unknown } | undefined)?.id : undefined;
  if (typeof deploymentId !== 'number') return null;

  const statuses = await readJson(token, `${api}/deployments/${deploymentId}/statuses?per_page=10`);
  if (!Array.isArray(statuses)) return null;
  const status = statuses.find((s) => (s as { state?: unknown })?.state !== 'inactive') as { log_url?: unknown } | undefined;
  const runId = runIdFromLogUrl(status?.log_url, repo);
  if (runId === null) return null;

  const jobs = await readJson(token, `${api}/actions/runs/${runId}/jobs?filter=latest&per_page=100`);
  return smokeFromJobs((jobs as { jobs?: unknown } | null)?.jobs);
}

let cache = new Map<string, { result: LaneSmokeResult | null; readAtMs: number }>();

/** Test hook. */
export function clearLaneSmokeCache(): void {
  cache = new Map();
}

/**
 * The evidence with each lane's smoke added. The input is not modified. Only lanes that name the artifact the
 * environment runs are looked up; the cache keeps only the current lanes, so it never grows.
 */
export async function attachLaneSmoke(
  token: string,
  evidence: ReleaseEvidenceByRepo,
  nowMs: number = Date.now()
): Promise<ReleaseEvidenceByRepo> {
  const next = new Map<string, { result: LaneSmokeResult | null; readAtMs: number }>();
  const out: ReleaseEvidenceByRepo = {};
  const jobs: Array<Promise<void>> = [];
  for (const [repo, lanes] of Object.entries(evidence)) {
    out[repo] = { ...lanes };
    for (const [lane, laneEvidence] of Object.entries(lanes) as Array<[DeployLaneKey, NonNullable<(typeof lanes)[DeployLaneKey]>]>) {
      const envDir = MANIFEST_DIR_BY_LANE[lane];
      const sha = laneEvidence?.runningSha;
      if (!envDir || !sha) continue;
      const key = `${repo}|${lane}|${sha}`;
      const kept = cache.get(key);
      const settled = kept && kept.result !== null && kept.result !== 'running';
      const fresh = kept && nowMs - kept.readAtMs <= SMOKE_RECHECK_MS;
      const apply = (entry: { result: LaneSmokeResult | null; readAtMs: number }): void => {
        next.set(key, entry);
        if (entry.result) (out[repo] as Record<string, unknown>)[lane] = { ...laneEvidence, smoke: entry.result };
      };
      if (kept && (settled || fresh)) {
        apply(kept);
        continue;
      }
      jobs.push(
        fetchLaneSmoke(token, repo, envDir, sha)
          .catch(() => null)
          .then((result) => apply({ result, readAtMs: nowMs }))
      );
    }
  }
  await Promise.all(jobs);
  cache = next;
  return out;
}
