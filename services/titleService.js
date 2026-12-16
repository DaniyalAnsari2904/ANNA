import * as repo from '../repositories/sessionRepo.js';
import { getLlm } from '../providers/llm/index.js';
import logger from '../utils/logger.js';

const SYSTEM =
  'Write a 2-6 word title for this conversation. Use the same language and script as the user. ' +
  'No quotes, no trailing punctuation. Output only the title.';

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export const fallbackTitle = (text) => {
  const t = clip(text, 400);
  if (!t) return 'New chat';
  return t.length > 40 ? `${t.slice(0, 40).trimEnd()}…` : t;
};

const clean = (raw) =>
  String(raw ?? '').split('\n')[0].replace(/^["'“”‘’\s]+|["'“”‘’.\s]+$/g, '').slice(0, 80);

/**
 * Gives a new chat an instant title from the first message, then upgrades it with a short LLM title.
 * Never throws. emit(evt) pushes the change to the user's open sockets.
 * TITLE_LLM_ENABLED=false keeps the instant title only (saves one LLM call per new chat on free tiers).
 */
export async function assign({ sessionId, userText, assistantText, emit }) {
  try {
    const fb = fallbackTitle(userText);
    if (!(await repo.setTitle(sessionId, fb, 'fallback', ['pending']))) return; // renamed or deleted meanwhile
    emit?.({ type: 'session.updated', sessionId, title: fb });

    if (process.env.TITLE_LLM_ENABLED === 'false') return;

    const llm = await getLlm();
    const res = await llm.generate(
      [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `User: ${clip(userText, 300)}\nAssistant: ${clip(assistantText, 300)}` },
      ],
      { maxOutputTokens: 40, json: false },
    );
    const title = clean(res?.content);
    if (title && (await repo.setTitle(sessionId, title, 'auto', ['pending', 'fallback']))) {
      emit?.({ type: 'session.updated', sessionId, title });
    }
  } catch (err) {
    logger.error('[title] Generation failed', { message: err.message, sessionId });
  }
}