/**
 * Build operational Jira analytics for the TV dashboard (KPIs, flow, backlog, heatmap, aging).
 */
import { addDays, format, min, startOfDay, startOfWeek } from 'date-fns';
import type { JiraIssue } from '@/types';
import type {
  OperationalAnalytics,
  OperationalKpis,
  FlowDay,
  BacklogByComponentItem,
  BacklogByAssigneeItem,
  BacklogByDueDateItem,
  DevLoadMatrixCell,
  AgingBucket,
  OldestTicketRow,
  AgingHotspot,
  TrendComparison,
  ComponentActivity,
  TeamMemberActivity,
  InProgressTicket,
  RecentlyCompletedTicket,
  RequestedTicket,
  TodayComponentVelocityRow,
  CompletedByDeveloperColumn,
  CompletedByDevTicketRow,
  LimboTicket,
} from '@/types';
import {
  DEV1_RISK_BUCKET_WEIGHTS,
  DEV1_RISK_MAX_RAW,
  DEV1_HOTSPOT_LIMIT,
  NOVA_TEAM_ACCOUNT_IDS,
  NOVA_TEAM_ORDERED,
  NOVA_CORE_DEVS,
  DASHBOARD_EXCLUDED_ACCOUNT_IDS,
} from '@/constants';
import {
  getAssigneeName,
  getTechOwnerAccountId,
  getTechOwnerName,
} from '@/utils/jiraIssueAttribution';

export { getAssigneeName, getTechOwnerAccountId, getTechOwnerName };

const AGING_DAYS_THRESHOLD = 7;

/** Drop issues tied to former team members (assignee or tech owner in excluded set). */
function isExcludedFromDashboard(issue: JiraIssue): boolean {
  const assigneeId = issue.fields?.assignee?.accountId;
  if (assigneeId && DASHBOARD_EXCLUDED_ACCOUNT_IDS.has(assigneeId)) return true;
  const techId = issue.fields?.customfield_10193?.accountId;
  if (techId && DASHBOARD_EXCLUDED_ACCOUNT_IDS.has(techId)) return true;
  return false;
}

function filterDashboardIssues(issues: JiraIssue[]): JiraIssue[] {
  return issues.filter((i) => !isExcludedFromDashboard(i));
}

function getAssigneeKey(issue: JiraIssue): string {
  return issue.fields?.assignee?.accountId ?? 'unassigned';
}

/**
 * True when dev work is attributed to a NOVA team member: explicit Tech Owner when set,
 * else assignee (same ID resolution as `getTechOwnerAccountId`). Used to filter TV lists
 * so CM/queue assignees (e.g. case managers) do not appear unless NOVA owns the work.
 */
function isTechOwnerNovaTeam(issue: JiraIssue): boolean {
  const id = getTechOwnerAccountId(issue);
  return id != null && NOVA_TEAM_ACCOUNT_IDS.has(id);
}

/** True when the Jira issue type is Bug or Bug Sub-Task. */
function isIssueBug(issue: JiraIssue): boolean {
  const name = (issue.fields?.issuetype?.name ?? '').toLowerCase();
  return name === 'bug' || name === 'bug sub-task';
}

function getComponentNames(issue: JiraIssue): string[] {
  const comps = issue.fields?.components;
  const jiraComponents = Array.isArray(comps)
    ? comps
    .map((c) => (c && typeof c === 'object' && 'name' in c ? (c as { name: string }).name : 'Unknown'))
    .filter(Boolean)
    : [];

  // For NOVA tickets, include "NOVA Components" (customfield_10754) in addition to Jira components.
  const novaLabel = getProjectKey(issue) === 'NOVA' ? getNovaComponentsLabel(issue) : null;

  const all = new Set<string>(jiraComponents);
  if (novaLabel) all.add(novaLabel);
  if (all.size === 0) return ['No component'];
  return [...all];
}

/** NOVA project "NOVA Components" field value when set (customfield_10754). */
function getNovaComponentsLabel(issue: JiraIssue): string | null {
  const raw = issue.fields?.customfield_10754?.value;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  return null;
}

/**
 * Dev load matrix rows: NOVA uses the NOVA Components field when set; otherwise standard Jira components (or "No component").
 * CM/OPRD: standard Jira components.
 */
function getMatrixComponentLabelsForIssue(issue: JiraIssue): string[] {
  if (getProjectKey(issue) === 'NOVA') {
    const nv = getNovaComponentsLabel(issue);
    if (nv) return [nv];
  }
  return getComponentNames(issue);
}

/** Tables/cards: show NOVA Components for NOVA tickets when set; else comma-separated Jira components. */
function getDisplayComponentLabel(issue: JiraIssue): string {
  if (getProjectKey(issue) === 'NOVA') {
    const nv = getNovaComponentsLabel(issue);
    if (nv) return nv;
  }
  return getComponentNames(issue).join(', ');
}

function sortMatrixComponentLabels(labels: string[]): string[] {
  const uniq = [...new Set(labels)];
  const rest = uniq.filter((c) => c !== 'No component').sort((a, b) => a.localeCompare(b));
  const tail = uniq.includes('No component') ? ['No component'] : [];
  return [...rest, ...tail];
}

function isDone(issue: JiraIssue): boolean {
  return issue.fields?.status?.statusCategory?.key === 'done';
}

function isNovaSprintTodoUnassigned(issue: JiraIssue): boolean {
  if (getProjectKey(issue) !== 'NOVA') return false;
  const status = (issue.fields?.status?.name ?? '').toLowerCase();
  const isTodo = status === 'to do' || status === 'to-do';
  const isUnassigned = issue.fields?.assignee == null;
  return isTodo && isUnassigned;
}

function isInProgress(issue: JiraIssue): boolean {
  return issue.fields?.status?.statusCategory?.key === 'indeterminate';
}

function getProjectKey(issue: JiraIssue): string {
  return issue.fields?.project?.key ?? '';
}

/**
 * "Requested / not yet started" — tickets that landed on the dev team
 * but no developer has begun work yet.
 *
 * OPRD: TO DO, Requirement Review
 * CM:   DATA TEAM NEW, REQUESTED
 * NOVA: TO DO
 */
const REQUESTED_STATUSES: Record<string, Set<string>> = {
  OPRD: new Set(['TO DO', 'To Do', 'Requirement Review']),
  CM:   new Set(['DATA TEAM NEW', 'Data Team New', 'REQUESTED', 'Requested']),
  NOVA: new Set(['TO DO', 'To Do']),
};

/**
 * Map Jira status names to dashboard-friendly display names.
 * "In Dev" was renamed from "In Progress" in the 2026-03 Jira rework;
 * dashboards continue showing "In Progress" for readability.
 */
const STATUS_DISPLAY_NAMES: Record<string, string> = {
  'In Dev': 'In Progress',
};

function displayStatusName(jiraStatusName: string): string {
  return STATUS_DISPLAY_NAMES[jiraStatusName] ?? jiraStatusName;
}

function isRequestedNotStarted(issue: JiraIssue): boolean {
  const project = getProjectKey(issue);
  const statusName = issue.fields?.status?.name ?? '';
  const allowed = REQUESTED_STATUSES[project];
  if (!allowed) return false;
  return allowed.has(statusName);
}

/**
 * Statuses where the ticket is on the dev team's plate (requested, in progress,
 * testing by devs). Excludes statuses where the ticket has been handed back to
 * requesters (UAT, Waiting, Data Team Complete, etc.).
 */
const DEV_RESPONSIBLE_STATUSES: Record<string, Set<string>> = {
  OPRD: new Set(['To Do', 'TO DO', 'Requirement Review', 'Development', 'Peer Testing']),
  CM:   new Set([
    'Data Team New', 'DATA TEAM NEW',
    'Requested', 'REQUESTED',
    'Data Team In Progress', 'DATA TEAM IN PROGRESS',
    'Data Team Testing', 'DATA TEAM TESTING',
  ]),
  // Dev-owned statuses for "in flight" attribution. Terminal Done-category
  // statuses (Done, UAT, Archive) are intentionally omitted — board JQL uses
  // statusCategory != Done so Archive (10903) stays off open dashboards.
  NOVA: new Set(['To Do', 'In Dev', 'Dev Review', 'QA']),
};

function isDevResponsible(issue: JiraIssue): boolean {
  const project = getProjectKey(issue);
  const statusName = issue.fields?.status?.name ?? '';
  const allowed = DEV_RESPONSIBLE_STATUSES[project];
  if (!allowed) return statusName !== 'Done';
  return allowed.has(statusName);
}

/**
 * Days since the ticket landed on the dev team board.
 *
 * CM/OPRD: uses the transition date FROM "New" (when it was handed to devs).
 * NOVA:    uses the created date (tickets go straight to the team).
 *
 * Falls back to created date if no transition date is found.
 */
function getDevAgeDays(issue: JiraIssue, transitionDates: Map<string, string>): number {
  const project = getProjectKey(issue);
  let anchor: string | undefined;

  if (project === 'CM' || project === 'OPRD') {
    anchor = transitionDates.get(issue.key);
  }

  if (!anchor) {
    anchor = issue.fields?.created;
  }

  if (!anchor) return 0;
  const ms = Date.now() - new Date(anchor).getTime();
  return Math.max(0, Math.floor(ms / (24 * 60 * 60 * 1000)));
}

function dateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export interface BuildOperationalAnalyticsInput {
  openIssues: JiraIssue[];
  /** Candidate limbo tickets (NOVA sprint To Do + assignee empty), fetched by dedicated JQL. */
  limboCandidateIssues?: JiraIssue[];
  openedTodayIssues: JiraIssue[];
  /** Issues moved to requester handoff status today (CM Data Team Complete / OPRD+NOVA UAT). */
  closedTodayIssues: JiraIssue[];
  /** Issues that "landed on team" in last 14 days (CM/OPRD transitioned from New + NOVA created). */
  landedLast14: JiraIssue[];
  resolvedLast14: JiraIssue[];
  landedPrev14?: JiraIssue[];
  resolvedPrev14?: JiraIssue[];
  /** Map of issueKey → ISO date for CM/OPRD transition FROM "New". NOVA uses created date. */
  transitionDates?: Map<string, string>;
}

export function buildOperationalAnalytics(input: BuildOperationalAnalyticsInput): OperationalAnalytics {
  const {
    transitionDates = new Map(),
  } = input;

  const openIssues = filterDashboardIssues(input.openIssues);
  const limboCandidateIssues = filterDashboardIssues(input.limboCandidateIssues ?? []);
  const openedTodayIssues = filterDashboardIssues(input.openedTodayIssues);
  const closedTodayIssues = filterDashboardIssues(input.closedTodayIssues);
  const landedLast14 = filterDashboardIssues(input.landedLast14);
  const resolvedLast14 = filterDashboardIssues(input.resolvedLast14);
  const landedPrev14 = input.landedPrev14 != null ? filterDashboardIssues(input.landedPrev14) : undefined;
  const resolvedPrev14 = input.resolvedPrev14 != null ? filterDashboardIssues(input.resolvedPrev14) : undefined;

  const open = openIssues.filter((i) => !isDone(i));
  const landedToday = openedTodayIssues.filter(isTechOwnerNovaTeam).length;
  const closedToday = closedTodayIssues.filter(isTechOwnerNovaTeam).length;
  const netChangeToday = landedToday - closedToday;
  const limboIssues = limboCandidateIssues.filter((i) => !isDone(i) && isNovaSprintTodoUnassigned(i));

  const ages = open
    .filter(isTechOwnerNovaTeam)
    .map((i) => getDevAgeDays(i, transitionDates))
    .filter((a) => a >= 0);
  const avgAgeDays = ages.length ? Math.round((ages.reduce((s, a) => s + a, 0) / ages.length) * 10) / 10 : 0;
  const oldestAgeDays = ages.length ? Math.max(...ages) : 0;

  const avgCloseTimeHours = buildAvgCloseTime(resolvedLast14, transitionDates);

  const openNova = open.filter((i) => getProjectKey(i) === 'NOVA').length;
  const openProd = open.length - openNova;

  const kpis: OperationalKpis = {
    openCount: open.length,
    openNova,
    openProd,
    landedToday,
    closedToday,
    netChangeToday,
    avgAgeDays,
    oldestAgeDays,
    avgCloseTimeHours,
    limboCount: limboIssues.length,
  };

  const dayCountsLanded: Record<string, number> = {};
  const dayCountsResolved: Record<string, number> = {};
  for (let i = 0; i < 14; i++) {
    const d = new Date();
    d.setDate(d.getDate() - (13 - i));
    const key = dateStr(d);
    dayCountsLanded[key] = 0;
    dayCountsResolved[key] = 0;
  }
  landedLast14.forEach((issue) => {
    const project = issue.fields?.project?.key;
    let landedDate: string | undefined;
    if (project === 'NOVA') {
      landedDate = issue.fields?.created?.slice(0, 10);
    } else {
      const transDate = transitionDates.get(issue.key);
      landedDate = transDate ? transDate.slice(0, 10) : issue.fields?.created?.slice(0, 10);
    }
    if (landedDate && landedDate in dayCountsLanded) dayCountsLanded[landedDate]++;
  });
  resolvedLast14.filter(isTechOwnerNovaTeam).forEach((issue) => {
    const key = issue.fields?.resolutiondate?.slice(0, 10);
    if (key && key in dayCountsResolved) dayCountsResolved[key]++;
  });
  const flowData: FlowDay[] = Object.keys(dayCountsLanded)
    .sort()
    .map((date) => ({
      date,
      opened: dayCountsLanded[date] ?? 0,
      closed: dayCountsResolved[date] ?? 0,
    }));

  const byComponent: Record<string, { count: number; hasAging: boolean }> = {};
  open.forEach((issue) => {
    if (!isTechOwnerNovaTeam(issue)) return;
    const comps = getComponentNames(issue);
    const age = getDevAgeDays(issue, transitionDates);
    comps.forEach((name) => {
      if (!byComponent[name]) byComponent[name] = { count: 0, hasAging: false };
      byComponent[name].count++;
      if (age > AGING_DAYS_THRESHOLD) byComponent[name].hasAging = true;
    });
  });
  const backlogByComponent: BacklogByComponentItem[] = Object.entries(byComponent)
    .map(([component, { count, hasAging }]) => ({ component, openCount: count, hasAging }))
    .sort((a, b) => b.openCount - a.openCount);

  const byAssignee: Record<string, number> = {};
  open.forEach((issue) => {
    if (!isTechOwnerNovaTeam(issue)) return;
    const name = getTechOwnerName(issue);
    byAssignee[name] = (byAssignee[name] ?? 0) + 1;
  });
  const backlogByAssignee: BacklogByAssigneeItem[] = Object.entries(byAssignee)
    .map(([assigneeName, openCount]) => ({ assigneeName, openCount }))
    .sort((a, b) => b.openCount - a.openCount);

  const nowDate = new Date();
  nowDate.setHours(0, 0, 0, 0);
  const endOfWeek = new Date(nowDate);
  endOfWeek.setDate(nowDate.getDate() + (7 - nowDate.getDay()));
  const endOfNextWeek = new Date(endOfWeek);
  endOfNextWeek.setDate(endOfWeek.getDate() + 7);
  const dueBuckets: Record<string, number> = { Overdue: 0, 'This week': 0, 'Next week': 0, Later: 0, 'No date': 0 };
  open.forEach((issue) => {
    if (!isTechOwnerNovaTeam(issue)) return;
    const raw = issue.fields?.duedate;
    if (!raw) {
      dueBuckets['No date']++;
      return;
    }
    const d = new Date(raw);
    d.setHours(0, 0, 0, 0);
    if (d < nowDate) dueBuckets['Overdue']++;
    else if (d <= endOfWeek) dueBuckets['This week']++;
    else if (d <= endOfNextWeek) dueBuckets['Next week']++;
    else dueBuckets['Later']++;
  });
  const backlogByDueDate: BacklogByDueDateItem[] = [
    { label: 'Overdue', openCount: dueBuckets['Overdue'] },
    { label: 'This week', openCount: dueBuckets['This week'] },
    { label: 'Next week', openCount: dueBuckets['Next week'] },
    { label: 'Later', openCount: dueBuckets['Later'] },
    { label: 'No date', openCount: dueBuckets['No date'] },
  ];

  const componentSet = new Set<string>();
  const matrixMap = new Map<string, number>();
  const nameByAssignee = new Map<string, string>();
  open.forEach((issue) => {
    const aid = getAssigneeKey(issue);
    if (!NOVA_TEAM_ACCOUNT_IDS.has(aid)) return;
    nameByAssignee.set(aid, getAssigneeName(issue));
    getMatrixComponentLabelsForIssue(issue).forEach((comp) => {
      componentSet.add(comp);
      const key = `${aid}|${comp}`;
      matrixMap.set(key, (matrixMap.get(key) ?? 0) + 1);
    });
  });
  const assignees = NOVA_TEAM_ORDERED.map((m) => m.accountId);
  NOVA_TEAM_ORDERED.forEach((m) => {
    if (!nameByAssignee.has(m.accountId)) nameByAssignee.set(m.accountId, m.displayName);
  });
  const components = sortMatrixComponentLabels(Array.from(componentSet));
  const devLoadMatrix: DevLoadMatrixCell[] = [];
  assignees.forEach((assigneeId) => {
    components.forEach((component) => {
      const count = matrixMap.get(`${assigneeId}|${component}`) ?? 0;
      devLoadMatrix.push({
        assigneeId,
        assigneeName: nameByAssignee.get(assigneeId) ?? assigneeId,
        component,
        count,
      });
    });
  });

  const bucketDefs: { label: string; minDays: number; maxDays: number }[] = [
    { label: '0–1d', minDays: 0, maxDays: 1 },
    { label: '2–3d', minDays: 2, maxDays: 3 },
    { label: '4–7d', minDays: 4, maxDays: 7 },
    { label: '8–14d', minDays: 8, maxDays: 14 },
    { label: '15+d', minDays: 15, maxDays: 9999 },
  ];
  const agingBuckets: AgingBucket[] = bucketDefs.map(({ label, minDays, maxDays }) => ({
    label,
    minDays,
    maxDays,
    count: ages.filter((a) => a >= minDays && a <= maxDays).length,
  }));

  const oldest10: OldestTicketRow[] = [...open]
    .filter(isTechOwnerNovaTeam)
    .sort((a, b) => getDevAgeDays(b, transitionDates) - getDevAgeDays(a, transitionDates))
    .slice(0, 10)
    .map((issue) => ({
      key: issue.key,
      summary: issue.fields?.summary ?? '',
      assignee: getAssigneeName(issue),
      component: getComponentNames(issue).join(', '),
      ageDays: getDevAgeDays(issue, transitionDates),
      status: displayStatusName(issue.fields?.status?.name ?? ''),
    }));

  const resolvedByTeam = resolvedLast14.filter(isTechOwnerNovaTeam);
  const throughputRatio =
    landedLast14.length > 0
      ? Math.round((resolvedByTeam.length / landedLast14.length) * 100) / 100
      : 0;

  const riskRawScore = agingBuckets.reduce(
    (sum, bucket, idx) => sum + bucket.count * (DEV1_RISK_BUCKET_WEIGHTS[idx] ?? 0),
    0
  );
  const riskScore = Math.min(
    100,
    Math.round((riskRawScore / DEV1_RISK_MAX_RAW) * 100)
  );

  const agingHotspots = buildAgingHotspots(open, transitionDates);

  const trendVsPrevious14d = buildTrendComparison(
    landedLast14,
    resolvedLast14,
    landedPrev14,
    resolvedPrev14
  );

  const componentActivity = buildComponentActivity(open, openedTodayIssues, landedLast14, transitionDates);
  const teamActivity = buildTeamActivity(open);
  const inProgressTickets = buildInProgressTickets(open, transitionDates);
  const recentlyCompleted = buildRecentlyCompleted(resolvedLast14);
  const requestedTickets = buildRequestedTickets(open, transitionDates);
  const { byProject, byBoardByComponent } = buildByBoardByComponent(open);
  const todayComponentVelocity = buildTodayComponentVelocity(closedTodayIssues, transitionDates);
  const completedByDeveloper = buildCompletedByDeveloperBoard(closedTodayIssues, resolvedLast14);

  return {
    kpis,
    flowData,
    backlogByComponent,
    backlogByAssignee,
    backlogByDueDate,
    devLoadMatrix,
    assignees,
    components,
    agingBuckets,
    oldest10,
    throughputRatio,
    riskScore,
    agingHotspots,
    trendVsPrevious14d,
    componentActivity,
    teamActivity,
    inProgressTickets,
    recentlyCompleted,
    requestedTickets,
    byProject,
    byBoardByComponent,
    todayComponentVelocity,
    completedByDeveloper,
    limboTickets: buildLimboTickets(limboIssues, transitionDates),
  };
}

function buildAgingHotspots(open: JiraIssue[], transitionDates: Map<string, string>): AgingHotspot[] {
  const grouped = new Map<string, { totalAge: number; count: number; component: string; assignee: string }>();
  for (const issue of open) {
    const assignee = getAssigneeName(issue);
    const age = getDevAgeDays(issue, transitionDates);
    for (const comp of getComponentNames(issue)) {
      const key = `${comp}|${assignee}`;
      const entry = grouped.get(key);
      if (entry) {
        entry.totalAge += age;
        entry.count++;
      } else {
        grouped.set(key, { totalAge: age, count: 1, component: comp, assignee });
      }
    }
  }
  return Array.from(grouped.values())
    .map(({ totalAge, count, component, assignee }) => ({
      component,
      assignee,
      avgAgeDays: Math.round((totalAge / count) * 10) / 10,
      count,
    }))
    .sort((a, b) => b.avgAgeDays - a.avgAgeDays)
    .slice(0, DEV1_HOTSPOT_LIMIT);
}

function buildTrendComparison(
  landedLast14: JiraIssue[],
  resolvedLast14: JiraIssue[],
  landedPrev14?: JiraIssue[],
  resolvedPrev14?: JiraIssue[]
): TrendComparison | null {
  if (!landedPrev14 || !resolvedPrev14) return null;
  const prevOpened = landedPrev14.length;
  const prevClosed = resolvedPrev14.filter(isTechOwnerNovaTeam).length;
  const currentClosed = resolvedLast14.filter(isTechOwnerNovaTeam).length;
  return {
    openedDelta: landedLast14.length - prevOpened,
    closedDelta: currentClosed - prevClosed,
    prevOpened,
    prevClosed,
  };
}

/** Hours from board-relevant start → resolution (matches avg close time semantics). */
function getCloseTimeHours(issue: JiraIssue, transitionDates: Map<string, string>): number | null {
  const project = getProjectKey(issue);
  let startDate = issue.fields?.created;
  if (project === 'CM' || project === 'OPRD') {
    startDate = transitionDates.get(issue.key) ?? startDate;
  }
  const closedAt = issue.fields?.resolutiondate ?? issue.fields?.updated ?? null;
  if (!startDate || !closedAt) return null;
  const hours = (new Date(closedAt).getTime() - new Date(startDate).getTime()) / (60 * 60 * 1000);
  return hours >= 0 ? hours : null;
}

function buildAvgCloseTime(resolvedLast14: JiraIssue[], transitionDates: Map<string, string>): number | null {
  const closeTimes: number[] = [];
  for (const issue of resolvedLast14) {
    if (!isTechOwnerNovaTeam(issue)) continue;
    const hours = getCloseTimeHours(issue, transitionDates);
    if (hours != null) closeTimes.push(hours);
  }
  if (closeTimes.length === 0) return null;
  return Math.round((closeTimes.reduce((s, h) => s + h, 0) / closeTimes.length) * 10) / 10;
}

function getMondayYmd(): string {
  return format(startOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd');
}

/** End of “work week” window for this slide: min(today, Friday of this calendar week). */
function getWeekResolutionEndYmd(): string {
  const now = new Date();
  const monday = startOfWeek(now, { weekStartsOn: 1 });
  const friday = addDays(monday, 4);
  const today = startOfDay(now);
  const cap = min([friday, today]);
  return format(cap, 'yyyy-MM-dd');
}

function toCompletedDevRow(issue: JiraIssue): CompletedByDevTicketRow {
  return {
    key: issue.key,
    summary: (issue.fields?.summary ?? '').slice(0, 72),
    project: getProjectKey(issue),
  };
}

function buildCompletedByDeveloperBoard(
  closedToday: JiraIssue[],
  resolvedLast14: JiraIssue[]
): CompletedByDeveloperColumn[] {
  const todayYmd = format(startOfDay(new Date()), 'yyyy-MM-dd');
  const mondayYmd = getMondayYmd();
  const weekEndYmd = getWeekResolutionEndYmd();

  const weekIssues = resolvedLast14.filter((issue) => {
    if (!isTechOwnerNovaTeam(issue)) return false;
    const rd = issue.fields?.resolutiondate?.slice(0, 10);
    if (!rd) return false;
    return rd >= mondayYmd && rd <= weekEndYmd;
  });

  return NOVA_TEAM_ORDERED.map((m) => {
    const todayTickets = closedToday
      .filter((i) => isTechOwnerNovaTeam(i) && getTechOwnerAccountId(i) === m.accountId)
      .map(toCompletedDevRow)
      .sort((a, b) => a.key.localeCompare(b.key));

    const memberWeek = weekIssues.filter((i) => getTechOwnerAccountId(i) === m.accountId);
    const weekTotalCount = memberWeek.length;

    const weekTicketsNonToday = memberWeek
      .filter((i) => i.fields?.resolutiondate?.slice(0, 10) !== todayYmd)
      .map(toCompletedDevRow)
      .sort((a, b) => a.key.localeCompare(b.key));

    const firstName = m.displayName.split(' ')[0] ?? m.displayName;

    return {
      accountId: m.accountId,
      displayName: m.displayName,
      firstName,
      todayTickets,
      weekTicketsNonToday,
      weekTotalCount,
    };
  });
}

function buildTodayComponentVelocity(
  closedToday: JiraIssue[],
  transitionDates: Map<string, string>
): TodayComponentVelocityRow[] {
  type Entry = { key: string; hours: number; techOwner: string };
  const buckets = new Map<string, Entry[]>();

  for (const issue of closedToday) {
    if (!isTechOwnerNovaTeam(issue)) continue;
    const hours = getCloseTimeHours(issue, transitionDates);
    if (hours == null) continue;
    const techOwner = getTechOwnerName(issue);
    const key = issue.key;
    for (const comp of getMatrixComponentLabelsForIssue(issue)) {
      const list = buckets.get(comp) ?? [];
      list.push({ key, hours, techOwner });
      buckets.set(comp, list);
    }
  }

  const labels = sortMatrixComponentLabels(Array.from(buckets.keys()));
  return labels.map((component) => {
    const entries = buckets.get(component) ?? [];
    const hoursOnly = entries.map((e) => e.hours);
    const avgHours =
      hoursOnly.length > 0
        ? Math.round((hoursOnly.reduce((s, h) => s + h, 0) / hoursOnly.length) * 10) / 10
        : null;
    let fastest = entries[0];
    for (const e of entries) {
      if (e.hours < fastest.hours) fastest = e;
    }
    return {
      component,
      completedCount: entries.length,
      avgHours,
      fastestHours: entries.length ? Math.round(fastest.hours * 10) / 10 : null,
      fastestTechOwner: entries.length ? fastest.techOwner : null,
      fastestKey: entries.length ? fastest.key : null,
    };
  });
}

function buildComponentActivity(
  open: JiraIssue[],
  landedToday: JiraIssue[],
  landedLast14: JiraIssue[],
  transitionDates: Map<string, string>
): ComponentActivity[] {
  const map = new Map<string, ComponentActivity>();
  const projectsPerComp = new Map<string, Set<string>>();

  const ensureComp = (name: string) => {
    if (!map.has(name)) {
      map.set(name, { component: name, openCount: 0, landedToday: 0, landedThisWeek: 0, hasAging: false, isNova: false });
      projectsPerComp.set(name, new Set());
    }
    return map.get(name)!;
  };

  const trackProject = (name: string, issue: JiraIssue) => {
    projectsPerComp.get(name)?.add(getProjectKey(issue));
  };

  for (const issue of open) {
    if (!isTechOwnerNovaTeam(issue)) continue;
    const age = getDevAgeDays(issue, transitionDates);
    for (const comp of getComponentNames(issue)) {
      const entry = ensureComp(comp);
      entry.openCount++;
      trackProject(comp, issue);
      if (age > AGING_DAYS_THRESHOLD) entry.hasAging = true;
    }
  }

  for (const issue of landedToday) {
    if (!isTechOwnerNovaTeam(issue)) continue;
    for (const comp of getComponentNames(issue)) {
      ensureComp(comp).landedToday++;
    }
  }

  const now = new Date();
  const startOfWeek = new Date(now);
  startOfWeek.setDate(now.getDate() - now.getDay());
  startOfWeek.setHours(0, 0, 0, 0);
  const weekStart = dateStr(startOfWeek);

  for (const issue of landedLast14) {
    if (!isTechOwnerNovaTeam(issue)) continue;
    const project = issue.fields?.project?.key;
    let landedDate: string | undefined;
    if (project === 'NOVA') {
      landedDate = issue.fields?.created?.slice(0, 10);
    } else {
      const td = transitionDates.get(issue.key);
      landedDate = td ? td.slice(0, 10) : issue.fields?.created?.slice(0, 10);
    }
    if (landedDate && landedDate >= weekStart) {
      for (const comp of getComponentNames(issue)) {
        ensureComp(comp).landedThisWeek++;
      }
    }
  }

  const result = Array.from(map.values());
  for (const entry of result) {
    const projects = projectsPerComp.get(entry.component);
    entry.isNova = projects != null && projects.size === 1 && projects.has('NOVA');
  }
  return result.sort((a, b) => b.openCount - a.openCount);
}

function buildTeamActivity(open: JiraIssue[]): TeamMemberActivity[] {
  return NOVA_CORE_DEVS.map(({ accountId, displayName }) => {
    const myAll = open.filter((i) => i.fields?.assignee?.accountId === accountId);
    const myDevOpen = myAll.filter(isDevResponsible);
    const myInProgress = myAll.filter(isInProgress);
    const myTodo = myAll.filter(isRequestedNotStarted);
    return {
      accountId,
      displayName,
      inProgressCount: myInProgress.length,
      openCount: myDevOpen.length,
      inProgressKeys: myInProgress.map((i) => i.key),
      inProgressSummaries: myInProgress.map((i) => (i.fields?.summary ?? '').trim()),
      inProgressIsBug: myInProgress.map(isIssueBug),
      todoCount: myTodo.length,
      todoKeys: myTodo.map((i) => i.key),
      todoSummaries: myTodo.map((i) => (i.fields?.summary ?? '').trim()),
      todoIsBug: myTodo.map(isIssueBug),
    };
  });
}

function buildInProgressTickets(open: JiraIssue[], transitionDates: Map<string, string>): InProgressTicket[] {
  return open
    .filter((i) => isInProgress(i) && isTechOwnerNovaTeam(i))
    .sort((a, b) => getDevAgeDays(b, transitionDates) - getDevAgeDays(a, transitionDates))
    .slice(0, 20)
    .map((issue) => ({
      key: issue.key,
      summary: issue.fields?.summary ?? '',
      assignee: getAssigneeName(issue),
      component: getDisplayComponentLabel(issue),
      status: displayStatusName(issue.fields?.status?.name ?? ''),
      ageDays: getDevAgeDays(issue, transitionDates),
      project: getProjectKey(issue),
      isBug: isIssueBug(issue),
    }));
}

function buildRecentlyCompleted(resolvedLast14: JiraIssue[]): RecentlyCompletedTicket[] {
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
  const cutoff = dateStr(sevenDaysAgo);

  return resolvedLast14
    .filter((i) => {
      const rd = i.fields?.resolutiondate?.slice(0, 10);
      if (!rd || rd < cutoff) return false;
      return isTechOwnerNovaTeam(i);
    })
    .sort((a, b) => {
      const aDate = a.fields?.resolutiondate ?? '';
      const bDate = b.fields?.resolutiondate ?? '';
      return bDate.localeCompare(aDate);
    })
    .slice(0, 30)
    .map((issue) => ({
      key: issue.key,
      summary: issue.fields?.summary ?? '',
      techOwner: getTechOwnerName(issue),
      component: getDisplayComponentLabel(issue),
      resolvedDate: issue.fields?.resolutiondate?.slice(0, 10) ?? '',
      project: getProjectKey(issue),
      isBug: isIssueBug(issue),
    }));
}

function buildRequestedTickets(open: JiraIssue[], transitionDates: Map<string, string>): RequestedTicket[] {
  return open
    .filter(isRequestedNotStarted)
    .filter(isTechOwnerNovaTeam)
    .sort((a, b) => getDevAgeDays(b, transitionDates) - getDevAgeDays(a, transitionDates))
    .map((issue) => ({
      key: issue.key,
      summary: issue.fields?.summary ?? '',
      techOwner: getTechOwnerName(issue),
      assignee: getAssigneeName(issue),
      component: getDisplayComponentLabel(issue),
      status: displayStatusName(issue.fields?.status?.name ?? ''),
      ageDays: getDevAgeDays(issue, transitionDates),
      project: getProjectKey(issue),
      isBug: isIssueBug(issue),
    }));
}

function buildByBoardByComponent(open: JiraIssue[]): {
  byProject: Record<string, number>;
  byBoardByComponent: Record<string, Record<string, number>>;
} {
  const byProject: Record<string, number> = {};
  const byBoardByComponent: Record<string, Record<string, number>> = {};

  for (const issue of open) {
    if (!isTechOwnerNovaTeam(issue)) continue;
    const project = getProjectKey(issue);
    byProject[project] = (byProject[project] ?? 0) + 1;

    if (!byBoardByComponent[project]) byBoardByComponent[project] = {};
    for (const comp of getComponentNames(issue)) {
      byBoardByComponent[project][comp] = (byBoardByComponent[project][comp] ?? 0) + 1;
    }
  }

  return { byProject, byBoardByComponent };
}

function buildLimboTickets(limboIssues: JiraIssue[], transitionDates: Map<string, string>): LimboTicket[] {
  return limboIssues
    .sort((a, b) => getDevAgeDays(b, transitionDates) - getDevAgeDays(a, transitionDates))
    .map((issue) => ({
      key: issue.key,
      summary: issue.fields?.summary ?? '',
      project: getProjectKey(issue),
      status: displayStatusName(issue.fields?.status?.name ?? ''),
      assignee: getAssigneeName(issue),
      ageDays: getDevAgeDays(issue, transitionDates),
      isNova: getProjectKey(issue) === 'NOVA',
    }));
}
