import { annaVoice } from '../utils/annaVoice.js';
import logger from '../utils/logger.js';
import { toSpokenText } from '../utils/speechText.js';
import { SentenceSplitter } from '../utils/sentenceStream.js';
import { getSttProvider } from '../providers/stt/index.js';
import { getTtsProvider } from '../providers/tts/index.js';
import { resolveLanguage } from '../utils/language.js';

const MAX_AUDIO_BYTES = Number(process.env.MAX_AUDIO_BYTES ?? 5 * 1024 * 1024);
const TTS_MAX_CONCURRENCY = Number(process.env.TTS_MAX_CONCURRENCY ?? 2);

const fail = (message, status, code) => Object.assign(new Error(message), { status, code });

/** Validates the input and (for audio) runs STT. Shared by the blocking and streaming paths. */
const resolveUserInput = async (input, timings) => {
  const inputModality = input?.type;
  if (inputModality === 'audio') {
    const audio = Buffer.from(input.data ?? '', 'base64');
    if (!audio.length) throw fail('Empty audio payload', 400, 'EMPTY_AUDIO');
    if (audio.length > MAX_AUDIO_BYTES) throw fail('Audio too large', 413, 'AUDIO_TOO_LARGE');

    const t = Date.now();
    const raw = await (await getSttProvider()).transcribe(audio, { mimeType: input.mimeType });
    timings.sttMs = Date.now() - t;
    const stt = { ...raw, audioBytes: audio.length, latencyMs: timings.sttMs };
    if (!stt.text) throw fail('No speech detected', 422, 'NO_SPEECH');

    // Reference transcript from the client: stored next to the STT result, never used as input.
    const clientTranscript = typeof input.transcript === 'string' && input.transcript.trim()
      ? input.transcript.trim().slice(0, 2000) : undefined;
    return { inputModality, userText: stt.text, stt, clientTranscript };
  }
  if (inputModality === 'text') {
    const userText = String(input.text ?? '').trim();
    if (!userText) throw fail('Empty message', 400, 'EMPTY_TEXT');
    return { inputModality, userText, stt: null, clientTranscript: undefined };
  }
  throw fail(`Unsupported input type: ${inputModality}`, 400, 'BAD_TYPE');
};

/**
 * Blocking path (unchanged contract): STT -> LLM -> one TTS call for the whole reply.
 * input:   { type: 'text', text } | { type: 'audio', mimeType, data /* base64 *\/, transcript? }
 * Output modality mirrors input modality (audio in -> audio out, text in -> text out).
 */
export const processInteraction = async ({ input, context = {}, runChat }) => {
  const t0 = Date.now();
  const timings = {};
  const { inputModality, userText, stt, clientTranscript } = await resolveUserInput(input, timings);
  const language = resolveLanguage(stt, userText);

  const tChat = Date.now();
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
        tts = { provider: replyAudio.provider, voice: replyAudio.voice, chars: replyAudio.chars, languageCode: replyAudio.languageCode, spokenText: spoken, latencyMs: timings.ttsMs };
      } catch (err) {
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
  timings.ttfaMs = outputModality === 'audio' ? timings.totalMs : undefined;
  logger.info('[voice] Interaction complete', { inputModality, outputModality, degraded, ...timings });
  return { inputModality, outputModality, degraded, userText, replyText, replyAudio, stt, tts, timings, chatResult };
};

const makeLimiter = (max) => {
  let active = 0; const waiting = [];
  const next = () => { active -= 1; waiting.shift()?.(); };
  return async (fn) => {
    if (active >= max) await new Promise((r) => waiting.push(r));
    active += 1;
    try { return await fn(); } finally { next(); }
  };
};

/**
 * Streaming path (audio in only): the LLM streams text, each finished sentence is sent to TTS
 * immediately, and audio chunks are delivered in order via onAudioChunk while the model is
 * still writing. Time-to-first-audio ~ STT + LLM first sentence + one short TTS call.
 *
 * onAudioChunk({ seq, text, audio|null }) is awaited in order; audio is null if that chunk's TTS failed.
 */
export const processInteractionStream = async ({ input, context = {}, runChatStream, onAudioChunk }) => {
  const t0 = Date.now();
  const timings = {};
  const { inputModality, userText, stt, clientTranscript } = await resolveUserInput(input, timings);
  if (inputModality !== 'audio') throw fail('Streaming is audio-only', 400, 'BAD_TYPE');
  const language = resolveLanguage(stt, userText);

  const tts = await getTtsProvider(); // cached after warm-up
  const limit = makeLimiter(TTS_MAX_CONCURRENCY);
  const splitter = new SentenceSplitter();
  const ttsMeta = { chunks: 0, failed: 0, chars: 0, spoken: [], provider: null, voice: null, languageCode: null };
  let seq = 0; let tailPromise = Promise.resolve(); let gotDelta = false; let firstTtsStart = null;

  const enqueue = (rawSentence) => {
    const sentence = gotDelta ? annaVoice(rawSentence) : rawSentence;
    const spoken = toSpokenText(sentence);
    if (!spoken) return;
    const mySeq = seq++;
    firstTtsStart ??= Date.now();
    const synth = limit(() => tts.synthesize(spoken, { languageCode: language ?? undefined }))
      .then((audio) => ({ audio }), (err) => ({ err }));

    // Delivery is strictly ordered even though synthesis runs concurrently.
    tailPromise = tailPromise.then(async () => {
      const { audio, err } = await synth;
      ttsMeta.chunks += 1; ttsMeta.chars += spoken.length; ttsMeta.spoken.push(spoken);
      if (err) {
        ttsMeta.failed += 1;
        logger.error('[voice] TTS chunk failed', { seq: mySeq, message: err.message });
      } else {
        ttsMeta.provider ??= audio.provider; ttsMeta.voice ??= audio.voice; ttsMeta.languageCode ??= audio.languageCode;
        timings.ttfaMs ??= Date.now() - t0;
      }
      await onAudioChunk({ seq: mySeq, text: sentence.trim(), audio: err ? null : audio });
    });
  };

  const tChat = Date.now();
  const chatResult = await runChatStream({
    ...context, message: userText, inputModality, stt, clientTranscript, language,
    onDelta: (d) => { gotDelta = true; splitter.push(d).forEach(enqueue); },
  });
  timings.llmMs = Date.now() - tChat;
  timings.llmFirstTokenMs = chatResult.llmFirstTokenMs;

  if (gotDelta) splitter.flush().forEach(enqueue);
  else enqueue(chatResult.reply); // verbatim recall, structured mode or non-streaming provider

  await tailPromise;
  timings.ttsMs = firstTtsStart ? Date.now() - firstTtsStart : undefined;
  timings.totalMs = Date.now() - t0;

  const degraded = ttsMeta.failed > 0 || ttsMeta.chunks === 0;
  const outputModality = ttsMeta.chunks > ttsMeta.failed ? 'audio' : 'text';
  const ttsLog = ttsMeta.chunks ? {
    provider: ttsMeta.provider, voice: ttsMeta.voice, chars: ttsMeta.chars, languageCode: ttsMeta.languageCode,
    chunks: ttsMeta.chunks, failedChunks: ttsMeta.failed, spokenText: ttsMeta.spoken.join(' '), latencyMs: timings.ttsMs,
  } : null;

  logger.info('[voice] Streaming interaction complete', { outputModality, degraded, ...timings });
  return { inputModality, outputModality, degraded, userText, replyText: chatResult.reply, stt, tts: ttsLog, timings, chatResult };
};