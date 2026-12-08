/**
 * Who the dashboards count: the team roster and the office-screen assignees.
 *
 * This repo is public, so people's Jira account IDs and names are NOT committed. They come from
 * one build-time setting, `NEXT_PUBLIC_DASHBOARD_ROSTER` (set on the Netlify site; put it in
 * `.env.local` for `npm run dev`). Next inlines it into the bundle at build, the same way the
 * screens already show these names.
 *
 * Shape (JSON):
 * {
 *   "team":         [{ "accountId": "...", "displayName": "..." }],   // order = chart order
 *   "coreOrder":    ["accountId", ...],      // Work Hours / Team Activity order
 *   "coreExcluded": ["accountId", ...],      // on the team, but off those two panels
 *   "excluded":     ["accountId", ...],      // ignored in every metric (e.g. people who left)
 *   "aliases":      ["name", ...],           // extra display-name spellings of team members
 *   "offices":      { "jackie": "accountId", "julie": "accountId" }
 * }
 *
 * Missing or malformed: every list is empty and the Jira widgets show no people. A production
 * Netlify build refuses to start without it (see next.config.ts), so that cannot ship silently.
 */

export interface DashboardRosterMember {
  accountId: string;
  displayName: string;
}

export interface DashboardRoster {
  team: DashboardRosterMember[];
  coreOrder: string[];
  coreExcluded: string[];
  excluded: string[];
  aliases: string[];
  offices: { jackie: string; julie: string };
}

const EMPTY: DashboardRoster = {
  team: [],
  coreOrder: [],
  coreExcluded: [],
  excluded: [],
  aliases: [],
  offices: { jackie: '', julie: '' },
};

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];

export function parseDashboardRoster(raw: string | undefined): DashboardRoster {
  if (!raw?.trim()) return EMPTY;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const team = Array.isArray(o.team)
      ? o.team.flatMap((m) => {
          const r = m as Record<string, unknown>;
          return typeof r?.accountId === 'string' && typeof r?.displayName === 'string'
            ? [{ accountId: r.accountId, displayName: r.displayName }]
            : [];
        })
      : [];
    const offices = (o.offices ?? {}) as Record<string, unknown>;
    return {
      team,
      coreOrder: strings(o.coreOrder),
      coreExcluded: strings(o.coreExcluded),
      excluded: strings(o.excluded),
      aliases: strings(o.aliases).map((a) => a.toLowerCase()),
      offices: {
        jackie: typeof offices.jackie === 'string' ? offices.jackie : '',
        julie: typeof offices.julie === 'string' ? offices.julie : '',
      },
    };
  } catch {
    console.error('[dashboardRoster] NEXT_PUBLIC_DASHBOARD_ROSTER is not valid JSON; using an empty roster.');
    return EMPTY;
  }
}

/** The roster for this build. Must read the literal `process.env.NEXT_PUBLIC_...` so Next inlines it. */
export const DASHBOARD_ROSTER: DashboardRoster = parseDashboardRoster(process.env.NEXT_PUBLIC_DASHBOARD_ROSTER);
