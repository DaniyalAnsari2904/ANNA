import { SpeechClient } from '@google-cloud/speech';
import logger from '../../utils/logger.js';

const client = new SpeechClient(); // ADC
const LANGUAGE = process.env.STT_LANGUAGE ?? 'hi-IN';
const ALT_LANGUAGES = (process.env.STT_ALT_LANGUAGES ?? 'en-IN').split(',').map((s) => s.trim()).filter(Boolean);
const MODEL = process.env.STT_MODEL; // optional; unset = Google default

const ENCODINGS = {
  'audio/webm': 'WEBM_OPUS',
  'audio/ogg':  'OGG_OPUS',
  'audio/wav':  'LINEAR16',
  'audio/x-wav': 'LINEAR16',
  'audio/flac': 'FLAC',
};

export const transcribe = async (buffer, { mimeType } = {}) => {
  const base = (mimeType ?? '').split(';')[0].trim().toLowerCase();
  const encoding = ENCODINGS[base];
  if (!encoding) {
    throw Object.assign(new Error(`Unsupported audio type: ${mimeType}`), { status: 415 });
  }

  const config = {
    encoding,
    languageCode: LANGUAGE,
    alternativeLanguageCodes: ALT_LANGUAGES,
    enableAutomaticPunctuation: true,
    ...(MODEL ? { model: MODEL } : {}),
  };

  let response;
  try {
    [response] = await client.recognize({ config, audio: { content: buffer.toString('base64') } });
  } catch (err) {
    logger.error('[stt:google] Recognize failed', { message: err.message, code: err.code });
    throw Object.assign(new Error('STT request failed'), { status: 502, provider: 'google' });
  }

  const best = (response.results ?? []).map((r) => r.alternatives?.[0]).filter(Boolean);
  const text = best.map((a) => a.transcript).join(' ').trim();
  const confs = best.map((a) => a.confidence).filter((c) => typeof c === 'number' && c > 0);

  return {
    text,
    confidence: confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : null,
    language: response.results?.[0]?.languageCode ?? null,
    provider: 'google',
    model: MODEL ?? 'default',
  };
};
// Forces auth, DNS, TLS and channel setup before the first real request, using
// 0.25 s of 16 kHz silence (negligible against the free minutes).
export const warmUp = async () => {
  await client.recognize({
    config: { encoding: 'LINEAR16', sampleRateHertz: 16000, languageCode: 'en-US' },
    audio: { content: Buffer.alloc(8000).toString('base64') },
  });
};
