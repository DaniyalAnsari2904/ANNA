import logger from '../../utils/logger.js';

/**
 * Emotion labels from a dedicated LLM classification call on the USER's text only.
 * Runs after the reply is sent (never on the voice critical path). Replaces Hume, whose
 * Expression Measurement API was shut down in June 2026.
 *
 * Labels are model-generated, not ground truth: they are stored with source 'llm-classifier'
 * so Phase 3 can weight or filter them.
 *
 * Contract (unchanged): getEmotion(text) -> { source, raw, top, scores, valence, arousal } | null
 */
const EMOTIONS = ['joy', 'sadness', 'anger', 'fear', 'surprise', 'disgust', 'neutral'];
const TIMEOUT_MS = Number(process.env.EMOTION_TIMEOUT_MS ?? 8000);

const LLM_LOADERS = {
  gemini:     () => import('../llm/gemini.js'),
  cerebras:   () => import('../llm/cerebras.js'),
  openrouter: () => import('../llm/openrouter.provider.js'),
};

const SYSTEM = `You label the emotion expressed in ONE chat message from a user talking to a companion app.
Messages may be English, Hindi, or Hinglish (Hindi in Roman letters).
Judge only what the text itself expresses. Plain questions, requests and small talk are "neutral".
Do not infer feelings the text does not show.
Reply with a single JSON object and nothing else, exactly this shape:
{"scores":{"joy":0.0,"sadness":0.0,"anger":0.0,"fear":0.0,"surprise":0.0,"disgust":0.0,"neutral":0.0},"valence":0.0,"arousal":0.0}
scores: each 0..1, summing to about 1. valence: -1 (negative) to 1 (positive). arousal: 0 (calm) to 1 (excited).`;

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Tolerant parser: fenced or prose-wrapped JSON is fine; wrong shapes return null. Exported for tests. */
export const parseEmotion = (raw) => {
  if (typeof raw !== 'string') return null;
  const body = raw.replace(/```(?:json)?/gi, '').trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  let obj;
  try { obj = JSON.parse(body.slice(start, end + 1)); } catch { return null; }
  const src = obj?.scores;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;

  const scores = Object.fromEntries(EMOTIONS.map((e) => [e, clamp(num(src[e]) ?? 0, 0, 1)]));
  const sum = EMOTIONS.reduce((a, e) => a + scores[e], 0);
  if (sum <= 0) return null;
  for (const e of EMOTIONS) scores[e] = Math.round((scores[e] / sum) * 100) / 100;

  const top = EMOTIONS.reduce((best, e) => (scores[e] > scores[best] ? e : best), EMOTIONS[0]);
  const valence = clamp(num(obj.valence) ?? scores.joy - scores.sadness - scores.anger, -1, 1);
  const arousal = clamp(num(obj.arousal) ?? 0.5, 0, 1);
  return { top, scores, valence, arousal };
};

const withTimeout = (p, ms) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`emotion labeling timed out after ${ms}ms`)), ms).unref()),
]);

export async function getEmotion(text) {
  const input = String(text ?? '').trim().slice(0, 1000);
  if (!input) return null;

  const key = (process.env.EMOTION_LLM_PROVIDER ?? process.env.LLM_PROVIDER ?? 'gemini').toLowerCase();
  const load = LLM_LOADERS[key];
  if (!load) { logger.warn('[emotion] Unknown EMOTION_LLM_PROVIDER', { key }); return null; }

  try {
    const t0 = Date.now();
    const { generate } = await load();
    const { content, model } = await withTimeout(
      generate([{ role: 'system', content: SYSTEM }, { role: 'user', content: input }], { json: true, maxOutputTokens: 256 }),
      TIMEOUT_MS,
    );
    const parsed = parseEmotion(content);
    if (!parsed) { logger.warn('[emotion] Unusable classifier output', { preview: String(content).slice(0, 80) }); return null; }

    logger.info('[emotion] Labeled', { top: parsed.top, latencyMs: Date.now() - t0, provider: key });
    return { source: 'llm-classifier', raw: { provider: key, model: model ?? null }, ...parsed };
  } catch (err) {
    logger.warn('[emotion] Labeling failed', { message: err.message });
    return null;
  }
}