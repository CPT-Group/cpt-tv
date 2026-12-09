/**
 * Mappers from analytics (NovaAnalytics, OperationalAnalytics, etc.) to chart data types.
 * Pages get analytics from the store, call the appropriate mapper, and pass result to chart components.
 * Chart components stay presentation-only; they never see raw analytics.
 */

import type { NovaAnalytics, OperationalAnalytics } from '@/types';
import type {
  ByBoardByComponentChartData,
  OpenedClosedFlowChartData,
  HorizontalBarChartData,
  WorkloadByAssigneeChartData,
} from '@/types/charts';
import type { AgingHotspot } from '@/types';

/**
 * Build stacked bar chart data: boards and by-board-by-component counts.
 */
export function toByBoardByComponentChartData(
  analytics: NovaAnalytics | OperationalAnalytics
): ByBoardByComponentChartData {
  const byProject = analytics.byProject ?? {};
  const byBoardByComponent = analytics.byBoardByComponent ?? {};
  const boardKeys = Object.keys(byProject).sort();
  return {
    boardKeys,
    byBoardByComponent,
    byProject,
  };
}

/**
 * Build flow chart data: opened vs closed per day (e.g. last 14 days).
 */
export function toOpenedClosedFlowChartData(
  analytics: OperationalAnalytics
): OpenedClosedFlowChartData {
  const flowData = analytics.flowData;
  return {
    labels: flowData.map((d) => d.date.slice(5)),
    opened: flowData.map((d) => d.opened),
    closed: flowData.map((d) => d.closed),
  };
}

/**
 * Build horizontal bar data for backlog by component (optional color for aging).
 */
export function toBacklogByComponentBarChartData(
  analytics: OperationalAnalytics
): HorizontalBarChartData {
  const items = analytics.backlogByComponent;
  const hasAnyAging = items.some((b) => b.hasAging);
  return {
    labels: items.map((b) => b.component),
    values: items.map((b) => b.openCount),
    colors: hasAnyAging
      ? items.map((b) =>
          b.hasAging ? 'rgba(234, 179, 8, 0.82)' : 'rgba(59, 130, 246, 0.75)'
        )
      : undefined,
  };
}

/**
 * Build horizontal bar data for aging buckets.
 */
/** Aging gradient: green → blue → yellow → orange → red (semantic, universal across themes). */
const AGING_GRADIENT = [
  'rgba(34, 197, 94, 0.75)',
  'rgba(59, 130, 246, 0.75)',
  'rgba(234, 179, 8, 0.82)',
  'rgba(249, 115, 22, 0.75)',
  'rgba(239, 68, 68, 0.75)',
];

export function toAgingBucketsBarChartData(
  analytics: OperationalAnalytics
): HorizontalBarChartData {
  const buckets = analytics.agingBuckets;
  return {
    labels: buckets.map((b) => b.label),
    values: buckets.map((b) => b.count),
    colors: buckets.map((_, i) => AGING_GRADIENT[i % AGING_GRADIENT.length]),
  };
}

/**
 * Build workload-by-assignee chart data (sorted desc by count, with % of total open).
 */
export function toWorkloadByAssigneeChartData(
  analytics: OperationalAnalytics
): WorkloadByAssigneeChartData {
  const sorted = [...analytics.backlogByAssignee].sort(
    (a, b) => b.openCount - a.openCount
  );
  const total = sorted.reduce((sum, item) => sum + item.openCount, 0);
  return {
    labels: sorted.map((a) => a.assigneeName),
    counts: sorted.map((a) => a.openCount),
    percentOfTotal: sorted.map((a) =>
      total > 0 ? Math.round((a.openCount / total) * 1000) / 10 : 0
    ),
  };
}

/**
 * Flatten aging hotspots for presentation: "Component – Assignee" label, avgAgeDays value.
 */
export function toAgingHotspotsBarChartData(
  hotspots: AgingHotspot[]
): HorizontalBarChartData {
  return {
    labels: hotspots.map((h) => `${h.component} – ${h.assignee}`),
    values: hotspots.map((h) => h.avgAgeDays),
  };
}
