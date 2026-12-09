/**
 * Who the dashboards count: the team roster and the office-screen assignees.
 *
 * This repo is public, so people's Jira account IDs and names are NOT committed, and they are NOT in
 * the browser bundle either. They come from one SERVER-ONLY setting, `DASHBOARD_ROSTER` (set on the
 * Netlify site; put it in `.env.local` for `npm run dev`). The server reads it at runtime (it is not a
 * `NEXT_PUBLIC_` variable, so Next never inlines it). A paired TV gets it from the session-checked
 * `GET /api/roster`, and `RosterGate` applies it with {@link applyDashboardRoster} before any dashboard
 * renders. `scripts/check-static-bundle.mjs` fails CI if a roster value reaches `.next/static`.
 *
 * Shape (JSON):
 * {
 *   "team":         [{ "accountId": "...", "displayName": "..." }],   // order = chart order
 *   "coreOrder":    ["accountId", ...],      // Work Hours / Team Activity order
 *   "coreExcluded": ["accountId", ...],      // on the team, but off those two panels
 *   "excluded":     ["accountId", ...],      // ignored in every metric (e.g. people who left)
 *   "aliases":      ["name", ...],           // extra display-name spellings of team members
 *   "offices":      { "jackie": "accountId", "julie": "accountId" },
 *   "officeCards":  { "finance": { "label": "...", "name": "...", "title": "..." } }   // menu label + name card
 * }
 *
 * Missing or malformed: every list is empty and the Jira widgets show no people. A production
 * Netlify build refuses to start without it (see next.config.ts), so that cannot ship silently.
 */

export interface DashboardRosterMember {
  accountId: string;
  displayName: string;
}

/** An office screen's home-menu label and name card. Empty strings: the neutral placeholder is shown. */
export interface DashboardOfficeCard {
  label: string;
  name: string;
  title: string;
}

export interface DashboardRoster {
  team: DashboardRosterMember[];
  coreOrder: string[];
  coreExcluded: string[];
  excluded: string[];
  aliases: string[];
  offices: { jackie: string; julie: string };
  officeCards: { finance: DashboardOfficeCard };
}

/** A fresh empty roster every call: the live roster is mutated in place, so it must never share an object with anything else. */
export function emptyDashboardRoster(): DashboardRoster {
  return { team: [], coreOrder: [], coreExcluded: [], excluded: [], aliases: [], offices: { jackie: '', julie: '' }, officeCards: { finance: { label: '', name: '', title: '' } } };
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

const officeCard = (v: unknown): DashboardOfficeCard => {
  const r = (v ?? {}) as Record<string, unknown>;
  return { label: text(r.label), name: text(r.name), title: text(r.title) };
};

export function parseDashboardRoster(raw: string | undefined): DashboardRoster {
  if (!raw?.trim()) return emptyDashboardRoster();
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
    const officeCards = (o.officeCards ?? {}) as Record<string, unknown>;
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
      officeCards: { finance: officeCard(officeCards.finance) },
    };
  } catch {
    console.error('[dashboardRoster] DASHBOARD_ROSTER is not valid JSON; using an empty roster.');
    return emptyDashboardRoster();
  }
}

export const DASHBOARD_ROSTER_ENV = 'DASHBOARD_ROSTER';

/**
 * The live roster. On the server it is read from `DASHBOARD_ROSTER` at startup. In the browser it starts EMPTY (the env var does not
 * exist there) and is filled by {@link applyDashboardRoster} once `/api/roster` answers. Mutated in place, never reassigned, so every
 * module holding a reference sees the update.
 */
export const DASHBOARD_ROSTER: DashboardRoster = parseDashboardRoster(process.env.DASHBOARD_ROSTER);

const listeners: Array<() => void> = [];

/** Lets a module that derives state from the roster (NOVA_TEAM, the office allowlist) rebuild it when the roster is applied. */
export function onDashboardRosterChange(listener: () => void): void {
  listeners.push(listener);
}

/** Replaces the live roster (browser: with what /api/roster returned) and rebuilds everything derived from it. */
export function applyDashboardRoster(next: DashboardRoster): void {
  DASHBOARD_ROSTER.team = next.team;
  DASHBOARD_ROSTER.coreOrder = next.coreOrder;
  DASHBOARD_ROSTER.coreExcluded = next.coreExcluded;
  DASHBOARD_ROSTER.excluded = next.excluded;
  DASHBOARD_ROSTER.aliases = next.aliases;
  DASHBOARD_ROSTER.offices = { ...next.offices };
  DASHBOARD_ROSTER.officeCards = { ...next.officeCards };
  for (const listener of listeners) listener();
}
