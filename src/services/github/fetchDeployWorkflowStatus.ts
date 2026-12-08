import {
  GITHUB_DEPLOY_WORKFLOW_MONITORS,
  isPlaceholderDeployMonitor,
  type GitHubDeployLiveWorkflowMonitor,
  type GitHubDeployPlaceholderMonitor,
} from '@/constants/GITHUB_DEPLOY_MONITORS';
import {
  getDedicatedWorkflowIdsForDevTstLane,
  getDeployVersionWorkflowIds,
} from '@/constants/GITHUB_DEPLOY_LANE_WORKFLOWS';
import type {
  ApprovalWaitingSummary,
  GitHubDeployLaneSnapshot,
  GitHubDeployRunSummary,
  GitHubDeployWorkflowStatus,
} from '@/types/github/GitHubDeployStatus';
import {
  getDeployLaneConfig,
  getNaLaneLabel,
  mapEnvironmentToLane,
  normalizeDeployEnvironment,
  parseDeployEnvironmentFromJobName,
  parseDeployEnvironmentFromRunName,
  type DeployEnvironmentKey,
  type DeployLaneKey,
} from '@/utils/githubDeployEnvironment';
import {
  buildDeploymentLaneSnapshot,
  buildRunLaneSnapshot,
  laneStateFromDeploymentState,
  laneStateFromRunStatus,
  pickMeaningfulDeploymentStatus,
} from '@/utils/githubDeployLaneSnapshots';
import {
  isP2pGoServiceRepo,
  resolveP2pRunEnvironment,
  type P2pDeploymentHint,
  type P2pRunEnvironmentInput,
} from '@/utils/p2pDeployEnvironment';

export interface GitHubWorkflowRunApi {
  actor?: {
    login?: string | null;
  } | null;
  id: number;
  run_number: number;
  name: string | null;
  status: string;
  conclusion: string | null;
  head_branch: string | null;
  head_sha?: string | null;
  html_url: string;
  display_title?: string | null;
  created_at: string;
  updated_at: string;
  /** Present on repo-wide run listings; used to tell a Deploy Version run from an admin/probe run. */
  workflow_id?: number | null;
}

interface GitHubWorkflowRunsResponse {
  total_count?: number;
  workflow_runs: GitHubWorkflowRunApi[];
}

function githubHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'cpt-tv',
  };
}

function toHeadShaShort(headSha: string | null | undefined): string | null {
  const trimmed = headSha?.trim() ?? '';
  if (trimmed.length < 7) return trimmed.length > 0 ? trimmed : null;
  return trimmed.slice(0, 7);
}

/** One row from GET /repos/{owner}/{repo}/deployments — carries the TARGET environment. */
interface RepoDeployment {
  /** GitHub Deployment id — used to fetch its statuses for the authoritative run link. */
  id: number;
  environment: DeployEnvironmentKey;
  sha: string;
  createdAtMs: number;
  /**
   * Deployment `description`. A Deploy Version promotion self-identifies here
   * (`"Deploy Version artifact <sha> to <env> (NOVA-6176)"`); probe/admin records do not.
   * Used to accept a link-less NOVA-6176 record without admitting a probe.
   */
  description: string | null;
}

/**
 * Authoritative `runId → environment` linkage built from GitHub Deployment statuses.
 * Every Deploy Version run shares `headBranch === 'development'` and (for a promotion wave)
 * the same head SHA, so neither the branch nor the SHA can separate tst/stg/prd. The
 * deployment that the run created, however, carries the exact TARGET `environment`, and its
 * status rows carry a `log_url` that contains `/actions/runs/<runId>` — a deterministic
 * deployment→run link that survives the same-SHA multi-deployment collision (EF's pattern).
 */
type DeploymentRunEnvironmentIndex = ReadonlyMap<number, DeployEnvironmentKey>;

/**
 * Last GitHub Deployments API fetch outcome per `owner/repo`. Deployments feed the stg/prod lane
 * snapshots; when the read token cannot see a repo's Deployments API the fetch returns a non-2xx
 * and we previously swallowed it (`return []`) — silently emptying stg/prod. Record the outcome so
 * the API can surface it (a 403/404 here means "grant the token Deployments: read").
 */
interface DeploymentsFetchDiag {
  ok: boolean;
  status: number;
  count: number;
}
const lastDeploymentsFetchDiag = new Map<string, DeploymentsFetchDiag>();
function getDeploymentsFetchDiag(owner: string, repo: string): DeploymentsFetchDiag | undefined {
  return lastDeploymentsFetchDiag.get(`${owner}/${repo}`);
}

/**
 * How many deployments to pull per GitHub `environment` filter. Must be deep enough that a real
 * Deploy Version tip is still reachable when admin/ops workflows (Feature Flag Admin, DB probes,
 * CPTID audit, …) mint the same `stg`/`prd` GitHub Environments — measured EF prd tip was #17
 * under Feature Flag Admin noise (2026-08-24). (Unfiltered `per_page=100` was dropping multi-day-old
 * `prd` behind a flood of lower envs; we stay per-env filtered.)
 */
const DEPLOYMENTS_PER_ENV = 30;

type DeploymentApiRow = {
  id?: number | null;
  environment?: string | null;
  sha?: string | null;
  created_at?: string | null;
  description?: string | null;
};

/**
 * GitHub Deployments API `environment` query names for a lane key.
 * Standardized CD repos use `stg` / `prd` (not `prod`). P2P uses on-prem env names.
 */
export function githubDeploymentEnvironmentNames(
  repo: string,
  env: DeployEnvironmentKey
): readonly string[] {
  if (isP2pGoServiceRepo(repo)) {
    if (env === 'stg') return ['onprem-nonprod'];
    if (env === 'prod') return ['onprem-prd'];
    return [];
  }
  switch (env) {
    case 'dev':
      return ['dev'];
    case 'tst':
      return ['tst'];
    case 'stg':
      return ['stg'];
    case 'prod':
      return ['prd'];
    default:
      return [];
  }
}

function parseDeploymentApiRows(data: DeploymentApiRow[]): RepoDeployment[] {
  const out: RepoDeployment[] = [];
  for (const d of data) {
    const env = normalizeDeployEnvironment(d.environment);
    const createdAtMs = Date.parse(d.created_at ?? '');
    if (typeof d.id === 'number' && env && d.sha && Number.isFinite(createdAtMs)) {
      out.push({ id: d.id, environment: env, sha: d.sha, createdAtMs, description: d.description ?? null });
    }
  }
  return out;
}

async function fetchDeploymentsForGithubEnvironment(
  token: string,
  owner: string,
  repo: string,
  githubEnvironment: string
): Promise<{ ok: boolean; status: number; deployments: RepoDeployment[] }> {
  const url =
    `https://api.github.com/repos/${owner}/${repo}/deployments` +
    `?environment=${encodeURIComponent(githubEnvironment)}&per_page=${DEPLOYMENTS_PER_ENV}`;
  try {
    const res = await fetch(url, { headers: githubHeaders(token), cache: 'no-store' });
    if (!res.ok) {
      return { ok: false, status: res.status, deployments: [] };
    }
    const data = (await res.json()) as DeploymentApiRow[];
    if (!Array.isArray(data)) {
      return { ok: false, status: res.status, deployments: [] };
    }
    return { ok: true, status: res.status, deployments: parseDeploymentApiRows(data) };
  } catch {
    return { ok: false, status: -1, deployments: [] };
  }
}

/**
 * Fetch recent Deployments **per environment** (parallel, small pages).
 * Lane pills for stg/prod need the latest deploy for that env; an unfiltered top-100 list
 * was missing `prd` when lower envs were busy. Empty env = never deployed (not an API error).
 */
async function fetchRepoDeploymentsForLanes(
  token: string,
  owner: string,
  repo: string,
  laneEnvs: readonly DeployEnvironmentKey[]
): Promise<RepoDeployment[]> {
  const diagKey = `${owner}/${repo}`;
  const githubEnvs = [
    ...new Set(laneEnvs.flatMap((env) => githubDeploymentEnvironmentNames(repo, env))),
  ];
  if (githubEnvs.length === 0) {
    lastDeploymentsFetchDiag.set(diagKey, { ok: true, status: 200, count: 0 });
    return [];
  }

  const results = await Promise.all(
    githubEnvs.map((githubEnvironment) =>
      fetchDeploymentsForGithubEnvironment(token, owner, repo, githubEnvironment)
    )
  );

  const failed = results.find((r) => !r.ok);
  const deployments = results.flatMap((r) => r.deployments);
  if (failed) {
    // Do NOT swallow: a 403/404/503 here would empty stg/prod with no visible error.
    lastDeploymentsFetchDiag.set(diagKey, {
      ok: false,
      status: failed.status,
      count: deployments.length,
    });
    // Still return any successful env slices so one bad filter does not blank every lane.
    return deployments;
  }

  lastDeploymentsFetchDiag.set(diagKey, { ok: true, status: 200, count: deployments.length });
  return deployments;
}

const ACTIONS_RUN_ID_PATTERN = /\/actions\/runs\/(\d+)/;

/** Extract the originating Actions run id from a deployment-status `log_url` / `target_url`. */
function runIdFromStatusUrl(url: string | null | undefined): number | null {
  if (!url) return null;
  const match = url.match(ACTIONS_RUN_ID_PATTERN);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

interface DeploymentStatusApi {
  state?: string | null;
  log_url?: string | null;
  target_url?: string | null;
  created_at?: string | null;
}

/** Meaningful deployment status: `state`, originating run id, run link, and timestamp. */
interface DeploymentLatestStatus {
  state: string | null;
  runId: number | null;
  logUrl: string | null;
  createdAt: string | null;
}

/** Status pages we read so an `inactive` tip can fall through to the prior success/failure. */
const DEPLOYMENT_STATUSES_PER_PAGE = 5;

/**
 * For a single deployment, read recent statuses (newest-first) and keep the first non-`inactive`
 * state. Every status row points at the same run (`log_url` from queued onward), so this still
 * resolves a still-queued upper-env run onto its env row without painting false Idle after
 * GitHub appends a superseded `inactive` tip.
 */
async function fetchDeploymentLatestStatus(
  token: string,
  owner: string,
  repo: string,
  deploymentId: number
): Promise<DeploymentLatestStatus | null> {
  const url =
    `https://api.github.com/repos/${owner}/${repo}/deployments/${deploymentId}` +
    `/statuses?per_page=${DEPLOYMENT_STATUSES_PER_PAGE}`;
  try {
    const res = await fetch(url, { headers: githubHeaders(token), cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as DeploymentStatusApi[];
    if (!Array.isArray(data) || data.length === 0) return null;
    const status = pickMeaningfulDeploymentStatus(data);
    if (!status) return null;
    const tip = data[0];
    const logUrl =
      status.log_url ??
      status.target_url ??
      tip?.log_url ??
      tip?.target_url ??
      null;
    return {
      state: status.state ?? null,
      runId: runIdFromStatusUrl(logUrl),
      logUrl,
      createdAt: status.created_at ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Deployments for one env, newest first. Callers walk the list when the tip is unusable
 * (inactive-only history, or P2P Stg lit by Dev Fast via `onprem-nonprod`).
 */
function deploymentsForEnvironmentNewestFirst(
  deployments: readonly RepoDeployment[],
  env: DeployEnvironmentKey
): RepoDeployment[] {
  return deployments
    .filter((d) => d.environment === env)
    .sort((a, b) => b.createdAtMs - a.createdAtMs);
}

/**
 * Whether this workflow id is a Deploy Version (promoter) for the repo.
 * std-operational-visibility: Stg/Prd primary signal = Deploy Version + Deployments for that env.
 */
export function isDeployVersionWorkflowId(repo: string, workflowId: number): boolean {
  return getDeployVersionWorkflowIds(repo).includes(workflowId);
}

/**
 * Stg/Prod lane tips must come from Deploy Version — not every job that pins `environment: stg|prd`.
 * EF Feature Flag Admin / partition probes / CPTID audit mint real GitHub Environment Deployments
 * (secrets + reviewers) on `development` and would otherwise paint false Prod/Stg OK|Failed.
 * P2P Stg shares `onprem-nonprod` with Dev Fast — same gate. Missing run linkage is rejected so
 * unverified tips cannot light the pill (walk to the next candidate instead).
 */
/**
 * A Deploy Version promotion self-identifies in its DEPLOYMENT `description`
 * (`"Deploy Version artifact <sha> to <env> (NOVA-6176)"`). Measured across EF + AZF stg/prd:
 * only Deploy Version records carry this prefix — auto-minted env-pin and Feature-Flag-Admin/probe
 * records have `null` or other descriptions — so it is a safe fallback discriminator when a record
 * has no run link to check.
 *
 * NOTE: key on the DEPLOYMENT `description`, NOT the deployment STATUS `description` (which starts
 * `"artifact …"`). They are one word apart and the rejection this guards runs while walking statuses.
 */
export function isDeployVersionDeploymentRecord(deploymentDescription: string | null | undefined): boolean {
  return /^Deploy Version\b/i.test((deploymentDescription ?? '').trim());
}

export function isAcceptableDeploymentForLane(
  repo: string,
  env: DeployEnvironmentKey,
  status: { runId: number | null },
  runs: readonly FetchedRunEntry[],
  deploymentDescription: string | null = null
): boolean {
  if (env !== 'stg' && env !== 'prod') return true;
  const deployVersionIds = getDeployVersionWorkflowIds(repo);
  if (deployVersionIds.length === 0) return true;
  if (status.runId !== null) {
    const entry = runs.find((r) => r.run.id === status.runId);
    if (!entry) return false;
    return deployVersionIds.includes(entry.workflowId);
  }
  // No run link — NOVA-6176's explicit record-deployment writes the status without `log_url`.
  // Accept only when the DEPLOYMENT record self-identifies as a Deploy Version promotion; a probe
  // never carries that prefix, so the probe filter the run-link check provides is preserved.
  return isDeployVersionDeploymentRecord(deploymentDescription);
}

/**
 * Build stg/prod lane snapshots from the GitHub Deployments API: for each env, walk newest
 * deployments until a usable status is found, then map it to the lane pill. This is the
 * authoritative env-row source — full deploy history, live queued→in_progress→done, immune to
 * recent-runs truncation. Only Deploy Version–linked Deployments light Stg/Prod (admin workflows
 * that pin the same GitHub Environment are skipped). P2P uses `onprem-nonprod` / `onprem-prd`.
 */
async function buildDeploymentLaneSnapshots(
  token: string,
  owner: string,
  repo: string,
  deployments: readonly RepoDeployment[],
  envLanes: readonly DeployEnvironmentKey[],
  runs: readonly FetchedRunEntry[]
): Promise<Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>>> {
  const out: Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>> = {};
  const probes = await Promise.all(
    envLanes.map(async (env) => {
      const candidates = deploymentsForEnvironmentNewestFirst(deployments, env);
      for (const deployment of candidates) {
        const status = await fetchDeploymentLatestStatus(token, owner, repo, deployment.id);
        if (!status) continue;
        if (!isAcceptableDeploymentForLane(repo, env, status, runs, deployment.description)) continue;
        return { env, deployment, status };
      }
      return { env, deployment: null, status: null };
    })
  );
  for (const { env, deployment, status } of probes) {
    if (!deployment || !status) continue;
    const lane = mapEnvironmentToLane(repo, env);
    out[lane] = buildDeploymentLaneSnapshot({
      lane,
      env,
      state: laneStateFromDeploymentState(status.state),
      statusCreatedAt: status.createdAt,
      deploymentCreatedAt: new Date(deployment.createdAtMs).toISOString(),
      logUrl: status.logUrl,
      linkMissing: !status.logUrl,
    });
  }
  return out;
}

const ENV_CORRELATION_WINDOW_MS = 45 * 60 * 1000;

/**
 * Resolve a run's TARGET environment — used ONLY to label the recentRuns timeline. The accurate
 * per-lane pills come from the Deployments-API lane snapshots (buildDeploymentLaneSnapshots), NOT
 * from this.
 *
 * The deployment-status `runId → environment` index is no longer built (it cost ~240 GitHub
 * calls/refresh and 403-rate-limited the whole board), so `runEnvIndex` is always empty and this
 * always takes the heuristic path: match by head SHA — every Deploy Version run shares
 * `development`'s SHA — disambiguated by the deployment whose creation time is closest. Returns null
 * when no confident match exists (the caller then falls back to the branch). The `runEnvIndex` param
 * is retained so a future deterministic source can repopulate it without touching callers.
 *
 * SHA→env correlation is **Deploy Version only**. Dev Fast / TST Build / Auto-Merge share the same
 * `development` SHA as Feature Flag Admin `prd` Deployments; correlating those runs painted false
 * `resolvedEnvironment: prod` on the timeline while Actions correctly showed the `development` branch.
 */
function runDisplayTitle(run: GitHubWorkflowRunApi): string {
  if (run.display_title && run.display_title.trim() !== '') return run.display_title.trim();
  return (run.name ?? '').trim();
}

function resolveRunEnvironment(
  run: GitHubWorkflowRunApi,
  deployments: readonly RepoDeployment[],
  runEnvIndex: DeploymentRunEnvironmentIndex,
  allowShaEnvCorrelation: boolean
): DeployEnvironmentKey | null {
  const linked = runEnvIndex.get(run.id);
  if (linked) return linked;

  // run-name / display title (e.g. "Deploy Version — stg") — available before Deployments exist.
  const fromName = parseDeployEnvironmentFromRunName(runDisplayTitle(run));
  if (fromName) return fromName;

  if (!allowShaEnvCorrelation) return null;

  const headSha = run.head_sha?.trim() ?? '';
  const runMs = Date.parse(run.created_at);
  if (!headSha || !Number.isFinite(runMs) || deployments.length === 0) return null;
  const shaKey = headSha.slice(0, 12);

  let best: RepoDeployment | null = null;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const d of deployments) {
    if (d.sha.slice(0, 12) !== shaKey) continue;
    const delta = Math.abs(d.createdAtMs - runMs);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = d;
    }
  }
  if (!best || bestDelta > ENV_CORRELATION_WINDOW_MS) return null;
  return best.environment;
}

function toP2pDeploymentHints(deployments: readonly RepoDeployment[]): P2pDeploymentHint[] {
  return deployments.map((d) => ({
    environment: d.environment,
    sha: d.sha,
    createdAtMs: d.createdAtMs,
  }));
}

export function resolveEnvironmentForWorkflowRun(
  repo: string,
  run: GitHubWorkflowRunApi,
  workflowId: number,
  allRuns: readonly { run: GitHubWorkflowRunApi; workflowId: number }[],
  deployments: readonly RepoDeployment[],
  runEnvIndex: DeploymentRunEnvironmentIndex = new Map()
): DeployEnvironmentKey | null {
  if (isP2pGoServiceRepo(repo)) {
    // P2P deployments use `onprem-nonprod` / `onprem-prd`: the nonprod env can't separate
    // tst vs stg, so the deployment→run index can only confirm prod. Keep P2P on its
    // dedicated promote-wave resolver (which already derives prod from onprem-prd hints).
    const p2pRuns: P2pRunEnvironmentInput[] = allRuns.map(({ run: candidate, workflowId: candidateWorkflowId }) => ({
      workflowId: candidateWorkflowId,
      headSha: candidate.head_sha,
      createdAt: candidate.created_at,
      status: candidate.status,
      conclusion: candidate.conclusion,
    }));
    const current: P2pRunEnvironmentInput = {
      workflowId,
      headSha: run.head_sha,
      createdAt: run.created_at,
      status: run.status,
      conclusion: run.conclusion,
    };
    return resolveP2pRunEnvironment(current, p2pRuns, toP2pDeploymentHints(deployments));
  }
  return resolveRunEnvironment(
    run,
    deployments,
    runEnvIndex,
    isDeployVersionWorkflowId(repo, workflowId)
  );
}

function toSummary(
  run: GitHubWorkflowRunApi,
  workflowId: number,
  resolvedEnvironment: DeployEnvironmentKey | null
): GitHubDeployRunSummary {
  const title =
    (run.display_title && run.display_title.trim() !== '') ? run.display_title : (run.name ?? `#${run.id}`);
  return {
    id: run.id,
    runNumber: typeof run.run_number === 'number' ? run.run_number : 0,
    status: run.status,
    conclusion: run.conclusion,
    headBranch: run.head_branch,
    headShaShort: toHeadShaShort(run.head_sha),
    actorLogin: run.actor?.login ?? null,
    title,
    htmlUrl: run.html_url,
    createdAt: run.created_at,
    updatedAt: run.updated_at,
    workflowId,
    resolvedEnvironment,
  };
}

function shortLabel(repo: string): string {
  return repo.replace(/^cpt-/, '');
}

function isQueuedLikeStatus(status: string): boolean {
  return status === 'queued' || status === 'waiting' || status === 'pending' || status === 'requested';
}

function monitorWorkflowIds(monitor: GitHubDeployLiveWorkflowMonitor): number[] {
  const ids = [monitor.workflowId, ...(monitor.workflowIds ?? [])];
  return [...new Set(ids)];
}

async function fetchWorkflowRunCountByStatus(
  token: string,
  owner: string,
  repo: string,
  workflowId: number,
  status: 'queued' | 'in_progress'
): Promise<number> {
  const url = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflowId}/runs?status=${status}&per_page=1`;
  const res = await fetch(url, {
    headers: githubHeaders(token),
    cache: 'no-store',
  });
  if (!res.ok) return 0;
  const data = (await res.json()) as GitHubWorkflowRunsResponse;
  return typeof data.total_count === 'number' ? data.total_count : 0;
}

/**
 * Repo-wide count of runs parked on a GitHub Environment approval gate.
 *
 * GitHub reports these as `status=waiting`, which is a DISTINCT filter from `queued` — a run held
 * for a reviewer is absent from `?status=queued`, so the per-workflow queued/in-progress counters
 * cannot see it and the card reads green while a human is being asked for something. Verified
 * against cpt-ef-postgres-migrations on 2026-08-28: `queued`=3, `waiting`=1, `in_progress`=0.
 *
 * Deliberately repo-wide rather than per monitored workflow: approval gates are also used by
 * admin/ops workflows (feature-flag admin, read-only DB probes) that are correctly excluded from
 * the deploy lanes by `isDeployVersionWorkflowId`. Those must not light a lane — but they DO need
 * a human, so they are surfaced as a muted chip instead of being invisible.
 */
async function fetchRepoApprovalWaiting(
  token: string,
  owner: string,
  repo: string
): Promise<ApprovalWaitingSummary | undefined> {
  const url = `https://api.github.com/repos/${owner}/${repo}/actions/runs?status=waiting&per_page=30`;
  try {
    const res = await fetch(url, { headers: githubHeaders(token), cache: 'no-store' });
    if (!res.ok) return undefined;
    const data = (await res.json()) as GitHubWorkflowRunsResponse;
    const runs = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
    if (runs.length === 0) return undefined;
    let deploy = 0;
    let admin = 0;
    for (const run of runs) {
      const id = typeof run.workflow_id === 'number' ? run.workflow_id : null;
      if (id !== null && isDeployVersionWorkflowId(repo, id)) deploy += 1;
      else admin += 1;
    }
    return { total: runs.length, deploy, admin };
  } catch {
    // Never fail the card on this secondary signal — absence reads as "nothing waiting", which is
    // the same as today's behaviour, not a regression.
    return undefined;
  }
}

interface WorkflowRunsFetchResult {
  workflowId: number;
  runs: GitHubWorkflowRunApi[];
  queuedCount: number;
  inProgressCount: number;
  error?: string;
}

async function fetchWorkflowRunsById(
  token: string,
  owner: string,
  repo: string,
  workflowId: number
): Promise<WorkflowRunsFetchResult> {
  const url = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflowId}/runs?per_page=50`;

  try {
    const res = await fetch(url, {
      headers: githubHeaders(token),
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text();
      return {
        workflowId,
        runs: [],
        queuedCount: 0,
        inProgressCount: 0,
        error: `GitHub ${res.status}${text ? `: ${text.slice(0, 120)}` : ''}`,
      };
    }

    const [data, queuedCount, inProgressCount] = await Promise.all([
      res.json() as Promise<GitHubWorkflowRunsResponse>,
      fetchWorkflowRunCountByStatus(token, owner, repo, workflowId, 'queued'),
      fetchWorkflowRunCountByStatus(token, owner, repo, workflowId, 'in_progress'),
    ]);

    return {
      workflowId,
      runs: Array.isArray(data.workflow_runs) ? data.workflow_runs : [],
      queuedCount,
      inProgressCount,
    };
  } catch (e) {
    return {
      workflowId,
      runs: [],
      queuedCount: 0,
      inProgressCount: 0,
      error: e instanceof Error ? e.message : 'Request failed',
    };
  }
}

export function buildPlaceholderDeployStatus(
  monitor: GitHubDeployPlaceholderMonitor
): GitHubDeployWorkflowStatus {
  const shortLabel =
    monitor.shortLabel?.trim() !== '' ? monitor.shortLabel! : monitor.repo.replace(/^cpt-/, '');
  return {
    owner: monitor.owner,
    repo: monitor.repo,
    shortLabel,
    isPlaceholder: true,
    recentRuns: [],
  };
}

export interface FetchedRunEntry {
  run: GitHubWorkflowRunApi;
  workflowId: number;
}

/** Newest fetched run (by `updated_at`) whose workflow id is in `allowedWorkflowIds`. */
function latestRunForWorkflowIds(
  runs: readonly FetchedRunEntry[],
  allowedWorkflowIds: readonly number[]
): FetchedRunEntry | undefined {
  const allowed = new Set(allowedWorkflowIds);
  let latest: FetchedRunEntry | undefined;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const entry of runs) {
    if (!allowed.has(entry.workflowId)) continue;
    const ms = Date.parse(entry.run.updated_at);
    if (!Number.isFinite(ms) || ms < latestMs) continue;
    latestMs = ms;
    latest = entry;
  }
  return latest;
}

/**
 * Select a lane's representative run treating `orderedWorkflowIds` as a PRIORITY list, not a set of
 * equals. The FIRST id is the lane's AUTHORITATIVE/terminal workflow (e.g. TST Build Artifact — the
 * workflow that actually publishes the release); any later id is a promoter/orchestrator (e.g. TST
 * Auto-Merge — the dev→test merge that *dispatches* the build).
 *
 * Rule: use the authoritative workflow's latest run, EXCEPT when a lower-priority (promoter) workflow
 * has a run that is BOTH newer AND still active (in_progress/queued) — an in-flight promotion the
 * build hasn't produced yet — in which case surface that active run so the lane reflects the
 * promotion. A COMPLETED promoter run (success OR failure) NEVER overrides the authoritative run: a
 * promoter that merely times out on its required-checks poll — or is a zombie left behind after the
 * PR was merged by another actor — must not paint the lane as a failed RELEASE when the build itself
 * succeeded (NOVA-3208: a failed TST Auto-Merge at 22:20 was outranking a successful TST Build at
 * 22:04, reddening the nuget Release lane for a promotion that in fact shipped to test/stg/prod).
 * Only when the authoritative workflow has NO run at all do we fall back to the promoter's latest run.
 *
 * For a single-id list this is exactly `latestRunForWorkflowIds`, so behavior is UNCHANGED for every
 * lane except a multi-id one (today only nuget's Release/tst lane [TST Build, TST Auto-Merge]).
 */
function latestRunByLanePriority(
  runs: readonly FetchedRunEntry[],
  orderedWorkflowIds: readonly number[]
): FetchedRunEntry | undefined {
  if (orderedWorkflowIds.length <= 1) {
    return latestRunForWorkflowIds(runs, orderedWorkflowIds);
  }
  const [authoritativeId, ...promoterIds] = orderedWorkflowIds;
  const authoritative = latestRunForWorkflowIds(runs, [authoritativeId]);
  const promoter = latestRunForWorkflowIds(runs, promoterIds);

  // In-flight promotion: a newer, still-active promoter run the build hasn't caught up to yet.
  if (promoter && promoter.run.status !== 'completed') {
    const promoterMs = Date.parse(promoter.run.updated_at);
    const authoritativeMs = authoritative
      ? Date.parse(authoritative.run.updated_at)
      : Number.NEGATIVE_INFINITY;
    if (Number.isFinite(promoterMs) && promoterMs > authoritativeMs) {
      return promoter;
    }
  }

  return authoritative ?? promoter;
}

const DEV_TST_SNAPSHOT_LANES: readonly ('dev' | 'tst')[] = ['dev', 'tst'];

/**
 * Build dev/tst lane snapshots from each lane's DEDICATED workflow's latest run (Dev Fast / TST
 * Build), matched by workflow id — never by branch (Deploy Version & TST Build both run on
 * `development`) and never by env-resolution (TST Build creates no env-gated deployment), and
 * deliberately EXCLUDING the Deploy Version promoter (which targets stg/prd, not the Tst lane).
 * This is why EF's TST lane now shows the real TST Build FAIL instead of N/A.
 */
export function buildRunBasedLaneSnapshots(
  repo: string,
  runs: readonly FetchedRunEntry[]
): Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>> {
  const out: Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>> = {};
  const laneConfig = getDeployLaneConfig(repo);
  for (const lane of DEV_TST_SNAPSHOT_LANES) {
    if (!laneConfig.order.includes(lane)) continue;
    if (getNaLaneLabel(repo, lane)) continue;
    const workflowIds = getDedicatedWorkflowIdsForDevTstLane(repo, lane);
    if (workflowIds.length === 0) continue;
    // Priority-ordered: the dedicated id list is [authoritative build, …promoter]; a completed
    // promoter (e.g. a timed-out TST Auto-Merge) must not outrank the build that actually shipped.
    const entry = latestRunByLanePriority(runs, workflowIds);
    if (!entry) continue;
    out[lane] = buildRunLaneSnapshot({
      lane,
      state: laneStateFromRunStatus(entry.run.status, entry.run.conclusion),
      createdAt: entry.run.created_at,
      updatedAt: entry.run.updated_at,
      title:
        entry.run.display_title && entry.run.display_title.trim() !== ''
          ? entry.run.display_title
          : entry.run.name,
      branch: entry.run.head_branch,
      htmlUrl: entry.run.html_url,
    });
  }
  return out;
}

/**
 * Env keys whose stg/prod lane snapshots come from the Deployments API.
 * P2P deploys to `onprem-nonprod` (→ Stg, promote-only — Dev Fast also writes that env) and
 * `onprem-prd` (→ Prod). Dev/Tst still come from dedicated workflow runs.
 */
function deploymentLaneEnvsForRepo(repo: string): DeployEnvironmentKey[] {
  if (isP2pGoServiceRepo(repo)) return ['stg', 'prod'];
  const laneConfig = getDeployLaneConfig(repo);
  const envs: DeployEnvironmentKey[] = [];
  for (const env of ['stg', 'prod'] as const) {
    const lane = mapEnvironmentToLane(repo, env);
    if (!laneConfig.order.includes(lane)) continue;
    // Package-repo stg/prod ("N/A — package repo") have no deploy target — never probe them.
    if (getNaLaneLabel(repo, lane)) continue;
    envs.push(env);
  }
  return envs;
}

/**
 * Reclassify a `failed` lane snapshot to `cancelled` when its originating run was deliberately
 * cancelled. GitHub reports a cancelled deploy run's Deployment status as `error` (→ `failed`),
 * but a cancelled deploy is NOT a failure — the env is unchanged (e.g. an agent cancels a stg
 * deploy to hold deploy ordering). The run is looked up in the ALREADY-fetched runs by the id
 * embedded in the snapshot's htmlUrl (`/actions/runs/<id>`), so this costs no extra API call.
 */
function reclassifyCancelledLaneSnapshots(
  laneSnapshots: Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>>,
  runs: readonly FetchedRunEntry[]
): Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>> {
  const out: Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>> = { ...laneSnapshots };
  for (const key of Object.keys(out) as DeployLaneKey[]) {
    const snap = out[key];
    if (!snap || snap.state !== 'failed' || !snap.htmlUrl) continue;
    const runId = runIdFromStatusUrl(snap.htmlUrl);
    if (runId === null) continue;
    const entry = runs.find((r) => r.run.id === runId);
    if (entry && entry.run.status === 'completed' && entry.run.conclusion === 'cancelled') {
      out[key] = { ...snap, state: 'cancelled' };
    }
  }
  return out;
}

interface GitHubWorkflowJobApi {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
}

/**
 * When `run-name` is missing (legacy workflow file / accidental dispatch), infer the Deploy Version
 * target from job names like `Deploy supportrequestapi (tst)`. One jobs list call per orphan run.
 */
async function resolveDeployVersionEnvFromJobs(
  token: string,
  owner: string,
  repo: string,
  runId: number
): Promise<DeployEnvironmentKey | null> {
  try {
    const url = `https://api.github.com/repos/${owner}/${repo}/actions/runs/${runId}/jobs?per_page=40`;
    const res = await fetch(url, { headers: githubHeaders(token), cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { jobs?: GitHubWorkflowJobApi[] };
    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    for (const job of jobs) {
      const env = parseDeployEnvironmentFromJobName(job.name);
      if (env) return env;
    }
    return null;
  } catch {
    return null;
  }
}

async function resolveActiveDeployVersionEnvs(
  token: string,
  owner: string,
  repo: string,
  runs: readonly FetchedRunEntry[]
): Promise<Map<number, DeployEnvironmentKey>> {
  const deployVersionIds = new Set(getDeployVersionWorkflowIds(repo));
  const resolved = new Map<number, DeployEnvironmentKey>();
  if (deployVersionIds.size === 0) return resolved;

  const orphanRuns = runs.filter((entry) => {
    if (!deployVersionIds.has(entry.workflowId)) return false;
    if (entry.run.status === 'completed') return false;
    const fromTitle = parseDeployEnvironmentFromRunName(runDisplayTitle(entry.run));
    if (fromTitle) {
      resolved.set(entry.run.id, fromTitle);
      return false;
    }
    return true;
  });

  await Promise.all(
    orphanRuns.map(async (entry) => {
      const fromJobs = await resolveDeployVersionEnvFromJobs(token, owner, repo, entry.run.id);
      if (fromJobs) resolved.set(entry.run.id, fromJobs);
    })
  );
  return resolved;
}

/**
 * Overlay in-flight Deploy Version runs onto their TARGET lane as soon as the run exists.
 *
 * Dedicated Dev/Tst snapshots deliberately exclude Deploy Version (so promotes do not paint Dev/Tst
 * via `development`). Stg/Prod wait on the Deployments API — but app CD now runs
 * `verify-promotion-order` before the env-gated job, so Actions shows In Progress while no
 * Deployment exists yet. Parse `run-name` / display title (`Deploy Version — stg`), or a pre-resolved
 * env from job names when run-name is missing, and light that lane immediately. Only non-completed
 * runs overlay; completed state stays on Deployments / dedicated workflows.
 */
export function overlayActiveDeployVersionLaneSnapshots(
  repo: string,
  runs: readonly FetchedRunEntry[],
  laneSnapshots: Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>>,
  envByRunId?: ReadonlyMap<number, DeployEnvironmentKey>
): Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>> {
  const deployVersionIds = new Set(getDeployVersionWorkflowIds(repo));
  if (deployVersionIds.size === 0) return laneSnapshots;

  const laneConfig = getDeployLaneConfig(repo);
  const out: Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>> = { ...laneSnapshots };

  // Newest-first: if multiple in-flight Deploy Version runs target the same lane, keep the newest.
  for (const entry of runs) {
    if (!deployVersionIds.has(entry.workflowId)) continue;
    if (entry.run.status === 'completed') continue;

    const title = runDisplayTitle(entry.run);
    const env =
      envByRunId?.get(entry.run.id) ?? parseDeployEnvironmentFromRunName(title);
    if (!env) continue;

    const lane = mapEnvironmentToLane(repo, env);
    if (!laneConfig.order.includes(lane)) continue;
    if (getNaLaneLabel(repo, lane)) continue;

    const existing = out[lane];
    // Do not clobber a newer overlay already written for this lane.
    if (existing && (existing.state === 'running' || existing.state === 'queued') && existing.updatedAt) {
      const existingMs = Date.parse(existing.updatedAt);
      const entryMs = Date.parse(entry.run.updated_at);
      if (Number.isFinite(existingMs) && Number.isFinite(entryMs) && existingMs >= entryMs) {
        continue;
      }
    }

    // GitHub often keeps the run-level status as `queued` while matrix jobs are already running —
    // prefer `running` when the run is non-completed so the lane matches Actions reality.
    const laneState =
      entry.run.status === 'completed'
        ? laneStateFromRunStatus(entry.run.status, entry.run.conclusion)
        : entry.run.status === 'queued' || entry.run.status === 'waiting' || entry.run.status === 'pending'
          ? 'running'
          : laneStateFromRunStatus(entry.run.status, entry.run.conclusion);

    out[lane] = buildRunLaneSnapshot({
      lane,
      state: laneState,
      createdAt: entry.run.created_at,
      updatedAt: entry.run.updated_at,
      title: title || entry.run.name,
      branch: entry.run.head_branch,
      htmlUrl: entry.run.html_url,
    });
  }
  return out;
}

export async function fetchDeployWorkflowStatus(
  token: string,
  monitor: GitHubDeployLiveWorkflowMonitor
): Promise<GitHubDeployWorkflowStatus> {
  const { owner, repo, workflowId } = monitor;
  const base: GitHubDeployWorkflowStatus = {
    owner,
    repo,
    workflowId,
    shortLabel: shortLabel(repo),
  };

  const workflowIds = monitorWorkflowIds(monitor);
  const deploymentLaneEnvs = deploymentLaneEnvsForRepo(repo);
  const [workflowFetches, deployments, approvalWaiting] = await Promise.all([
    Promise.all(workflowIds.map((id) => fetchWorkflowRunsById(token, owner, repo, id))),
    // Per-env Deployments (`?environment=stg|prd`, per_page=30) — not unfiltered top-100.
    fetchRepoDeploymentsForLanes(token, owner, repo, deploymentLaneEnvs),
    // Repo-wide `status=waiting` — the env-approval queue the per-workflow counters cannot see.
    fetchRepoApprovalWaiting(token, owner, repo),
  ]);

  // Timeline env labels fall back to run-name + SHA/time over this small per-env list (we no
  // longer build a 40-per-repo deployment→run index — that rate-limited the Deployments API).
  const runEnvIndex: DeploymentRunEnvironmentIndex = new Map();

  const successful = workflowFetches.filter((f) => !f.error);

  if (successful.length === 0) {
    return {
      ...base,
      error: workflowFetches.find((f) => f.error)?.error ?? 'Request failed',
    };
  }

  const queuedCount = successful.reduce((sum, f) => sum + f.queuedCount, 0);
  const inProgressCount = successful.reduce((sum, f) => sum + f.inProgressCount, 0);
  const runs = successful
    .flatMap((f) => f.runs.map((run) => ({ run, workflowId: f.workflowId })))
    .sort((a, b) => Date.parse(b.run.updated_at) - Date.parse(a.run.updated_at));

  // Stg/prod ← Deployments API (skip inactive tips; P2P Stg skips Dev Fast onprem-nonprod).
  // Needs `runs` so P2P can attribute deployment log_url → workflow id.
  const deploymentLaneSnapshots = await buildDeploymentLaneSnapshots(
    token,
    owner,
    repo,
    deployments,
    deploymentLaneEnvs,
    runs
  );

  const allRunEntries = runs;

  const activeEntry = runs.find(({ run }) => run.status === 'in_progress')
    ?? runs.find(({ run }) => isQueuedLikeStatus(run.status))
    ?? runs.find(({ run }) => run.status !== 'completed');
  const lastDoneEntry = runs.find(({ run }) => run.status === 'completed');

  // Resolve Deploy Version targets (run-name, else job-name fallback) before overlay so orphan
  // promotes (bare "Deploy Version" titles) still light tst/stg/prd during verify-promotion-order.
  const deployVersionEnvs = await resolveActiveDeployVersionEnvs(token, owner, repo, runs);

  // dev/tst ← dedicated workflow; stg/prod ← Deployments API; then overlay in-flight Deploy Version
  // so promotes light the lane during verify-promotion-order before Deployments exist.
  const laneSnapshots: Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>> = reclassifyCancelledLaneSnapshots(
    overlayActiveDeployVersionLaneSnapshots(
      repo,
      runs,
      {
        ...buildRunBasedLaneSnapshots(repo, runs),
        ...deploymentLaneSnapshots,
      },
      deployVersionEnvs
    ),
    runs
  );

  return {
    ...base,
    laneSnapshots: Object.keys(laneSnapshots).length > 0 ? laneSnapshots : undefined,
    deploymentsDiag: getDeploymentsFetchDiag(owner, repo),
    queuedCount,
    inProgressCount,
    activeCount: queuedCount + inProgressCount,
    approvalWaiting,
    activeRun: activeEntry
      ? toSummary(
          activeEntry.run,
          activeEntry.workflowId,
          resolveEnvironmentForWorkflowRun(repo, activeEntry.run, activeEntry.workflowId, allRunEntries, deployments, runEnvIndex)
        )
      : undefined,
    lastCompletedRun: lastDoneEntry
      ? toSummary(
          lastDoneEntry.run,
          lastDoneEntry.workflowId,
          resolveEnvironmentForWorkflowRun(repo, lastDoneEntry.run, lastDoneEntry.workflowId, allRunEntries, deployments, runEnvIndex)
        )
      : undefined,
    recentRuns: runs
      .slice(0, 30)
      .map(({ run, workflowId }) =>
        toSummary(run, workflowId, resolveEnvironmentForWorkflowRun(repo, run, workflowId, allRunEntries, deployments, runEnvIndex))
      ),
  };
}

export async function fetchAllDeployWorkflowStatuses(
  token: string,
  monitors: readonly GitHubDeployLiveWorkflowMonitor[]
): Promise<GitHubDeployWorkflowStatus[]> {
  return Promise.all(monitors.map((m) => fetchDeployWorkflowStatus(token, m)));
}

/** Merge live fetch results with placeholders in `GITHUB_DEPLOY_WORKFLOW_MONITORS` order. */
export function mergeDeployStatusesInMonitorOrder(
  liveResults: readonly GitHubDeployWorkflowStatus[]
): GitHubDeployWorkflowStatus[] {
  const liveByRepo = new Map(liveResults.map((row) => [row.repo, row] as const));
  return GITHUB_DEPLOY_WORKFLOW_MONITORS.map((monitor) => {
    if (isPlaceholderDeployMonitor(monitor)) {
      return buildPlaceholderDeployStatus(monitor);
    }
    const live = liveByRepo.get(monitor.repo);
    if (live) {
      return live;
    }
    return {
      owner: monitor.owner,
      repo: monitor.repo,
      workflowId: monitor.workflowId,
      shortLabel: monitor.repo.replace(/^cpt-/, ''),
      error: 'Missing deploy status for monitored workflow',
    };
  });
}
