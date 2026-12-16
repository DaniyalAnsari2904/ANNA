const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);

/**
 * SQL Server returns GUIDs UPPERCASE; JWT subjects and Mongo sessionIds are lowercase strings.
 * Every id that crosses a DB boundary goes through here so "A1B2…" and "a1b2…" can never
 * become two different sessions.
 */
export const normId = (v) => (isUuid(v) ? v.toLowerCase() : null);
