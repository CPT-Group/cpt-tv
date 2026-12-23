'use client';

import dynamic from 'next/dynamic';
import type { DashboardProps } from '@/types';
import { usePageAutoRefresh } from '@/hooks';
import { getPageReloadInterval, CODE_FREEZE_ENABLED } from '@/constants';
import { ConferenceRoomDashboard } from '@/components/pages/ConferenceRoomDashboard';
import { JackiesOfficeDashboard } from '@/components/pages/JackiesOfficeDashboard';
import { JuliesOfficeDashboard } from '@/components/pages/JuliesOfficeDashboard';
import { FinanceOfficeDashboard } from '@/components/pages/FinanceOfficeDashboard';
import { CodeFreezeOverlay } from '@/components/ui/CodeFreezeOverlay';

const TrevorDashboard = dynamic(
  () => import('@/components/pages/TrevorDashboard').then((m) => m.TrevorDashboard),
  { ssr: false, loading: () => <div className="nova-dashboard-loading flex align-items-center justify-content-center min-h-screen" /> }
);

const DevCornerTwoDashboard = dynamic(
  () => import('@/components/pages/DevCornerTwoDashboard').then((m) => m.DevCornerTwoDashboard),
  { ssr: false, loading: () => <div className="nova-dashboard-loading flex align-items-center justify-content-center min-h-screen" /> }
);

const DevCornerOneDashboard = dynamic(
  () => import('@/components/pages/DevCornerOneDashboard').then((m) => m.DevCornerOneDashboard),
  { ssr: false, loading: () => <div className="nova-dashboard-loading flex align-items-center justify-content-center min-h-screen" /> }
);

export const TVDashboard = ({ roomName }: DashboardProps) => {
  usePageAutoRefresh(getPageReloadInterval());

  if (roomName === 'dev-corner-one') {
    if (CODE_FREEZE_ENABLED) {
      return (
        <CodeFreezeOverlay>
          <DevCornerOneDashboard />
        </CodeFreezeOverlay>
      );
    }
    return <DevCornerOneDashboard />;
  }
  if (roomName === 'dev-corner-two') {
    if (CODE_FREEZE_ENABLED) {
      return (
        <CodeFreezeOverlay>
          <DevCornerTwoDashboard />
        </CodeFreezeOverlay>
      );
    }
    return <DevCornerTwoDashboard />;
  }
  if (roomName === 'conference-room') {
    return <ConferenceRoomDashboard />;
  }
  if (roomName === 'trevor') {
    return <TrevorDashboard />;
  }
  if (roomName === 'jackie') {
    return <JackiesOfficeDashboard />;
  }
  if (roomName === 'julie') {
    return <JuliesOfficeDashboard />;
  }
  if (roomName === 'finance') {
    return <FinanceOfficeDashboard />;
  }
  return null;
};
