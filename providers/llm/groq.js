import Groq from 'groq-sdk';
import logger from '../../utils/logger.js';
import dotenv from 'dotenv';
dotenv.config();

const client = new Groq({ apiKey: process.env.GROQ_API_KEY });

export const generate = async (messages, systemPrompt) => {
  logger.info('[groq] Sending request', { turns: messages.length });

  const t0       = Date.now();
  const response = await client.chat.completions.create({
    model:       'llama-3.1-8b-instant',
    messages:    [{ role: 'system', content: systemPrompt }, ...messages],
    temperature: 0.85,
    max_tokens:  200,
    top_p:       0.9,
  });

  const reply = response.choices[0]?.message?.content;
  if (!reply) throw new Error('Empty response from Groq');

  logger.info('[groq] Response received', {
    latencyMs:    Date.now() - t0,
    replyPreview: reply.slice(0, 60),
  });

  return reply;
};