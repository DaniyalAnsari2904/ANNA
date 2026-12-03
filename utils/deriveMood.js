import logger from './logger.js';

export function deriveMood(humeScores, previousEmotion) {
  if (!humeScores) return null;

  try {
    const entries = Object.entries(humeScores);
    if (!entries.length) return null;

    const top     = entries.sort((a, b) => b[1] - a[1])[0][0];
    const valence = (humeScores.joy ?? 0) - (humeScores.sadness ?? 0) - (humeScores.anger ?? 0);
    const arousal = (humeScores.anger ?? 0) + (humeScores.fear ?? 0) + (humeScores.surprise ?? 0);

    const moodMap = {
      joy: 'happy', sadness: 'sad', anger: 'frustrated',
      fear: 'anxious', surprise: 'playful', neutral: 'neutral',
    };

    const current = moodMap[top] ?? 'neutral';
    const prevVal = previousEmotion?.valence ?? 0;
    const shift   = valence > prevVal + 0.1 ? 'improved'
                  : valence < prevVal - 0.1 ? 'worsened'
                  : 'stable';

    return { current, shift, intensity: Math.min(1, arousal + Math.abs(valence)) };
  } catch (err) {
    logger.warn('[deriveMood] Failed', { error: err.message });
    return null;
  }
}