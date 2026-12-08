'use client';

import { useEffect } from 'react';

const CHECK_EVERY_MS = 5 * 60 * 1000;

/**
 * cpt-tv authenticator: a paired TV checks now and then that it is still paired. If its screen was revoked at /pair, the status route
 * clears the cookie and this reloads the page, so the TV shows a pairing code instead of a dashboard with empty Jira widgets.
 */
export function TvSessionWatch(): null {
  useEffect(() => {
    const check = async (): Promise<void> => {
      try {
        const res = await fetch('/api/tv-auth/status', { cache: 'no-store' });
        if (res.status === 401) window.location.reload();
      } catch {
        // Offline for a moment: check again next time.
      }
    };
    const timer = window.setInterval(() => void check(), CHECK_EVERY_MS);
    return (): void => window.clearInterval(timer);
  }, []);
  return null;
}
