import mongoose from 'mongoose';
import fs from 'fs/promises';
import dotenv from 'dotenv';
import { getHistory, saveMessages }           from './conversation.service.js';
import { recallMessages }                     from './memory.service.js';
import { nextTurnIndexes }                    from '../context/turnCounter.js';
import { detectGap }                          from '../context/gapDetector.js';
import { buildReEngagementContext }           from '../context/reEngagementContext.js';
import { buildTimeContext, renderTimeBlock, isTimeQuestion, verifyClockAnswer } from '../context/timeContext.js';
import { SYSTEM_PROMPT, RESPONSE_FORMAT }     from '../prompts/anna.persona.js';
import { deriveMood }                         from '../utils/deriveMood.js';
import { parseReply }                         from '../utils/parseReply.js';
import { detectMemoryIntent }                 from '../utils/detectMemoryIntent.js';
import { detectLanguageStyle }                from '../utils/styleDetector.js';
import logger                                 from '../utils/logger.js';
import { languageInstruction, turnLanguageNote } from '../utils/language.js';
import { getEmotion }                         from '../providers/emotion/index.js';
import { Message }                            from '../models/message.model.js';
import { Type }                               from '@google/genai';
import { unwrapReply }                        from '../utils/unwrapReply.js';
import { getLlm, llmProviderKey }             from '../providers/llm/index.js';
import { getPromptBlock }                     from './userMemory.service.js';

dotenv.config();

// ─── LLM provider (provider-agnostic; swap via LLM_PROVIDER) ──────────────────
// Same loader as titles and memory extraction (providers/llm/index.js): one provider everywhere.
// An unknown LLM_PROVIDER still fails fast at startup.
export const LLM_PROVIDER_KEY = llmProviderKey();

const llm = await getLlm();
const { generate } = llm;
const generateStream = typeof llm.generateStream === 'function' ? llm.generateStream : null;
logger.info('[chat] LLM provider loaded', { provider: LLM_PROVIDER_KEY, streaming: !!generateStream });

// Plain-text replies are ~150 fewer output tokens per turn and can be streamed to TTS.
// Labels (language, emotion) are computed outside the critical path instead of asked from the LLM.
// Set LLM_STRUCTURED_OUTPUT=true to restore the old JSON contract (disables streaming).
const STRUCTURED = process.env.LLM_STRUCTURED_OUTPUT === 'true';
const PLAIN_MAX_TOKENS = Number(process.env.LLM_PLAIN_MAX_TOKENS ?? 400);

// CHANGED: 'session' = prompt history isolated per chat (Claude/ChatGPT behaviour);
// 'user' = one continuous thread across all chats (old behaviour).
const HISTORY_SCOPE = process.env.HISTORY_SCOPE ?? 'session';

// ─── Helpers ──────────────────────────────────────────────────────────────────
const REGISTERS = ['formal', 'casual', 'banter', 'emotional', 'task', 'romantic', 'advisory'];
const STT_MIN_CONFIDENCE = Number(process.env.STT_MIN_CONFIDENCE ?? 0.6);

const failWith = (message, status) => Object.assign(new Error(message), { status });
const lengthBucket = (content) => {
  const words = content.trim().split(/\s+/).length;
  return words < 10 ? 'short' : words <= 50 ? 'medium' : 'long';
};

/** language/script/isHinglish are deterministic per message. register/abuse/cursing only come from
 *  the LLM in structured mode and are left unset otherwise (honest null > wrong label). */
const styleFields = (content, llmStyle = null) => {
  const d = detectLanguageStyle(content);
  return {
    language: { detected: d.language, script: d.script },
    style: {
      isHinglish: d.isHinglish,
      length: lengthBucket(content),
      ...(llmStyle && REGISTERS.includes(llmStyle.register) ? { register: llmStyle.register } : {}),
      ...(llmStyle ? { hasAbuse: !!llmStyle.hasAbuse, hasCursing: !!llmStyle.hasCursing } : {}),
    },
  };
};

// Serialise writes per scope so the next turn's history/gap queries always see the previous turn.
const pendingWrites = new Map();
const scopeKey = ({ sessionId, userId }) => sessionId ?? userId ?? 'global';

const persist = (scope, docs) => {
  const p = saveMessages(docs)
    .then(() => logger.info('[chat] Messages persisted to MongoDB', { count: docs.length }))
    .catch(async (err) => {
      logger.error('[chat] PERSIST FAILED — turn written to dead-letter file', { message: err.message });
      await fs.appendFile('logs/failed-persist.jsonl', JSON.stringify({ at: new Date().toISOString(), docs }) + '\n').catch(() => {});
    })
    .finally(() => { if (pendingWrites.get(scope) === p) pendingWrites.delete(scope); });
  pendingWrites.set(scope, p);
  return p;
};

/** Hume labels the user turn after the reply is out. Never on the critical path. */
const labelEmotionAsync = (userMessageId, text) =>
  getEmotion(text)
    .then((e) => {
      if (!e) return;
      const mood = deriveMood(e.scores, null);
      return Message.updateOne({ _id: userMessageId }, { $set: { emotion: e, ...(mood ? { mood } : {}) } });
    })
    .catch((err) => logger.warn('[chat] Emotion labeling failed', { message: err.message }));

// ─── Turn preparation (everything before the LLM call) ────────────────────────
// CHANGED: accepts `turnIndex` (index of the USER message in the session, 0-based, from sessionService).
const prepareTurn = async ({ message, inputModality, sessionId, userId, language, turnIndex }) => {
  const userInput = String(message ?? '').trim();
  if (!userInput) throw failWith('text is required', 400);
  if (!sessionId) throw failWith('sessionId is required', 400); // CHANGED: resolve via sessionService first
  logger.info('[chat] Incoming message', { preview: userInput.slice(0, 60), inputModality, language, sessionId });

  const scope = scopeKey({ sessionId, userId });
  await pendingWrites.get(scope); // previous turn must be stored before we read history/gap

  const turnStart = new Date();
  const clock = buildTimeContext({ now: turnStart });

  // Independent reads run together instead of one after another.
  const memoryIntent = detectMemoryIntent(userInput);
  const [gap, history, turnIdx, memoryContext, userMemory] = await Promise.all([
    detectGap({ userId, before: turnStart }), // stays user-scoped: gap/re-engagement is across chats
    // CHANGED: conversation.service.getHistory must filter by sessionId when it is truthy
    getHistory({ userId, sessionId: HISTORY_SCOPE === 'session' ? sessionId : null }),
    // CHANGED: handler-supplied index (Redis counter) wins; legacy counter only as fallback
    Number.isInteger(turnIndex)
      ? Promise.resolve({ user: turnIndex, assistant: turnIndex + 1 })
      : nextTurnIndexes({ sessionId, userId }),
    memoryIntent.isMemoryQuery ? recallMessages({ ...memoryIntent, userId }) : Promise.resolve(null),
    // What ANNA knows about this user (profile + things they told her). Cached in Redis; never throws.
    getPromptBlock({ userId }),
  ]);
  logger.info('[chat] Context loaded', { gapTier: gap.tier, minutesAgo: gap.minutesAgo, turns: history.length, turnIndex: turnIdx.user });

  if (memoryIntent.isMemoryQuery && !memoryContext) {
    logger.info('[chat] Memory query — no results found');
    return { shortCircuit: { reply: 'Us date ki koi baat nahi mili mere paas. Shayad us din hum mile nahi the? 🤔', persisted: false, userMessageId: null, assistantMessageId: null } };
  }

  const reEngagement = buildReEngagementContext(gap);

  // Static system prompt (cache-friendly). Everything that changes per turn rides in the user turn.
  const system = [SYSTEM_PROMPT, STRUCTURED ? RESPONSE_FORMAT : ''].filter(Boolean).join('\n\n');
  const turnContext = [
    '[CONTEXT — not spoken by the user]',
    renderTimeBlock(clock),
    reEngagement?.content ?? '',
    userMemory?.text ?? '',
    languageInstruction(language).trim(),
    '[END CONTEXT]',
  ].filter(Boolean).join('\n');

  const memoryBlock = memoryContext ? {
    role: 'user',
    content:
      `[SYSTEM MEMORY RETRIEVAL - NOT A USER MESSAGE]\n` +
      `The following are EXACT messages from the database. ` +
      `When the user asks for exact messages, you MUST copy them verbatim. ` +
      `Do NOT paraphrase. Do NOT deflect. Just read them out.\n\n${memoryContext}`,
  } : null;
  const memoryAck = memoryContext ? { role: 'assistant', content: 'Main in messages ko padh rahi hoon aur tumhe bataungi.' } : null;

  const messages = [
    { role: 'system', content: system },
    ...history,
    ...(memoryBlock ? [memoryBlock, memoryAck] : []),
    { role: 'user', content: `${turnContext}\n\n${userInput}${turnLanguageNote(language)}` },
  ];

  return {
    userInput, scope, gap, reEngagement, clock, turnIdx, messages,
    memoryFactIds: userMemory?.factIds ?? [],
    timeQuestion: isTimeQuestion(userInput),
  };
};

// ─── Turn finalisation (parse, label, persist) ────────────────────────────────
const finalizeTurn = ({ prep, raw, usedModel, latencyMs, firstTokenMs, inputModality, sessionId, userId, stt, clientTranscript }) => {
  const { content: reply, meta: llmStyle, emotion: llmEmotion } = STRUCTURED ? parseReply(raw) : { content: unwrapReply(raw), meta: null, emotion: null };
  if (!reply) {
    logger.error('[chat] Empty reply after parse — aborting save');
    throw failWith('Empty reply from model', 502);
  }

  const { userInput, scope, gap, reEngagement, clock, turnIdx, timeQuestion, memoryFactIds } = prep;
  const userMessageId = new mongoose.Types.ObjectId();
  const assistantMessageId = new mongoose.Types.ObjectId();

  const flags = [];
  let include = true;
  if (timeQuestion) {
    flags.push('time-sensitive');
    const verdict = verifyClockAnswer(reply, clock);
    if (verdict && !verdict.ok) {
      flags.push('clock-mismatch');
      include = false; // a wrong time/date answer must never reach the fine-tuning set
      logger.warn('[chat] Reply contradicts server clock', { problems: verdict.problems });
    }
  }
  const lowConfidence = typeof stt?.confidence === 'number' && stt.confidence < STT_MIN_CONFIDENCE;

  const docs = [
    {
      _id: userMessageId, userId, sessionId, role: 'user', content: userInput,
      ...styleFields(userInput, STRUCTURED ? llmStyle : null),
      // Structured mode only: LLM-guessed emotion, tagged as such so it can be filtered out later.
      ...(STRUCTURED && llmEmotion ? { emotion: { ...llmEmotion, source: 'llm-guess' } } : {}),
      modality: { input: inputModality },
      ...(stt || clientTranscript ? {
        voice: {
          ...(stt ? { stt: { provider: stt.provider, model: stt.model, confidence: stt.confidence ?? undefined, language: stt.language ?? undefined, audioBytes: stt.audioBytes, latencyMs: stt.latencyMs } } : {}),
          ...(clientTranscript ? { clientTranscript } : {}),
        },
      } : {}),
      training: { include, flags: [...flags, ...(lowConfidence ? ['low-stt-confidence'] : [])] },
      context: { gapTier: gap.tier, hoursAgo: gap.hoursAgo, isReEngagement: !!reEngagement, turnIndex: turnIdx.user },
    },
    {
      _id: assistantMessageId, userId, sessionId, role: 'assistant', content: reply,
      ...styleFields(reply, STRUCTURED ? llmStyle : null),
      context: { turnIndex: turnIdx.assistant, replyToId: userMessageId },
      // memoryFactIds: which remembered facts the model saw for this reply (Phase 3: rebuild the exact prompt).
      meta: { provider: LLM_PROVIDER_KEY, model: usedModel ?? null, latencyMs, firstTokenMs: firstTokenMs ?? undefined, clock: { iso: clock.iso, tz: clock.tz }, memoryFactIds },
      training: { include, flags },
    },
  ];

  // Not awaited: the reply must not wait for the DB. Callers that need the rows (voice
  // outcome update) await `persisted`; the next turn waits on pendingWrites automatically.
  const persisted = persist(scope, docs);
  // Label only after the insert: updating a row that is not written yet would match nothing.
  if (!STRUCTURED) persisted.then(() => labelEmotionAsync(userMessageId, userInput));

  return { reply, persisted, userMessageId: String(userMessageId), assistantMessageId: String(assistantMessageId) };
};

// ─── Public API (transport-agnostic: HTTP and WebSocket both call these) ──────
/**
 * @returns {{ reply, persisted: Promise, userMessageId, assistantMessageId }}
 */
export const runChat = async ({ message, inputModality = 'text', sessionId = null, userId = null, turnIndex, stt = null, clientTranscript, language = null }) => {
  const prep = await prepareTurn({ message, inputModality, sessionId, userId, language, turnIndex });
  if (prep.shortCircuit) return prep.shortCircuit;

  const t0 = Date.now();
  const { content: raw, model: usedModel } = await generate(prep.messages, STRUCTURED ? {} : { maxOutputTokens: PLAIN_MAX_TOKENS, json: false  });
  const latencyMs = Date.now() - t0;
  logger.info('[chat] LLM responded', { latencyMs, provider: LLM_PROVIDER_KEY, model: usedModel ?? 'unknown' });

  return finalizeTurn({ prep, raw, usedModel, latencyMs, inputModality, sessionId, userId, stt, clientTranscript });
};

/**
 * Streaming variant: onDelta(text) fires as tokens arrive (voice pipeline turns these into
 * sentences -> TTS). Falls back to one onDelta with the full reply when the provider cannot
 * stream or structured output is on. Returns the same shape as runChat plus llmFirstTokenMs.
 */
export const runChatStream = async ({ message, inputModality = 'text', sessionId = null, userId = null, turnIndex, stt = null, clientTranscript, language = null, onDelta }) => {
  const prep = await prepareTurn({ message, inputModality, sessionId, userId, language, turnIndex });
  if (prep.shortCircuit) return { ...prep.shortCircuit, streamed: false };

  const t0 = Date.now();
  let raw; let usedModel; let firstTokenMs = null; let streamed = false;

  if (generateStream && !STRUCTURED) {
    ({ content: raw, model: usedModel, firstTokenMs } = await generateStream(prep.messages, {
      maxOutputTokens: PLAIN_MAX_TOKENS,
      onDelta: (d) => { streamed = true; onDelta?.(d); },
    }));
  } else {
    ({ content: raw, model: usedModel } = await generate(prep.messages, STRUCTURED ? {} : { maxOutputTokens: PLAIN_MAX_TOKENS, json: false }));
    firstTokenMs = Date.now() - t0;
  }
  const latencyMs = Date.now() - t0;
  logger.info('[chat] LLM responded', { latencyMs, firstTokenMs, streamed, provider: LLM_PROVIDER_KEY, model: usedModel ?? 'unknown' });

  const result = finalizeTurn({ prep, raw, usedModel, latencyMs, firstTokenMs, inputModality, sessionId, userId, stt, clientTranscript });
  return { ...result, streamed, llmFirstTokenMs: firstTokenMs };
};

export const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    reply: { type: Type.STRING },
    mood:  { type: Type.STRING },   // placeholder: match your real fields
  },
  required: ['reply'],
};