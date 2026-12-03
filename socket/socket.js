import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID } from 'crypto';
import logger from '../utils/logger.js';
import { runChat } from '../services/chat.service.js';
import { processInteraction } from '../services/voicePipeline.js';
import { recordVoiceOutcome } from '../services/voiceLog.service.js';

/*
 * Protocol (JSON over WebSocket)
 *
 * client -> server
 *   { type: 'ping' }
 *   { type: 'text',  text, id? }                        ('message' accepted as a legacy alias)
 *   { type: 'audio', mimeType, data /* base64 *\/, id? }  e.g. 'audio/webm;codecs=opus'
 *
 * server -> client   (reply modality mirrors the input modality; `id` is echoed)
 *   { type: 'ready',  sessionId }
 *   { type: 'pong' }
 *   { type: 'text',   text, degraded? }
 *   { type: 'audio',  mimeType, data /* base64 *\/, transcript, text }
 *   { type: 'error',  code, message }
 *
 * Connect with ws://host:port/?sessionId=...&userId=...
 */

const MAX_PAYLOAD   = Number(process.env.WS_MAX_PAYLOAD ?? 8 * 1024 * 1024);
const HEARTBEAT_MS  = 30_000;
const MAX_PENDING   = Number(process.env.WS_MAX_PENDING ?? 5);

const send = (ws, payload) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
};

const handleInteraction = async (ws, msg) => {
  const id = msg.id ?? undefined;

  try {
    const r = await processInteraction({
      input: msg,
      context: { sessionId: ws.sessionId, userId: ws.userId },
      runChat,
    });

    if (r.outputModality === 'audio') {
      send(ws, {
        id,
        type: 'audio',
        mimeType: r.replyAudio.mimeType,
        data: r.replyAudio.buffer.toString('base64'),
        transcript: r.userText, // what ANNA heard — lets the client show captions / let the user correct
        text: r.replyText,
      });
    } else {
      send(ws, { id, type: 'text', text: r.replyText, ...(r.degraded ? { degraded: true } : {}) });
    }

    // Log after the reply is sent so it never adds latency
    recordVoiceOutcome({
      assistantMessageId: r.chatResult.assistantMessageId,
      outputModality: r.outputModality,
      degraded: r.degraded,
      tts: r.tts,
      timings: r.timings,
    }).catch((e) => logger.error('[ws] Voice outcome log failed', { message: e.message }));
  } catch (err) {
    logger.error('[ws] Interaction failed', {
      status: err.status ?? 'internal',
      code: err.code,
      message: err.message,
      sessionId: ws.sessionId,
    });
    send(ws, {
      id,
      type: 'error',
      code: err.code ?? (err.status ? 'PROVIDER_ERROR' : 'INTERNAL'),
      message: err.status && err.status < 500 ? err.message : 'Something went wrong — retry shortly',
    });
  }
};

export const createSocketServer = (httpServer) => {
  const wss = new WebSocketServer({ server: httpServer, maxPayload: MAX_PAYLOAD });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    ws.sessionId = url.searchParams.get('sessionId') ?? randomUUID();
    ws.userId    = url.searchParams.get('userId') ?? null;
    ws.isAlive   = true;
    ws.pending   = 0;
    ws.chain     = Promise.resolve();

    ws.on('pong', () => { ws.isAlive = true; });

    logger.info('[ws] Client connected', { sessionId: ws.sessionId, ip: req.socket.remoteAddress });
    send(ws, { type: 'ready', sessionId: ws.sessionId });

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); }
      catch { return send(ws, { type: 'error', code: 'BAD_JSON', message: 'Invalid JSON payload' }); }

      if (msg?.type === 'ping') return send(ws, { type: 'pong' });
      if (msg?.type === 'message') msg = { ...msg, type: 'text' }; // legacy client alias

      // Turns must run one at a time per connection: gap detection and history
      // assume the previous turn is already saved.
      if (ws.pending >= MAX_PENDING) {
        return send(ws, { id: msg?.id, type: 'error', code: 'TOO_MANY_PENDING', message: 'Slow down — still processing earlier messages' });
      }
      ws.pending += 1;
      ws.chain = ws.chain
        .then(() => handleInteraction(ws, msg ?? {}))
        .finally(() => { ws.pending -= 1; });
    });

    ws.on('close', (code) => logger.info('[ws] Client disconnected', { sessionId: ws.sessionId, code }));
    ws.on('error', (err) => logger.error('[ws] Socket error', { message: err.message, sessionId: ws.sessionId }));
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref(); // never keep the process alive just for pings
  wss.on('close', () => clearInterval(heartbeat));
  httpServer.on('close', () => wss.close());

  logger.info('[ws] WebSocket server attached');
  return wss;
};
