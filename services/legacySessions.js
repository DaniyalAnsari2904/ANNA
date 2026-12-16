import { normId } from '../utils/ids.js';

// Rebuild only the SQL sidebar. Never change Mongo IDs, infer ownership or renumber turns.
export function legacySession(rows) {
  const first = rows[0];
  const id = normId(first?.sessionId);
  const userId = normId(first?.userId);
  if (!id || !userId || rows.length % 2) return null;
  let previous = -1;
  for (const row of rows) {
    const index = row.context?.turnIndex;
    if (row.sessionId !== id || row.userId !== userId || row.sessionDeleted ||
        !Number.isSafeInteger(index) || index <= previous || index > 2147483647 ||
        !(row.createdAt instanceof Date) || !Number.isFinite(+row.createdAt) ||
        typeof row.content !== 'string' || !row.content.trim()) return null;
    if (index % 2 ? row.role !== 'assistant' || index !== previous + 1 || previous < 0
                  : row.role !== 'user' || previous % 2 === 0) return null;
    previous = index;
  }
  if (previous % 2 !== 1) return null;
  return {
    id, userId, turns: (previous + 1) / 2,
    title: first.content.replace(/\s+/g, ' ').trim().slice(0, 40),
    created: first.createdAt, last: rows.at(-1).createdAt,
  };
}
