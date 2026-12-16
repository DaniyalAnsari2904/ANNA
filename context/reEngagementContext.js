// A gap is optional context. A new chat is not necessarily the first meeting.
export function buildReEngagementContext(gap) {
  if (!['days', 'week', 'long'].includes(gap.tier)) return null;
  return {
    role: 'system',
    content: 'This conversation paused for a while. Continue naturally. Mention the pause only if the user brings it up. Never ask them to explain an absence.',
  };
}
