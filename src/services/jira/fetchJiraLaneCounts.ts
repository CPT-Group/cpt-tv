/**
 * NOVA-6801 AC4 field 9 (tester / readiness): team-wide Jira counts for the status each deploy lane feeds, per JIRA
 * LANES (Dev Review = verified on tst, QA = verified on stg, UAT = verified on stg and released to prd). They count the
 * whole NOVA project, not one repo, so every card shows the same numbers and says so.
 *
 * Read on a 5 minute clock; a failed read keeps the last good count for at most 30 minutes, then the lane shows none.
 * Nothing here can fail the board.
 */
import type { TeamLaneCount } from '@/types/github/GitHubDeployStatus';
import type { DeployLaneKey } from '@/utils/githubDeployEnvironment';
import type { ReleaseEvidenceByRepo } from '@/services/github/fetchReleaseEvidence';
import { countIssues } from '@/services/api/jiraService';

/** The status each lane feeds. Pinned: Jira counts an unknown status as 0 instead of refusing it. */
export const JIRA_LANE_STATUS: Readonly<Partial<Record<DeployLaneKey, string>>> = {
  tst: 'Dev Review',
  stg: 'QA',
  prod: 'UAT',
};

const COUNT_TTL_MS = 5 * 60_000;
const COUNT_STALE_MAX_MS = 30 * 60_000;

/** The JQL for one lane's team-wide count. */
export function jiraLaneJql(status: string): string {
  return `project = NOVA AND status = "${status}"`;
}

type CountEntry = { count: number; readAtMs: number };

let counts = new Map<DeployLaneKey, CountEntry>();
let lastAttemptMs = Number.NEGATIVE_INFINITY;

/** Test hook. */
export function clearJiraLaneCountsCache(): void {
  counts = new Map();
  lastAttemptMs = Number.NEGATIVE_INFINITY;
}

/** The current team-wide count per lane. `count` is injectable for tests; it defaults to the Jira service account. */
export async function getJiraLaneCounts(
  count: (jql: string) => Promise<number> = countIssues,
  nowMs: number = Date.now()
): Promise<Partial<Record<DeployLaneKey, TeamLaneCount>>> {
  if (nowMs - lastAttemptMs > COUNT_TTL_MS) {
    lastAttemptMs = nowMs;
    await Promise.all(
      (Object.entries(JIRA_LANE_STATUS) as Array<[DeployLaneKey, string]>).map(async ([lane, status]) => {
        try {
          counts.set(lane, { count: await count(jiraLaneJql(status)), readAtMs: nowMs });
        } catch {
          // Keep the last good count; it ages out below.
        }
      })
    );
  }
  const out: Partial<Record<DeployLaneKey, TeamLaneCount>> = {};
  for (const [lane, status] of Object.entries(JIRA_LANE_STATUS) as Array<[DeployLaneKey, string]>) {
    const entry = counts.get(lane);
    if (entry && nowMs - entry.readAtMs <= COUNT_STALE_MAX_MS) out[lane] = { status, count: entry.count };
  }
  return out;
}

/** The evidence with each lane's team-wide count added. The input is not modified. */
export function attachTeamLaneCounts(
  evidence: ReleaseEvidenceByRepo,
  laneCounts: Partial<Record<DeployLaneKey, TeamLaneCount>>
): ReleaseEvidenceByRepo {
  const out: ReleaseEvidenceByRepo = {};
  for (const [repo, lanes] of Object.entries(evidence)) {
    const copy: Record<string, unknown> = { ...lanes };
    for (const [lane, laneEvidence] of Object.entries(lanes)) {
      const teamLane = laneCounts[lane as DeployLaneKey];
      if (laneEvidence && teamLane) copy[lane] = { ...laneEvidence, teamLane };
    }
    out[repo] = copy as ReleaseEvidenceByRepo[string];
  }
  return out;
}
