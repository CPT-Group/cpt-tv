'use client';

import { AssignedTicketsCornerCard, BackgroundSlideshow, CornerInfoCard } from '@/components/ui';
import { JIRA_OFFICE_JULIE_ACCOUNT_ID, JULIES_BACKGROUND_SLIDES } from '@/constants';
import { useAssignedJiraTickets, useCompletedTodayCount, useSyncedClock } from '@/hooks';
import { useTheme } from '@/providers/ThemeProvider';
import styles from './JuliesOfficeDashboard.module.css';

/**
 * Julie's Office dashboard – rotating unicorn-themed background from
 * public/backgrounds/office-unicorns/ (a new daily subset each day). Floating corner card with name/title; widgetType supports weather/cpt later.
 */
export const JuliesOfficeDashboard = () => {
  const { cycleTheme } = useTheme();
  const { completedToday, loading: completedTodayLoading } = useCompletedTodayCount();
  const { tickets: assignedTickets, loading: assignedTicketsLoading } =
    useAssignedJiraTickets(JIRA_OFFICE_JULIE_ACCOUNT_ID);
  const { timeLabel, dateLabel } = useSyncedClock();

  return (
    <div className={styles.juliesDashboardContent}>
      <BackgroundSlideshow
        slides={JULIES_BACKGROUND_SLIDES}
        dailyRotationKey="julie"
        intervalMs={60000}
        transitionDurationMs={2500}
        transition="fade"
      />
      <div className={styles.cornerWrap}>
        <CornerInfoCard
          name="Julie Green"
          title="CPT President & Unicorn Expert"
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
      {(assignedTicketsLoading || assignedTickets.length > 0) && (
        <div className={styles.assignedWrap}>
          <AssignedTicketsCornerCard
            title="Assigned Tickets"
            tickets={assignedTickets}
            loading={assignedTicketsLoading}
          />
        </div>
      )}
    </div>
  );
};
