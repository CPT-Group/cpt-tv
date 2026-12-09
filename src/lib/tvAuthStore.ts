import { getStore } from '@netlify/blobs';

/**
 * Where the cpt-tv authenticator keeps its state: pending pairing codes, enrolled screens and rate-limit windows.
 *
 * Production uses one Netlify Blobs store, `tv-auth` (other builds use their own, see {@link tvAuthStoreName}), with STRONG consistency, built per request. Pairing needs read-after-write:
 * under eventual consistency a poll can see the device record but not its pending record and expire the pairing (measured on the
 * PR #10 preview, 12/8/2026). The 12/8/2026 production hang most likely came from a store cached across invocations (its Blobs token went
 * stale, every call failed and the client retried for the full 30 s), so the store is now built per request, every Blobs request
 * has a short timeout, and each failure is logged by status (never the token or URL query). Tests swap in {@link createMemoryTvAuthStore}.
 * Server-only (node runtime).
 */
export interface TvAuthStore {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

export const TV_AUTH_STORE_NAME = 'tv-auth';

const NON_PRODUCTION_CONTEXTS = new Set(['deploy-preview', 'branch-deploy', 'dev']);

/**
 * Which Blobs store a build uses. A named store is shared by every deploy of the site, so preview, branch and `netlify dev` builds get their
 * own and cannot see or revoke the live screens. Anything else, including an unknown context, keeps the live store: a wrong guess
 * there would unpair every TV.
 */
export function tvAuthStoreName(context: string | undefined): string {
  return context && NON_PRODUCTION_CONTEXTS.has(context) ? `${TV_AUTH_STORE_NAME}-preview` : TV_AUTH_STORE_NAME;
}

/** Per-request Blobs timeout. The client retries 5xx/429/403 five times, 5 s apart, which alone outlasts the 30 s function limit. */
export const BLOBS_REQUEST_TIMEOUT_MS = 4000;

/** fetch for the Blobs client: aborts after {@link BLOBS_REQUEST_TIMEOUT_MS} and logs non-2xx statuses (host and path only). */
const blobsFetch: typeof fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const where = `${init?.method ?? 'GET'} ${url.host}${url.pathname.replace(/\/[^/]+$/, '/…')}`;
  try {
    const res = await fetch(input, { ...init, signal: AbortSignal.timeout(BLOBS_REQUEST_TIMEOUT_MS) });
    // A 404 on a read is the normal 'no such key' answer, not a failure.
    if (!res.ok && !(res.status === 404 && (init?.method ?? 'GET') === 'GET')) console.error(`tv-auth blobs: ${String(res.status)} ${where}`);
    return res;
  } catch (err) {
    console.error(`tv-auth blobs: ${err instanceof Error ? err.name : 'error'} ${where}`);
    throw err;
  }
};

/** Whole-operation deadline: the client's own retries swallow per-request aborts, so the operation itself must also give up. */
export const BLOBS_OPERATION_TIMEOUT_MS = 8000;

export async function withDeadline<T>(what: string, work: Promise<T>, ms = BLOBS_OPERATION_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      console.error(`tv-auth blobs: ${what} gave up after ${String(ms)} ms`);
      reject(new Error(`tv-auth store ${what} timed out`));
    }, ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function createNetlifyTvAuthStore(): TvAuthStore {
  // TV_DEPLOY_CONTEXT is Netlify's build CONTEXT, written into the bundle by next.config.ts.
  const store = getStore({ name: tvAuthStoreName(process.env.TV_DEPLOY_CONTEXT), consistency: 'strong', fetch: blobsFetch });
  return {
    async get<T>(key: string): Promise<T | null> {
      return ((await withDeadline('get', store.get(key, { type: 'json' }))) as T | null) ?? null;
    },
    async set(key: string, value: unknown): Promise<void> {
      await withDeadline('set', store.setJSON(key, value));
    },
    async delete(key: string): Promise<void> {
      await withDeadline('delete', store.delete(key));
    },
    async list(prefix: string): Promise<string[]> {
      const { blobs } = await withDeadline('list', store.list({ prefix }));
      return blobs.map((b) => b.key);
    },
  };
}

export function createMemoryTvAuthStore(): TvAuthStore & { size(): number } {
  const data = new Map<string, string>();
  return {
    async get<T>(key: string): Promise<T | null> {
      const raw = data.get(key);
      return raw === undefined ? null : (JSON.parse(raw) as T);
    },
    async set(key: string, value: unknown): Promise<void> {
      data.set(key, JSON.stringify(value));
    },
    async delete(key: string): Promise<void> {
      data.delete(key);
    },
    async list(prefix: string): Promise<string[]> {
      return [...data.keys()].filter((k) => k.startsWith(prefix));
    },
    size: () => data.size,
  };
}

let override: TvAuthStore | null = null;

export function getTvAuthStore(): TvAuthStore {
  if (override) return override;
  // Built per call: the runtime injects the Blobs context per request, so a store cached across invocations can hold a stale one.
  return createNetlifyTvAuthStore();
}

/** Tests only: route every read and write to the given store (null restores the Netlify store). */
export function setTvAuthStoreForTest(store: TvAuthStore | null): void {
  override = store;
}
