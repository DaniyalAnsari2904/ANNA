import logger from '../../utils/logger.js';

/**
 * Emotion provider selector. EMOTION_PROVIDER = llm (default) | none | hume
 * 'hume' is kept only for reference: its Expression Measurement API was shut down in June 2026.
 */
const LOADERS = {
  llm:  () => import('./llm.provider.js'),
  hume: () => import('./hume.provider.js'),
  none: async () => ({ getEmotion: async () => null }),
};

let cached; let cachedName;

export const getEmotion = async (text) => {
  const name = (process.env.EMOTION_PROVIDER ?? 'llm').toLowerCase();
  const load = LOADERS[name];
  if (!load) { logger.warn('[emotion] Unknown EMOTION_PROVIDER — labeling disabled', { name }); return null; }

  if (!cached || cachedName !== name) {
    cached = await load();
    cachedName = name;
    logger.info('[emotion] Provider loaded', { provider: name });
    if (name === 'hume') logger.warn('[emotion] Hume Expression Measurement API was shut down in June 2026 — expect failures');
  }
  return cached.getEmotion(text);
};