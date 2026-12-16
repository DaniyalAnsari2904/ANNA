import { randomUUID } from 'node:crypto';
import redisClient from '../config/redis.js';
import * as repo from '../repositories/sessionRepo.js';
import * as titleService from './titleService.js';
import * as userMemory from './userMemory.service.js';
import { normId } from '../utils/ids.js';
import logger from '../utils/logger.js';

const OWNER_TTL = 3600;
const TURN_TTL = 86400;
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

const ownerKey = (id) => `sess:${id}:owner`;
const turnKey = (id) => `turn:${id}`;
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
export async function resolve({ userId, sessionId = null, channel = 'app', deviceId = null }) {
  channel = cleanChannel(channel);
  deviceId = cleanDevice(deviceId);

  if (sessionId !== null && sessionId !== undefined) {
    const id = normId(sessionId);
    if (!id) throw new SessionError('INVALID_SESSION_ID', 400);

    if ((await safeRedis((r) => r.get(ownerKey(id)))) === userId) return { sessionId: id, created: false };
    if (await repo.get(id, userId)) {
      await safeRedis((r) => r.set(ownerKey(id), userId, 'EX', OWNER_TTL));
      return { sessionId: id, created: false };
    }
    return createSession({ id, userId, channel, deviceId, clientChosen: true });
  }

  if (channel === 'device' && deviceId) {
    const key = activeKey(userId, deviceId);
    let active = await safeRedis((r) => r.get(key));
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
  await safeRedis((r) => r.set(ownerKey(id), userId, 'EX', OWNER_TTL));
  if (channel === 'device' && deviceId) {
    await safeRedis((r) => r.set(activeKey(userId, deviceId), id, 'EX', idleSec()));
  }
  return { sessionId: id, created: true };
}

// In-process fallback when Redis is down (single instance / dev). Seeded from the database.
const localTurns = new Map();

/**
 * Atomic per-session counter, 1-based. Mongo stores context.turnIndex = (turn - 1) * 2 for the
 * user message and +1 for the reply. A failed turn leaves a gap, which is harmless: ordering is kept.
 */
export async function nextTurn(sessionId) {
  const viaRedis = await safeRedis(async (r) => {
    const n = await r.incr(turnKey(sessionId));
    if (n === 1) {
      // Fresh key: a new chat, or Redis lost its state. Re-seed from the database.
      const base = await repo.getTurnCount(sessionId);
      if (base > 0) {
        await r.set(turnKey(sessionId), base + 1, 'EX', TURN_TTL);
        return base + 1;
      }
    }
    await r.expire(turnKey(sessionId), TURN_TTL);
    return n;
  });
  if (viaRedis !== null) return viaRedis;

  if (!localTurns.has(sessionId)) localTurns.set(sessionId, await repo.getTurnCount(sessionId));
  const n = localTurns.get(sessionId) + 1;
  localTurns.set(sessionId, n);
  return n;
}

/**
 * Post-reply work: bookkeeping, title, memory. Fire-and-forget for callers (never throws);
 * the returned promise exists so tests can wait for it.
 */
export function afterTurn({ sessionId, userId, channel, deviceId, turn, userText, assistantText, emit }) {
  return new Promise((resolveDone) => {
    setImmediate(async () => {
      try {
        const { titlePending } = await repo.recordTurn(sessionId, turn);
        if (cleanChannel(channel) === 'device' && cleanDevice(deviceId)) {
          await safeRedis((r) => r.set(activeKey(userId, cleanDevice(deviceId)), sessionId, 'EX', idleSec()));
        }
        const jobs = [];
        if (titlePending) jobs.push(titleService.assign({ sessionId, userText, assistantText, emit }));
        jobs.push(userMemory.learnFromTurn({ userId, sessionId, userText, assistantText }));
        await Promise.all(jobs); // each job swallows its own errors
      } catch (err) {
        logger.error('[session] afterTurn failed', { message: err.message, sessionId, turn });
      } finally {
        resolveDone();
      }
    });
  });
}

/** Drops every cache entry of a deleted chat. */
export async function forget({ userId, sessionId, deviceId }) {
  localTurns.delete(sessionId);
  await safeRedis(async (r) => {
    const keys = [ownerKey(sessionId), turnKey(sessionId)];
    if (deviceId) keys.push(activeKey(userId, deviceId));
    await r.del(...keys);
  });
}