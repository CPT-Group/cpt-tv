'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Card } from 'primereact/card';
import { Message } from 'primereact/message';
import { MeterGroup } from 'primereact/metergroup';
import { Skeleton } from 'primereact/skeleton';
import { GITHUB_DEPLOY_STATUS_POLL_INTERVAL_MS } from '@/constants';
import type { GitHubDeployWorkflowStatus } from '@/types/github/GitHubDeployStatus';
import type { DeployLaneSnapshotState } from '@/utils/githubDeployDisplay';
import { deriveEnvironmentSnapshots } from '@/utils/deriveDeployEnvironmentSnapshots';
import { GithubDeployRepoCards } from './GithubDeployRepoCards';
import { useTheme } from '@/providers/ThemeProvider';
import styles from './GithubDeployStatusSlide.module.scss';
import slideStyles from './DevCornerTwoDashboard.module.scss';

type DeployEnvironmentState = 'success' | 'inProgress' | 'queued' | 'failed' | 'noData';

interface DeployLegendValue {
  label: string;
  value: number;
  color: string;
  color1: string;
  color2: string;
  meterTemplate?: (props: MeterTemplateItem, attr?: React.HTMLAttributes<HTMLSpanElement>) => React.ReactNode;
}

interface MeterTemplateItem {
  index: number;
  percentage: number;
  color1?: string;
  color2?: string;
}

interface MeterLabelListProps {
  values?: Array<{
    label?: string | HTMLElement;
    value?: number;
    color?: string;
  }>;
}

/** Map a card lane state (the SAME source the cards render) to a KPI/meter bucket. */
function environmentStateFromLaneState(state: DeployLaneSnapshotState): DeployEnvironmentState {
  switch (state) {
    case 'ok':
      return 'success';
    case 'running':
      return 'inProgress';
    case 'queued':
      return 'queued';
    case 'failed':
    case 'api_error':
      return 'failed';
    // cancelled / idle / na are neutral — never counted as a failure.
    default:
      return 'noData';
  }
}

function summarizeEnvironmentStates(repos: GitHubDeployWorkflowStatus[]): Record<DeployEnvironmentState, number> {
  const totals: Record<DeployEnvironmentState, number> = {
    success: 0,
    inProgress: 0,
    queued: 0,
    failed: 0,
    noData: 0,
  };

  for (const repo of repos) {
    if (repo.isPlaceholder) {
      continue;
    }
    // Count the EXACT per-lane states the CARDS render (deriveEnvironmentSnapshots → laneSnapshots),
    // so the KPI/meter can never disagree with the cards. Previously this re-derived lane state from
    // `recentRuns` (findLatestRunForDeployLane), which surfaced a stale failed run as a phantom KPI
    // "failure" even when every card lane was green (the source of the "Failed 1/18, zero red cards").
    for (const env of deriveEnvironmentSnapshots(repo)) {
      totals[environmentStateFromLaneState(env.state)] += 1;
    }
  }

  return totals;
}

export const GithubDeployStatusSlide = () => {
  const { cycleTheme } = useTheme();
  const [repos, setRepos] = useState<GitHubDeployWorkflowStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/github/deploy-status');
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        repos?: GitHubDeployWorkflowStatus[];
      };
      if (res.status === 503 && data.message?.toLowerCase().includes('missing deploy tokens')) {
        setConfigError(data.message);
        setError(null);
        setRepos([]);
        return;
      }
      if (!res.ok || !data.ok) {
        setError(data.message ?? 'Failed to load deploy status');
        setConfigError(null);
        return;
      }
      setConfigError(null);
      setError(null);
      setRepos(Array.isArray(data.repos) ? data.repos : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
    const id = window.setInterval(() => void fetchStatus(), GITHUB_DEPLOY_STATUS_POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [fetchStatus]);

  const environmentTotals = useMemo(() => summarizeEnvironmentStates(repos), [repos]);
  const trackedEnvironmentSlots = Math.max(
    1,
    environmentTotals.success + environmentTotals.inProgress + environmentTotals.queued + environmentTotals.failed
  );

  const meterValues = useMemo(
    () => [
      {
        label: 'Successful',
        value: environmentTotals.success,
        color: 'var(--green-500)',
        color1: 'var(--green-500)',
        color2: 'var(--green-300)',
      },
      {
        label: 'In Progress',
        value: environmentTotals.inProgress,
        color: 'var(--yellow-500)',
        color1: 'var(--yellow-500)',
        color2: 'var(--yellow-300)',
      },
      {
        label: 'Queued',
        value: environmentTotals.queued,
        color: 'var(--orange-500)',
        color1: 'var(--orange-500)',
        color2: 'var(--orange-300)',
      },
      {
        label: 'Failed',
        value: environmentTotals.failed,
        color: 'var(--red-500)',
        color1: 'var(--red-500)',
        color2: 'var(--red-300)',
      },
    ],
    [environmentTotals.failed, environmentTotals.inProgress, environmentTotals.queued, environmentTotals.success]
  );

  const meterTemplate = useCallback(
    (props: MeterTemplateItem, attr?: React.HTMLAttributes<HTMLSpanElement>) => (
      <span
        {...(attr ?? {})}
        key={props.index}
        style={{
          ...(attr?.style ?? {}),
          background: `linear-gradient(to right, ${props.color1 ?? 'var(--primary-color)'}, ${props.color2 ?? 'var(--primary-color)'})`,
          width: `${props.percentage}%`,
        }}
      />
    ),
    []
  );

  const meterValuesWithTemplate = useMemo(
    () => meterValues.map((item) => ({ ...item, meterTemplate })),
    [meterTemplate, meterValues]
  );

  const meterLabelList = useCallback(
    (props?: MeterLabelListProps) => {
      const values = props?.values ?? [];
      if (values.length === 0) return null;

      return (
        <div className={styles.meterLabelCards}>
          {values.map((item, index) => {
            const labelText = typeof item.label === 'string' ? item.label : 'Status';
            const isThemeHit = labelText === 'Successful';
            const inner = (
              <div className={styles.meterLabelCardInner}>
                <div className={styles.meterLabelTextBlock}>
                  <span className={styles.meterLabelTitle}>{labelText}</span>
                  <span className={styles.meterLabelValue}>
                    {item.value ?? 0} / {trackedEnvironmentSlots}
                  </span>
                </div>
                <span
                  className={styles.meterLabelIcon}
                  style={{ backgroundColor: item.color ?? 'var(--surface-400)' }}
                >
                  <i
                    className={
                      labelText === 'Successful'
                        ? 'pi pi-check-circle'
                        : labelText === 'In Progress'
                          ? 'pi pi-spin pi-spinner'
                          : labelText === 'Queued'
                            ? 'pi pi-clock'
                            : 'pi pi-times-circle'
                    }
                  />
                </span>
              </div>
            );
            return (
              <Card
                key={`${labelText}-${index}`}
                className={`${styles.meterLabelCard}${isThemeHit ? ` ${styles.meterLabelCardThemeHit}` : ''}`}
                {...(isThemeHit
                  ? {
                      onClick: () => cycleTheme(),
                      onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          cycleTheme();
                        }
                      },
                      role: 'button' as const,
                      tabIndex: 0,
                      'aria-label': 'Next visual style',
                    }
                  : {})}
              >
                {inner}
              </Card>
            );
          })}
        </div>
      );
    },
    [cycleTheme, trackedEnvironmentSlots]
  );


  if (loading && repos.length === 0 && !error && !configError) {
    return (
      <div className={slideStyles.slideContent}>
        <div className={styles.skeletonGrid} aria-busy="true" aria-label="Loading deploy status">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className={styles.skeletonCard}>
              <Skeleton width="100%" height="1.25rem" className="mb-2" />
              <Skeleton width="70%" height="0.75rem" className="mb-2" />
              <Skeleton width="100%" height="2.5rem" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (configError) {
    return (
      <div className={slideStyles.slideContent}>
        <Message severity="warn" text={configError} className="w-full m-2" />
      </div>
    );
  }

  if (error && repos.length === 0) {
    return (
      <div className={slideStyles.slideContent}>
        <Message severity="error" text={error} className="w-full m-2" />
      </div>
    );
  }

  return (
    <div className={`${slideStyles.slideContent} ${styles.root}`}>
      {repos.length > 0 && (
        <div className={styles.meterWrap}>
          <MeterGroup
            values={meterValuesWithTemplate}
            max={trackedEnvironmentSlots}
            labelPosition="start"
            labelList={meterLabelList}
          />
        </div>
      )}
      <div className={styles.contentLayout}>
        <div className={styles.cardsPanel}>
          <GithubDeployRepoCards repos={repos} showBranchContext={false} />
        </div>
      </div>
    </div>
  );
};
