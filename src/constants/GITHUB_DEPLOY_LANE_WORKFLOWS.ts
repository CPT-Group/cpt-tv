import type { DeployLaneKey } from '@/utils/githubDeployEnvironment';

export interface LaneWorkflowRule {
  /** Completed-state priority list for this lane. */
  primary: readonly number[];
  /** Optional active-state list (`status !== completed`) for this lane. */
  active?: readonly number[];
}

type RepoLaneWorkflowRules = Partial<Record<DeployLaneKey, LaneWorkflowRule>>;

/**
 * Standardized deploy repos with Dev Fast + TST Build + Deploy Version model.
 * IDs verified with `gh workflow list -R CPT-Group/<repo>` on 2026-06-01.
 */
export const DEPLOY_LANE_WORKFLOW_RULES: Readonly<Record<string, RepoLaneWorkflowRules>> = {
  'cpt-azure-functions-api': {
    dev: { primary: [285805316], active: [285805316, 285805315] },
    /** TST Build + in-flight TST Auto-Merge (301140620); Deploy Version still fetched for stg/prod. */
    tst: { primary: [285805319, 285805315], active: [285805319, 301140620, 285805315] },
    stg: { primary: [285805315] },
    prod: { primary: [285805315] },
  },
  'cpt-ef-postgres-migrations': {
    dev: { primary: [285810378], active: [285810378, 285810377] },
    tst: { primary: [285810381, 285810377], active: [285810381, 301143101, 285810377] },
    stg: { primary: [285810377] },
    prod: { primary: [285810377] },
  },
  'cpt-internal-tools': {
    dev: { primary: [285829490], active: [285829490, 285829489] },
    tst: { primary: [285829491, 285829489], active: [285829491, 301118082, 285829489] },
    stg: { primary: [285829489] },
    prod: { primary: [285829489] },
  },
  /**
   * Package repo: 2-lane Prerelease(Dev) + Release(Tst) only — NOVA-3118 auto-merge + TST dispatch
   * model. There is NO Stg/Prod deploy lane — staging/production never publish; the card renders a
   * 2-lane Prerelease/Release model (see PACKAGE_LIB_LANE_CONFIG). The former report-only Prod stub
   * (288752700) was removed so no run is mis-matched onto a non-existent Prod lane. IDs verified 2026-06-24.
   */
  'cpt-nuget-libraries': {
    dev: { primary: [288752702], active: [288752702] },
    tst: { primary: [288752705], active: [288752705, 301162091] },
  },
  /** Dev Fast + TST Build + Deploy Version (NOVA-3126). IDs verified 2026-06-25. */
  'cpt-group-p2p-go-service': {
    dev: { primary: [301145195], active: [301145195] },
    tst: { primary: [301718895, 301718891], active: [301718895, 301718893, 301718891] },
    stg: { primary: [301718891], active: [301718891] },
    prod: { primary: [301718891], active: [301718891] },
  },
};

/**
 * DEDICATED dev/tst workflows per repo — used as the authoritative lane-snapshot source for the
 * Dev and Tst rows (regression fix). Unlike `DEPLOY_LANE_WORKFLOW_RULES`, this map EXCLUDES the
 * `Deploy Version` promoter: Deploy Version runs on `development` and may target stg/prd, so it
 * must NOT be attributed to the Tst lane just because it is the newest run. The Tst lane is the
 * `TST Build Artifact` workflow's latest run; the Dev lane is `Dev Fast Deploy` (+ the Dev Fast
 * active variant, where one exists).
 *
 * ORDER IS SIGNIFICANT: each lane's id list is a PRIORITY list consumed by `latestRunByLanePriority`
 * (fetchDeployWorkflowStatus.ts) — the FIRST id is the lane's authoritative/terminal workflow; any
 * later id is a promoter/orchestrator surfaced ONLY as an in-flight (active) fallback. For nuget the
 * Tst/Release lane is `[TST Build Artifact, TST Auto-Merge]`: TST Build Artifact (the actual release
 * publish) is authoritative, and TST Auto-Merge (the dev→test merge that dispatches it) shows only
 * while a promotion is actively in flight. A COMPLETED auto-merge — success OR a required-checks-poll
 * timeout — never overrides the build's outcome (NOVA-3208: a failed/zombie TST Auto-Merge was
 * reddening the Release lane for a promotion that in fact shipped). P2P's TST Build is its single
 * dedicated tst workflow.
 */
export const DEDICATED_DEV_TST_WORKFLOW_IDS: Readonly<Record<string, { dev: readonly number[]; tst: readonly number[] }>> = {
  /** Priority: [TST Build Artifact, TST Auto-Merge] — Auto-Merge only while in-flight (see latestRunByLanePriority). */
  'cpt-azure-functions-api': { dev: [285805316], tst: [285805319, 301140620] },
  'cpt-ef-postgres-migrations': { dev: [285810378], tst: [285810381, 301143101] },
  'cpt-internal-tools': { dev: [285829490], tst: [285829491, 301118082] },
  'cpt-nuget-libraries': { dev: [288752702], tst: [288752705, 301162091] },
  'cpt-group-p2p-go-service': { dev: [301145195], tst: [301718895, 301718893] },
};

/** Dedicated workflow ids for a repo's Dev/Tst lane (lane-snapshot source). Empty when unknown. */
export function getDedicatedWorkflowIdsForDevTstLane(
  repo: string,
  lane: 'dev' | 'tst'
): readonly number[] {
  return DEDICATED_DEV_TST_WORKFLOW_IDS[repo]?.[lane] ?? [];
}

function unique(values: readonly number[]): readonly number[] {
  return [...new Set(values)];
}

export function getPrimaryWorkflowIdsForDeployLane(
  repo: string,
  lane: DeployLaneKey
): readonly number[] | null {
  const rule = DEPLOY_LANE_WORKFLOW_RULES[repo]?.[lane];
  if (!rule) return null;
  return rule.primary;
}

export function getActiveWorkflowIdsForDeployLane(
  repo: string,
  lane: DeployLaneKey
): readonly number[] | null {
  const rule = DEPLOY_LANE_WORKFLOW_RULES[repo]?.[lane];
  if (!rule) return null;
  return rule.active ?? rule.primary;
}

/**
 * Deploy Version (promoter) workflow IDs for a repo — the stg/prod primary lists.
 * Used to overlay in-flight promotes onto the correct lane before Deployments exist.
 * Empty for package libs (no stg/prod deploy lane).
 */
export function getDeployVersionWorkflowIds(repo: string): readonly number[] {
  return unique([
    ...(getPrimaryWorkflowIdsForDeployLane(repo, 'stg') ?? []),
    ...(getPrimaryWorkflowIdsForDeployLane(repo, 'prod') ?? []),
  ]);
}

/** Union of all workflow IDs this repo should fetch for lane assignment. */
export function getMonitorWorkflowIds(repo: string): readonly number[] | null {
  const rules = DEPLOY_LANE_WORKFLOW_RULES[repo];
  if (rules) {
    const ids: number[] = [];
    for (const lane of Object.keys(rules) as DeployLaneKey[]) {
      const laneRule = rules[lane];
      if (!laneRule) continue;
      ids.push(...laneRule.primary);
      if (laneRule.active) ids.push(...laneRule.active);
    }
    return unique(ids);
  }
  return null;
}
