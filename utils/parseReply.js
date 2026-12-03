import logger from './logger.js';

/**
 * Parses LLM response — expects JSON like { reply, emotion, mood, ... }
 * Always returns { content: string, ...rest } — never throws, never returns null content.
 */
export function parseReply(raw) {
  if (!raw || typeof raw !== 'string') {
    logger.error('[parseReply] Received non-string input', { type: typeof raw });
    return { content: '' };
  }

  const trimmed = raw.trim();

  // Attempt 1: direct JSON parse
  try {
    const parsed = JSON.parse(trimmed);
    return normalise(parsed, raw);
  } catch { /* not pure JSON */ }

  // Attempt 2: extract JSON block from markdown fences
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      return normalise(parsed, raw);
    } catch { /* bad JSON inside fence */ }
  }

  // Attempt 3: find first {...} block in the string
  const braceMatch = trimmed.match(/\{[\s\S]*\}/);
  if (braceMatch) {
    try {
      const parsed = JSON.parse(braceMatch[0]);
      return normalise(parsed, raw);
    } catch { /* malformed object */ }
  }

  // Fallback: treat entire raw string as plain text reply
  logger.warn('[parseReply] Structured output parse failed — using raw reply');
  return { content: trimmed };
}

/**
 * Normalises parsed object → always guarantees `content` field.
 * LLM may return { reply } or { message } or { content } — handle all.
 */
function normalise(parsed, raw) {
  const content = parsed?.reply ?? parsed?.message ?? parsed?.content ?? null;

  if (!content || typeof content !== 'string' || content.trim() === '') {
    logger.warn('[parseReply] Parsed object has no usable text field — falling back to raw', { keys: Object.keys(parsed ?? {}) });
    return { content: raw.trim() };
  }

  return {
    content: content.trim(),
    emotion: parsed?.emotion ?? null,
    mood:    parsed?.mood ?? null,
    meta:    parsed?.meta ?? null,
  };
}