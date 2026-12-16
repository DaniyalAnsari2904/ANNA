import * as repo from '../repositories/sessionRepo.js';
import * as sessions from '../services/sessionService.js';
import * as userMemory from '../services/userMemory.service.js';
import { Message } from '../models/message.model.js';
import { sendToUser } from '../socket/registry.js';
import { AppError } from '../utils/errors.js';
import { isUuid, normId } from '../utils/ids.js';

/*
 * Chat list for the signed-in user (routes/sessions.route.js, mounted at /api/sessions).
 * Chats are created by the first message (WebSocket / POST /api/anna/text-only), never here.
 */
const enc = (c) => (c ? Buffer.from(JSON.stringify(c)).toString('base64url') : null);
const dec = (s) => {
  try {
    const c = JSON.parse(Buffer.from(String(s), 'base64url').toString());
    return c && !Number.isNaN(Date.parse(c.t)) && isUuid(c.id) ? c : null;
  } catch { return null; }
};

const idParam = (req) => {
  const id = normId(req.params.id);
  if (!id) throw new AppError(400, 'INVALID_ID', 'Invalid session id');
  return id;
};

const publicSession = (s) => ({
  id: s.id,
  title: s.title ?? 'New chat',
  channel: s.channel,
  turnCount: s.turnCount,
  createdAt: s.createdAt,
  lastMessageAt: s.lastMessageAt,
});

// Sidebar list, newest activity first. A chat appears once its first reply is saved.
export const list = async (req, res) => {
  const limit = Math.min(Math.max(Math.trunc(Number(req.query.limit)) || 30, 1), 100);
  const search = req.query.q ?? '';
  if (typeof search !== 'string' || search.length > 200) throw new AppError(400, 'INVALID_SEARCH', 'Invalid search');
  let cursor = null;
  if (req.query.cursor) {
    cursor = dec(req.query.cursor);
    if (!cursor) throw new AppError(400, 'INVALID_CURSOR', 'Invalid cursor');
  }
  const { items, nextCursor } = await repo.list(req.auth.sub, { limit, cursor, search: search.trim() || null });
  res.json({ items: items.map(publicSession), nextCursor: enc(nextCursor) });
};

// Open a chat. History from Mongo, oldest first; page back with ?before=<context.turnIndex>.
// Only fields a client needs: training labels and provider metadata stay server-side.
export const messages = async (req, res) => {
  const id = idParam(req);
  if (!(await repo.get(id, req.auth.sub))) throw new AppError(404, 'NOT_FOUND', 'Chat not found');

  const limit = Math.min(Math.max(Math.trunc(Number(req.query.limit)) || 50, 1), 200);
  const q = { sessionId: id, userId: req.auth.sub, sessionDeleted: { $ne: true } };
  if (req.query.before !== undefined) {
    const before = Number(req.query.before);
    if (!Number.isFinite(before)) throw new AppError(400, 'INVALID_BEFORE', 'before must be a number');
    q['context.turnIndex'] = { $lt: before };
  }
  const docs = await Message.find(q, { role: 1, content: 1, createdAt: 1, 'context.turnIndex': 1, 'modality.input': 1, 'modality.output': 1 })
    .sort({ 'context.turnIndex': -1, createdAt: -1 })
    .limit(limit)
    .lean();
  res.json({ items: docs.reverse() });
};

// Rename. A user rename is final: the auto-titler never overwrites it.
export const rename = async (req, res) => {
  const id = idParam(req);
  const title = String(req.body?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!title) throw new AppError(400, 'TITLE_REQUIRED', 'title is required');
  if (!(await repo.get(id, req.auth.sub))) throw new AppError(404, 'NOT_FOUND', 'Chat not found');
  await repo.setTitle(id, title, 'user', ['pending', 'fallback', 'auto', 'user']);
  sendToUser(req.auth.sub, { type: 'session.updated', sessionId: id, title });
  res.json({ id, title });
};

// Delete. Messages are flagged first (idempotent), then the chat is hidden, so a failure half way
// can only leave a chat that is still listed — never messages that are still readable.
export const remove = async (req, res) => {
  const id = idParam(req);
  const userId = req.auth.sub;
  const row = await repo.get(id, userId);
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Chat not found');

  await Message.updateMany({ sessionId: id, userId }, { $set: { sessionDeleted: true } });
  await repo.softDelete(id, userId);
  await sessions.forget({ userId, sessionId: id, deviceId: row.deviceId });
  await userMemory.forgetSession(userId, id); // what ANNA learned only in this chat goes with it
  sendToUser(userId, { type: 'session.deleted', sessionId: id });
  res.status(204).end();
};
