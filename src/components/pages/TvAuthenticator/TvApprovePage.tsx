'use client';

import { useSearchParams } from 'next/navigation';
import { Button } from 'primereact/button';
import { InputText } from 'primereact/inputtext';
import { Message } from 'primereact/message';
import { Password } from 'primereact/password';
import { useCallback, useEffect, useState } from 'react';

import styles from './TvAuthenticator.module.scss';

interface SessionState {
  configured: boolean;
  admin: boolean;
}

interface Pending {
  userCode: string;
  screen: string;
  expiresAt: number;
}

interface EnrolledScreen {
  id: string;
  name?: string;
  screen: string;
  approvedAt: number;
  lastSeen?: number;
}

interface ApiBody {
  ok: boolean;
  message?: string;
}

const CODE_CHARS = 6;

async function callApi<T extends ApiBody>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(url, { cache: 'no-store', ...init });
  let body: T;
  try {
    body = (await res.json()) as T;
  } catch {
    body = { ok: false, message: `Request failed (${String(res.status)}).` } as T;
  }
  return { status: res.status, body };
}

const postJson = (url: string, payload: unknown): Promise<{ status: number; body: ApiBody }> =>
  callApi(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });

const formatDate = (ms: number): string => new Date(ms).toLocaleString();

/**
 * cpt-tv authenticator, the phone side (/pair). An admin signs in once with TV_ADMIN_KEY (pasted from a password manager), then
 * approves the code a TV is showing. The same page lists every paired TV and can revoke one.
 */
export function TvApprovePage(): React.JSX.Element {
  const searchParams = useSearchParams();
  const [session, setSession] = useState<SessionState | null>(null);
  const [adminKey, setAdminKey] = useState('');
  const [code, setCode] = useState(() => (searchParams.get('c') ?? '').toUpperCase());
  const [pending, setPending] = useState<Pending | null>(null);
  const [name, setName] = useState('');
  const [screens, setScreens] = useState<EnrolledScreen[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSession = useCallback(async (): Promise<void> => {
    const { body } = await callApi<ApiBody & SessionState>('/api/tv-auth/admin/session');
    setSession({ configured: body.configured, admin: body.admin });
  }, []);

  const loadScreens = useCallback(async (): Promise<void> => {
    const { body } = await callApi<ApiBody & { screens?: EnrolledScreen[] }>('/api/tv-auth/admin/screens');
    if (body.ok) setScreens(body.screens ?? []);
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    if (session?.admin) void loadScreens();
  }, [session?.admin, loadScreens]);

  const signIn = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const { body } = await postJson('/api/tv-auth/admin/login', { key: adminKey });
    setBusy(false);
    if (!body.ok) {
      setError(body.message ?? 'Sign-in failed.');
      return;
    }
    setAdminKey('');
    await loadSession();
  };

  const signOut = async (): Promise<void> => {
    await postJson('/api/tv-auth/admin/logout', {});
    setPending(null);
    setScreens([]);
    await loadSession();
  };

  const findTv = useCallback(async (value: string): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const { body } = await callApi<ApiBody & { pending?: Pending }>(`/api/tv-auth/admin/pending?code=${encodeURIComponent(value)}`);
    setBusy(false);
    if (!body.ok || !body.pending) {
      setPending(null);
      setError(body.message ?? 'No TV is waiting with that code.');
      return;
    }
    setPending(body.pending);
    setName(body.pending.screen);
  }, []);

  useEffect(() => {
    if (session?.admin && code.replace(/[\s-]/g, '').length === CODE_CHARS) void findTv(code);
    // Only when the code is first complete or the session arrives; findTv is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.admin]);

  const approve = async (): Promise<void> => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    const { body } = await postJson('/api/tv-auth/admin/approve', { code: pending.userCode, name });
    setBusy(false);
    if (!body.ok) {
      setError(body.message ?? 'Approve failed.');
      return;
    }
    setNotice(`Approved "${name || pending.screen}". The TV opens its dashboard within a few seconds.`);
    setPending(null);
    setCode('');
    await loadScreens();
  };

  const revoke = async (screen: EnrolledScreen): Promise<void> => {
    if (!window.confirm(`Unpair "${screen.name ?? screen.screen}"? That TV will show a new pairing code.`)) return;
    const { body } = await postJson('/api/tv-auth/admin/revoke', { id: screen.id });
    if (!body.ok) setError(body.message ?? 'Revoke failed.');
    await loadScreens();
  };

  const onCodeChange = (value: string): void => {
    const next = value.toUpperCase();
    setCode(next);
    setPending(null);
    if (next.replace(/[\s-]/g, '').length === CODE_CHARS) void findTv(next);
  };

  return (
    <main className={styles.phonePage}>
      <div className={styles.phoneCard}>
        <h1 className={styles.phoneTitle}>cpt-tv authenticator</h1>
        {error && <Message severity="error" text={error} />}
        {notice && <Message severity="success" text={notice} />}

        {session === null && <p className={styles.muted}>Loading…</p>}

        {session && !session.configured && (
          <Message severity="error" text="TV access is not configured on this site." />
        )}

        {session?.configured && !session.admin && (
          <form
            className={styles.field}
            onSubmit={(e) => {
              e.preventDefault();
              void signIn();
            }}
          >
            <label htmlFor="tv-admin-key">Admin key</label>
            <Password
              inputId="tv-admin-key"
              value={adminKey}
              onChange={(e) => setAdminKey(e.target.value)}
              feedback={false}
              toggleMask
              autoComplete="current-password"
              inputStyle={{ width: '100%' }}
              style={{ width: '100%' }}
            />
            <Button type="submit" label="Sign in" loading={busy} disabled={adminKey.length === 0} />
            <span className={styles.muted}>Paste it from your password manager. This phone stays signed in for 90 days.</span>
          </form>
        )}

        {session?.admin && (
          <>
            <div className={styles.field}>
              <label htmlFor="tv-code">Code on the TV</label>
              <InputText
                id="tv-code"
                className={styles.codeInput}
                value={code}
                onChange={(e) => onCodeChange(e.target.value)}
                placeholder="K7P-4QX"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={9}
              />
            </div>

            {pending && (
              <div className={styles.field}>
                <span>
                  A TV on <strong>/tv/{pending.screen}</strong> is waiting with code <strong>{pending.userCode}</strong>.
                </span>
                <label htmlFor="tv-name">Name this TV</label>
                <InputText
                  id="tv-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="dev-corner-one"
                  maxLength={40}
                  autoComplete="off"
                />
                <Button label="Approve" icon="pi pi-check" onClick={() => void approve()} loading={busy} />
              </div>
            )}

            <h2 className={styles.phoneTitle}>Paired TVs</h2>
            {screens.length === 0 && <p className={styles.muted}>None yet.</p>}
            <ul className={styles.screenList}>
              {screens.map((s) => (
                <li key={s.id} className={styles.screenRow}>
                  <span>
                    {s.name ?? s.screen}
                    <br />
                    <span className={styles.muted}>
                      /tv/{s.screen} · last seen {formatDate(s.lastSeen ?? s.approvedAt)}
                    </span>
                  </span>
                  <Button label="Revoke" severity="danger" outlined size="small" onClick={() => void revoke(s)} />
                </li>
              ))}
            </ul>

            <Button label="Sign out" severity="secondary" text onClick={() => void signOut()} />
          </>
        )}
      </div>
    </main>
  );
}
