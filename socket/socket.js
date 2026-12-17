import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID } from 'crypto';
import logger from '../utils/logger.js';
import { verifyAccess } from '../utils/jwt.js';
import { runChat, runChatStream } from '../services/chat.service.js';
import { processInteraction, processInteractionStream } from '../services/voicePipeline.js';
import { recordVoiceOutcome } from '../services/voiceLog.service.js';
import * as sessions from '../services/sessionService.js';
import { register, unregister, sendToUser } from './registry.js';
import { isUuid, normId } from '../utils/ids.js';
import { getPool, sql } from '../config/mssql.js';

/*
 * Protocol (JSON over WebSocket)
 *
 * client -> server
 *   { type: 'ping' }
 *   { type: 'text',  text, id?, sessionId? }            ('message' accepted as a legacy alias)
 *   { type: 'audio', mimeType, data (base64), id?, stream?, sessionId?, speakerUserId? }
 *       stream: true -> reply arrives as audio_chunk events + audio_end
 *   { type: 'session.new' }                             next message starts a new chat
 *
 * Chats: the first message of a chat creates it (nothing is created on connect). A connection stays in
 * its current chat until it sends `session.new` or a message with another `sessionId` (a UUID; an
 * unknown UUID is created, so clients may mint ids themselves). Voice devices (channel=device) have
 * no "new chat" button: they stay in one chat until SESSION_IDLE_MINUTES of silence.
 *
 * server -> client   (reply modality mirrors the input modality; `id` is echoed)
 *   { type: 'ready',  sessionId }                       sessionId is null until the first message
 *   { type: 'session.created', sessionId }              sent before the reply, first message of a chat
 *   { type: 'session.updated', sessionId, title }       title set / upgraded / renamed (all your devices)
 *   { type: 'session.activity', sessionId, channel: 'device' }  refresh the transcript
 *   { type: 'session.deleted', sessionId }              chat deleted on another device
 *   { type: 'session.cleared' }                         ack of session.new
 *   { type: 'pong' }
 *   { type: 'text', sessionId, text, degraded? }
 *   { type: 'audio', sessionId, mimeType, data (base64), transcript, text }
 *   { type: 'audio_chunk', sessionId, seq, text, mimeType?, data? }   data/mimeType absent if that chunk's TTS failed
 *   { type: 'audio_end', sessionId, transcript, text, degraded? }
 *   { type: 'error',  code, message }
 *
 * Connect with ws://host:port/?token=<accessToken>[&sessionId=<uuid>][&channel=app|web|device][&deviceId=...]
 * (or send an `Authorization: Bearer <accessToken>` header). Invalid token -> close code 4401.
 */

// Local testing only: lets clients claim a userId from the query string. Never enable in production.
const ALLOW_ANON = process.env.WS_ALLOW_ANON === 'true';
if (ALLOW_ANON) logger.warn('[ws] WS_ALLOW_ANON is on: anonymous conversations are isolated');

const MAX_PAYLOAD   = Number(process.env.WS_MAX_PAYLOAD ?? 8 * 1024 * 1024);
const HEARTBEAT_MS  = 30_000;
const MAX_PENDING   = Number(process.env.WS_MAX_PENDING ?? 5);
const CHANNELS      = new Set(['app', 'web', 'device']);

const send = (ws, payload) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
};

const sendError = (ws, id, err, label) => {
  logger.error(`[ws] ${label}`, {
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
};

// Log after the reply is sent so it never adds latency. chat.service does not wait for its Mongo
// insert, so wait for it here: updating a row that is not written yet matches nothing and the voice
// outcome (output modality, TTS, timings) would be silently lost from the training data.
const logOutcome = (r) =>
  Promise.resolve(r.chatResult.persisted)
    .then(() => recordVoiceOutcome({
      assistantMessageId: r.chatResult.assistantMessageId,
      outputModality: r.outputModality,
      degraded: r.degraded,
      tts: r.tts,
      timings: r.timings,
    }))
    .catch((e) => logger.error('[ws] Voice outcome log failed', { message: e.message }));

/** Select and validate the household member identified by on-device matching. */
const resolveSpeakerUserId = async (ws, msg) => {
  if (msg.speakerUserId === undefined || msg.speakerUserId === null) return ws.userId;
  const speakerUserId = normId(msg.speakerUserId);
  if (msg.type !== 'audio' || !speakerUserId || ws.channel !== 'device' || !ws.persistSessions || !ws.householdId) {
    throw new sessions.SessionError('INVALID_SPEAKER', 400);
  }
  const { recordset } = await getPool().request()
    .input('id', sql.UniqueIdentifier, speakerUserId)
    .input('hid', sql.UniqueIdentifier, ws.householdId)
    .query(`SELECT id FROM Users WHERE id=@id AND household_id=@hid AND status='active'`);
  if (!recordset[0]) throw new sessions.SessionError('INVALID_SPEAKER', 403);
  return speakerUserId;
};

const prepareSession = async (ws, msg, userId) => {
  if (!ws.persistSessions) return { persisted: false, sessionId: ws.sessionId };

  // A shared device may switch speakers between turns. Never carry one member's
  // implicit current session over to another member.
  if (ws.sessionUserId !== userId) {
    const firstSpeaker = !ws.sessionUserId;
    ws.sessionUserId = userId;
    if (!firstSpeaker || userId !== ws.userId) {
      ws.sessionId = null;
      ws.resume = true;
      ws.fresh = false;
    }
  }

  const explicit = msg.sessionId !== undefined && msg.sessionId !== null;
  if (explicit && typeof msg.sessionId !== 'string') throw new sessions.SessionError('INVALID_SESSION_ID', 400);
  // Devices (identified by a deviceId) follow the idle window; everything else stays in the connection's current chat.
  const idleMode = ws.channel === 'device' && !!ws.deviceId;
  const sticky = !explicit && (!idleMode || ws.resume) ? ws.sessionId : null;
  const base = { userId, channel: ws.channel, deviceId: ws.deviceId };

  let s;
  try {
    s = await sessions.resolve({ ...base, fresh: ws.fresh, sessionId: explicit ? msg.sessionId : sticky });
  } catch (err) {
    if (!(err instanceof sessions.SessionError) || err.code !== 'SESSION_NOT_FOUND' || !sticky || ws.resume) throw err;
    s = await sessions.resolve({ ...base, sessionId: null }); // the chat this socket was in was deleted
  }

  ws.fresh = false;
  // Keep the selection until the first successful turn updates the device cache.
  ws.resume = idleMode;
  ws.sessionId = s.sessionId;
  if (s.created) send(ws, { id: msg.id ?? undefined, type: 'session.created', sessionId: s.sessionId });

  return { persisted: true, sessionId: s.sessionId };
};

const withTurn = async (ws, msg, handle) => {
  const userId = await resolveSpeakerUserId(ws, msg);
  const sess = await prepareSession(ws, msg, userId);
  if (!sess.persisted) return handle(sess, userId);
  return sessions.inSession(sess.sessionId, async () => {
    const turn = await sessions.nextTurn(sess.sessionId, userId);
    return handle({ ...sess, turn, turnIndex: (turn - 1) * 2 }, userId);
  });
};

const pipelineContext = (ws, sess, userId) => ({
  sessionId: sess.sessionId,
  userId,
  ...(sess.persisted ? { turnIndex: sess.turnIndex } : {}),
});

/** Commit the saved turn before acknowledging it. Turns that were not saved to Mongo do not count. */
const finishTurn = async (ws, sess, r, userId) => {
  if (!sess.persisted || !r.chatResult?.userMessageId) return;
  await sessions.afterTurn({
    sessionId: sess.sessionId,
    userId,
    channel: ws.channel,
    deviceId: ws.deviceId,
    turn: sess.turn,
    userText: r.userText,
    assistantText: r.replyText,
    emit: (evt) => {
      sendToUser(userId, evt);
      if (userId !== ws.userId) send(ws, evt);
    },
  });
  ws.resume = false;
  if (ws.channel === 'device') {
    sendToUser(userId, { type: 'session.activity', sessionId: sess.sessionId, channel: 'device' });
    if (userId !== ws.userId) send(ws, { type: 'session.activity', sessionId: sess.sessionId, channel: 'device' });
  }
};

/** Blocking path: one reply for the whole turn. */
const handleInteraction = async (ws, msg, sess, userId) => {
  const id = msg.id ?? undefined;
  const r = await processInteraction({
    input: msg,
    context: pipelineContext(ws, sess, userId),
    runChat,
  });

  await finishTurn(ws, sess, r, userId);
  if (r.outputModality === 'audio') {
    send(ws, {
      id,
      type: 'audio', sessionId: sess.sessionId,
      mimeType: r.replyAudio.mimeType,
      data: r.replyAudio.buffer.toString('base64'),
      transcript: r.userText, // what ANNA heard — lets the client show captions / let the user correct
      text: r.replyText,
    });
  } else {
    send(ws, { id, type: 'text', sessionId: sess.sessionId, text: r.replyText, ...(r.degraded ? { degraded: true } : {}) });
  }

  logOutcome(r);
};

/** Streaming path (audio in only): sends each sentence's audio as soon as it is synthesized. */
const handleAudioStream = async (ws, msg, sess, userId) => {
  const id = msg.id ?? undefined;
  const r = await processInteractionStream({
    input: msg,
    context: pipelineContext(ws, sess, userId),
    runChatStream,
    onAudioChunk: async ({ seq, text, audio }) => {
      send(ws, {
        id,
        type: 'audio_chunk', sessionId: sess.sessionId,
        seq,
        text,
        ...(audio ? { mimeType: audio.mimeType, data: audio.buffer.toString('base64') } : {}),
      });
    },
  });

  await finishTurn(ws, sess, r, userId);
  send(ws, {
    id,
    type: 'audio_end', sessionId: sess.sessionId,
    transcript: r.userText,
    text: r.replyText,
    ...(r.degraded ? { degraded: true } : {}),
  });

  logOutcome(r);
};

const routeInteraction = async (ws, msg) => {
  if (msg?.type === 'session.new') {
    // Runs inside the per-connection queue, so messages sent before it still land in the old chat.
    ws.fresh = true;
    ws.resume = false;
    ws.sessionId = ws.persistSessions ? null : randomUUID();
    return send(ws, { id: msg.id ?? undefined, type: 'session.cleared' });
  }
  try {
    const handle = msg?.type === 'audio' && msg.stream === true ? handleAudioStream : handleInteraction;
    await withTurn(ws, msg ?? {}, (sess, userId) => handle(ws, msg ?? {}, sess, userId));
  } catch (err) {
    sendError(ws, msg?.id, err, 'Interaction failed');
  }
};

export const createSocketServer = (httpServer) => {
  const wss = new WebSocketServer({ server: httpServer, maxPayload: MAX_PAYLOAD });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const requestedSession = url.searchParams.get('sessionId');
    const channel = url.searchParams.get('channel');
    ws.channel  = CHANNELS.has(channel) ? channel : 'app';
    ws.deviceId = (url.searchParams.get('deviceId') ?? '').trim().slice(0, 64) || null;
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const token  = bearer || url.searchParams.get('token');
    if (ALLOW_ANON && !token) {
      ws.userId = null;
    } else {
      try {
        const a = verifyAccess(token);
        if (a.deviceId) {
          ws.channel = 'device';
          ws.deviceId = a.deviceId;
        }
        ws.userId      = a.sub;
        ws.householdId = a.hid;
        ws.role        = a.role;
      } catch {
        ws.on('error', () => {});
        send(ws, { type: 'error', code: 'UNAUTHORIZED', message: 'Invalid or missing token' });
        return ws.close(4401, 'unauthorized');
      }
    }
    // Real accounts get stored chats; anonymous dev sockets keep one ad-hoc session per connection.
    ws.persistSessions = isUuid(ws.userId);
    if (ws.persistSessions) {
      ws.userId = ws.userId.toLowerCase();
      ws.sessionId = normId(requestedSession);
      ws.resume = !!ws.sessionId; // null until the first message creates a chat
      if (requestedSession && !ws.sessionId) logger.warn('[ws] Ignoring invalid sessionId (must be a UUID)');
      register(ws.userId, ws);
    } else {
      ws.sessionId = randomUUID();
    }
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
        .then(() => routeInteraction(ws, msg))
        .finally(() => { ws.pending -= 1; });
    });

    ws.on('close', (code) => {
      if (ws.persistSessions) unregister(ws.userId, ws);
      logger.info('[ws] Client disconnected', { sessionId: ws.sessionId, code });
    });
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
