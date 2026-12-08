/**
 * Analytics for the operational Jira TV dashboard (today/sprint, flow, load, aging).
 */

export interface OperationalKpis {
  openCount: number;
  /** Open tickets from NOVA project only. */
  openNova: number;
  /** Open tickets from CM + OPRD (production/client work). */
  openProd: number;
  /** Tickets that landed on team today, filtered to NOVA-team attribution only. */
  landedToday: number;
  closedToday: number;
  netChangeToday: number;
  avgAgeDays: number;
  oldestAgeDays: number;
  /** Average hours from created to resolved (last 14d resolved tickets). */
  avgCloseTimeHours: number | null;
  /** Open tickets not attributed to any NOVA team member (no tech owner + non-NOVA/unassigned). */
  limboCount: number;
}

export interface FlowDay {
  date: string; // YYYY-MM-DD
  opened: number;
  closed: number;
}

export interface BacklogByComponentItem {
  component: string;
  openCount: number;
  hasAging: boolean; // any ticket > 7 days
}

export interface BacklogByAssigneeItem {
  assigneeName: string;
  openCount: number;
}

export interface BacklogByDueDateItem {
  label: string;
  openCount: number;
}

export interface DevLoadMatrixCell {
  assigneeId: string;
  assigneeName: string;
  component: string;
  count: number;
}

export interface AgingBucket {
  label: string;
  minDays: number;
  maxDays: number;
  count: number;
}

export interface OldestTicketRow {
  key: string;
  summary: string;
  assignee: string;
  component: string;
  ageDays: number;
  status: string;
}

/** Per-component breakdown with time-based activity counts. */
export interface ComponentActivity {
  component: string;
  openCount: number;
  landedToday: number;
  landedThisWeek: number;
  hasAging: boolean;
  /** True when all contributing tickets are from the NOVA project (no CM/OPRD). */
  isNova: boolean;
}

/** Per-NOVA-team-member activity summary. */
export interface TeamMemberActivity {
  accountId: string;
  displayName: string;
  inProgressCount: number;
  openCount: number;
  /** Issue keys currently in progress for this member. */
  inProgressKeys: string[];
  /** Summaries of in-progress tickets (for display). */
  inProgressSummaries: string[];
  /** Per-ticket: true when the issue type is Bug or Bug Sub-Task. */
  inProgressIsBug: boolean[];
  /** To Do / not-yet-started tickets (rendered after in-progress chips). */
  todoCount: number;
  todoKeys: string[];
  todoSummaries: string[];
  todoIsBug: boolean[];
}

/** In-progress ticket for company-facing card display. */
export interface InProgressTicket {
  key: string;
  summary: string;
  assignee: string;
  component: string;
  status: string;
  ageDays: number;
  project: string;
  isBug: boolean;
}

/** Recently completed ticket for company-facing display. Uses Tech Owner, not assignee. */
export interface RecentlyCompletedTicket {
  key: string;
  summary: string;
  /** Tech Owner – the dev who actually did the work (not the CM who approved). */
  techOwner: string;
  component: string;
  resolvedDate: string;
  project: string;
  isBug: boolean;
}

/** Ticket that has been requested but not yet started by a developer. */
export interface RequestedTicket {
  key: string;
  summary: string;
  /** Tech Owner (who should do the work); distinct from assignee while ticket is in queue. */
  techOwner: string;
  assignee: string;
  component: string;
  status: string;
  ageDays: number;
  project: string;
  isBug: boolean;
}

export interface AgingHotspot {
  component: string;
  assignee: string;
  avgAgeDays: number;
  count: number;
}

export interface TrendComparison {
  openedDelta: number;
  closedDelta: number;
  prevOpened: number;
  prevClosed: number;
}

/** Ticket line for “completions by developer” board (slide 6). */
export interface CompletedByDevTicketRow {
  key: string;
  summary: string;
  project: string;
}

/** One developer column: today + rest of work week (Mon–Fri), no extra Jira calls. */
export interface CompletedByDeveloperColumn {
  accountId: string;
  displayName: string;
  firstName: string;
  todayTickets: CompletedByDevTicketRow[];
  /** Mon–Fri this week, excluding today, so lists do not duplicate. */
  weekTicketsNonToday: CompletedByDevTicketRow[];
  /** Resolutions Mon–Fri in range (includes today). */
  weekTotalCount: number;
}

/** Per-component rollup for tickets resolved today (CM + OPRD + NOVA), NOVA team tech owners only. */
export interface TodayComponentVelocityRow {
  component: string;
  /** Tickets in this component bucket (same issue may count in multiple components). */
  completedCount: number;
  /** Average hours from board start → resolved. */
  avgHours: number | null;
  /** Shortest cycle time in this bucket today. */
  fastestHours: number | null;
  /** Tech owner on the fastest ticket. */
  fastestTechOwner: string | null;
  fastestKey: string | null;
}

/** Active ticket not attributed to any NOVA team member — unassigned or owned by non-team. */
export interface LimboTicket {
  key: string;
  summary: string;
  project: string;
  status: string;
  assignee: string;
  ageDays: number;
  isNova: boolean;
}

export interface OperationalAnalytics {
  kpis: OperationalKpis;
  flowData: FlowDay[];
  backlogByComponent: BacklogByComponentItem[];
  backlogByAssignee: BacklogByAssigneeItem[];
  backlogByDueDate: BacklogByDueDateItem[];
  devLoadMatrix: DevLoadMatrixCell[];
  assignees: string[];
  components: string[];
  agingBuckets: AgingBucket[];
  oldest10: OldestTicketRow[];
  /** Closed / opened ratio over 14-day window (> 1 = closing faster than opening). */
  throughputRatio: number;
  /** 0–100 weighted score from aging buckets; higher = more risk. */
  riskScore: number;
  /** Top 5 component+assignee combos with worst average age. */
  agingHotspots: AgingHotspot[];
  /** Current 14d vs previous 14d opened/closed comparison (null until prev-14d data is fetched). */
  trendVsPrevious14d: TrendComparison | null;
  /** Per-component activity (open + today + this week). */
  componentActivity: ComponentActivity[];
  /** NOVA team member activity summaries (Dev 1). */
  teamActivity: TeamMemberActivity[];
  /** Tickets currently in progress across all projects (Dev 2 cards). */
  inProgressTickets: InProgressTicket[];
  /** Tickets resolved in last 7 days (Dev 2 table). */
  recentlyCompleted: RecentlyCompletedTicket[];
  /** Tickets requested but not yet started by dev team (Dev 2 slide). */
  requestedTickets: RequestedTicket[];
  /** Open count per project key (e.g. { CM: 24, OPRD: 15, NOVA: 19 }). */
  byProject: Record<string, number>;
  /** Open count per project per component (e.g. { CM: { 'Weekly Reports': 5, ... }, ... }). */
  byBoardByComponent: Record<string, Record<string, number>>;
  /** Resolved today, grouped by component — avg and fastest cycle time (NOVA team tech owners). */
  todayComponentVelocity: TodayComponentVelocityRow[];
  /** Tech owner–grouped completions for Dev 2 slide 6 (today + week Mon–Fri from same store fetch). */
  completedByDeveloper: CompletedByDeveloperColumn[];
  /** Active tickets not attributed to any NOVA team member (for Limbo KPI and future table). */
  limboTickets: LimboTicket[];
}
