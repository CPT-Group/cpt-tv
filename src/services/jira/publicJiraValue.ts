/**
 * What a Jira value looks like once it leaves the server on a route anyone can call.
 *
 * Jira returns a user as a large object (email address, avatar links, time zone and more). The screens need a
 * person's display name, and their account id to match them to the team roster, so any object that carries an
 * `accountId` is cut down to those two. An `emailAddress` is dropped wherever it appears. Everything else is
 * returned unchanged. The input is not modified: server-side code keeps the full value.
 */
export function toPublicJiraValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item: unknown) => toPublicJiraValue(item)) as T;
  if (value === null || typeof value !== 'object') return value;

  const source = value as Record<string, unknown>;
  if (typeof source.accountId === 'string') {
    return { accountId: source.accountId, displayName: source.displayName } as T;
  }

  return Object.fromEntries(
    Object.entries(source)
      .filter(([key]) => key !== 'emailAddress')
      .map(([key, item]) => [key, toPublicJiraValue(item)])
  ) as T;
}
