'use client';

import { Card } from 'primereact/card';
import { Tag } from 'primereact/tag';
import type { InProgressTicket } from '@/types';
import { useAutoScroll } from '@/hooks';
import { DevCornerSlideHero } from '@/components/ui';
import styles from './DevCornerTwoDashboard.module.scss';

export interface InProgressCardsSlideProps {
  tickets: InProgressTicket[];
}

const statusSeverity = (status: string): 'info' | 'warning' | 'success' => {
  const lower = status.toLowerCase();
  if (lower.includes('review') || lower.includes('qa') || lower.includes('uat')) return 'warning';
  if (lower.includes('done') || lower.includes('complete')) return 'success';
  return 'info';
};

const isNovaTicket = (key: string) => key.startsWith('NOVA-');

export const InProgressCardsSlide = ({ tickets }: InProgressCardsSlideProps) => {
  const scrollRef = useAutoScroll<HTMLDivElement>({ pixelsPerSecond: 12, pauseMs: 3000 });

  return (
    <div className={styles.slideContent}>
      <DevCornerSlideHero
        title="In progress"
        description={
          <>
            <span>CM, OPRD & NOVA · </span>
            <strong>{tickets.length}</strong>
            <span> active</span>
          </>
        }
      />
      <div ref={scrollRef} className={styles.cardGrid}>
        {tickets.map((t) => (
          <Card
            key={t.key}
            className={`${styles.ticketCard} ${
              t.isBug
                ? styles.ticketCardBug
                : isNovaTicket(t.key)
                  ? styles.ticketCardNova
                  : ''
            }`}
          >
            <div className={`${styles.ticketKey} ${isNovaTicket(t.key) ? styles.ticketKeyNova : ''}`}>
              {t.key}
            </div>
            <div className={styles.ticketSummary}>{t.summary}</div>
            <div className={styles.ticketMeta}>
              <Tag value={t.status} severity={statusSeverity(t.status)} />
              <span className={styles.ticketMetaItem}>{t.assignee}</span>
              {t.component && <span className={styles.ticketMetaItem}>{t.component}</span>}
              <span className={styles.ticketMetaItem}>{t.ageDays}d</span>
            </div>
          </Card>
        ))}
        {tickets.length === 0 && (
          <span className={styles.ticketMetaItem}>No tickets in progress</span>
        )}
      </div>
    </div>
  );
};
