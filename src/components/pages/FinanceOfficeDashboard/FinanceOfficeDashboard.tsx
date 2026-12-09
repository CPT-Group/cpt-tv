'use client';

import { BackgroundSlideshow, CornerInfoCard } from '@/components/ui';
import { DASHBOARD_ROSTER } from '@/config/dashboardRoster';
import { FINANCE_BACKGROUND_SLIDES } from '@/constants';
import { useCompletedTodayCount, useSyncedClock } from '@/hooks';
import { useTheme } from '@/providers/ThemeProvider';
import styles from './FinanceOfficeDashboard.module.css';

/**
 * Finance office screen – rotating background from public/backgrounds/office-finance/. The name card comes from the
 * server-only roster (`officeCards.finance`), read at render time after RosterGate applies it; "Finance Office" is
 * only the placeholder. This office has no
 * Jira assignee, so there is no Assigned Tickets card.
 */
export const FinanceOfficeDashboard = () => {
  const { cycleTheme } = useTheme();
  const { completedToday, loading: completedTodayLoading } = useCompletedTodayCount();
  const { timeLabel, dateLabel } = useSyncedClock();
  const { label, name, title } = DASHBOARD_ROSTER.officeCards.finance;

  return (
    <div className={styles.financeDashboardContent}>
      <BackgroundSlideshow
        slides={FINANCE_BACKGROUND_SLIDES}
        dailyRotationKey="finance"
        intervalMs={60000}
        transitionDurationMs={2500}
        transition="fade"
      />
      <div className={styles.cornerWrap}>
        <CornerInfoCard
          name={name || label || 'Finance Office'}
          title={title || 'CPT Group'}
          widgetType="none"
          onActivate={cycleTheme}
        />
      </div>
      <div className={styles.completedWrap}>
        <CornerInfoCard
          name={`Completed Today: ${completedToday.toLocaleString()}`}
          title="NOVA tickets"
          loading={completedTodayLoading}
          widgetType="none"
        />
      </div>
      <div className={styles.clockWrap}>
        <CornerInfoCard
          name={timeLabel}
          title={dateLabel}
          widgetType="none"
        />
      </div>
    </div>
  );
};
