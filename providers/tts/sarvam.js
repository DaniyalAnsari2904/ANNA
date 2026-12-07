import logger from '../../utils/logger.js';

const MAX_CHARS = 2500; // Sarvam REST limit per request
const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', aac: 'audio/aac', opus: 'audio/opus', flac: 'audio/flac' };

const cfg = () => ({
  apiKey: process.env.SARVAM_API_KEY,
  url: process.env.SARVAM_TTS_URL ?? 'https://api.sarvam.ai/text-to-speech',
  model: process.env.SARVAM_TTS_MODEL ?? 'bulbul:v3',
  speaker: process.env.SARVAM_TTS_SPEAKER ?? 'shubh',
  defaultLang: process.env.SARVAM_TTS_LANG ?? 'en-IN',
  codec: process.env.SARVAM_TTS_CODEC ?? 'mp3',
  sampleRate: Number(process.env.SARVAM_TTS_SAMPLE_RATE ?? 24000),
  pace: Number(process.env.SARVAM_TTS_PACE ?? 1.0),
  timeoutMs: Number(process.env.SARVAM_TTS_TIMEOUT_MS ?? 8000),
  retries: Number(process.env.SARVAM_TTS_RETRIES ?? 1),
});

export class SarvamTTSError extends Error {
  constructor(message, { status, retryable = false } = {}) {
    super(message);
    this.name = 'SarvamTTSError';
    this.status = status;
    this.retryable = retryable;
  }
}

const chunkText = (text) => {
  if (text.length <= MAX_CHARS) return [text];
  const sentences = text.match(/[^.!?।]+[.!?।]*\s*/g) ?? [text];
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    if ((cur + s).length > MAX_CHARS && cur) {
      chunks.push(cur.trim());
      cur = '';
    }
    cur += s;
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
};

const requestOnce = async (c, text, languageCode, speaker) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), c.timeoutMs);
  try {
    const res = await fetch(c.url, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'api-subscription-key': c.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        target_language_code: languageCode, // docs conflict: if you get a 422, try `language_code`
        model: c.model,
        speaker,
        pace: c.pace,
        speech_sample_rate: c.sampleRate,
        output_audio_codec: c.codec,
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new SarvamTTSError(`Sarvam TTS ${res.status}: ${body.slice(0, 300)}`, {
        status: res.status,
        retryable: res.status === 429 || res.status >= 500,
      });
    }

    const json = await res.json();
    if (!json.audios?.length) throw new SarvamTTSError('Sarvam TTS returned no audio');
    return Buffer.concat(json.audios.map((a) => Buffer.from(a, 'base64')));
  } catch (err) {
    if (err instanceof SarvamTTSError) throw err;
    if (err.name === 'AbortError') {
      throw new SarvamTTSError(`Sarvam TTS timeout after ${c.timeoutMs}ms`, { retryable: true });
    }
    throw new SarvamTTSError(`Sarvam TTS network error: ${err.message}`, { retryable: true });
  } finally {
    clearTimeout(timer);
  }
};

const withRetry = async (c, ...args) => {
  let lastErr;
  for (let attempt = 0; attempt <= c.retries; attempt++) {
    try {
      return await requestOnce(c, ...args);
    } catch (err) {
      lastErr = err;
      if (!err.retryable || attempt === c.retries) break;
      logger.warn('[tts:sarvam] retry', { attempt: attempt + 1, status: err.status, message: err.message });
      await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    }
  }
  throw lastErr;
};

export const synthesize = async (text, opts = {}) => {
  const c = cfg();
  if (!c.apiKey) throw new SarvamTTSError('SARVAM_API_KEY is not set');
  if (!text?.trim()) throw new SarvamTTSError('Empty text');
  if (c.codec === 'wav' && text.length > MAX_CHARS) {
    logger.warn('[tts:sarvam] WAV chunks cannot be concatenated safely; use mp3 for long replies');
  }

  const languageCode = opts.languageCode ?? c.defaultLang;
  const speaker = opts.speaker ?? c.speaker;
  const t0 = Date.now();

  try {
    const chunks = chunkText(text);
    const buffers = await Promise.all(chunks.map((t) => withRetry(c, t, languageCode, speaker)));
    const audio = Buffer.concat(buffers);
    const result = {
      provider: 'sarvam',
      model: c.model,
      voice: speaker,
      languageCode,
      chars: text.length,
      chunks: chunks.length,
      buffer: audio, // socket.js reads replyAudio.buffer
      audioBytes: audio.length,
      mimeType: MIME[c.codec] ?? 'application/octet-stream',
      sampleRate: c.sampleRate,
      latencyMs: Date.now() - t0,
    };
    logger.info('[tts:sarvam] ok', { ...result, buffer: undefined });
    return result;
  } catch (err) {
    logger.error('[tts:sarvam] failed', { message: err.message, status: err.status, latencyMs: Date.now() - t0 });
    throw err;
  }
};

export default { synthesize };