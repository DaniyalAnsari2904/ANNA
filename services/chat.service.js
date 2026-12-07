import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { getHistory, saveMessages }           from './conversation.service.js';
import { recallMessages }                     from './memory.service.js';
import { detectGap }                          from '../context/gapDetector.js';
import { buildReEngagementContext }           from '../context/reEngagementContext.js';
import { SYSTEM_PROMPT, RESPONSE_FORMAT }     from '../prompts/anna.persona.js';
import { deriveMood }                         from '../utils/deriveMood.js';
import { parseReply }                         from '../utils/parseReply.js';
import { detectMemoryIntent }                 from '../utils/detectMemoryIntent.js';
import logger                                 from '../utils/logger.js';
import { languageInstruction, turnLanguageNote } from '../utils/language.js';

dotenv.config();

// ─── LLM provider (provider-agnostic; swap via LLM_PROVIDER) ──────────────────
const PROVIDERS = {
  gemini:     () => import('../providers/llm/gemini.js'),
  cerebras:   () => import('../providers/llm/cerebras.js'),
  openrouter: () => import('../providers/llm/openrouter.provider.js'),
};

export const LLM_PROVIDER_KEY = process.env.LLM_PROVIDER ?? 'openrouter';
if (!PROVIDERS[LLM_PROVIDER_KEY]) {
  throw new Error(`[chat] Unknown LLM_PROVIDER="${LLM_PROVIDER_KEY}". Valid: ${Object.keys(PROVIDERS).join(', ')}`);
}

const { generate } = await PROVIDERS[LLM_PROVIDER_KEY]();
logger.info('[chat] LLM provider loaded', { provider: LLM_PROVIDER_KEY });

// ─── Helpers ──────────────────────────────────────────────────────────────────
// Must match models/message.model.js. An out-of-enum value would fail the whole
// insertMany and lose the turn, so unknown values are dropped, not saved.
const REGISTERS = ['formal', 'casual', 'banter', 'emotional', 'task', 'romantic', 'advisory'];
const STT_MIN_CONFIDENCE = Number(process.env.STT_MIN_CONFIDENCE ?? 0.6);

function deriveStyleFields(style, content) {
  if (!style) return {};
  const words = content.trim().split(/\s+/).length;
  return {
    language: {
      detected: style.language ?? null,
      script:   style.script   ?? null,
    },
    style: {
      register:   REGISTERS.includes(style.register) ? style.register : undefined,
      isHinglish: style.isHinglish ?? false,
      hasAbuse:   style.hasAbuse   ?? false,
      hasCursing: style.hasCursing ?? false,
      length:     words < 10 ? 'short' : words <= 50 ? 'medium' : 'long',
    },
  };
}

const failWith = (message, status) => Object.assign(new Error(message), { status });

// ─── Core chat logic (transport-agnostic: HTTP and WebSocket both call this) ──
/**
 * @param {object} p
 * @param {string} p.message          user text (for voice: the raw STT transcript)
 * @param {'text'|'audio'} [p.inputModality]
 * @param {object|null} [p.stt]       STT result { provider, model, confidence, language, audioBytes, latencyMs }
 * @param {string} [p.clientTranscript] optional reference transcript supplied by the client
 * @param {string|null} [p.language]  BCP-47 code of the user's spoken/typed language (e.g. 'hi-IN'),
 *                                    resolved in voicePipeline; drives the reply-language instruction
 * @returns {{ reply, persisted, userMessageId, assistantMessageId }}
 */
export const runChat = async ({
  message,
  inputModality = 'text',
  sessionId = null,
  userId = null,
  stt = null,
  clientTranscript,
  language = null,
}) => {
  const userInput = String(message ?? '').trim();
  if (!userInput) throw failWith('text is required', 400);

  logger.info('[chat] Incoming message', { preview: userInput.slice(0, 60), inputModality, language });

  const gap = await detectGap();
  const reEngagement = buildReEngagementContext(gap);
  logger.info('[chat] Gap detected', { tier: gap.tier, hoursAgo: gap.hoursAgo });
  if (reEngagement) logger.info('[chat] Re-engagement context injected', { tier: gap.tier });

  const history = await getHistory();
  logger.info('[chat] History fetched', { turns: history.length });

  const memoryIntent = detectMemoryIntent(userInput);
  let memoryContext = null;

  if (memoryIntent.isMemoryQuery) {
    logger.info('[chat] Memory query detected', { type: memoryIntent.type });
    memoryContext = await recallMessages(memoryIntent);
  }

  if (memoryIntent.isMemoryQuery && !memoryContext) {
    logger.info('[chat] Memory query — no results found');
    return {
      reply: 'Us date ki koi baat nahi mili mere paas. Shayad us din hum mile nahi the? 🤔',
      persisted: false,
      userMessageId: null,
      assistantMessageId: null,
    };
  }

  // Language instruction goes last so it overrides the persona's default Hinglish style.
  // Returns '' for English / unknown, so those turns are unchanged.
  const effectivePrompt = [
    SYSTEM_PROMPT,
    reEngagement?.content ?? '',
    RESPONSE_FORMAT,
    languageInstruction(language),
  ]
    .filter(Boolean)
    .join('\n\n');

  // Memory is injected as a high-recency block right before the user turn.
  const memoryBlock = memoryContext
    ? {
        role: 'user', // 'user' role forces the model to respond TO it — higher weight than system
        content:
          `[SYSTEM MEMORY RETRIEVAL - NOT A USER MESSAGE]\n` +
          `The following are EXACT messages from the database. ` +
          `When the user asks for exact messages, you MUST copy them verbatim. ` +
          `Do NOT paraphrase. Do NOT deflect. Just read them out.\n\n` +
          `${memoryContext}`,
      }
    : null;

  const memoryAck = memoryContext
    ? { role: 'assistant', content: 'Main in messages ko padh rahi hoon aur tumhe bataungi.' }
    : null;

  const messages = [
    { role: 'system', content: effectivePrompt },
    ...history,
    ...(memoryBlock ? [memoryBlock, memoryAck] : []),
    { role: 'user', content: userInput + turnLanguageNote(language) },
  ];

  // ── LLM call ──
  const t0 = Date.now();
  const { content: raw, model: usedModel } = await generate(messages);
  const latencyMs = Date.now() - t0;

  // parseReply returns the persona's style labels under `meta`
  // (the old controller read `style`, which never existed, so language/style
  // labels were silently never saved).
  const { content: reply, meta: style, emotion: llmEmotion } = parseReply(raw);

  logger.info('[chat] LLM responded', {
    latencyMs,
    replyPreview: reply?.slice(0, 60),
    provider:     LLM_PROVIDER_KEY,
    model:        usedModel ?? 'unknown',
    structured:   !!style,
  });

  if (!reply) {
    logger.error('[chat] Empty reply after parse — aborting save');
    throw failWith('Empty reply from model', 502);
  }

  const mood = deriveMood(llmEmotion?.scores, null);
  const turnIndex = history.length;

  // Pre-generate ids so the assistant turn can point at the user turn.
  const userMessageId = new mongoose.Types.ObjectId();
  const assistantMessageId = new mongoose.Types.ObjectId();

  const lowConfidence =
    typeof stt?.confidence === 'number' && stt.confidence < STT_MIN_CONFIDENCE;

  // ids are pre-generated above, so nothing here depends on saveMessages' return value
  await saveMessages([
    {
      _id: userMessageId,
      userId,
      sessionId,
      role:    'user',
      content: userInput,
      ...deriveStyleFields(style, userInput),
      emotion: llmEmotion ?? {},
      mood:    mood ?? {},
      modality: { input: inputModality },
      ...(stt || clientTranscript
        ? {
            voice: {
              ...(stt
                ? {
                    stt: {
                      provider:   stt.provider,
                      model:      stt.model,
                      confidence: stt.confidence ?? undefined,
                      language:   stt.language ?? undefined,
                      audioBytes: stt.audioBytes,
                      latencyMs:  stt.latencyMs,
                    },
                  }
                : {}),
              // `content` stays the raw STT transcript; this is the client's reference text.
              // Differences between the two give you STT error data for Phase 3.
              ...(clientTranscript ? { clientTranscript } : {}),
            },
          }
        : {}),
      // Flag, don't exclude: Phase 3 decides what to do with noisy transcripts.
      ...(lowConfidence ? { training: { flags: ['low-stt-confidence'] } } : {}),
      context: {
        gapTier:        gap.tier,
        hoursAgo:       gap.hoursAgo,
        isReEngagement: !!reEngagement,
        turnIndex,
      },
    },
    {
      _id: assistantMessageId,
      userId,
      sessionId,
      role:    'assistant',
      content: reply,
      ...deriveStyleFields(style, reply),
      context: { turnIndex: turnIndex + 1, replyToId: userMessageId },
      meta: {
        provider:  LLM_PROVIDER_KEY,
        model:     usedModel ?? null,
        latencyMs,
      },
    },
  ]);

  logger.info('[chat] Messages persisted to MongoDB', { count: 2 });

  return {
    reply,
    persisted: true,
    userMessageId: String(userMessageId),
    assistantMessageId: String(assistantMessageId),
  };
};