import { Message } from '../models/message.model.js';
import logger from '../utils/logger.js';

const MAX_RECALL_MESSAGES = 30;

function resolveRelativeDate(amount, unit) {
  const now  = new Date();
  const from = new Date();
  const u = unit.toLowerCase();
  if (u.startsWith('day') || u.startsWith('din'))        from.setDate(now.getDate() - amount);
  else if (u.startsWith('week') || u.startsWith('hafte')) from.setDate(now.getDate() - amount * 7);
  else if (u.startsWith('month') || u.startsWith('mahin')) from.setMonth(now.getMonth() - amount);
  return { from, to: now };
}

function dayOnlyRange(day) {
  const now  = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), day);
  // if future, roll back one month
  if (date > now) date.setMonth(date.getMonth() - 1);
  const from = new Date(date); from.setHours(0, 0, 0, 0);
  const to   = new Date(date); to.setHours(23, 59, 59, 999);
  return { from, to };
}

function buildDateQuery(dateHints) {
  if (!dateHints) return null;

  switch (dateHints.type) {
    case 'relative': {
      const { from, to } = resolveRelativeDate(dateHints.amount, dateHints.unit);
      return { createdAt: { $gte: from, $lte: to } };
    }
    case 'dayOnly': {
      const { from, to } = dayOnlyRange(dateHints.day);
      return { createdAt: { $gte: from, $lte: to } };
    }
    case 'explicit': {
      const date = new Date(dateHints.rawDate);
      if (isNaN(date.getTime())) return null;
      const from = new Date(date); from.setHours(0, 0, 0, 0);
      const to   = new Date(date); to.setHours(23, 59, 59, 999);
      return { createdAt: { $gte: from, $lte: to } };
    }
    case 'range': {
      const from = new Date(dateHints.from);
      const to   = new Date(dateHints.to);
      if (isNaN(from.getTime()) || isNaN(to.getTime())) return null;
      to.setHours(23, 59, 59, 999);
      return { createdAt: { $gte: from, $lte: to } };
    }
    default:
      return null;
  }
}

function formatForContext(messages) {
  if (!messages.length) return null;
  return messages
    .map(m => {
      const ts   = new Date(m.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
      const role = m.role === 'user' ? 'User' : 'Anna';
      return `[${ts}] ${role}: ${m.content}`;
    })
    .join('\n');
}

export async function recallMessages({ type, dateHints, userId, sessionId = null }) {
  // Recall is strictly per user: never read another user's messages.
  if (!userId) return null;
  try {
    let messages = [];
    const dateQuery = buildDateQuery(dateHints);

    if (dateQuery) {
      messages = await Message.find({ userId, ...(sessionId ? { sessionId } : {}), sessionDeleted: { $ne: true }, ...dateQuery }).sort({ createdAt: 1 }).limit(MAX_RECALL_MESSAGES).lean();
    } else {
      // latest — last N messages
      messages = await Message.find({ userId, ...(sessionId ? { sessionId } : {}), sessionDeleted: { $ne: true } }).sort({ createdAt: -1 }).limit(MAX_RECALL_MESSAGES).lean();
      messages.reverse();
    }

    if (!messages.length) {
      logger.info('[memory] No messages found', { type, dateHints });
      return null;
    }

    logger.info('[memory] Recalled messages', { count: messages.length, type, dateQuery });
    return formatForContext(messages);
  } catch (err) {
    logger.error('[memory] Recall failed', { message: err.message });
    return null;
  }
}