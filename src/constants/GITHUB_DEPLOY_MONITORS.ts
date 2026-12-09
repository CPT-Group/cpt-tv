/**
 * CD workflows to show on the deploy-status panel (IDs from `gh workflow list -R owner/repo`).
 * Each live entry is the primary deploy pipeline for that repository.
 */
import { getMonitorWorkflowIds } from '@/constants/GITHUB_DEPLOY_LANE_WORKFLOWS';
import type { GitHubAppTokenScope } from '@/lib/githubAppAuth';

export interface GitHubDeployLiveWorkflowMonitor {
  owner: string;
  repo: string;
  /** Primary workflow used for display labels and token probes. */
  workflowId: number;
  /** Optional additional workflows merged into the same repo card (for env-specific CD lanes). */
  workflowIds?: readonly number[];
}

export interface GitHubDeployPlaceholderMonitor {
  owner: string;
  /** Stable key for React; not fetched from GitHub. */
  repo: string;
  placeholder: true;
  /** TV card header when `shortLabel` should differ from repo slug. */
  shortLabel?: string;
}

export type GitHubDeployWorkflowMonitor =
  | GitHubDeployLiveWorkflowMonitor
  | GitHubDeployPlaceholderMonitor;

export function isLiveDeployMonitor(
  monitor: GitHubDeployWorkflowMonitor
): monitor is GitHubDeployLiveWorkflowMonitor {
  return !('placeholder' in monitor && monitor.placeholder === true);
}

export function isPlaceholderDeployMonitor(
  monitor: GitHubDeployWorkflowMonitor
): monitor is GitHubDeployPlaceholderMonitor {
  return 'placeholder' in monitor && monitor.placeholder === true;
}

export const GITHUB_DEPLOY_WORKFLOW_MONITORS: readonly GitHubDeployWorkflowMonitor[] = [
  {
    owner: 'CPT-Group',
    repo: 'cpt-azure-functions-api',
    /** Standardized lanes: Dev Fast, TST Build, Deploy Version. */
    workflowId: 285805316,
    workflowIds: getMonitorWorkflowIds('cpt-azure-functions-api') ?? undefined,
  },
  {
    owner: 'CPT-Group',
    repo: 'cpt-internal-tools',
    /** Standardized lanes: Dev Fast, TST Build, Deploy Version. */
    workflowId: 285829490,
    workflowIds: getMonitorWorkflowIds('cpt-internal-tools') ?? undefined,
  },
  {
    owner: 'CPT-Group',
    repo: 'cpt-nuget-libraries',
    /** Dev Fast + TST Build + TST Auto-Merge; Deploy Version is report-only. */
    workflowId: 288752702,
    workflowIds: getMonitorWorkflowIds('cpt-nuget-libraries') ?? undefined,
  },
  {
    owner: 'CPT-Group',
    repo: 'cpt-ef-postgres-migrations',
    /** Standardized lanes: Dev Fast, TST Build, Deploy Version. */
    workflowId: 285810378,
    workflowIds: getMonitorWorkflowIds('cpt-ef-postgres-migrations') ?? undefined,
  },
  {
    owner: 'CPT-Group',
    repo: 'cpt-group-p2p-go-service',
    /** Dev Fast Deploy + TST Build + Deploy Version. */
    workflowId: 301145195,
    workflowIds: getMonitorWorkflowIds('cpt-group-p2p-go-service') ?? undefined,
  },
  {
    owner: 'CPT-Group',
    repo: 'npm-libs',
    placeholder: true,
    shortLabel: 'NPM libs',
  },
] as const;

/** Monitors that call the GitHub Actions API (excludes TV placeholder slots). */
export const LIVE_DEPLOY_WORKFLOW_MONITORS: readonly GitHubDeployLiveWorkflowMonitor[] =
  GITHUB_DEPLOY_WORKFLOW_MONITORS.filter(isLiveDeployMonitor);

/**
 * The GitHub App token the deploy-status ticker mints: read-only, and only the live monitored repositories.
 * Actions (workflow runs, jobs, pending approvals) + Deployments (deployments and their statuses) + Metadata.
 *
 * ADDING A MONITORED REPO: also add that repo to the GitHub App's installation (org settings -> GitHub Apps ->
 * the ticker's app -> Repository access). A token request naming a repo the installation cannot see is
 * refused (422), and then the whole deploy board shows "Failed to fetch deploy status.", not just one card.
 */
export const DEPLOY_STATUS_TOKEN_SCOPE: GitHubAppTokenScope = {
  repositories: LIVE_DEPLOY_WORKFLOW_MONITORS.map((monitor) => monitor.repo),
  permissions: { actions: 'read', deployments: 'read', metadata: 'read' },
};
