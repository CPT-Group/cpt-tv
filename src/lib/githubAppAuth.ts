import { createPrivateKey, type KeyObject } from 'node:crypto';
import { SignJWT, importPKCS8 } from 'jose';

/**
 * GitHub App installation-token helper for server-side deploy-status (and similar) calls.
 *
 * Env:
 * - `GITHUB_APP_ID` — numeric App ID
 * - `GITHUB_APP_INSTALLATION_ID` — org install ID (URL …/installations/<id>)
 * - `GITHUB_APP_PRIVATE_KEY` — PEM (raw, `\n`-escaped, or base64 of the PEM)
 *
 * Every token is minted DOWN-SCOPED: the caller names the repositories and the read permissions it
 * needs, and GitHub issues a token with exactly those, whatever the App itself is granted. So widening
 * the App later can never widen what this site holds. If GitHub answers with more than was asked for,
 * the token is refused (fail closed).
 */

const GITHUB_API_VERSION = '2022-11-28';
const USER_AGENT = 'cpt-tv';

/** Installation tokens last ~1h; refresh a few minutes early. */
const INSTALLATION_TOKEN_TTL_MS = 55 * 60_000;

/** The only permission level this site ever requests. */
export type GitHubAppReadPermission = 'read';

/** What a minted token may touch: named repositories (same owner as the installation) and read permissions. */
export interface GitHubAppTokenScope {
  repositories: readonly string[];
  permissions: Readonly<Record<string, GitHubAppReadPermission>>;
}

export interface InstallationTokenRequestBody {
  repositories: string[];
  permissions: Record<string, GitHubAppReadPermission>;
}

interface CachedInstallationToken {
  token: string;
  expiresAtMs: number;
}

/** Keyed by the request body, so two scopes never share a token. */
const cachedInstallationTokens = new Map<string, CachedInstallationToken>();

/** Test hook: forget every cached token. */
export function clearGitHubAppTokenCache(): void {
  cachedInstallationTokens.clear();
}

/**
 * Validates a scope and returns the POST body for `/app/installations/{id}/access_tokens`.
 * Throws on an empty repository list (GitHub would treat "no list" as every repository) or on any
 * permission that is not `read`.
 */
export function buildInstallationTokenRequestBody(scope: GitHubAppTokenScope): InstallationTokenRequestBody {
  const repositories = [...new Set(scope.repositories.map((repo) => repo.trim()))].filter(Boolean).sort();
  if (repositories.length === 0) {
    throw new Error('GitHub App token scope must name at least one repository');
  }
  const permissionNames = Object.keys(scope.permissions).sort();
  if (permissionNames.length === 0) {
    throw new Error('GitHub App token scope must name at least one permission');
  }
  const permissions: Record<string, GitHubAppReadPermission> = {};
  for (const name of permissionNames) {
    if (scope.permissions[name] !== 'read') {
      throw new Error(`GitHub App token scope may only request read access (got ${name})`);
    }
    permissions[name] = 'read';
  }
  return { repositories, permissions };
}

/** What GitHub says the minted token covers. */
export interface InstallationTokenGrant {
  permissions?: Record<string, string>;
  repository_selection?: string;
  repositories?: { name?: string }[];
}

/**
 * Throws unless the token GitHub minted is within the request: only requested permissions, all `read`,
 * repository selection `selected`, and only requested repositories.
 */
export function assertGrantedWithinScope(grant: InstallationTokenGrant, requested: InstallationTokenRequestBody): void {
  assertGrantedPermissionsWithinScope(grant.permissions, requested);
  if (grant.repository_selection !== 'selected') {
    throw new Error(
      `GitHub App installation token is not limited to named repositories (${grant.repository_selection ?? 'missing'})`
    );
  }
  if (!Array.isArray(grant.repositories) || grant.repositories.length === 0) {
    throw new Error('GitHub App installation token response missing repositories');
  }
  for (const repo of grant.repositories) {
    if (typeof repo?.name !== 'string' || !requested.repositories.includes(repo.name)) {
      throw new Error(`GitHub App installation token covers a repository that was not requested (${repo?.name ?? '?'})`);
    }
  }
}

/** Throws unless every permission GitHub granted was requested, at `read`. */
export function assertGrantedPermissionsWithinScope(
  granted: Record<string, string> | undefined,
  requested: InstallationTokenRequestBody
): void {
  if (!granted || typeof granted !== 'object') {
    throw new Error('GitHub App installation token response missing permissions');
  }
  for (const [name, level] of Object.entries(granted)) {
    if (requested.permissions[name] !== 'read' || level !== 'read') {
      throw new Error(`GitHub App installation token carries more than requested (${name}: ${level})`);
    }
  }
}

export function hasGitHubAppConfig(): boolean {
  return Boolean(
    process.env.GITHUB_APP_ID?.trim() &&
      process.env.GITHUB_APP_INSTALLATION_ID?.trim() &&
      process.env.GITHUB_APP_PRIVATE_KEY?.trim()
  );
}

/** Normalize PEM from Netlify-style single-line / base64 env values. */
export function normalizeGitHubAppPrivateKey(raw: string): string {
  let value = raw.trim();
  if (
    !value.includes('BEGIN') &&
    /^[A-Za-z0-9+/=\s]+$/.test(value) &&
    value.replace(/\s+/g, '').length % 4 === 0
  ) {
    try {
      const decoded = Buffer.from(value.replace(/\s+/g, ''), 'base64').toString('utf8');
      if (decoded.includes('BEGIN')) value = decoded.trim();
    } catch {
      // keep original
    }
  }
  value = value.replace(/\\n/g, '\n');
  if (!value.endsWith('\n')) value = `${value}\n`;
  return value;
}

async function loadPrivateKey(pem: string): Promise<KeyObject | CryptoKey> {
  // PKCS#1 (BEGIN RSA PRIVATE KEY) → Node KeyObject; PKCS#8 → jose importPKCS8.
  if (pem.includes('BEGIN RSA PRIVATE KEY')) {
    return createPrivateKey(pem);
  }
  return importPKCS8(pem, 'RS256');
}

async function createAppJwt(appId: string, privateKeyPem: string): Promise<string> {
  const key = await loadPrivateKey(privateKeyPem);
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuedAt(now - 60)
    .setExpirationTime(now + 9 * 60)
    .setIssuer(appId)
    .sign(key);
}

/**
 * Returns a short-lived installation access token limited to `scope` (cached ~55m per scope).
 * Throws if App env is missing, GitHub rejects the JWT / install / scope (422 when the App lacks a
 * requested permission or repository), or the token comes back wider than requested.
 */
export async function getGitHubAppInstallationToken(scope: GitHubAppTokenScope): Promise<string> {
  const requestBody = buildInstallationTokenRequestBody(scope);
  const cacheKey = JSON.stringify(requestBody);
  const now = Date.now();
  const cached = cachedInstallationTokens.get(cacheKey);
  if (cached && cached.expiresAtMs > now) {
    return cached.token;
  }

  const appId = process.env.GITHUB_APP_ID?.trim();
  const installationId = process.env.GITHUB_APP_INSTALLATION_ID?.trim();
  const privateKeyRaw = process.env.GITHUB_APP_PRIVATE_KEY?.trim();
  if (!appId || !installationId || !privateKeyRaw) {
    throw new Error(
      'Missing GitHub App config (set GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY)'
    );
  }

  const jwt = await createAppJwt(appId, normalizeGitHubAppPrivateKey(privateKeyRaw));
  const res = await fetch(
    `https://api.github.com/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
      cache: 'no-store',
    }
  );

  if (!res.ok) {
    const text = await res.text();
    cachedInstallationTokens.delete(cacheKey);
    throw new Error(
      `GitHub App installation token failed (${res.status})${text ? `: ${text.slice(0, 160)}` : ''}`
    );
  }

  const data = (await res.json()) as InstallationTokenGrant & { token?: string; expires_at?: string };
  if (typeof data.token !== 'string' || data.token.length === 0) {
    throw new Error('GitHub App installation token response missing token');
  }
  assertGrantedWithinScope(data, requestBody);

  const expiresAtMs =
    typeof data.expires_at === 'string' && data.expires_at
      ? Date.parse(data.expires_at) - 2 * 60_000
      : now + INSTALLATION_TOKEN_TTL_MS;

  cachedInstallationTokens.set(cacheKey, {
    token: data.token,
    expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : now + INSTALLATION_TOKEN_TTL_MS,
  });
  return data.token;
}
