/**
 * What the deploy status feed looks like once it leaves the server. Anyone who can open the dashboard can read
 * it, and the monitored repositories are private, so run titles, GitHub usernames and branch names are not
 * sent: only NOVA ticket keys, lane state, and each lane's release evidence (short artifact SHA, ATLAS version,
 * smoke result). The full artifact SHA stays on the server.
 */
import type {
  GitHubDeployLaneSnapshot,
  GitHubDeployRunSummary,
  GitHubDeployWorkflowStatus,
} from '@/types/github/GitHubDeployStatus';
import { deriveEnvironmentSnapshots } from '@/utils/deriveDeployEnvironmentSnapshots';

const NOVA_KEY = /\bNOVA-\d+\b/gi;
/** Lane wording the server writes itself (githubDeployLaneSnapshots, and the API ERR line of deriveEnvironmentSnapshots), not taken from a run. */
const SERVER_LANE_TEXT = /^((Dev|Tst|Stg|Prod) deployment( · run link missing)?|Deployments API( \d{3}| error))$/;
const PULL_REQUEST_LABEL = /^#\d+$/;

/** The NOVA keys named in `text`, upper case, once each; null when it names none. */
function ticketKeys(text: string | null): string | null {
  const keys = [...new Set((text?.match(NOVA_KEY) ?? []).map((key) => key.toUpperCase()))];
  return keys.length > 0 ? keys.join(', ') : null;
}

function publicRun(run: GitHubDeployRunSummary): GitHubDeployRunSummary {
  return { ...run, title: ticketKeys(run.title) ?? '', headBranch: null, actorLogin: null };
}

function publicSnapshot(snapshot: GitHubDeployLaneSnapshot): GitHubDeployLaneSnapshot {
  const { triggerText, deployVersionLabel } = snapshot;
  return {
    ...snapshot,
    triggerText: triggerText && SERVER_LANE_TEXT.test(triggerText) ? triggerText : ticketKeys(triggerText),
    branch: null,
    deployVersionLabel: deployVersionLabel && PULL_REQUEST_LABEL.test(deployVersionLabel) ? deployVersionLabel : null,
  };
}

/**
 * The row as sent to the browser. The input is not modified.
 *
 * The screen can work a lane out from a run's branch and title, which are about to be removed. So every lane it
 * would work out that way is worked out here first, from the full data, and sent as a lane snapshot, including the API ERR
 * lanes of a failed Deployments read. Lanes a repository does not have are decided without runs and are left to the screen.
 */
export function toPublicDeployRow(row: GitHubDeployWorkflowStatus): GitHubDeployWorkflowStatus {
  if (row.isPlaceholder) return row;

  // The GitHub Deployments diagnostic (HTTP status, count) is not sent. What the screen did with it, an API ERR lane
  // reading "Deployments API 403", is worked out below like every other lane and sent as a lane snapshot instead.
  const { deploymentsDiag: _diagNotSent, ...rowWithoutDiag } = row;
  void _diagNotSent;

  const lanes: NonNullable<GitHubDeployWorkflowStatus['laneSnapshots']> = { ...row.laneSnapshots };
  for (const env of deriveEnvironmentSnapshots(row)) {
    if (lanes[env.key] || env.state === 'na') continue;
    lanes[env.key] = {
      lane: env.key,
      state: env.state,
      createdAt: env.createdAt,
      updatedAt: env.updatedAt,
      triggerText: env.triggerText,
      branch: env.branch,
      deployVersionLabel: env.deployVersionLabel,
      htmlUrl: null,
    };
  }

  return {
    ...rowWithoutDiag,
    laneSnapshots: Object.fromEntries(
      Object.entries(lanes).map(([lane, snapshot]) => [lane, publicSnapshot(snapshot)])
    ) as GitHubDeployWorkflowStatus['laneSnapshots'],
    ...(row.recentRuns ? { recentRuns: row.recentRuns.map(publicRun) } : {}),
    ...(row.activeRun ? { activeRun: publicRun(row.activeRun) } : {}),
    ...(row.lastCompletedRun ? { lastCompletedRun: publicRun(row.lastCompletedRun) } : {}),
    ...(row.releaseEvidence ? { releaseEvidence: publicReleaseEvidence(row.releaseEvidence) } : {}),
  };
}

/** Each lane's release evidence without the full artifact SHA, which only the server uses. */
function publicReleaseEvidence(
  evidence: NonNullable<GitHubDeployWorkflowStatus['releaseEvidence']>
): NonNullable<GitHubDeployWorkflowStatus['releaseEvidence']> {
  return Object.fromEntries(
    Object.entries(evidence).flatMap(([lane, laneEvidence]) => {
      if (!laneEvidence) return [];
      const { runningSha: _shaNotSent, ...rest } = laneEvidence;
      void _shaNotSent;
      return [[lane, rest]];
    })
  ) as NonNullable<GitHubDeployWorkflowStatus['releaseEvidence']>;
}

/** The line a deploy lane's ticker shows. A run with no ticket key is not reported as no run. */
export function deployTickerText(env: {
  triggerText: string | null;
  branch: string | null;
  createdAt: string | null;
}): string {
  return env.triggerText ?? env.branch ?? (env.createdAt ? 'No ticket key' : 'No recent run');
}
