import { Message } from '../models/message.model.js';

const HISTORY_LIMIT = 20;
const HISTORY_WINDOW_HOURS = 24;

/**
 * Prompt history for one turn.
 *  - sessionId given: that chat only (like Claude/ChatGPT). No time window: reopening a chat
 *    from last week continues it with its context.
 *  - no sessionId: the user's last 24h across chats for explicit unscoped reads, or everyone's in
 *    single-user dev mode when userId is missing too.
 * Messages of deleted chats are never used.
 */
export async function getHistory({ userId = null, sessionId = null } = {}) {
  const filter = { role: { $in: ['user', 'assistant'] }, sessionDeleted: { $ne: true } };
  if (userId) filter.userId = userId;
  if (sessionId) filter.sessionId = sessionId;
  else filter.createdAt = { $gte: new Date(Date.now() - HISTORY_WINDOW_HOURS * 60 * 60 * 1000) };

  const messages = await Message.find(filter, { role: 1, content: 1, _id: 0 })
    .sort(sessionId ? { 'context.turnIndex': -1, createdAt: -1 } : { createdAt: -1 })
    .limit(HISTORY_LIMIT)
    .lean();

  return messages.reverse();
}

export async function saveMessages(messages) {
  await Message.insertMany(messages);
}