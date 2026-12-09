/**
 * Jira service-account credentials (server-side only). `JIRA_SERVICE_EMAIL` / `JIRA_SERVICE_TOKEN` are the names to set.
 * LEGACY_* below are a temporary fallback so the board keeps working until the host's env is renamed; delete them then.
 */
const LEGACY_EMAIL_ENV = 'KYLE_EMAIL';
const LEGACY_TOKEN_ENV = 'KYLE_JIRA_TOKEN';

function readEnv(primary: string, legacy: string): string | undefined {
  const value = process.env[primary]?.trim() || process.env[legacy]?.trim();
  return value || undefined;
}

export function getJiraServiceEmail(): string | undefined {
  return readEnv('JIRA_SERVICE_EMAIL', LEGACY_EMAIL_ENV);
}

export function getJiraServiceToken(): string | undefined {
  return readEnv('JIRA_SERVICE_TOKEN', LEGACY_TOKEN_ENV);
}
