import redisClient from '../config/redis.js';
import { Message } from '../models/message.model.js';
import logger from '../utils/logger.js';

/**
 * Monotonic per-scope turn index (0-based). Replaces `history.length`, which is capped
 * by HISTORY_LIMIT and therefore sat at 20/21 forever.
 *
 * Redis INCRBY is the fast path. If Redis is down, falls back to counting stored
 * messages (correct, slightly slower). Scope = sessionId, else userId, else 'global'.
 */
const key = (scope) => `anna:turn:${scope}`;
const TTL_SECONDS = 60 * 60 * 24 * 30;

const mongoScope = ({ sessionId, userId }) =>
  sessionId ? { sessionId } : userId ? { userId } : {};

/** Reserves two indexes (user turn, assistant turn). Returns { user, assistant }. */
export async function nextTurnIndexes({ sessionId = null, userId = null } = {}) {
  const scope = sessionId ?? userId ?? 'global';

  if (redisClient.status === 'ready') {
    try {
      const n = await redisClient.incrby(key(scope), 2);
      if (n === 2) {
        // Fresh key (first turn, or Redis was flushed): re-seed from what is already stored.
        const stored = await Message.countDocuments(mongoScope({ sessionId, userId }));
        if (stored > 0) {
          await redisClient.set(key(scope), stored + 2, 'EX', TTL_SECONDS);
          return { user: stored, assistant: stored + 1 };
        }
        await redisClient.expire(key(scope), TTL_SECONDS);
      }
      return { user: n - 2, assistant: n - 1 };
    } catch (err) {
      logger.warn('[turn] Redis counter failed, falling back to Mongo', { message: err.message });
    }
  }

  const stored = await Message.countDocuments(mongoScope({ sessionId, userId }));
  return { user: stored, assistant: stored + 1 };
}