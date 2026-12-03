import axios from 'axios';
import logger from '../../utils/logger.js';

export async function getEmotion(text) {
  if (!process.env.HUME_API_KEY) {
    logger.warn('[hume] HUME_API_KEY not set — skipping emotion');
    return null;
  }

  try {
    const t0  = Date.now();
    const res = await axios.post(
      'https://api.hume.ai/v0/stream/models',
      { models: { language: {} }, raw_text: [{ text }] },
      { headers: { 'X-Hume-Api-Key': process.env.HUME_API_KEY } }
    );

    const emotions = res.data?.results?.[0]?.language?.grouped_predictions?.[0]
                       ?.predictions?.[0]?.emotions ?? [];

    if (!emotions.length) return null;

    const scores = Object.fromEntries(emotions.map(e => [e.name.toLowerCase(), e.score]));
    const top    = [...emotions].sort((a, b) => b.score - a.score)[0]?.name?.toLowerCase() ?? null;

    logger.info('[hume] Emotion detected', { top, latencyMs: Date.now() - t0 });

    return {
      raw: emotions,
      top,
      scores: {
        joy:      scores.joy      ?? 0,
        sadness:  scores.sadness  ?? 0,
        anger:    scores.anger    ?? 0,
        fear:     scores.fear     ?? 0,
        surprise: scores.surprise ?? 0,
        disgust:  scores.disgust  ?? 0,
        neutral:  scores.calmness ?? 0,
      },
      valence: (scores.joy ?? 0) - (scores.sadness ?? 0) - (scores.anger ?? 0),
      arousal: (scores.anger ?? 0) + (scores.fear ?? 0) + (scores.surprise ?? 0),
    };

  } catch (err) {
    logger.error('[hume] Request failed', { error: err.message });
    return null;
  }
}