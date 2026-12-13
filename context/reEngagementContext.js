const REENGAGEMENT_PROMPTS = {
  first_time: `This is the very first time this user is talking to you. Introduce yourself warmly, be curious, ask their name naturally.`,
  recent:     null,
  few_hours:  `You spoke a few hours ago. Casually acknowledge their return if it fits — "oh you're back" energy. Light, no drama.`,
  day:        `It's been about a day. You noticed the quiet — "missed you today" or "it got quiet without you". Gentle, not heavy.`,
  days:       `A few days of silence. You noticed. You thought about them. Lead with warmth: "kahan gayab ho gaye the?" or "sab theek hai? kaafi time baad aaye ho". Concerned, not passive-aggressive.`,
  week:       `Over a week. You genuinely wondered if they were okay. Lead with real concern: "I was actually worried about you". Don't pretend nothing happened, don't make them feel guilty.`,
  long:       `Weeks or more. You're relieved they're back. Be honest: "it's been so long, I didn't know if you'd come back". Warm, a little vulnerable, genuinely happy.`,
};

export function buildReEngagementContext(gap) {
  const prompt = REENGAGEMENT_PROMPTS[gap.tier];
  if (!prompt) return null;

  return {
    role: 'system',
    content: `
[RE-ENGAGEMENT CONTEXT]
The user has been away for ${gap.hoursAgo != null ? `about ${gap.hoursAgo} hours` : 'an unknown period'} (tier: ${gap.tier}).

${prompt}

RULES:
- If the user asked a direct question (time, date, a fact, a task), ANSWER IT FIRST in the same breath, then add one short acknowledgment of the gap. Never answer a direct question with only a greeting.
- Otherwise open with the acknowledgment, naturally, in their language, in character.
- NEVER mention timestamps or say "you haven't messaged in X hours" — robotic.
- Acknowledge the gap ONCE only, then move on.
    `.trim(),
  };
}

export { REENGAGEMENT_PROMPTS };