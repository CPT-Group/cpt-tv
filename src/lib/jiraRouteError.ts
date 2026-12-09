import { getJiraServiceToken } from '@/lib/jiraCredentials';

/**
 * What a Jira route does when its request fails: the caller gets one fixed sentence, and Jira's own text stays
 * in the server log, with email addresses and token-shaped strings removed.
 */
export const JIRA_ROUTE_ERROR_MESSAGE = 'Jira request failed.';

const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Atlassian API tokens, Basic and Bearer values, and any other long unbroken credential-shaped run. */
const TOKEN_SHAPED = /ATATT[A-Za-z0-9_=+/-]+|\b(?:Basic|Bearer)\s+[A-Za-z0-9_.=+/-]{8,}|[A-Za-z0-9_+/=-]{40,}/g;
const LOG_DETAIL_LIMIT = 500;

function withoutSecrets(text: string): string {
  const configured = getJiraServiceToken();
  const known = configured ? text.split(configured).join('<token>') : text;
  return known.replace(TOKEN_SHAPED, '<token>').replace(EMAIL_ADDRESS, '<email>');
}

export function logJiraRouteError(route: 'search' | 'transitions' | 'worklogs-today', error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`[jira/${route}] request failed: ${withoutSecrets(detail).slice(0, LOG_DETAIL_LIMIT)}`);
}
