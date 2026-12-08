/**
 * NOVA team: the dev team the dashboards report on.
 *
 * The Jira account IDs and names come from `NEXT_PUBLIC_DASHBOARD_ROSTER` (see
 * `src/config/dashboardRoster.ts`), never from this file: this repo is public.
 */
import { DASHBOARD_ROSTER } from '@/config/dashboardRoster';

/** Team account IDs in chart order. Used in JQL and client-side filtering. */
export const NOVA_TEAM_ACCOUNT_IDS_ARRAY: readonly string[] = DASHBOARD_ROSTER.team.map((m) => m.accountId);

export const NOVA_TEAM_ACCOUNT_IDS: Set<string> = new Set(NOVA_TEAM_ACCOUNT_IDS_ARRAY);

/** Display names for the team, in the same order as {@link NOVA_TEAM_ACCOUNT_IDS_ARRAY}. */
export const NOVA_TEAM_DISPLAY_NAMES: readonly string[] = DASHBOARD_ROSTER.team.map((m) => m.displayName);

/** Ordered list of ALL team members (id + displayName) for charts so all members always show. */
export const NOVA_TEAM_ORDERED: { accountId: string; displayName: string }[] = DASHBOARD_ROSTER.team.map((m) => ({
  accountId: m.accountId,
  displayName: m.displayName,
}));

/** Account IDs omitted from Dev Corner One Team Activity + Work Hours (and Trevor work hours). */
export const NOVA_CORE_DEVS_EXCLUDED_ACCOUNT_IDS: readonly string[] = DASHBOARD_ROSTER.coreExcluded;

/** Fixed display order for Dev Corner One Work Hours + Team Activity (and Trevor work-hours roster). */
export const NOVA_CORE_DEVS_ACCOUNT_ID_ORDER: readonly string[] = DASHBOARD_ROSTER.coreOrder;

/** Core roster in {@link NOVA_CORE_DEVS_ACCOUNT_ID_ORDER}, minus {@link NOVA_CORE_DEVS_EXCLUDED_ACCOUNT_IDS}. */
export const NOVA_CORE_DEVS: { accountId: string; displayName: string }[] = NOVA_CORE_DEVS_ACCOUNT_ID_ORDER.filter(
  (accountId) => !NOVA_CORE_DEVS_EXCLUDED_ACCOUNT_IDS.includes(accountId)
).flatMap((accountId) => {
  const member = NOVA_TEAM_ORDERED.find((m) => m.accountId === accountId);
  if (!member) {
    console.error('[NOVA_TEAM] coreOrder references an accountId that is not on the team; skipping it.');
    return [];
  }
  return [member];
});

export type NovaTeamMember = string;

/**
 * Former team members (or similar): excluded from all TV dashboard metrics.
 * Their Jira users may still exist; we ignore assignee/tech-owner attribution for these IDs.
 */
export const DASHBOARD_EXCLUDED_ACCOUNT_IDS: ReadonlySet<string> = new Set(DASHBOARD_ROSTER.excluded);

/** Case-insensitive check if display name belongs to the NOVA team. */
export function isNovaTeamMember(displayName: string): boolean {
  const normalized = displayName.trim();
  if (!normalized) return false;
  const lower = normalized.toLowerCase();
  if (DASHBOARD_ROSTER.aliases.includes(lower)) return true;
  return NOVA_TEAM_DISPLAY_NAMES.some((name) => name.toLowerCase() === lower);
}
