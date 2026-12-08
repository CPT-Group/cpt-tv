'use client';

import { Card } from 'primereact/card';
import { DataTable } from 'primereact/datatable';
import { Column } from 'primereact/column';
import { Tag } from 'primereact/tag';
import type { RecentlyCompletedTicket } from '@/types';
import { useAutoScroll } from '@/hooks';
import { DevCornerSlideHero } from '@/components/ui';
import styles from './DevCornerTwoDashboard.module.scss';

export interface RecentlyCompletedSlideProps {
  tickets: RecentlyCompletedTicket[];
}

const summaryBody = (row: RecentlyCompletedTicket) =>
  row.summary.length > 50 ? row.summary.slice(0, 47) + '…' : row.summary;

const componentBody = (row: RecentlyCompletedTicket) =>
  row.component.length > 14 ? row.component.slice(0, 12) + '…' : row.component;

const dateBody = (row: RecentlyCompletedTicket) => row.resolvedDate.slice(5);

const isNovaTicket = (key: string) => key.startsWith('NOVA-');

export const RecentlyCompletedSlide = ({ tickets }: RecentlyCompletedSlideProps) => {
  const scrollRef = useAutoScroll<HTMLDivElement>({ pixelsPerSecond: 12, pauseMs: 3000 });

  return (
    <div className={styles.slideContent}>
      <DevCornerSlideHero
        title="Recently completed"
        pill="7d"
        description="Completed by Tech Owner · NOVA team"
        trailing={<Tag value={`${tickets.length} items`} severity="success" />}
      />
      <Card className={styles.tableCard}>
        <div ref={scrollRef} className={styles.tableScrollWrap}>
          <DataTable
            value={tickets}
            size="small"
            stripedRows
            showGridlines
            className={styles.completedTable}
            emptyMessage="No recently completed tickets"
            rowClassName={(row: RecentlyCompletedTicket) =>
              row.isBug
                ? styles.tableRowBug
                : isNovaTicket(row.key)
                  ? styles.tableRowNova
                  : ''
            }
          >
            <Column field="key" header="Key" style={{ width: '80px' }} />
            <Column field="summary" header="Summary" body={summaryBody} />
            <Column field="techOwner" header="Completed by" style={{ width: '100px' }} />
            <Column field="component" header="Component" style={{ width: '100px' }} body={componentBody} />
            <Column field="resolvedDate" header="Resolved" style={{ width: '70px' }} body={dateBody} />
            <Column field="project" header="Project" style={{ width: '60px' }} />
          </DataTable>
        </div>
      </Card>
    </div>
  );
};
