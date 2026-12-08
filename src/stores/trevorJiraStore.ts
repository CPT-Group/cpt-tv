import { create } from 'zustand';
import type { JiraIssue } from '@/types';
import type { NovaAnalytics } from '@/types';
import { buildAnalyticsFromIssueList } from '@/utils/jiraAnalytics';
import { jiraSearch } from '@/services/api/jiraSearchClient';
import { getJiraCacheTtl, JIRA_SEARCH_MAX_RESULTS, NOVA_TEAM_ACCOUNT_IDS } from '@/constants';
import { filterIssuesNovaMinKey } from '@/utils/jiraNovaFilter';

function isNovaTeamIssue(issue: JiraIssue): boolean {
  const id = issue.fields?.assignee?.accountId;
  return id != null && NOVA_TEAM_ACCOUNT_IDS.has(id);
}

interface TrevorJiraState {
  issues: JiraIssue[];
  openCountFromJira: number | null;
  lastFetched: number | null;
  loading: boolean;
  error: string | null;
  fetchTrevorData: (force?: boolean) => Promise<void>;
  getAnalytics: () => NovaAnalytics;
  getAllIssues: () => JiraIssue[];
  isStale: () => boolean;
}

export const useTrevorJiraStore = create<TrevorJiraState>((set, get) => ({
  issues: [],
  openCountFromJira: null,
  lastFetched: null,
  loading: false,
  error: null,

  isStale: () => {
    const last = get().lastFetched;
    if (last == null) return true;
    return Date.now() - last > getJiraCacheTtl();
  },

  fetchTrevorData: async (force = false) => {
    if (get().loading) return;
    if (!force && !get().isStale()) return;
    set({ loading: true, error: null });
    try {
      const [listResult, openResult] = await Promise.all([
        jiraSearch('trevor-list', JIRA_SEARCH_MAX_RESULTS),
        jiraSearch('trevor-open', 1),
      ]);
      const issuesFiltered = filterIssuesNovaMinKey(listResult.issues);
      set({
        issues: issuesFiltered,
        openCountFromJira: null,
        lastFetched: Date.now(),
        loading: false,
        error: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch Trevor data';
      set({ loading: false, error: message });
    }
  },

  getAnalytics: () => {
    const { issues } = get();
    return buildAnalyticsFromIssueList({
      issues,
      filterByAccountIds: NOVA_TEAM_ACCOUNT_IDS,
      openCountOverride: null,
    });
  },

  getAllIssues: () => get().issues.filter(isNovaTeamIssue),
}));
