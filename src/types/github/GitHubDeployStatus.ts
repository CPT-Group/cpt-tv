import type { DeployLaneKey } from '@/utils/githubDeployEnvironment';

/** Runs held on an Environment approval gate, split by whether they are deploys or ops/probes. */
export interface ApprovalWaitingSummary {
  /** All runs repo-wide with GitHub status `waiting` (held for a reviewer). */
  total: number;
  /** Of those, runs on a Deploy Version workflow — a real promotion awaiting approval. */
  deploy: number;
  /** Of those, admin/ops/probe runs that pin an environment for its gate but deploy nothing. */
  admin: number;
}

/** One row per monitored deploy workflow (from GET /api/github/deploy-status). */
export interface GitHubDeployWorkflowStatus {
  owner: string;
  repo: string;
  /** Omitted for TV placeholder slots that do not call GitHub. */
  workflowId?: number;
  /** Short label for the TV (e.g. azure-functions-api). */
  shortLabel: string;
  /** Static “Coming soon” card — no Actions API fetch. */
  isPlaceholder?: boolean;
  error?: string;
  /** Count of queued runs for this monitored workflow (waiting for runners). */
  queuedCount?: number;
  /** Count of in-progress runs for this monitored workflow. */
  inProgressCount?: number;
  /** Total active runs (queued + in-progress) for this monitored workflow. */
  activeCount?: number;
  /**
   * Runs parked on a GitHub Environment approval gate, repo-wide. Omitted when none are waiting.
   *
   * `status=waiting` is a distinct GitHub filter from `queued`, so these are invisible to
   * `queuedCount`/`inProgressCount` — the card would otherwise read green while a reviewer is
   * being asked to approve something. Split by kind because they mean different things: a
   * `deploy` waiter is a Deploy Version promotion held for a reviewer, while an `admin` waiter is
   * an ops/probe workflow (feature-flag admin, read-only DB probe) that pins the same environment
   * for its human gate but deploys nothing — correctly excluded from the lanes, still needs a person.
   */
  approvalWaiting?: ApprovalWaitingSummary;
  /** Latest run that is not completed (queued, in_progress, waiting, etc.), if any. */
  activeRun?: GitHubDeployRunSummary;
  /** Most recent completed run when nothing is active. */
  lastCompletedRun?: GitHubDeployRunSummary;
  /** Recent runs for timeline/history widgets (newest first). */
  recentRuns?: GitHubDeployRunSummary[];
  /**
   * Authoritative last-known status PER LANE, sourced from full deploy history rather than the
   * truncated `recentRuns` window. STG/PROD come from the GitHub Deployments API (latest
   * deployment per env + its latest status); DEV/TST come from the lane's dedicated workflow's
   * latest run. A lane is omitted only when that env/workflow has truly never deployed/run, so
   * the card renders "idle"/"N/A" instead of a false "N/A" for a real prior deploy.
   */
  laneSnapshots?: Partial<Record<DeployLaneKey, GitHubDeployLaneSnapshot>>;
  /**
   * Diagnostic for the GitHub Deployments API fetch (stg/prod lane source). Surfaces a silent
   * 403/404/429 that would otherwise empty stg/prod snapshots invisibly. `ok:false` with a 403/404
   * means the read token cannot see this repo's Deployments API.
   */
  deploymentsDiag?: { ok: boolean; status: number; count: number };
  /**
   * NOVA-6801 AC4: per lane, the release evidence read from the cpt-artifacts manifest (the canonical record of what
   * an environment runs). A failed read keeps the lane's last good read for up to 30 minutes, then the lane is omitted.
   * Omitted too for a lane with no manifest: the card then shows nothing rather than a guess.
   */
  releaseEvidence?: Partial<Record<DeployLaneKey, LaneReleaseEvidence>>;
}

/**
 * NOVA-6801 AC4: what the newest cpt-artifacts manifest for one component and environment records. Read off the
 * manifest only; a workflow run's head SHA is the dispatch tip, not the artifact, so it is never used here.
 */
export interface LaneReleaseEvidence {
  /** Manifest `git_sha`, first 7 characters: the artifact commit the environment runs. */
  artifactShaShort: string;
  /** `deployed` when the manifest records a deploy (`metadata.promotedByWorkflow`); `built` for a build-only record. */
  state: 'deployed' | 'built';
  /**
   * Only on a `built` record: the newest DEPLOYED artifact in the same environment, first 7 characters. A build-only
   * record lands before Deploy Version runs, so this is what the environment is still running. Absent when no
   * deployed record is in the look-back window.
   */
  deployedShaShort?: string;
  /**
   * Server only, never sent to the browser: the full 40-character SHA of the artifact the environment runs (the
   * deployed record's; absent when the lane names no deployed artifact). Used to look up the version and the smoke.
   */
  runningSha?: string;
  /**
   * The ATLAS release (`1.0.58`) whose `manifests/atlas-releases/v<version>.json` names this component at the artifact
   * the environment runs. Absent when no recent release names it: releases are minted at prd, so a lower lane shows a
   * version only when it runs a released artifact.
   */
  atlasVersion?: string;
  /** The smoke and health-check jobs of the Deploy Version run that deployed the running artifact. */
  smoke?: LaneSmokeResult;
  /**
   * How many feature-flag keys the running artifact DECLARES (the manifest's `declared_flag_keys`, UI only). Declared in
   * the build, not enabled: which flags are on in an environment is runtime state this board cannot read.
   */
  declaredFlagCount?: number;
  /** Team-wide (whole NOVA project) Jira count for the lane's status; the same on every card. */
  teamLane?: TeamLaneCount;
}

/** JIRA LANES: Dev Review = verified on tst, QA = verified on stg, UAT = verified on stg and released to prd. */
export interface TeamLaneCount {
  status: string;
  count: number;
}

/**
 * `passed`: every smoke/health job that ran succeeded. `failed`: one failed, timed out or was cancelled. `running`: one
 * has not finished. `none`: the run has no smoke or health job (EF), or one was skipped.
 */
export type LaneSmokeResult = 'passed' | 'failed' | 'running' | 'none';

/**
 * Snapshot of a single deploy lane's last-known state, computed server-side from the
 * authoritative source for that lane (Deployments API for stg/prod, dedicated workflow run for
 * dev/tst). Carries everything the card needs to render the lane pill without re-deriving it
 * from `recentRuns`.
 */
export interface GitHubDeployLaneSnapshot {
  lane: DeployLaneKey;
  /** Lane pill state. `idle` = a real prior deploy older than the idle window. */
  state: GitHubDeployLaneState;
  /** ISO start time of the deploy/run (for elapsed display). */
  createdAt: string | null;
  /** ISO last-update time (drives idle aging). */
  updatedAt: string | null;
  /** Ticker / context text (run title, env label, or branch). */
  triggerText: string | null;
  /** Head branch of the originating run, when known. */
  branch: string | null;
  /** PR number label (e.g. "#155") when derivable from the run title. */
  deployVersionLabel: string | null;
  /** Link to the originating Actions run, when known. */
  htmlUrl: string | null;
  /**
   * True when the accepted deployment record carried NO run link (`log_url`) — the shape
   * the explicit `record-deployment` step writes. The deploy is real and green; the link is
   * absent, so the card surfaces "run link missing" rather than papering over it. The producer
   * fix (adding `log_url` to the status) clears this going forward; the flag keeps an
   * already-written link-less record honest in the meantime.
   */
  linkMissing?: boolean;
}

/**
 * Lane pill states. Mirrors the deployment-status `state` and workflow run/conclusion model.
 * `cancelled` = the deploy run was deliberately cancelled (e.g. deploy-ordering hold) — NOT a real
 * failure; the env is unchanged. Rendered neutral (not danger red) and excluded from card health.
 */
/** `api_error`: the Deployments read behind the lane failed (decided on the server, so the diagnostic itself need not be sent). */
export type GitHubDeployLaneState = 'ok' | 'running' | 'failed' | 'queued' | 'idle' | 'cancelled' | 'api_error';

export interface GitHubDeployRunSummary {
  id: number;
  /** GitHub Actions run number for this workflow (shown in the Actions UI as Run #N). */
  runNumber: number;
  status: string;
  conclusion: string | null;
  headBranch: string | null;
  /** Short commit SHA for the workflow run head (7 chars). */
  headShaShort: string | null;
  actorLogin: string | null;
  title: string;
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
  /** Source workflow (for per-lane Dev Fast vs main CD filtering). */
  workflowId?: number;
  /**
   * Deploy TARGET environment resolved from the GitHub Deployments API, NOT the branch.
   * Deploy Version promotes every env from `--ref development` (ci-cd-standards), so all
   * tst/stg/prd runs share `headBranch === 'development'` — the branch alone can no longer
   * tell the lanes apart. When set, lane assignment uses this instead of the branch.
   */
  resolvedEnvironment?: 'dev' | 'tst' | 'stg' | 'prod' | null;
}
