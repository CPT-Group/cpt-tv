/**
 * NOVA team: the dev team the dashboards report on.
 *
 * The Jira account IDs and names come from the server-only `DASHBOARD_ROSTER` (see
 * `src/config/dashboardRoster.ts`), never from this file: this repo is public. In the browser these
 * collections start empty and are filled in place when `RosterGate` applies the roster from
 * `/api/roster`, so read them when you render or compute, never once at module load.
 */
import { DASHBOARD_ROSTER, onDashboardRosterChange } from '@/config/dashboardRoster';

/** Team account IDs in chart order. Used in JQL and client-side filtering. */
export const NOVA_TEAM_ACCOUNT_IDS_ARRAY: string[] = [];

export const NOVA_TEAM_ACCOUNT_IDS: Set<string> = new Set();

/** Display names for the team, in the same order as {@link NOVA_TEAM_ACCOUNT_IDS_ARRAY}. */
export const NOVA_TEAM_DISPLAY_NAMES: string[] = [];

/** Ordered list of ALL team members (id + displayName) for charts so all members always show. */
export const NOVA_TEAM_ORDERED: { accountId: string; displayName: string }[] = [];

/** Account IDs omitted from Dev Corner One Team Activity + Work Hours (and Trevor work hours). */
export const NOVA_CORE_DEVS_EXCLUDED_ACCOUNT_IDS: string[] = [];

/** Fixed display order for Dev Corner One Work Hours + Team Activity (and Trevor work-hours roster). */
export const NOVA_CORE_DEVS_ACCOUNT_ID_ORDER: string[] = [];

/** Core roster in {@link NOVA_CORE_DEVS_ACCOUNT_ID_ORDER}, minus {@link NOVA_CORE_DEVS_EXCLUDED_ACCOUNT_IDS}. */
export const NOVA_CORE_DEVS: { accountId: string; displayName: string }[] = [];

export type NovaTeamMember = string;

/**
 * Former team members (or similar): excluded from all TV dashboard metrics.
 * Their Jira users may still exist; we ignore assignee/tech-owner attribution for these IDs.
 */
export const DASHBOARD_EXCLUDED_ACCOUNT_IDS: Set<string> = new Set();

const replaceAll = <T>(target: T[], items: readonly T[]): void => {
  target.splice(0, target.length, ...items);
};

/** Rebuilds every collection above from the live roster, in place. */
function rebuildNovaTeam(): void {
  const team = DASHBOARD_ROSTER.team.map((m) => ({ accountId: m.accountId, displayName: m.displayName }));
  replaceAll(NOVA_TEAM_ORDERED, team);
  replaceAll(NOVA_TEAM_ACCOUNT_IDS_ARRAY, team.map((m) => m.accountId));
  replaceAll(NOVA_TEAM_DISPLAY_NAMES, team.map((m) => m.displayName));
  NOVA_TEAM_ACCOUNT_IDS.clear();
  for (const m of team) NOVA_TEAM_ACCOUNT_IDS.add(m.accountId);
  replaceAll(NOVA_CORE_DEVS_EXCLUDED_ACCOUNT_IDS, DASHBOARD_ROSTER.coreExcluded);
  replaceAll(NOVA_CORE_DEVS_ACCOUNT_ID_ORDER, DASHBOARD_ROSTER.coreOrder);
  replaceAll(
    NOVA_CORE_DEVS,
    DASHBOARD_ROSTER.coreOrder
      .filter((accountId) => !DASHBOARD_ROSTER.coreExcluded.includes(accountId))
      .flatMap((accountId) => {
        const member = team.find((m) => m.accountId === accountId);
        if (!member) {
          console.error('[NOVA_TEAM] coreOrder references an accountId that is not on the team; skipping it.');
          return [];
        }
        return [member];
      }),
  );
  DASHBOARD_EXCLUDED_ACCOUNT_IDS.clear();
  for (const id of DASHBOARD_ROSTER.excluded) DASHBOARD_EXCLUDED_ACCOUNT_IDS.add(id);
}

rebuildNovaTeam();
onDashboardRosterChange(rebuildNovaTeam);

/** Case-insensitive check if display name belongs to the NOVA team. */
export function isNovaTeamMember(displayName: string): boolean {
  const normalized = displayName.trim();
  if (!normalized) return false;
  const lower = normalized.toLowerCase();
  if (DASHBOARD_ROSTER.aliases.includes(lower)) return true;
  return NOVA_TEAM_DISPLAY_NAMES.some((name) => name.toLowerCase() === lower);
}
