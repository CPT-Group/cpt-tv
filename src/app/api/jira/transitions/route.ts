import { NextRequest } from 'next/server';
import { TRANSITIONS_MAX_KEYS_PER_REQUEST } from '@/constants';
import { getBoardTransitionDates } from '@/services/jira/transitionAccess';
import { JIRA_ROUTE_ERROR_MESSAGE, logJiraRouteError } from '@/lib/jiraRouteError';
import { requireTvSession } from '@/lib/tvAccessServer';

export const dynamic = 'force-dynamic';

/**
 * Jira issue key (PROJECT-123). Keys are placed in a Jira REST path, so anything else is refused.
 */
const JIRA_ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;

/**
 * GET /api/jira/transitions?keys=CM-123,CM-456,...
 * Only tickets that are on a board right now are answered (the server asks the boards' own queries; see services/jira/transitionAccess.ts);
 * any other key is left out of the answer and costs no Jira call. Few keys per request, and answers are remembered.
 * Returns a map of issueKey → ISO date string for when each issue
 * transitioned FROM "New" status (first occurrence).
 */
export async function GET(request: NextRequest) {
  const denied = await requireTvSession(request);
  if (denied) return denied;

  try {
    const { searchParams } = new URL(request.url);
    const keysParam = searchParams.get('keys');

    if (!keysParam?.trim()) {
      return Response.json(
        { success: false, message: 'Missing required query: keys' },
        { status: 400 }
      );
    }

    const keys = keysParam.split(',').map((k) => k.trim()).filter(Boolean);
    if (keys.length === 0) {
      return Response.json({ success: true, transitions: {} });
    }

    if (keys.length > TRANSITIONS_MAX_KEYS_PER_REQUEST) {
      return Response.json(
        { success: false, message: `Max ${String(TRANSITIONS_MAX_KEYS_PER_REQUEST)} keys per request` },
        { status: 400 }
      );
    }

    if (keys.some((key) => !JIRA_ISSUE_KEY_PATTERN.test(key))) {
      return Response.json(
        { success: false, message: 'Invalid issue key.' },
        { status: 400 }
      );
    }

    // A key that is not on a board is skipped, not refused, so one stray key cannot blank a board.
    const dateMap = await getBoardTransitionDates(keys);
    const transitions: Record<string, string> = {};
    for (const [key, date] of dateMap) {
      transitions[key] = date;
    }

    return Response.json({ success: true, transitions });
  } catch (error) {
    logJiraRouteError('transitions', error);
    return Response.json({ success: false, message: JIRA_ROUTE_ERROR_MESSAGE }, { status: 500 });
  }
}
