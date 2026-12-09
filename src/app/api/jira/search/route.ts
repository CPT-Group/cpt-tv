import { NextRequest } from 'next/server';
import { JIRA_ROUTE_ERROR_MESSAGE, logJiraRouteError } from '@/lib/jiraRouteError';
import { searchIssues } from '@/services/api/jiraService';
import { resolveJiraNamedSearch } from '@/services/jira/namedQueries';
import { toDisplayIssue } from '@/services/jira/displayIssue';
import { requireTvSession } from '@/lib/tvAccessServer';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/jira/search?query=<name>[&maxResults=<n>][&fields=a,b][&<declared param>=<value>]
 *
 * Runs ONE server-defined named query (src/services/jira/namedQueries.ts). Raw `jql`, unknown
 * names, undeclared parameters and fields outside the allowlist are refused with 400 before any
 * Jira call is made.
 */
export async function GET(request: NextRequest) {
  const denied = await requireTvSession(request);
  if (denied) return denied;

  const { searchParams } = new URL(request.url);
  const resolved = resolveJiraNamedSearch(searchParams);
  if (!resolved.ok) {
    return Response.json({ success: false, message: resolved.message }, { status: 400 });
  }

  try {
    const result = await searchIssues({
      jql: resolved.jql,
      maxResults: resolved.maxResults,
      fields: resolved.fields,
    });

    // Only the display fields leave the server (services/jira/displayIssue.ts). A public GET has no side effect: the Teams impediment
    // alert that used to be posted from here was removed (it was never configured in production).
    return Response.json({ success: true, ...result, issues: result.issues.map(toDisplayIssue) });
  } catch (error) {
    logJiraRouteError('search', error);
    return Response.json({ success: false, message: JIRA_ROUTE_ERROR_MESSAGE }, { status: 500 });
  }
}
