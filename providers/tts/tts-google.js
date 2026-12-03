import textToSpeech from '@google-cloud/text-to-speech';
import logger from '../../utils/logger.js';

const client = new textToSpeech.TextToSpeechClient(); // ADC
const LANGUAGE = process.env.TTS_LANGUAGE ?? 'hi-IN';
const VOICE = process.env.TTS_VOICE ?? 'hi-IN-Standard-A';
const MAX_BYTES = 4500; // API limit is 5000 bytes per request

// Pack sentences into chunks under the byte limit
const chunkText = (text) => {
  const sentences = text.split(/(?<=[.!?।])\s+/);
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    if (Buffer.byteLength(cur + ' ' + s) > MAX_BYTES && cur) { chunks.push(cur); cur = s; }
    else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) chunks.push(cur);
  return chunks.flatMap((c) =>
    Buffer.byteLength(c) <= MAX_BYTES ? [c] : (c.match(/[\s\S]{1,1200}/g) ?? [])
  );
};

export const synthesize = async (text, { language = LANGUAGE, voice = VOICE } = {}) => {
  try {
    const parts = await Promise.all(
      chunkText(text).map(async (chunk) => {
        const [res] = await client.synthesizeSpeech({
          input: { text: chunk },
          voice: { languageCode: language, name: voice },
          audioConfig: { audioEncoding: 'MP3', speakingRate: Number(process.env.TTS_SPEAKING_RATE ?? 1.0) },
        });
        return Buffer.from(res.audioContent);
      })
    );
    return { buffer: Buffer.concat(parts), mimeType: 'audio/mpeg', provider: 'google', voice, chars: text.length };
  } catch (err) {
    logger.error('[tts:google] Synthesis failed', { message: err.message, code: err.code });
    throw Object.assign(new Error('TTS request failed'), { status: 502, provider: 'google' });
  }
};
// Forces auth, DNS, TLS and channel setup before the first real request (2 characters).
export const warmUp = async () => {
  await client.synthesizeSpeech({
    input: { text: 'ok' },
    voice: { languageCode: LANGUAGE, name: VOICE },
    audioConfig: { audioEncoding: 'MP3' },
  });
};
