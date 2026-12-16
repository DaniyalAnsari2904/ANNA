import { Message } from '../models/message.model.js';

const GAP_TIERS = [
  { minHours: 0, maxHours: 2, tier: 'recent', label: 'just talked' },
  { minHours: 2, maxHours: 12, tier: 'few_hours', label: 'few hours ago' },
  { minHours: 12, maxHours: 48, tier: 'day', label: 'about a day ago' },
  { minHours: 48, maxHours: 168, tier: 'days', label: 'a few days ago' },
  { minHours: 168, maxHours: 720, tier: 'week', label: 'over a week ago' },
  { minHours: 720, maxHours: null, tier: 'long', label: 'a very long time ago' },
];

/**
 * Gap since the user's previous message.
 *
 * `before` is the moment THIS turn started. The current user message is saved only
 * after the LLM replies, so it is not in the DB yet and the newest stored user message
 * IS the previous one. (The old code used `skip: 1`, which skipped it and measured
 * against the message before that — hence "few_hours" 72 seconds after the last turn.)
 */
export async function detectGap({ userId = null, sessionId = null, before = new Date() } = {}) {
  const filter = { role: 'user', createdAt: { $lt: before } };
  if (sessionId) filter.sessionId = sessionId;
  if (userId) filter.userId = userId;

  const last = await Message.findOne(filter, { createdAt: 1 }).sort({ createdAt: -1 }).lean();

  if (!last) return { tier: 'first_time', label: 'never before', hoursAgo: null, minutesAgo: null, lastSeen: null };

  const ms = before.getTime() - new Date(last.createdAt).getTime();
  const hoursAgo = ms / 3_600_000;
  const tier = GAP_TIERS.find((t) => hoursAgo >= t.minHours && (t.maxHours === null || hoursAgo < t.maxHours));

  return {
    tier: tier?.tier ?? 'recent',
    label: tier?.label ?? 'recently',
    hoursAgo: Math.round(hoursAgo),
    minutesAgo: Math.round(ms / 60_000),
    lastSeen: last.createdAt,
  };
}

export { GAP_TIERS };