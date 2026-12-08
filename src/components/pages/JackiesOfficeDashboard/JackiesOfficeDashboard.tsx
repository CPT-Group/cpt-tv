'use client';

import { AssignedTicketsCornerCard, BackgroundSlideshow, CornerInfoCard } from '@/components/ui';
import { JACKIES_BACKGROUND_SLIDES, JIRA_OFFICE_JACKIE_ACCOUNT_ID } from '@/constants';
import { useAssignedJiraTickets, useCompletedTodayCount, useSyncedClock } from '@/hooks';
import { useTheme } from '@/providers/ThemeProvider';
import styles from './JackiesOfficeDashboard.module.css';

/**
 * Jackie's Office dashboard – rotating background from
 * public/backgrounds/office-florals/ (a new daily subset each day). Floating corner card with name/title.
 */
export const JackiesOfficeDashboard = () => {
  const { cycleTheme } = useTheme();
  const { completedToday, loading: completedTodayLoading } = useCompletedTodayCount();
  const { tickets: assignedTickets, loading: assignedTicketsLoading } =
    useAssignedJiraTickets(JIRA_OFFICE_JACKIE_ACCOUNT_ID);
  const { timeLabel, dateLabel } = useSyncedClock();

  return (
    <div className={styles.jackiesDashboardContent}>
      <BackgroundSlideshow
        slides={JACKIES_BACKGROUND_SLIDES}
        dailyRotationKey="jackie"
        intervalMs={60000}
        transitionDurationMs={2500}
        transition="fade"
      />
      <div className={styles.cornerWrap}>
        <CornerInfoCard
          name="Jackie"
          title="Vice President, Operations"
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
