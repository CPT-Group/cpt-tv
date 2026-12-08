import { NextResponse } from 'next/server';
import { getWorklogsToday } from '@/services/api/jiraService';
import { NOVA_TEAM_ACCOUNT_IDS } from '@/constants';
import { JIRA_ROUTE_ERROR_MESSAGE, logJiraRouteError } from '@/lib/jiraRouteError';
import { requireTvSession } from '@/lib/tvAccessServer';

export async function GET(request: Request) {
  const denied = await requireTvSession(request);
  if (denied) return denied;

  const { searchParams } = new URL(request.url);
  const ids = searchParams.get('accountIds')?.split(',').filter(Boolean) ?? [];

  if (ids.length === 0) {
    return NextResponse.json({ error: 'accountIds query param required' }, { status: 400 });
  }

  // Account IDs are placed in JQL; only NOVA team members (the Work Hours roster) are accepted.
  if (ids.some((id) => !NOVA_TEAM_ACCOUNT_IDS.has(id))) {
    return NextResponse.json({ error: 'Unsupported accountId.' }, { status: 400 });
  }

  try {
    const result = await getWorklogsToday(ids);
    const hours: Record<string, number> = {};
    for (const [id, seconds] of result.secondsByAuthor) {
      hours[id] = seconds;
    }
    const hoursByIssue: Record<string, Record<string, number>> = {};
    for (const [issueKey, byAuthor] of result.secondsByIssueByAuthor) {
      hoursByIssue[issueKey] = {};
      for (const [accountId, seconds] of byAuthor) {
        hoursByIssue[issueKey][accountId] = seconds;
      }
    }
    return NextResponse.json({ hours, hoursByIssue });
  } catch (err) {
    logJiraRouteError('worklogs-today', err);
    return NextResponse.json({ error: JIRA_ROUTE_ERROR_MESSAGE }, { status: 500 });
  }
}
