import { JIRA_TRANSITIONS_PROJECTS, TRANSITIONS_MAX_KEYS_PER_REQUEST } from '@/constants';
import { searchIssues, getTransitionDatesFromNew } from '@/services/api/jiraService';
import { JIRA_NAMED_SEARCH_MAX_RESULTS_CAP, resolveJiraNamedSearch } from '@/services/jira/namedQueries';

export { TRANSITIONS_MAX_KEYS_PER_REQUEST };

/**
 * Who may ask `/api/jira/transitions` about which ticket (Kyle, 12/1/2026: on-screen data may stay public; nothing a caller can widen).
 *
 * The boards ask for the date each CM / OPRD ticket first left "New" for the tickets THEY show: the open ones, the ones that landed in
 * the last 14 days, and the ones closed today (stores/operationalJiraStore.ts). So the server does not take the caller's word for which
 * tickets those are: it asks the boards' own named queries, and answers only for keys in their current results. A key anywhere else
 * (any other ticket number in CM or OPRD) is left out of the answer and costs no Jira call.
 *
 * Both lookups are remembered, so a caller cannot multiply Jira calls on the server's token: the board set for {@link BOARD_SET_TTL_MS},
 * each ticket's date for {@link DATE_TTL_MS} (it is a historical date that almost never changes). The most Jira can be asked per
 * interval is bounded by the boards' size, however many callers there are or what they ask for.
 */
const BOARD_QUERIES = ['operational-open', 'operational-landed-last-14', 'operational-closed-today'] as const;
const BOARD_SET_TTL_MS = 60_000;
const DATE_TTL_MS = 10 * 60_000;
/** A ticket with no date (never left New, or the lookup failed) is asked again sooner, so one failed call cannot blank a board for ten minutes. */
const NO_DATE_TTL_MS = 60_000;
/** When the board lookup itself fails, callers are refused for this long without asking Jira again (K1, #43): a failing Jira cannot be hammered through this route. */
const BOARD_FAILURE_TTL_MS = 10_000;

let boardSet: { keys: Set<string>; at: number } | null = null;
let boardInFlight: Promise<Set<string>> | null = null;
let boardFailedAt: number | null = null;
const dateCache = new Map<string, { date: string | null; at: number }>();

export function resetTransitionCachesForTest(): void {
  boardSet = null;
  boardInFlight = null;
  boardFailedAt = null;
  dateCache.clear();
}

async function loadBoardKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  const lists = await Promise.all(
    BOARD_QUERIES.map(async (name) => {
      const resolved = resolveJiraNamedSearch(new URLSearchParams({ query: name }));
      if (!resolved.ok) throw new Error(`Board query ${name} does not resolve.`);
      // Only the key and the project are needed to decide who is on a board.
      return searchIssues({ jql: resolved.jql, maxResults: JIRA_NAMED_SEARCH_MAX_RESULTS_CAP, fields: ['project'] });
    }),
  );
  for (const list of lists) {
    for (const issue of list.issues) {
      const project = issue.key.slice(0, issue.key.indexOf('-'));
      if (JIRA_TRANSITIONS_PROJECTS.has(project)) keys.add(issue.key);
    }
  }
  return keys;
}

async function getBoardKeys(now: number): Promise<Set<string>> {
  if (boardSet && now - boardSet.at < BOARD_SET_TTL_MS) return boardSet.keys;
  if (boardFailedAt !== null && now - boardFailedAt < BOARD_FAILURE_TTL_MS) throw new Error('The board lookup failed a moment ago.');
  // Concurrent callers (the board asks in parallel batches) share ONE load.
  boardInFlight ??= loadBoardKeys()
    .then((keys) => {
      boardSet = { keys, at: Date.now() };
      boardFailedAt = null;
      return keys;
    })
    .catch((error: unknown) => {
      boardFailedAt = Date.now();
      throw error;
    })
    .finally(() => {
      boardInFlight = null;
    });
  return boardInFlight;
}

/** key -> ISO date the ticket first left "New", for the requested keys that are on a board right now. Others are left out. */
export async function getBoardTransitionDates(requestedKeys: readonly string[], now: number = Date.now()): Promise<Map<string, string>> {
  const board = await getBoardKeys(now);
  const wanted = [...new Set(requestedKeys)].filter((key) => board.has(key));

  const missing = wanted.filter((key) => {
    const cached = dateCache.get(key);
    return !cached || now - cached.at >= (cached.date ? DATE_TTL_MS : NO_DATE_TTL_MS);
  });
  if (missing.length > 0) {
    const found = await getTransitionDatesFromNew(missing);
    const at = Date.now();
    for (const key of missing) dateCache.set(key, { date: found.get(key) ?? null, at });
  }

  const result = new Map<string, string>();
  for (const key of wanted) {
    const date = dateCache.get(key)?.date;
    if (date) result.set(key, date);
  }
  return result;
}
