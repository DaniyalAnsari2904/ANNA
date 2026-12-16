import { randomUUID } from 'node:crypto';
import { Message } from '../models/message.model.js';
import redisClient from '../config/redis.js';
import * as repo from '../repositories/sessionRepo.js';
import * as titleService from './titleService.js';
import * as userMemory from './userMemory.service.js';
import { normId } from '../utils/ids.js';
import logger from '../utils/logger.js';

const CHANNELS = new Set(['app', 'web', 'device']);

// Read lazily: this module can be imported before dotenv has run.
const idleSec = () => Number(process.env.SESSION_IDLE_MINUTES || 30) * 60;

export class SessionError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const isDup = (e) => e?.number === 2601 || e?.number === 2627;

// ─── Redis is an optimisation, never a requirement (app.js starts without it) ──
const redisUp = () => redisClient.status === 'ready';
const safeRedis = async (fn, fallback = null) => {
  if (!redisUp()) return fallback;
  try { return await fn(redisClient); }
  catch (err) {
    logger.warn('[session] Redis call failed, using database', { message: err.message });
    return fallback;
  }
};

const activeKey = (userId, deviceId) => `active:${userId}:${deviceId}`;

const cleanChannel = (c) => (CHANNELS.has(c) ? c : 'app');
const cleanDevice = (d) => (typeof d === 'string' && d.trim() ? d.trim().slice(0, 64) : null);

/**
 * Finds or creates the chat a message belongs to.
 *  - sessionId given   -> must belong to the user. An unknown (never used) UUID is created, so
 *                         clients may generate ids themselves and show the chat instantly.
 *  - device, no id     -> the device's current chat while it is inside the idle window, else a new one.
 *  - otherwise         -> a new chat.
 * Returns { sessionId, created }.
 */
export async function resolve({ userId, sessionId = null, channel = 'app', deviceId = null, fresh = false }) {
  channel = cleanChannel(channel);
  deviceId = cleanDevice(deviceId);

  if (sessionId !== null && sessionId !== undefined) {
    const id = normId(sessionId);
    if (!id) throw new SessionError('INVALID_SESSION_ID', 400);

    if (await repo.get(id, userId)) return { sessionId: id, created: false };
    return createSession({ id, userId, channel, deviceId, clientChosen: true });
  }

  if (!fresh && channel === 'device' && deviceId) {
    const key = activeKey(userId, deviceId);
    let active = await safeRedis((r) => r.get(key));
    if (active && !(await repo.get(active, userId))) active = null;
    if (!active) {
      active = await repo.findActiveForDevice(userId, deviceId, idleSec());
      if (active) await safeRedis((r) => r.set(key, active, 'EX', idleSec()));
    }
    if (active) return { sessionId: active, created: false };
  }

  return createSession({ id: randomUUID(), userId, channel, deviceId, clientChosen: false });
}

async function createSession({ id, userId, channel, deviceId, clientChosen }) {
  try {
    await repo.create({ id, userId, channel, deviceId });
  } catch (err) {
    if (!isDup(err)) throw err;
    // Two first messages raced, or the id belongs to someone else / a deleted chat.
    if (await repo.get(id, userId)) return { sessionId: id, created: false };
    if (clientChosen) throw new SessionError('SESSION_NOT_FOUND', 404);
    return createSession({ id: randomUUID(), userId, channel, deviceId, clientChosen: false });
  }
  return { sessionId: id, created: true };
}

// Order HTTP and socket requests in this process before reading prompt history.
// SQL reservations also prevent duplicate positions across multiple processes.
const queues = new Map();
export async function inSession(sessionId, task) {
  const previous = queues.get(sessionId);
  let release;
  const current = new Promise(resolve => { release = resolve; });
  queues.set(sessionId, current);
  try {
    await previous;
    return await task();
  } finally {
    release();
    if (queues.get(sessionId) === current) queues.delete(sessionId);
  }
}

export async function nextTurn(sessionId, userId) {
  const n = await repo.reserveTurn(sessionId, userId);
  if (!n) throw new SessionError('SESSION_NOT_FOUND', 404);
  return n;
}

// Commit the list entry before acknowledging the reply. LLM work stays off the critical path.
export async function afterTurn({ sessionId, userId, channel, deviceId, turn, userText, assistantText, emit }) {
  const { active, titlePending } = await repo.recordTurn(sessionId, turn);
  if (!active) {
    await Message.updateMany({ sessionId, userId }, { $set: { sessionDeleted: true } });
    throw new SessionError('SESSION_NOT_FOUND', 404);
  }
  if (channel === 'device' && cleanDevice(deviceId)) {
    await safeRedis(r => r.set(activeKey(userId, cleanDevice(deviceId)), sessionId, 'EX', idleSec()));
  }
  setImmediate(async () => {
    try {
      await Promise.all([
        titlePending && titleService.assign({ sessionId, userText, assistantText, emit }),
        userMemory.learnFromTurn({ userId, sessionId, userText, assistantText }),
      ]);
      // Deletion can race a slow extraction.
      if (!(await repo.get(sessionId, userId))) await userMemory.forgetSession(userId, sessionId);
    } catch (err) {
      logger.error('[session] background update failed', { message: err.message, sessionId });
    }
  });
}

/** Drops every cache entry of a deleted chat. */
export async function forget({ userId, sessionId, deviceId }) {
  if (!deviceId) return;
  const key = activeKey(userId, deviceId);
  await safeRedis(r => r.eval(
    "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end return 0",
    1, key, sessionId));
}
