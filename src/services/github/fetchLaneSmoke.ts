/**
 * NOVA-6801 AC4: the smoke result for the artifact each deploy lane runs.
 *
 * The run is found from the artifact, never from a run's head SHA (a Deploy Version dispatch carries the `development`
 * tip): the GitHub Deployment recorded at the artifact SHA for that environment (record-deployment, NOVA-6176) carries
 * the Deploy Version run as its status `log_url`, and that run's smoke and health-check jobs give the result.
 *
 * Two caches, so a re-deploy of the same artifact is seen ([K2] L1): the Deployment lookup for (repo, env, SHA) is read
 * again every few minutes, and the smoke result is kept per Deploy Version RUN. A result is final only once that run
 * has completed ([K2] L2: a reusable workflow's jobs can be created after the Deployment record, so an in-progress run
 * can look passed or empty). Any read failure leaves the smoke out. Nothing here can fail the board.
 */
import type { LaneSmokeResult } from '@/types/github/GitHubDeployStatus';
import type { DeployLaneKey } from '@/utils/githubDeployEnvironment';
import { MANIFEST_DIR_BY_LANE, type ReleaseEvidenceByRepo } from '@/services/github/fetchReleaseEvidence';

const OWNER = 'CPT-Group';

/** The jobs that test a deployed environment: `API HTTP Smoke (stg) / ...`, `Post-Deploy Health Check (stg) / ...`. */
const SMOKE_JOB = /\b(smoke|health check)\b/i;

/** Conclusions that mean the check did not pass. */
const NOT_PASSED = new Set(['failure', 'timed_out', 'cancelled', 'startup_failure', 'action_required']);

/** A running or unreadable result is read again after this long; the result of a completed run is kept. */
const SMOKE_RECHECK_MS = 2 * 60_000;

/** How long the Deployment found for (repo, env, SHA) is trusted before looking again for a newer one (a re-deploy). */
const DEPLOYMENT_RECHECK_MS = 5 * 60_000;
/** A lane with no Deployment record yet is looked up again after this long, not on every 20 s board refresh ([K] LOW). */
const NO_DEPLOYMENT_RECHECK_MS = 2 * 60_000;

/**
 * The result from a run's jobs. Decided by `status` first: an unfinished job's `conclusion` is null or empty. While the
 * run itself is not completed, a pass or an empty set reads `running`: a smoke job may not have been created yet.
 */
export function smokeFromJobs(jobs: unknown, runCompleted: boolean = true): LaneSmokeResult {
  const result = smokeFromJobList(jobs);
  return !runCompleted && (result === 'passed' || result === 'none') ? 'running' : result;
}

function smokeFromJobList(jobs: unknown): LaneSmokeResult {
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

/** The Deploy Version run of the newest Deployment at the artifact SHA. Null when any link is missing. */
export async function fetchDeployRunId(token: string, repo: string, envDir: string, sha: string): Promise<number | null> {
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
  return runIdFromLogUrl(status?.log_url, repo);
}

/** The smoke result of one Deploy Version run, and whether the run has completed (only then is the result final). */
export async function fetchRunSmoke(token: string, repo: string, runId: number): Promise<{ result: LaneSmokeResult; final: boolean }> {
  const api = `https://api.github.com/repos/${OWNER}/${repo}/actions/runs/${runId}`;
  const run = await readJson(token, api);
  const completed = (run as { status?: unknown } | null)?.status === 'completed';
  const jobs = await readJson(token, `${api}/jobs?filter=latest&per_page=100`);
  return { result: smokeFromJobs((jobs as { jobs?: unknown } | null)?.jobs, completed), final: completed };
}

type RunEntry = { runId: number | null; readAtMs: number };
type SmokeEntry = { result: LaneSmokeResult | null; final: boolean; readAtMs: number };

let runCache = new Map<string, RunEntry>();
let smokeCache = new Map<string, SmokeEntry>();

/** Test hook. */
export function clearLaneSmokeCache(): void {
  runCache = new Map();
  smokeCache = new Map();
}

async function laneRunId(token: string, repo: string, envDir: string, sha: string, nowMs: number, next: Map<string, RunEntry>): Promise<number | null> {
  const key = `${repo}|${envDir}|${sha}`;
  const kept = runCache.get(key);
  const entry =
    kept && nowMs - kept.readAtMs <= (kept.runId !== null ? DEPLOYMENT_RECHECK_MS : NO_DEPLOYMENT_RECHECK_MS)
      ? kept
      : {
          runId: await fetchDeployRunId(token, repo, envDir, sha).catch(() => (kept ? kept.runId : null)),
          readAtMs: nowMs,
        };
  next.set(key, entry);
  return entry.runId;
}

async function runSmoke(token: string, repo: string, runId: number, nowMs: number, next: Map<string, SmokeEntry>): Promise<LaneSmokeResult | null> {
  const key = `${repo}|${runId}`;
  const kept = smokeCache.get(key);
  const entry =
    kept && (kept.final || nowMs - kept.readAtMs <= SMOKE_RECHECK_MS)
      ? kept
      : await fetchRunSmoke(token, repo, runId)
          .then((read): SmokeEntry => ({ ...read, readAtMs: nowMs }))
          .catch((): SmokeEntry => ({ result: null, final: false, readAtMs: nowMs }));
  next.set(key, entry);
  return entry.result;
}

/**
 * The evidence with each lane's smoke added. The input is not modified. Only lanes that name the artifact the
 * environment runs are looked up; the caches keep only what the current lanes use, so they never grow.
 */
export async function attachLaneSmoke(
  token: string,
  evidence: ReleaseEvidenceByRepo,
  nowMs: number = Date.now()
): Promise<ReleaseEvidenceByRepo> {
  const nextRuns = new Map<string, RunEntry>();
  const nextSmoke = new Map<string, SmokeEntry>();
  const out: ReleaseEvidenceByRepo = {};
  const jobs: Array<Promise<void>> = [];
  for (const [repo, lanes] of Object.entries(evidence)) {
    out[repo] = { ...lanes };
    for (const [lane, laneEvidence] of Object.entries(lanes) as Array<[DeployLaneKey, NonNullable<(typeof lanes)[DeployLaneKey]>]>) {
      const envDir = MANIFEST_DIR_BY_LANE[lane];
      const sha = laneEvidence?.runningSha;
      if (!envDir || !sha) continue;
      jobs.push(
        (async (): Promise<void> => {
          const runId = await laneRunId(token, repo, envDir, sha, nowMs, nextRuns);
          const result = runId === null ? null : await runSmoke(token, repo, runId, nowMs, nextSmoke);
          if (result) (out[repo] as Record<string, unknown>)[lane] = { ...laneEvidence, smoke: result };
        })()
      );
    }
  }
  await Promise.all(jobs);
  runCache = nextRuns;
  smokeCache = nextSmoke;
  return out;
}
