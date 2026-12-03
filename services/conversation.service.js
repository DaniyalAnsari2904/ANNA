import { Message } from '../models/message.model.js';

const HISTORY_LIMIT = 20;
const HISTORY_WINDOW_HOURS = 24;

export async function getHistory() {
  const since = new Date(Date.now() - HISTORY_WINDOW_HOURS * 60 * 60 * 1000);

  const messages = await Message.find(
    { createdAt: { $gte: since }, role: { $in: ['user', 'assistant'] } },
    { role: 1, content: 1, _id: 0 }
  )
    .sort({ createdAt: -1 })
    .limit(HISTORY_LIMIT)
    .lean();

  return messages.reverse();
}

export async function saveMessages(messages) {
  await Message.insertMany(messages);
}

// Returns createdAt of the last user message BEFORE the current one
export async function getLastUserMessageTime() {
  const last = await Message.findOne(
    { role: 'user' },
    { createdAt: 1 },
    { sort: { createdAt: -1 } }
  ).lean();

  return last?.createdAt ?? null;
}