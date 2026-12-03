import { GoogleGenAI } from '@google/genai';
import logger from '../../utils/logger.js';
import dotenv from 'dotenv';
dotenv.config();

const ai = new GoogleGenAI({
  vertexai: true,
  project:  process.env.GCP_PROJECT_ID,
  location: process.env.GCP_LOCATION ?? 'us-central1',
});
const MODEL = process.env.GEMINI_MODEL ?? 'gemini-2.5-flash';

export const generate = async (messages) => {
  const systemMsg = messages.find((m) => m.role === 'system');
  const turns      = messages.filter((m) => m.role !== 'system');

  logger.info('[gemini] Sending request', { turns: turns.length, hasSystemPrompt: !!systemMsg });

  const contents = turns.map((m) => ({
    role:  m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const t0 = Date.now();
  let response;

  try {
    response = await ai.models.generateContent({
      model:  MODEL,
      config: {
        systemInstruction: systemMsg?.content ?? '',
        temperature:       0.85,
        maxOutputTokens:   1500,          // headroom for JSON structure + reply text
        topP:              0.9,
        thinkingConfig: {
          thinkingBudget: 0,             // Priority 1 (low latency): ANNA is a real-time persona bot, not a reasoning agent — thinking tokens were silently eating the output budget
        },
      },
      contents,
    });
  } catch (err) {
    logger.error('[gemini] API call failed', { message: err.message, status: err?.status ?? 'unknown' });
    throw Object.assign(new Error('Gemini API request failed'), { status: err?.status ?? 502 });
  }

  const candidate = response.candidates?.[0];

  // Distinct failure mode from empty/malformed — must not be conflated with generic parse failures downstream
  if (candidate?.finishReason === 'MAX_TOKENS') {
    logger.error('[gemini] Response truncated — MAX_TOKENS', {
      promptTokens:     response.usageMetadata?.promptTokenCount,
      thoughtsTokens:   response.usageMetadata?.thoughtsTokenCount,
      candidatesTokens: response.usageMetadata?.candidatesTokenCount,
    });
    throw Object.assign(new Error('Gemini response truncated at token limit'), { status: 502 });
  }

  if (candidate?.finishReason && !['STOP', 'MAX_TOKENS'].includes(candidate.finishReason)) {
    logger.warn('[gemini] Unusual finishReason', { finishReason: candidate.finishReason });
  }

  const content = response.text;
  if (!content || typeof content !== 'string' || !content.trim()) {
    logger.error('[gemini] Empty response text', {
      candidates:   response?.candidates?.length ?? 0,
      finishReason: candidate?.finishReason ?? 'unknown',
    });
    throw Object.assign(new Error('Empty response from Gemini'), { status: 502 });
  }

  logger.info('[gemini] Response received', {
    latencyMs:        Date.now() - t0,
    replyPreview:     content.slice(0, 60),
    promptTokens:     response.usageMetadata?.promptTokenCount ?? null,
    candidatesTokens: response.usageMetadata?.candidatesTokenCount ?? null,
  });

  // Contract: every provider MUST return { content, model, raw? } — enforced via assertProviderShape in chat.js
  return {
    content,
    model: response.modelVersion ?? MODEL,
  };
};