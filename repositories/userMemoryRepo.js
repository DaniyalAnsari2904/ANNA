import { getPool, sql } from '../config/mssql.js';
import { normId } from '../utils/ids.js';

const mapRow = (r) => r && ({
  id: normId(r.id),
  userId: normId(r.user_id),
  key: r.fact_key ?? null,
  text: r.fact_text,
  hash: r.text_hash,
  category: r.category,
  source: r.source,
  sessionId: normId(r.session_id),
  createdAt: new Date(r.created_at),
  updatedAt: new Date(r.updated_at),
});

const uid = (req, userId) => req.input('userId', sql.UniqueIdentifier, userId);

/** Profile facts first, then newest. Prompt injection takes from the top, so profile always survives the cut. */
export async function list(userId) {
  const { recordset } = await uid(getPool().request(), userId).query(
    `SELECT * FROM dbo.UserMemories WHERE user_id = @userId
     ORDER BY CASE WHEN source = 'profile' THEN 0 ELSE 1 END, updated_at DESC`);
  return recordset.map(mapRow);
}

export async function count(userId) {
  const { recordset } = await uid(getPool().request(), userId)
    .query('SELECT COUNT(*) AS n FROM dbo.UserMemories WHERE user_id = @userId');
  return recordset[0].n;
}

export async function getById(userId, id) {
  const { recordset } = await uid(getPool().request(), userId)
    .input('id', sql.UniqueIdentifier, id)
    .query('SELECT * FROM dbo.UserMemories WHERE id = @id AND user_id = @userId');
  return mapRow(recordset[0]);
}

export async function findByKey(userId, key) {
  const { recordset } = await uid(getPool().request(), userId)
    .input('key', sql.VarChar(32), key)
    .query('SELECT * FROM dbo.UserMemories WHERE user_id = @userId AND fact_key = @key');
  return mapRow(recordset[0]);
}

export async function findByHash(userId, hash) {
  const { recordset } = await uid(getPool().request(), userId)
    .input('hash', sql.Char(64), hash)
    .query('SELECT * FROM dbo.UserMemories WHERE user_id = @userId AND text_hash = @hash');
  return mapRow(recordset[0]);
}

/** Throws a duplicate-key error (2601/2627) when the same text, or the same key, already exists. */
export async function insert({ id, userId, key = null, text, hash, category, source, sessionId = null }) {
  await uid(getPool().request(), userId)
    .input('id', sql.UniqueIdentifier, id)
    .input('key', sql.VarChar(32), key)
    .input('text', sql.NVarChar(400), text)
    .input('hash', sql.Char(64), hash)
    .input('category', sql.VarChar(16), category)
    .input('source', sql.VarChar(8), source)
    .input('sid', sql.UniqueIdentifier, sessionId)
    .query(`INSERT INTO dbo.UserMemories (id, user_id, fact_key, fact_text, text_hash, category, source, session_id)
            VALUES (@id, @userId, @key, @text, @hash, @category, @source, @sid)`);
}

export async function update(userId, id, { text, hash, category, source, sessionId = null }) {
  const { rowsAffected } = await uid(getPool().request(), userId)
    .input('id', sql.UniqueIdentifier, id)
    .input('text', sql.NVarChar(400), text)
    .input('hash', sql.Char(64), hash)
    .input('category', sql.VarChar(16), category)
    .input('source', sql.VarChar(8), source)
    .input('sid', sql.UniqueIdentifier, sessionId)
    .query(`UPDATE dbo.UserMemories
            SET fact_text = @text, text_hash = @hash, category = @category, source = @source,
                session_id = @sid, updated_at = SYSUTCDATETIME()
            WHERE id = @id AND user_id = @userId`);
  return rowsAffected[0] > 0;
}

export async function remove(userId, id) {
  const { rowsAffected } = await uid(getPool().request(), userId)
    .input('id', sql.UniqueIdentifier, id)
    .query('DELETE FROM dbo.UserMemories WHERE id = @id AND user_id = @userId');
  return rowsAffected[0] > 0;
}

export async function removeAll(userId) {
  const { rowsAffected } = await uid(getPool().request(), userId)
    .query('DELETE FROM dbo.UserMemories WHERE user_id = @userId');
  return rowsAffected[0];
}

/** Deleting a chat forgets what was learned in it (only facts learned from chat, never profile/manual ones). */
export async function removeBySession(userId, sessionId) {
  const { rowsAffected } = await uid(getPool().request(), userId)
    .input('sid', sql.UniqueIdentifier, sessionId)
    .query(`DELETE FROM dbo.UserMemories
            WHERE user_id = @userId AND session_id = @sid AND source = 'chat'`);
  return rowsAffected[0];
}

/** No row means "on": memory is enabled by default. */
export async function getEnabled(userId) {
  const { recordset } = await uid(getPool().request(), userId)
    .query('SELECT enabled FROM dbo.UserMemorySettings WHERE user_id = @userId');
  return recordset[0] ? !!recordset[0].enabled : true;
}

export async function setEnabled(userId, enabled) {
  const run = () => uid(getPool().request(), userId)
    .input('enabled', sql.Bit, enabled ? 1 : 0)
    .query(`UPDATE dbo.UserMemorySettings SET enabled = @enabled, updated_at = SYSUTCDATETIME()
            WHERE user_id = @userId`);
  if ((await run()).rowsAffected[0] > 0) return;
  try {
    await uid(getPool().request(), userId)
      .input('enabled', sql.Bit, enabled ? 1 : 0)
      .query('INSERT INTO dbo.UserMemorySettings (user_id, enabled) VALUES (@userId, @enabled)');
  } catch (err) {
    if (err?.number !== 2601 && err?.number !== 2627) throw err;
    await run(); // lost the insert race: the row exists now
  }
}
