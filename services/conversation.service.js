import { Message } from '../models/message.model.js';

const HISTORY_LIMIT = 20;
const HISTORY_WINDOW_HOURS = 24;

/** Scoped to the user when one is known; unscoped (single-user dev mode) otherwise. */
export async function getHistory({ userId = null } = {}) {
  const since = new Date(Date.now() - HISTORY_WINDOW_HOURS * 60 * 60 * 1000);
  const filter = { createdAt: { $gte: since }, role: { $in: ['user', 'assistant'] } };
  if (userId) filter.userId = userId;

  const messages = await Message.find(filter, { role: 1, content: 1, _id: 0 })
    .sort({ createdAt: -1 })
    .limit(HISTORY_LIMIT)
    .lean();

  return messages.reverse();
}

export async function saveMessages(messages) {
  await Message.insertMany(messages);
}