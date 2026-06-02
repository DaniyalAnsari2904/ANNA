import { Message } from '../models/message.model.js';

const HISTORY_LIMIT = 20; // 10 exchanges — tune based on avg token length

/**
 * Returns last N messages, oldest-first (correct order for LLM context)
 */
export const getHistory = async (limit = HISTORY_LIMIT) => {
  const messages = await Message
    .find({}, { role: 1, content: 1, _id: 0 })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  return messages.reverse(); // reverse because we fetched DESC, LLM needs ASC
};

/**
 * Bulk insert user + assistant turns atomically
 */
export const saveMessages = async (turns) => {
  await Message.insertMany(turns, { ordered: true });
};