/**
 * Dev Corner Two CD deploy-status poll (`GET /api/github/deploy-status`).
 * Wall TVs need to catch Dev Fast / TST Auto-Merge within ~30s.
 * Paired with server cache TTL in `deploy-status/route.ts` (~20s).
 */
export const GITHUB_DEPLOY_STATUS_POLL_INTERVAL_MS = 25_000;
