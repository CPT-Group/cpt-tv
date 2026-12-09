import { getStore } from '@netlify/blobs';

/**
 * Where the cpt-tv authenticator keeps its state: pending pairing codes, enrolled screens and rate-limit windows.
 *
 * Production uses one Netlify Blobs store, `tv-auth`, with STRONG consistency: an approval written on the phone must be visible
 * to the TV's very next poll, and a revoke must take effect on the next Jira call. Tests swap in {@link createMemoryTvAuthStore}.
 * Server-only (node runtime).
 */
export interface TvAuthStore {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

export const TV_AUTH_STORE_NAME = 'tv-auth';

function createNetlifyTvAuthStore(): TvAuthStore {
  const store = getStore({ name: TV_AUTH_STORE_NAME, consistency: 'strong' });
  return {
    async get<T>(key: string): Promise<T | null> {
      return ((await store.get(key, { type: 'json' })) as T | null) ?? null;
    },
    async set(key: string, value: unknown): Promise<void> {
      await store.setJSON(key, value);
    },
    async delete(key: string): Promise<void> {
      await store.delete(key);
    },
    async list(prefix: string): Promise<string[]> {
      const { blobs } = await store.list({ prefix });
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
let netlify: TvAuthStore | null = null;

export function getTvAuthStore(): TvAuthStore {
  if (override) return override;
  netlify ??= createNetlifyTvAuthStore();
  return netlify;
}

/** Tests only: route every read and write to the given store (null restores the Netlify store). */
export function setTvAuthStoreForTest(store: TvAuthStore | null): void {
  override = store;
}
