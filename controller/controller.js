import { runChat } from '../services/chat.service.js';
import logger from '../utils/logger.js';

/**
 * POST /api/anna/text-only  { text, sessionId? }   (requires Authorization: Bearer <accessToken>)
 * Thin transport adapter. All logic lives in chat.service.js so HTTP and WebSocket can never drift
 * apart again (this controller used to carry its own stale copy of the chat logic).
 */
export const chat = async (req, res) => {
  const { text, sessionId = null } = req.body ?? {};
  const userId = req.auth.sub; // from the verified JWT, never from the request body

  if (!text || typeof text !== 'string' || !text.trim()) {
    logger.warn('[http] Bad request — missing or invalid text field');
    return res.status(400).json({ success: false, error: 'text is required' });
  }

  try {
    const r = await runChat({ message: text, inputModality: 'text', sessionId, userId });
    return res.status(200).json({ success: true, reply: r.reply });
  } catch (err) {
    logger.error('[http] Chat failed', { message: err.message, status: err.status });
    const status = err.status && err.status < 500 ? err.status : err.status ? 502 : 500;
    return res.status(status).json({ success: false, error: status === 500 ? 'Internal server error' : err.message });
  }
};