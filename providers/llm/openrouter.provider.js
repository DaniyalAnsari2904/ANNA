import fetch from 'node-fetch';
import { redis } from '../../config/redis.js';
import logger from '../../utils/logger.js';

const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions';
const THROTTLE_TTL_SECONDS = 60;

function getModels() {
  const raw = process.env.OPENROUTER_MODELS ?? '';
  const models = raw.split(',').map(m => m.trim()).filter(Boolean);
  if (models.length === 0) throw new Error('[openrouter] OPENROUTER_MODELS env var is empty or missing');
  return models;
}

async function isThrottled(model) {
  try {
    const key = `openrouter:throttle:${model}`;
    const val = await redis.get(key);
    return val === '1';
  } catch {
    return false; // Redis failure must never block the pipeline
  }
}

async function setThrottled(model) {
  try {
    await redis.set(`openrouter:throttle:${model}`, '1', { EX: THROTTLE_TTL_SECONDS });
  } catch {
    // Non-fatal — log is enough
    logger.warn('[openrouter] Redis throttle write failed', { model });
  }
}

async function callModel(model, messages) {
  const res = await fetch(OPENROUTER_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': process.env.APP_URL ?? 'http://localhost',
    },
    body: JSON.stringify({ model, messages }),
  });

  let data;
  try {
    data = await res.json();
  } catch {
    throw Object.assign(new Error('Invalid JSON from OpenRouter'), {
      status: res.status,
      detail: 'Invalid JSON response',
      model,
    });
  }

  // ✅ Guard: check for API-level error before touching choices
  if (data?.error) {
    throw Object.assign(new Error(data.error.message ?? 'API error'), {
      status: data.error.code ?? res.status,
      detail: data.error.message ?? 'API error',
      model,
    });
  }

  // ✅ Guard: check HTTP status
  if (!res.ok) {
    throw Object.assign(new Error(`HTTP ${res.status}`), {
      status: res.status,
      detail: `HTTP ${res.status}`,
      model,
    });
  }

  // ✅ Guard: validate choices array before indexing
  if (!Array.isArray(data?.choices) || data.choices.length === 0) {
    throw Object.assign(new Error('Empty choices array'), {
      status: 500,
      detail: 'Empty choices array',
      model,
    });
  }

  const content = data.choices[0]?.message?.content;
  if (!content || typeof content !== 'string' || content.trim() === '') {
    throw Object.assign(new Error('Empty content in response'), {
      status: 500,
      detail: 'Empty content in response',
      model,
    });
  }

  return {
    content: content.trim(),
    model: data.model ?? model, // OpenRouter echoes resolved model name
    usage: data.usage ?? null,
  };
}

export async function generate(messages) {
  const models = getModels();
  const errors = [];

  for (const model of models) {
    // Skip if currently rate-limited
    if (await isThrottled(model)) {
      logger.warn('[openrouter] Model throttled, skipping', { model });
      continue;
    }

    logger.info('[openrouter] Trying model', { model, turns: messages.length });

    try {
      const start = Date.now();
      const result = await callModel(model, messages);
      const latencyMs = Date.now() - start;

      logger.info('[openrouter] Response received', {
        model: result.model,
        latencyMs,
        replyPreview: result.content.slice(0, 60),
        usage: result.usage,
      });

      return result;
    } catch (err) {
      logger.warn('[openrouter] Model failed, trying next', {
        model,
        status: err.status,
        detail: err.detail,
      });

      // Back off 429s for THROTTLE_TTL_SECONDS
      if (err.status === 429) {
        await setThrottled(model);
      }

      errors.push({ model, detail: err.detail, status: err.status });
    }
  }

  logger.error('[openrouter] All models failed', { errors });

  throw Object.assign(new Error('[openrouter] All free models exhausted'), {
    status: 502,
    isProviderError: true,
    provider: 'openrouter',
    errors,
  });
}