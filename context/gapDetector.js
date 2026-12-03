import { Message } from '../models/message.model.js';

const GAP_TIERS = [
  { minHours: 0, maxHours: 2, tier: 'recent', label: 'just talked' },
  { minHours: 2, maxHours: 12, tier: 'few_hours', label: 'few hours ago' },
  { minHours: 12, maxHours: 48, tier: 'day', label: 'about a day ago' },
  { minHours: 48, maxHours: 168, tier: 'days', label: 'a few days ago' },
  { minHours: 168, maxHours: 720, tier: 'week', label: 'over a week ago' },
  { minHours: 720, maxHours: null, tier: 'long', label: 'a very long time ago' },
];

export async function detectGap(userId) {
  const last = await Message.findOne(
    { userId, role: 'user' },
    { createdAt: 1 },
    { sort: { createdAt: -1 }, skip: 1 }
  );

  if (!last) {
    return {
      tier: 'first_time',
      label: 'never before',
      hoursAgo: null,
      lastSeen: null,
    };
  }

  const hoursAgo =
    (Date.now() - new Date(last.createdAt).getTime()) /
    (1000 * 60 * 60);

  const tier = GAP_TIERS.find(
    (t) =>
      hoursAgo >= t.minHours &&
      (t.maxHours === null || hoursAgo < t.maxHours)
  );

  return {
    tier: tier?.tier ?? 'recent',
    label: tier?.label ?? 'recently',
    hoursAgo: Math.round(hoursAgo),
    lastSeen: last.createdAt,
  };
}

export { GAP_TIERS };