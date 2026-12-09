'use client';

import { useEffect, useState } from 'react';

import { applyDashboardRoster, type DashboardRoster } from '@/config/dashboardRoster';

const RETRY_MS = 30_000;
/** A 401 right after a 401-triggered reload means the reload did not help: retry slowly instead of reloading in a loop. */
const RELOAD_GUARD_MS = 60_000;
const RELOAD_KEY = 'cpt-tv:roster-401-reload-at';

let loaded = false;

/**
 * True when this 401 may reload the page: at most once per {@link RELOAD_GUARD_MS}. If sessionStorage is unavailable (blocked or full),
 * reload anyway: the 401 has already cleared the TV cookie, so the reload lands on the pairing screen rather than looping.
 */
function shouldReloadAfter401(): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last <= RELOAD_GUARD_MS) return false;
    window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    return true;
  } catch {
    return true;
  }
}

/**
 * Loads the team roster from the session-checked `/api/roster` and applies it before any dashboard renders. The roster is not in
 * the browser bundle (this repo and its build output are public), so the dashboards wait for it. A 401 means the TV was unpaired: the
 * 401 clears the TV cookie, so a reload lands on the pairing screen. At most one such reload a minute, so a refusal can never loop.
 */
export function RosterGate({ children }: { children: React.ReactNode }): React.JSX.Element | null {
  const [ready, setReady] = useState(loaded);

  useEffect(() => {
    if (loaded) return undefined;
    let cancelled = false;
    let timer: number | undefined;

    const load = async (): Promise<void> => {
      try {
        const res = await fetch('/api/roster', { cache: 'no-store' });
        if (res.status === 401 && shouldReloadAfter401()) {
          window.location.reload();
          return;
        }
        const body = (await res.json()) as { ok?: boolean; roster?: DashboardRoster };
        if (!res.ok || !body.roster) throw new Error(`roster ${String(res.status)}`);
        if (cancelled) return;
        applyDashboardRoster(body.roster);
        loaded = true;
        setReady(true);
      } catch (error) {
        console.error('[RosterGate] could not load the roster; retrying', error instanceof Error ? error.message : 'unknown');
        if (!cancelled) timer = window.setTimeout(() => void load(), RETRY_MS);
      }
    };

    void load();
    return (): void => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  return ready ? <>{children}</> : null;
}
