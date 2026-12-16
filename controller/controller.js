import { runChat } from '../services/chat.service.js';
import * as sessions from '../services/sessionService.js';
import { sendToUser } from '../socket/registry.js';
import logger from '../utils/logger.js';

/**
 * POST /api/anna/text-only  { text, sessionId?, channel? }   (requires Authorization: Bearer <accessToken>)
 * -> { success, reply, sessionId }
 * Thin transport adapter. All logic lives in chat.service.js so HTTP and WebSocket can never drift
 * apart again. Without a sessionId a new chat is started; send the returned sessionId to continue it.
 */
export const chat = async (req, res) => {
  const { text, sessionId = null, channel } = req.body ?? {};
  const userId = req.auth.sub; // from the verified JWT, never from the request body

  if (!text || typeof text !== 'string' || !text.trim()) {
    logger.warn('[http] Bad request — missing or invalid text field');
    return res.status(400).json({ success: false, error: 'text is required' });
  }

  try {
    const s = await sessions.resolve({ userId, sessionId, channel: channel === 'web' ? 'web' : 'app' });
    const turn = await sessions.nextTurn(s.sessionId);
    const r = await runChat({
      message: text, inputModality: 'text', sessionId: s.sessionId, userId, turnIndex: (turn - 1) * 2,
    });

    if (r.userMessageId) { // memory short-circuit replies are not stored, so they are not a turn
      sessions.afterTurn({
        sessionId: s.sessionId, userId, channel: 'app', turn,
        userText: text.trim(), assistantText: r.reply,
        emit: (evt) => sendToUser(userId, evt), // other devices of this user see the new chat/title live
      });
    }
    return res.status(200).json({ success: true, reply: r.reply, sessionId: s.sessionId });
  } catch (err) {
    logger.error('[http] Chat failed', { message: err.message, status: err.status, code: err.code });
    const status = err.status && err.status < 500 ? err.status : err.status ? 502 : 500;
    return res.status(status).json({
      success: false,
      error: status === 500 ? 'Internal server error' : err.message,
      ...(err.code ? { code: err.code } : {}),
    });
  }
};