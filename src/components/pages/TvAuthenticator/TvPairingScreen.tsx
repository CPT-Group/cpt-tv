'use client';

import { useEffect, useState } from 'react';

import styles from './TvAuthenticator.module.scss';

interface StartResponse {
  ok: boolean;
  deviceCode?: string;
  userCode?: string;
  expiresAt?: number;
  interval?: number;
  message?: string;
}

interface PollResponse {
  ok: boolean;
  status?: 'pending' | 'approved' | 'expired';
}

type View = { kind: 'loading' } | { kind: 'code'; userCode: string; expiresAt: number } | { kind: 'error'; message: string };

const RETRY_MS = 15_000;

/** Seconds from a 429's Retry-After header, or null. */
function retryAfterMs(res: Response): number | null {
  const seconds = Number(res.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

const waitMessage = (ms: number): string =>
  `Too many pairing requests from this network. Trying again in ${String(Math.max(1, Math.ceil(ms / 60_000)))} min.`;

/**
 * cpt-tv authenticator, the TV side. Shown (by the middleware) in place of any /tv page on a TV that is not paired. It shows a short
 * code, polls until an admin approves it at /pair, then reloads into the dashboard. Nothing is typed on the TV; a code that expires is
 * replaced by a new one automatically, so a TV left on this screen keeps working.
 */
export function TvPairingScreen({ screen, host }: { screen: string; host: string }): React.JSX.Element {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return (): void => window.clearInterval(tick);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const schedule = (fn: () => void, ms: number): void => {
      if (!cancelled) timer = window.setTimeout(fn, ms);
    };

    const start = async (): Promise<void> => {
      try {
        const res = await fetch('/api/tv-auth/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ screen }),
          cache: 'no-store',
        });
        if (res.status === 429) {
          if (cancelled) return;
          const wait = retryAfterMs(res) ?? 60_000;
          setView({ kind: 'error', message: waitMessage(wait) });
          schedule(() => void start(), wait);
          return;
        }
        const body = (await res.json()) as StartResponse;
        if (cancelled) return;
        if (!res.ok || !body.deviceCode || !body.userCode || !body.expiresAt) {
          setView({ kind: 'error', message: body.message ?? 'Pairing is not available right now.' });
          schedule(() => void start(), RETRY_MS);
          return;
        }
        setView({ kind: 'code', userCode: body.userCode, expiresAt: body.expiresAt });
        const deviceCode = body.deviceCode;
        const intervalMs = (body.interval ?? 5) * 1000;
        const poll = async (): Promise<void> => {
          try {
            const pollRes = await fetch('/api/tv-auth/poll', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ deviceCode }),
              cache: 'no-store',
            });
            if (pollRes.status === 429) {
              // Over the poll limit: keep the code on screen and slow down until the window passes.
              schedule(() => void poll(), retryAfterMs(pollRes) ?? 60_000);
              return;
            }
            const pollBody = (await pollRes.json()) as PollResponse;
            if (cancelled) return;
            if (pollBody.status === 'approved') {
              window.location.reload();
              return;
            }
            if (pollBody.status === 'expired') {
              void start();
              return;
            }
          } catch {
            // A dropped request is retried on the next tick.
          }
          schedule(() => void poll(), intervalMs);
        };
        schedule(() => void poll(), intervalMs);
      } catch {
        if (cancelled) return;
        setView({ kind: 'error', message: 'Cannot reach the server. Retrying.' });
        schedule(() => void start(), RETRY_MS);
      }
    };

    void start();
    return (): void => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [screen]);

  const minutesLeft = view.kind === 'code' ? Math.max(0, Math.ceil((view.expiresAt - now) / 60_000)) : 0;

  return (
    <main className={styles.tvScreen}>
      <h1 className={styles.tvTitle}>cpt-tv authenticator</h1>
      {view.kind === 'loading' && <p className={styles.tvInstruction}>Getting a pairing code…</p>}
      {view.kind === 'error' && <p className={styles.tvInstruction}>{view.message}</p>}
      {view.kind === 'code' && (
        <>
          <p className={styles.tvInstruction}>
            On your phone, go to <span className={styles.tvUrl}>{host}/pair</span> and enter
          </p>
          <div className={styles.tvCode} aria-label={`Pairing code ${view.userCode}`}>
            {view.userCode}
          </div>
          <p className={styles.tvFooter}>
            Screen: {screen} · a new code appears in {minutesLeft} min if this one is not used
          </p>
        </>
      )}
    </main>
  );
}
