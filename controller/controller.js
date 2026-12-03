import { getHistory, saveMessages }      from '../services/conversation.service.js';
import { detectGap }                     from '../context/gapDetector.js';
import { buildReEngagementContext }      from '../context/reEngagementContext.js';
import { SYSTEM_PROMPT, RESPONSE_FORMAT } from '../prompts/anna.persona.js';
import { deriveMood }                    from '../utils/deriveMood.js';
import logger                            from '../utils/logger.js';
import { parseReply } from '../utils/parseReply.js';
import { detectMemoryIntent } from '../utils/detectMemoryIntent.js';
import { recallMessages }     from '../services/memory.service.js';
import dotenv from 'dotenv';
dotenv.config();


const PROVIDERS = {
  gemini:     () => import('../providers/llm/gemini.js'),
  cerebras:   () => import('../providers/llm/cerebras.js'),
  openrouter: () => import('../providers/llm/openrouter.provider.js'),
};

const providerKey = process.env.LLM_PROVIDER ?? 'openrouter';
console.log('LLM_PROVIDER =', process.env.LLM_PROVIDER);
if (!PROVIDERS[providerKey]) {
  throw new Error(`[chat] Unknown LLM_PROVIDER="${providerKey}". Valid: ${Object.keys(PROVIDERS).join(', ')}`);
}

const { generate } = await PROVIDERS[providerKey]();
logger.info(`[chat] LLM provider loaded`, { provider: providerKey });

// ─────────────────────────────────────────────

function deriveStyleFields(style, content) {
  if (!style) return {};
  const words = content.trim().split(/\s+/).length;
  return {
    language: {
      detected: style.language ?? null,
      script:   style.script   ?? null,
    },
    style: {
      register:   style.register   ?? null,
      isHinglish: style.isHinglish ?? false,
      hasAbuse:   style.hasAbuse   ?? false,
      hasCursing: style.hasCursing ?? false,
      length:     words < 10 ? 'short' : words <= 50 ? 'medium' : 'long',
    },
  };
}

// ─────────────────────────────────────────────

export const chat = async (req, res) => {
  try {
    const { text } = req.body;

    if (!text || typeof text !== 'string' || text.trim() === '') {
      logger.warn('[chat] Bad request — missing or invalid text field');
      return res.status(400).json({ success: false, error: 'text is required' });
    }

    const userInput = text.trim();
    logger.info('[chat] Incoming message', { preview: userInput.slice(0, 60) });

    const gap = await detectGap();
    const reEngagement = buildReEngagementContext(gap);
    logger.info('[chat] Gap detected', { tier: gap.tier, hoursAgo: gap.hoursAgo });

    if (reEngagement) logger.info('[chat] Re-engagement context injected', { tier: gap.tier });

    const history = await getHistory();
    logger.info('[chat] History fetched', { turns: history.length });

    // inside chat(), after history fetch:
    const memoryIntent = detectMemoryIntent(userInput);
    let memoryContext  = null;

    if (memoryIntent.isMemoryQuery) {
      logger.info('[chat] Memory query detected', { type: memoryIntent.type });
      memoryContext = await recallMessages(memoryIntent);
    }

    if (memoryIntent.isMemoryQuery && !memoryContext) {
      logger.info('[chat] Memory query — no results found');
      return res.status(200).json({
        success: true,
        reply: 'Us date ki koi baat nahi mili mere paas. Shayad us din hum mile nahi the? 🤔',
      });
    }

    // Remove memoryContext from effectivePrompt entirely:
    const effectivePrompt = [
      SYSTEM_PROMPT,
      reEngagement?.content ?? '',
      RESPONSE_FORMAT,
    ].filter(Boolean).join('\n\n');

    // Inject memory as a high-recency message block right before user turn:
    const memoryBlock = memoryContext
      ? {
          role: 'user',   // 'user' role forces model to respond TO it — higher weight than system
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
      ...(memoryBlock ? [memoryBlock, memoryAck] : []),   // injected RIGHT before user turn
      { role: 'user', content: userInput },
    ];

    // ── LLM call ──
    const t0 = Date.now();
    // 3. Fix destructuring — provider returns `content`, not `text`
    const { content: raw, model: usedModel } = await generate(messages);
    
    const latencyMs = Date.now() - t0;

    // 4. parseReply now returns { content } not { reply }
    const { content: reply, style, emotion: llmEmotion } = parseReply(raw);

    logger.info('[chat] LLM responded', {
      latencyMs,
      replyPreview: reply?.slice(0, 60),
      provider:     providerKey,
      model:        usedModel ?? 'unknown',
      structured:   !!style,   // rename: stylePopulated → structured, false is fine
    });

    if (!reply) {
      logger.error('[chat] Empty reply after parse — aborting save');
      return res.status(502).json({ success: false, error: 'Empty reply from model' });
    }

    // ── Hume + mood (user message only, non-blocking) ──
    const mood = deriveMood(llmEmotion?.scores, null);

    const turnIndex            = history.length;
    const userStyleFields      = deriveStyleFields(style, userInput);
    const assistantStyleFields = deriveStyleFields(style, reply);

    await saveMessages([
      {
        role:    'user',
        content: userInput,
        ...userStyleFields,
        emotion: llmEmotion ?? {},
        mood:    mood    ?? {},
        context: {
          gapTier:        gap.tier,
          hoursAgo:       gap.hoursAgo,
          isReEngagement: !!reEngagement,
          turnIndex,
        },
      },
      {
        role:    'assistant',
        content: reply,
        ...assistantStyleFields,
        context: { turnIndex: turnIndex + 1 },
        meta: {
          provider:  providerKey,
          model:     usedModel ?? null,
          latencyMs,
        },
      },
    ]);

    logger.info('[chat] Messages persisted to MongoDB');
    return res.status(200).json({ success: true, reply });

  } catch (error) {
    const isProviderError = !!error?.status;
    logger.error('[chat] Request failed', {
      message:        error.message,
      status:         error?.status ?? 'internal',
      isProviderError,
      provider:       providerKey,
      stack:          error.stack,
    });

    return res.status(isProviderError ? 502 : 500).json({
      success: false,
      error: isProviderError ? 'LLM provider error — retry shortly' : 'Internal server error',
    });
  }
};