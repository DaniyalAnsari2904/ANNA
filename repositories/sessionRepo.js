import { getPool, sql } from '../config/mssql.js';
import { normId } from '../utils/ids.js';

const TITLE_SOURCES = new Set(['pending', 'fallback', 'auto', 'user']);

// SQL Server returns GUIDs uppercase. Mongo's sessionId is lowercase, so normalise on the way out.
const mapRow = (r) => r && ({
  id: normId(r.id),
  userId: normId(r.user_id),
  title: r.title ?? null,
  titleSource: r.title_source,
  channel: r.channel,
  deviceId: r.device_id ?? null,
  turnCount: r.turn_count,
  createdAt: new Date(r.created_at),
  lastMessageAt: new Date(r.last_message_at),
});

export async function create({ id, userId, channel, deviceId }) {
  await getPool().request()
    .input('id', sql.UniqueIdentifier, id)
    .input('userId', sql.UniqueIdentifier, userId)
    .input('channel', sql.VarChar(16), channel)
    .input('deviceId', sql.NVarChar(64), deviceId ?? null)
    .query(`INSERT INTO dbo.chat_sessions (id, user_id, channel, device_id)
            VALUES (@id, @userId, @channel, @deviceId)`);
}

/** Ownership is enforced here: a session of another user is simply "not found". */
export async function get(id, userId) {
  const { recordset } = await getPool().request()
    .input('id', sql.UniqueIdentifier, id)
    .input('userId', sql.UniqueIdentifier, userId)
    .query(`SELECT * FROM dbo.chat_sessions
            WHERE id = @id AND user_id = @userId AND deleted_at IS NULL`);
  return mapRow(recordset[0]);
}

export async function list(userId, { limit = 30, cursor = null, search = null } = {}) {
  const { recordset } = await getPool().request()
    .input('userId', sql.UniqueIdentifier, userId)
    .input('search', sql.NVarChar(200), search)
    .input('take', sql.Int, limit + 1)
    .input('t', sql.DateTime2(3), cursor?.t ? new Date(cursor.t) : null)
    .input('cid', sql.UniqueIdentifier, cursor?.id ?? null)
    .query(`
      SELECT TOP (@take) * FROM dbo.chat_sessions
      WHERE user_id = @userId AND deleted_at IS NULL AND turn_count > 0
        AND (@search IS NULL OR CHARINDEX(@search, title) > 0)
        AND (@t IS NULL OR last_message_at < @t OR (last_message_at = @t AND id < @cid))
      ORDER BY last_message_at DESC, id DESC`);
  const items = recordset.slice(0, limit).map(mapRow);
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: recordset.length > limit && last
      ? { t: last.lastMessageAt.toISOString(), id: last.id }
      : null,
  };
}

// One SQL update serializes reservations across servers, including after Redis loss.
export async function reserveTurn(id, userId) {
  const { recordset } = await getPool().request()
    .input('id', sql.UniqueIdentifier, id)
    .input('userId', sql.UniqueIdentifier, userId)
    .query(`UPDATE dbo.chat_sessions
            SET reserved_turn = CASE WHEN reserved_turn < turn_count THEN turn_count ELSE reserved_turn END + 1
            OUTPUT inserted.reserved_turn
            WHERE id = @id AND user_id = @userId AND deleted_at IS NULL`);
  return recordset[0]?.reserved_turn;
}

/**
 * Marks a turn as completed. turn = 1-based count. Returns { titlePending } so the caller
 * knows whether a title still has to be generated, without a second query.
 */
export async function recordTurn(id, turn) {
  const { recordset } = await getPool().request()
    .input('id', sql.UniqueIdentifier, id)
    .input('n', sql.Int, turn)
    .query(`UPDATE dbo.chat_sessions
            SET turn_count = CASE WHEN turn_count < @n THEN @n ELSE turn_count END,
                last_message_at = SYSUTCDATETIME()
            OUTPUT inserted.title_source
            WHERE id = @id AND deleted_at IS NULL`);
  return { active: !!recordset.length, titlePending: recordset[0]?.title_source === 'pending' };
}

/** allowedSources guards against overwriting a user rename. Values come from code, never from input. */
export async function setTitle(id, title, source, allowedSources) {
  if (![source, ...allowedSources].every((s) => TITLE_SOURCES.has(s))) throw new Error('bad title source');
  const inList = allowedSources.map((s) => `'${s}'`).join(',');
  const { rowsAffected } = await getPool().request()
    .input('id', sql.UniqueIdentifier, id)
    .input('title', sql.NVarChar(200), title)
    .input('source', sql.VarChar(10), source)
    .query(`UPDATE dbo.chat_sessions SET title = @title, title_source = @source
            WHERE id = @id AND deleted_at IS NULL AND title_source IN (${inList})`);
  return rowsAffected[0] > 0;
}

export async function softDelete(id, userId) {
  const { rowsAffected } = await getPool().request()
    .input('id', sql.UniqueIdentifier, id)
    .input('userId', sql.UniqueIdentifier, userId)
    .query(`UPDATE dbo.chat_sessions SET deleted_at = SYSUTCDATETIME()
            WHERE id = @id AND user_id = @userId AND deleted_at IS NULL`);
  return rowsAffected[0] > 0;
}

/** Voice devices: the chat this device was last in, if it is still inside the idle window. */
export async function findActiveForDevice(userId, deviceId, idleSec) {
  const { recordset } = await getPool().request()
    .input('userId', sql.UniqueIdentifier, userId)
    .input('deviceId', sql.NVarChar(64), deviceId)
    .input('idle', sql.Int, idleSec)
    .query(`SELECT TOP (1) id FROM dbo.chat_sessions
            WHERE user_id = @userId AND device_id = @deviceId AND turn_count > 0 AND deleted_at IS NULL
              AND last_message_at > DATEADD(second, -@idle, SYSUTCDATETIME())
            ORDER BY last_message_at DESC`);
  return normId(recordset[0]?.id);
}