import logger from '../utils/logger.js';
import { toSpokenText } from '../utils/speechText.js';
import { getSttProvider } from '../providers/stt/index.js';
import { getTtsProvider } from '../providers/tts/index.js';
import { resolveLanguage } from '../utils/language.js';

const MAX_AUDIO_BYTES = Number(process.env.MAX_AUDIO_BYTES ?? 5 * 1024 * 1024);

const fail = (message, status, code) => Object.assign(new Error(message), { status, code });

/**
 * input:   { type: 'text', text } | { type: 'audio', mimeType, data /* base64 *\/, transcript? }
 * runChat: async ({ sessionId, userId, message, inputModality, stt, clientTranscript }) -> { reply, assistantMessageId, ... }
 * Output modality mirrors input modality (audio in -> audio out, text in -> text out).
 */
export const processInteraction = async ({ input, context = {}, runChat }) => {
  const t0 = Date.now();
  const inputModality = input?.type;
  const timings = {};
  let userText;
  let stt = null;
  let clientTranscript;

  if (inputModality === 'audio') {
    const audio = Buffer.from(input.data ?? '', 'base64');
    if (!audio.length) throw fail('Empty audio payload', 400, 'EMPTY_AUDIO');
    if (audio.length > MAX_AUDIO_BYTES) throw fail('Audio too large', 413, 'AUDIO_TOO_LARGE');

    const t = Date.now();
    stt = await (await getSttProvider()).transcribe(audio, { mimeType: input.mimeType });
    timings.sttMs = Date.now() - t;
    stt = { ...stt, audioBytes: audio.length, latencyMs: timings.sttMs };

    userText = stt.text;
    if (!userText) throw fail('No speech detected', 422, 'NO_SPEECH');

    // Optional reference transcript sent by the client (e.g. what the user meant to say,
    // or the browser's own recognition). Stored next to the STT result, never used as input.
    if (typeof input.transcript === 'string' && input.transcript.trim()) {
      clientTranscript = input.transcript.trim().slice(0, 2000);
    }
  } else if (inputModality === 'text') {
    userText = String(input.text ?? '').trim();
    if (!userText) throw fail('Empty message', 400, 'EMPTY_TEXT');
  } else {
    throw fail(`Unsupported input type: ${inputModality}`, 400, 'BAD_TYPE');
  }
  const language = resolveLanguage(stt, userText);

  const tChat = Date.now();
  // const chatResult = await runChat({ ...context, message: userText, inputModality, stt, clientTranscript });
  const chatResult = await runChat({ ...context, message: userText, inputModality, stt, clientTranscript, language });
  timings.llmMs = Date.now() - tChat;
  const replyText = chatResult.reply;

  let outputModality = inputModality;
  let replyAudio = null;
  let tts = null;
  let degraded = false;

  if (inputModality === 'audio') {
    const spoken = toSpokenText(replyText);
    if (spoken) {
      const t = Date.now();
      try {
        replyAudio = await (await getTtsProvider()).synthesize(spoken, { languageCode: language ?? undefined });
        timings.ttsMs = Date.now() - t;
        tts = { 
          provider: replyAudio.provider, 
          voice: replyAudio.voice, 
          chars: replyAudio.chars,
          languageCode: replyAudio.languageCode, 
          spokenText: spoken, 
          latencyMs: timings.ttsMs 
        };
      } catch (err) {
        // Never lose the answer because TTS failed: degrade to text
        logger.error('[voice] TTS failed, degrading to text', { message: err.message });
        outputModality = 'text';
        degraded = true;
      }
    } else {
      outputModality = 'text';
      degraded = true;
    }
  }

  timings.totalMs = Date.now() - t0;
  logger.info('[voice] Interaction complete', { inputModality, outputModality, degraded, ...timings });

  return { inputModality, outputModality, degraded, userText, replyText, replyAudio, stt, tts, timings, chatResult };
};