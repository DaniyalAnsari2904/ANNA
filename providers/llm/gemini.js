import { GoogleGenAI } from '@google/genai';
import logger from '../../utils/logger.js';
import dotenv from 'dotenv';
dotenv.config();

const ai = new GoogleGenAI({
  vertexai: true,
  project:  process.env.GCP_PROJECT_ID,
  // Latency: set GCP_LOCATION to the nearest region that serves your model (e.g. asia-south1), verify availability, then measure.
  location: process.env.GCP_LOCATION ?? 'us-central1',
});
const MODEL = process.env.GEMINI_MODEL ?? 'gemini-2.5-flash';

// Gemini 3 models use thinkingLevel; 2.x models use thinkingBudget.
const thinkingConfig = /gemini-3/i.test(MODEL)
  ? { thinkingLevel: process.env.GEMINI_THINKING_LEVEL ?? 'minimal' }
  : { thinkingBudget: 0 }; // real-time persona bot, not a reasoner

/**
 * json: true  -> API-enforced JSON output (blocking path only, never for streamed/spoken text)
 * schema      -> optional responseSchema to go with json
 */
const buildRequest = (messages, { maxOutputTokens, json = false, schema } = {}) => {
  const systemMsg = messages.find((m) => m.role === 'system');
  const turns = messages.filter((m) => m.role !== 'system');
  return {
    turns,
    hasSystem: !!systemMsg,
    req: {
      model: MODEL,
      config: {
        systemInstruction: systemMsg?.content ?? '',
        temperature: 0.85,
        maxOutputTokens: maxOutputTokens ?? Number(process.env.GEMINI_MAX_OUTPUT_TOKENS ?? 1500),
        topP: 0.9,
        thinkingConfig,
        ...(json ? { responseMimeType: 'application/json', ...(schema ? { responseSchema: schema } : {}) } : {}),
      },
      contents: turns.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    },
  };
};

/**
 * Streaming variant. Calls onDelta(text) for every chunk as it arrives and
 * onFirstToken(ms) once. Same return contract as generate().
 * Always plain text: the output is spoken sentence by sentence.
 */
export const generateStream = async (messages, { onDelta, onFirstToken, maxOutputTokens } = {}) => {
  const { turns, hasSystem, req } = buildRequest(messages, { maxOutputTokens });
  logger.info('[gemini] Sending streaming request', { turns: turns.length, hasSystemPrompt: hasSystem });

  const t0 = Date.now();
  let content = '';
  let firstTokenMs = null;
  let usage = null;
  let finishReason = null;
  let modelVersion = null;

  try {
    const stream = await ai.models.generateContentStream(req);
    for await (const chunk of stream) {
      const delta = chunk.text;
      usage = chunk.usageMetadata ?? usage;
      finishReason = chunk.candidates?.[0]?.finishReason ?? finishReason;
      modelVersion = chunk.modelVersion ?? modelVersion;
      if (!delta) continue;
      if (firstTokenMs === null) { firstTokenMs = Date.now() - t0; onFirstToken?.(firstTokenMs); }
      content += delta;
      onDelta?.(delta);
    }
  } catch (err) {
    logger.error('[gemini] Stream failed', { message: err.message, status: err?.status ?? 'unknown', partialChars: content.length });
    // Text already spoken cannot be recalled: surface the failure, caller decides.
    throw Object.assign(new Error('Gemini stream failed'), { status: err?.status ?? 502, partial: content });
  }

  if (finishReason && finishReason !== 'STOP') logger.warn('[gemini] Unusual finishReason', { finishReason });
  if (!content.trim()) throw Object.assign(new Error('Empty response from Gemini'), { status: 502 });

  logger.info('[gemini] Stream complete', {
    firstTokenMs, latencyMs: Date.now() - t0,
    promptTokens: usage?.promptTokenCount ?? null, candidatesTokens: usage?.candidatesTokenCount ?? null,
    thoughtsTokens: usage?.thoughtsTokenCount ?? null,
    cachedTokens: usage?.cachedContentTokenCount ?? null,
  });
  return { content, model: modelVersion ?? MODEL, firstTokenMs, usage };
};

export const generate = async (messages, { maxOutputTokens, json, schema } = {}) => {
  // json defaults to GEMINI_JSON_MODE so you can switch it on without touching callers
  const useJson = json ?? process.env.GEMINI_JSON_MODE === 'true';
  const { turns, hasSystem, req } = buildRequest(messages, { maxOutputTokens, json: useJson, schema });
  logger.info('[gemini] Sending request', { turns: turns.length, hasSystemPrompt: hasSystem, json: useJson });

  const t0 = Date.now();
  let response;

  try {
    response = await ai.models.generateContent(req);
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
    thoughtsTokens:   response.usageMetadata?.thoughtsTokenCount ?? null,
  });

  // Contract: every provider MUST return { content, model, raw? } — enforced via assertProviderShape in chat.js
  return {
    content,
    model: response.modelVersion ?? MODEL,
  };
};