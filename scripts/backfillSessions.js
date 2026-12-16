// node scripts/backfillSessions.js [--apply]  (default: preview)
import 'dotenv/config';
import mongoose from 'mongoose';
import { connectMssql, sql } from '../config/mssql.js';
import { Message } from '../models/message.model.js';
import { legacySession } from '../services/legacySessions.js';

const apply = process.argv.includes('--apply');
const stats = { mode: apply ? 'apply' : 'preview', skippedMessages: 0, incomplete: 0, missingOwner: 0, existing: 0, eligible: 0, inserted: 0 };
let pool;
const mongo = new mongoose.mongo.MongoClient(process.env.PROD_MONGODB_URI, {
  serverSelectionTimeoutMS: 10000, connectTimeoutMS: 8000, socketTimeoutMS: 30000,
});

async function visit(rows) {
  if (!rows.length) return;
  const chat = legacySession(rows);
  if (!chat) { stats.incomplete++; stats.skippedMessages += rows.length; return; }
  const req = pool.request()
    .input('id', sql.UniqueIdentifier, chat.id)
    .input('uid', sql.UniqueIdentifier, chat.userId);
  // A deleted session also reserves its UUID. Never revive or overwrite it.
  const condition = `WHERE EXISTS (SELECT 1 FROM dbo.Users WHERE id = @uid)
    AND NOT EXISTS (SELECT 1 FROM dbo.chat_sessions WITH (UPDLOCK, HOLDLOCK) WHERE id = @id)`;
  if (!apply) {
    const { recordset } = await req.query(`SELECT CASE
      WHEN EXISTS (SELECT 1 FROM dbo.chat_sessions WHERE id = @id) THEN 'existing'
      WHEN EXISTS (SELECT 1 FROM dbo.Users WHERE id = @uid) THEN 'eligible'
      ELSE 'missingOwner' END AS reason`);
    const reason = recordset[0].reason;
    stats[reason]++;
    if (reason !== 'eligible') stats.skippedMessages += rows.length;
    return;
  }
  const result = await req.input('title', sql.NVarChar(200), chat.title)
    .input('turns', sql.Int, chat.turns)
    .input('created', sql.DateTime2(3), chat.created)
    .input('last', sql.DateTime2(3), chat.last)
    .query(`INSERT INTO dbo.chat_sessions
      (id,user_id,title,title_source,channel,turn_count,created_at,last_message_at)
      SELECT @id,@uid,@title,'fallback','app',@turns,@created,@last ${condition}`);
  if (result.rowsAffected[0]) { stats.eligible++; stats.inserted++; }
  else stats.skippedMessages += rows.length;
}

try {
  // Native cursor only. Preview must not create Mongoose collections or indexes.
  await mongo.connect();
  const messages = mongo.db(process.env.MONGODB_DB_NAME || 'anna').collection(Message.collection.name);
  pool = await connectMssql();
  const cursor = messages.find({}, { projection: {
    sessionId: 1, userId: 1, sessionDeleted: 1, createdAt: 1, content: 1, role: 1, 'context.turnIndex': 1,
  } }).sort({ sessionId: 1, 'context.turnIndex': 1, createdAt: 1 });
  let rows = [];
  for await (const row of cursor) {
    if (!row.sessionId) { stats.skippedMessages++; continue; }
    if (rows.length && rows[0].sessionId !== row.sessionId) { await visit(rows); rows = []; }
    rows.push(row);
  }
  await visit(rows);
  console.log(stats);
} catch (err) {
  console.error('Backfill failed', err.name, err.code ?? err.cause?.code ?? '', stats);
  process.exitCode = 1;
} finally {
  await Promise.all([mongo.close(), pool?.close()]);
}
