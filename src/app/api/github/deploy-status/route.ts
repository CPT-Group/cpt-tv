import { DEPLOY_STATUS_TOKEN_SCOPE, LIVE_DEPLOY_WORKFLOW_MONITORS } from '@/constants/GITHUB_DEPLOY_MONITORS';
import {
  getGitHubAppInstallationToken,
  hasGitHubAppConfig,
} from '@/lib/githubAppAuth';
import {
  fetchAllDeployWorkflowStatuses,
  mergeDeployStatusesInMonitorOrder,
} from '@/services/github/fetchDeployWorkflowStatus';
import type { GitHubDeployWorkflowStatus } from '@/types/github/GitHubDeployStatus';
import { toPublicDeployRow } from '@/utils/publicDeployStatus';
import { getReleaseEvidence, RELEASE_EVIDENCE_TOKEN_SCOPE } from '@/services/github/fetchReleaseEvidence';
import { attachLaneSmoke } from '@/services/github/fetchLaneSmoke';
import { attachTeamLaneCounts, getJiraLaneCounts } from '@/services/jira/fetchJiraLaneCounts';
import { requireTvSession } from '@/lib/tvAccessServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Aggregates latest CD workflow runs for monitored CPT-Group repos (Actions API).
 * Authenticates only as the GitHub App (installation token, `GITHUB_APP_*`); no personal tokens.
 * A rate-limit or auth error on the fresh fetch, or a degraded Deployments API fetch, keeps the
 * last good board on screen (stale cache) instead of publishing errors on every card.
 */
function liveDeployRows(repos: GitHubDeployWorkflowStatus[]): GitHubDeployWorkflowStatus[] {
  return repos.filter((row) => !row.isPlaceholder);
}

type DeployStatusSource = 'live' | 'cache' | 'stale-cache';

const GITHUB_APP_NOT_CONFIGURED_MESSAGE = 'Deploy status is not configured.';

const DEPLOY_STATUS_FAILED_MESSAGE = 'Failed to fetch deploy status.';

const RATE_LIMITED_MESSAGE =
  'GitHub deploy-status API budget is exhausted or the request was refused. Retry after the hourly reset.';

interface DeployStatusSuccessResponse {
  ok: true;
  repos: GitHubDeployWorkflowStatus[];
  source: DeployStatusSource;
  cacheAgeMs: number;
}

interface DeployStatusCacheEntry {
  repos: GitHubDeployWorkflowStatus[];
  fetchedAtMs: number;
}

// 20s: with the 40-probe env index removed, a refresh is ~30-45 GitHub calls (Auto-Merge workflows
// added). At 20s the board stays under the token hourly budget while catching Dev Fast / TST
// Auto-Merge within about half a minute (was 45s — TV often looked idle until CD was nearly done).
const DEPLOY_STATUS_CACHE_TTL_MS = 20_000;
const DEPLOY_STATUS_STALE_MAX_MS = 5 * 60_000;
const DEPLOY_STATUS_RATE_LIMIT_COOLDOWN_MS = 60_000;

let deployStatusCache: DeployStatusCacheEntry | null = null;
let deployStatusInFlight: Promise<DeployStatusCacheEntry> | null = null;
let rateLimitCooldownUntilMs = 0;

function hasAnyRepoError(repos: GitHubDeployWorkflowStatus[]): boolean {
  return liveDeployRows(repos).some((row) => Boolean(row.error));
}

/** The token itself failed (rate limit, 401, bad credentials). A 403/404 on one repo is that card's error, not the board's. */
function hasTokenFailure(repos: GitHubDeployWorkflowStatus[]): boolean {
  return liveDeployRows(repos).some((row) => {
    if (!row.error) return false;
    const message = row.error.toLowerCase();
    return message.includes('rate limit') || message.includes('github 401') || message.includes('bad credentials');
  });
}

function hasRateLimitOrAuthError(repos: GitHubDeployWorkflowStatus[]): boolean {
  return liveDeployRows(repos).some((row) => {
    if (!row.error) return false;
    const message = row.error.toLowerCase();
    return message.includes('rate limit') || message.includes('github 403') || message.includes('github 401');
  });
}

/**
 * A repo's GitHub Deployments API fetch degraded (403/404/timeout → empty), which silently empties
 * its stg/prod lane snapshots even though the run fetch (dev/tst) succeeded. Treat this like a
 * rate-limit: prefer the last-good cache over publishing a false "N/A" for a real prior deploy.
 * This is the guard for the transient stale-N/A that surfaced on 2026-06-30.
 */
function hasDeploymentsFetchDegraded(repos: GitHubDeployWorkflowStatus[]): boolean {
  return liveDeployRows(repos).some((row) => row.deploymentsDiag?.ok === false);
}

function toSuccessResponse(
  entry: DeployStatusCacheEntry,
  source: DeployStatusSource,
  nowMs: number
): DeployStatusSuccessResponse {
  return {
    ok: true,
    // Trimmed on the way out only: the server's cache and lane logic keep the full rows.
    repos: entry.repos.map(toPublicDeployRow),
    source,
    cacheAgeMs: Math.max(0, nowMs - entry.fetchedAtMs),
  };
}

async function fetchDeployStatusWithGitHubApp(): Promise<DeployStatusCacheEntry> {
  const token = await getGitHubAppInstallationToken(DEPLOY_STATUS_TOKEN_SCOPE);
  const liveRepos = await fetchAllDeployWorkflowStatuses(token, LIVE_DEPLOY_WORKFLOW_MONITORS);
  const merged = mergeDeployStatusesInMonitorOrder(liveRepos);

  // NOVA-6801 AC4: the artifact each lane runs, from the cpt-artifacts manifest. Cached on its own 5 min clock with
  // its own token; a failure leaves it out and never fails the board.
  const evidence = await getReleaseEvidence(
    (): Promise<string> => getGitHubAppInstallationToken(RELEASE_EVIDENCE_TOKEN_SCOPE),
    LIVE_DEPLOY_WORKFLOW_MONITORS.map((monitor) => monitor.repo)
  );
  // The smoke result for each lane's running artifact, read with the deploy-status token (deployments + actions read).
  // A finished result is kept per artifact, so this costs reads only after a deploy. A failure leaves smoke out.
  const withSmoke = await attachLaneSmoke(token, evidence).catch(() => evidence);
  // Team-wide Jira counts for the status each lane feeds (Dev Review / QA / UAT), on their own 5 min clock.
  const laneCounts = await getJiraLaneCounts().catch(() => ({}));
  const withCounts = attachTeamLaneCounts(withSmoke, laneCounts);
  const repos = merged.map((row) => (withCounts[row.repo] ? { ...row, releaseEvidence: withCounts[row.repo] } : row));

  // Throw so GET can serve the stale cache, instead of publishing "API rate limit exceeded" on every card.
  if (hasTokenFailure(repos)) {
    throw new Error(RATE_LIMITED_MESSAGE);
  }

  return { repos, fetchedAtMs: Date.now() };
}

async function getFreshDeployStatus(nowMs: number): Promise<DeployStatusCacheEntry> {
  if (deployStatusInFlight) {
    return deployStatusInFlight;
  }

  deployStatusInFlight = (async () => {
    const fresh = await fetchDeployStatusWithGitHubApp();
    const freshHasErrors = hasAnyRepoError(fresh.repos);
    const freshHasRateLimit = hasRateLimitOrAuthError(fresh.repos);
    const freshHasDeploymentsDegraded = hasDeploymentsFetchDegraded(fresh.repos);
    const hasUsableStaleCache =
      deployStatusCache != null &&
      nowMs - deployStatusCache.fetchedAtMs <= DEPLOY_STATUS_STALE_MAX_MS;

    // Prefer the last-good cache when the fresh fetch is degraded — a hard rate-limit/auth error OR
    // a silently-empty Deployments API fetch (which would false-"N/A" real stg/prod deploys).
    if ((freshHasDeploymentsDegraded || (freshHasErrors && freshHasRateLimit)) && hasUsableStaleCache) {
      rateLimitCooldownUntilMs = nowMs + DEPLOY_STATUS_RATE_LIMIT_COOLDOWN_MS;
      return deployStatusCache as DeployStatusCacheEntry;
    }

    // Never replace a good board with a rate-limit error payload (even if stale window lapsed).
    if (freshHasErrors && freshHasRateLimit && deployStatusCache != null) {
      rateLimitCooldownUntilMs = nowMs + DEPLOY_STATUS_RATE_LIMIT_COOLDOWN_MS;
      return deployStatusCache;
    }

    deployStatusCache = fresh;
    return fresh;
  })();

  try {
    return await deployStatusInFlight;
  } finally {
    deployStatusInFlight = null;
  }
}

// Needs a paired TV or admin (src/lib/tvAccessServer.ts): the rows name private repos.
export async function GET(request: Request): Promise<Response> {
  const denied = await requireTvSession(request);
  if (denied) return denied;

  const nowMs = Date.now();
  if (!hasGitHubAppConfig()) {
    return Response.json(
      { ok: false, message: GITHUB_APP_NOT_CONFIGURED_MESSAGE, repos: [] },
      { status: 503 }
    );
  }

  if (deployStatusCache && nowMs - deployStatusCache.fetchedAtMs <= DEPLOY_STATUS_CACHE_TTL_MS) {
    return Response.json(toSuccessResponse(deployStatusCache, 'cache', nowMs));
  }

  if (deployStatusCache && nowMs < rateLimitCooldownUntilMs) {
    return Response.json(toSuccessResponse(deployStatusCache, 'stale-cache', nowMs));
  }

  try {
    const fresh = await getFreshDeployStatus(nowMs);
    const source: DeployStatusSource =
      fresh === deployStatusCache && nowMs - fresh.fetchedAtMs > DEPLOY_STATUS_CACHE_TTL_MS
        ? 'stale-cache'
        : 'live';
    return Response.json(toSuccessResponse(fresh, source, Date.now()));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (detail === RATE_LIMITED_MESSAGE || /rate.?limit/i.test(detail)) {
      rateLimitCooldownUntilMs = nowMs + DEPLOY_STATUS_RATE_LIMIT_COOLDOWN_MS;
    }
    // GitHub's own text (App-token errors include part of its response body) stays in the server log.
    if (detail !== RATE_LIMITED_MESSAGE) {
      console.error('[deploy-status] fetch failed:', detail.slice(0, 300));
    }
    const message = detail === RATE_LIMITED_MESSAGE ? RATE_LIMITED_MESSAGE : DEPLOY_STATUS_FAILED_MESSAGE;
    if (deployStatusCache && nowMs - deployStatusCache.fetchedAtMs <= DEPLOY_STATUS_STALE_MAX_MS) {
      return Response.json(toSuccessResponse(deployStatusCache, 'stale-cache', nowMs));
    }
    return Response.json({ ok: false, message, repos: [] }, { status: 503 });
  }
}
