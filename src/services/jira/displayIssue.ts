/**
 * What a Jira issue looks like once it leaves the server on a route anyone can call: EXACTLY the fields the screens use, built from an
 * explicit allowlist (Kyle, 12/1/2026: on-screen data may stay public; nothing else may).
 *
 * Jira answers with far more than the screens read: REST links (`self`) that name our Jira site and ids, icon and avatar URLs, the
 * `expand` string, the admin-written description text of statuses, issue types, components and project categories, and, whatever
 * the request asked for, anything it chooses to include. None of that is copied. Nothing is passed through by default: a field that
 * is not named below does not leave the server, so a future Jira change (or a field added to a request later) cannot widen what a
 * caller sees. People are cut down to account id and display name (never an email address, avatar or time zone).
 *
 * The shape is the one in `src/types/jira/JiraIssue.ts`. A value Jira sent as null stays null; a field Jira did not send stays missing.
 */

type Raw = Record<string, unknown>;

function isObject(value: unknown): value is Raw {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The named keys of `source`, only those that are present, scalar values only. */
function pickScalars(source: unknown, keys: readonly string[]): Raw | null {
  if (!isObject(source)) return null;
  const out: Raw = {};
  for (const key of keys) {
    const value = source[key];
    if (value === undefined) continue;
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out[key] = value;
  }
  return out;
}

/** A person is cut down to account id and display name; whatever else the object carries (email, avatars, time zone) is not copied. */
function person(value: unknown): Raw | null {
  return isObject(value) ? pickScalars(value, ['accountId', 'displayName']) : null;
}

function setIfPresent(into: Raw, key: string, source: Raw, build: (value: unknown) => unknown): void {
  if (!(key in source) || source[key] === undefined) return;
  const value = source[key];
  into[key] = value === null ? null : build(value);
}

const scalar = (value: unknown): unknown =>
  value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : null;

/** Fields of an issue the dashboard screens read (see JiraIssueFields). Anything not listed is not sent. */
function toDisplayFields(fields: Raw): Raw {
  const out: Raw = {};
  setIfPresent(out, 'summary', fields, scalar);
  setIfPresent(out, 'status', fields, (status) => {
    const base = pickScalars(status, ['id', 'name']) ?? {};
    const category = isObject(status) ? pickScalars(status.statusCategory, ['key', 'name']) : null;
    return category ? { ...base, statusCategory: category } : base;
  });
  setIfPresent(out, 'project', fields, (project) => pickScalars(project, ['id', 'key', 'name']));
  setIfPresent(out, 'issuetype', fields, (type) => pickScalars(type, ['id', 'name']));
  setIfPresent(out, 'priority', fields, (priority) => pickScalars(priority, ['id', 'name']));
  setIfPresent(out, 'assignee', fields, person);
  setIfPresent(out, 'reporter', fields, person);
  setIfPresent(out, 'customfield_10193', fields, person); // Tech Owner
  setIfPresent(out, 'components', fields, (components) =>
    Array.isArray(components) ? components.map((c) => pickScalars(c, ['id', 'name'])).filter((c): c is Raw => c !== null) : null,
  );
  for (const key of ['created', 'updated', 'duedate', 'resolutiondate'] as const) setIfPresent(out, key, fields, scalar);
  setIfPresent(out, 'customfield_10021', fields, (flags) => // "Flagged"
    Array.isArray(flags) ? flags.map((f) => pickScalars(f, ['id', 'value'])).filter((f): f is Raw => f !== null) : null,
  );
  setIfPresent(out, 'customfield_10754', fields, (option) => pickScalars(option, ['id', 'value'])); // NOVA Components
  return out;
}

export function toDisplayIssue<T>(issue: T): T {
  if (!isObject(issue)) return issue;
  const out: Raw = {};
  if (typeof issue.id === 'string') out.id = issue.id;
  if (typeof issue.key === 'string') out.key = issue.key;
  out.fields = isObject(issue.fields) ? toDisplayFields(issue.fields) : {};
  return out as T;
}
