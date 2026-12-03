import Cerebras from '@cerebras/cerebras_cloud_sdk';
import logger from '../../utils/logger.js';
import dotenv from 'dotenv';

dotenv.config();

const client = new Cerebras({
  apiKey: process.env.CEREBRAS_API_KEY,
});

export const generate = async (messages) => {
  logger.info('[cerebras] Sending request', {
    turns: messages.length,
  });

  const t0 = Date.now();

  const response = await client.chat.completions.create({
    model: process.env.CEREBRAS_MODEL,
    messages, // system prompt already exists in controller
    temperature: 0.85,
    max_tokens: 200,
    top_p: 0.9,
  });

  const reply = response?.choices?.[0]?.message?.content?.trim();

  if (!reply) {
    logger.error('[cerebras] Empty response received', {
      response,
    });

    throw new Error('Empty response from Cerebras');
  }

  const latencyMs = Date.now() - t0;

  logger.info('[cerebras] Response received', {
    latencyMs,
    replyPreview: reply.slice(0, 60),
  });

  return {
    content: reply,
    model: process.env.CEREBRAS_MODEL,
  };
};