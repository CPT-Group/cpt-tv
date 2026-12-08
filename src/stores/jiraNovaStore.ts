import { create } from 'zustand';
import type { JiraIssue } from '@/types';
import type { NovaAnalytics } from '@/types';
import { buildAnalyticsFromNovaQueries } from '@/utils/jiraAnalytics';
import { jiraSearch } from '@/services/api/jiraSearchClient';
import { getJiraCacheTtl, JIRA_SEARCH_MAX_RESULTS } from '@/constants';
import { filterIssuesNovaMinKey } from '@/utils/jiraNovaFilter';

interface JiraNovaState {
  todayIssues: JiraIssue[];
  openIssues: JiraIssue[];
  overdueIssues: JiraIssue[];
  doneIssues: JiraIssue[];
  lastFetched: number | null;
  loading: boolean;
  error: string | null;
  fetchNovaData: (force?: boolean) => Promise<void>;
  getAnalytics: () => NovaAnalytics;
  getAllIssues: () => JiraIssue[];
  isStale: () => boolean;
}

export const useJiraNovaStore = create<JiraNovaState>((set, get) => ({
  todayIssues: [],
  openIssues: [],
  overdueIssues: [],
  doneIssues: [],
  lastFetched: null,
  loading: false,
  error: null,

  isStale: () => {
    const last = get().lastFetched;
    if (last == null) return true;
    return Date.now() - last > getJiraCacheTtl();
  },

  fetchNovaData: async (force = false) => {
    if (get().loading) return;
    if (!force && !get().isStale()) return;
    set({ loading: true, error: null });
    try {
      const [todayRes, openRes, overdueRes, doneRes] = await Promise.all([
        jiraSearch('nova-today', JIRA_SEARCH_MAX_RESULTS),
        jiraSearch('nova-open', JIRA_SEARCH_MAX_RESULTS),
        jiraSearch('nova-overdue', JIRA_SEARCH_MAX_RESULTS).catch(() => ({ issues: [] as JiraIssue[], total: 0 })),
        jiraSearch('nova-done', JIRA_SEARCH_MAX_RESULTS).catch(() => ({ issues: [] as JiraIssue[], total: 0 })),
      ]);
      const filterNova = (issues: JiraIssue[]) => filterIssuesNovaMinKey(issues);
      set({
        todayIssues: filterNova(todayRes.issues),
        openIssues: filterNova(openRes.issues),
        overdueIssues: filterNova(overdueRes.issues),
        doneIssues: filterNova(doneRes.issues),
        lastFetched: Date.now(),
        loading: false,
        error: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch NOVA data';
      set({ loading: false, error: message });
    }
  },

  getAnalytics: () => {
    const { openIssues, todayIssues, overdueIssues, doneIssues } = get();
    return buildAnalyticsFromNovaQueries({
      openIssues,
      todayIssues,
      overdueIssues,
      doneIssues,
    });
  },

  getAllIssues: () => {
    const { openIssues, todayIssues, overdueIssues, doneIssues } = get();
    const byId = new Map<string, JiraIssue>();
    [...openIssues, ...todayIssues, ...overdueIssues, ...doneIssues].forEach(
      (i) => byId.set(i.id, i)
    );
    return Array.from(byId.values());
  },
}));
