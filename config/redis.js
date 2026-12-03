import Redis from 'ioredis';
import logger from '../utils/logger.js';

const client = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
  maxRetriesPerRequest: 3,
  retryStrategy(retries) {
    if (retries >= 10) {
      logger.error('[redis] Max reconnect attempts reached — giving up');
      return null; // stop retrying
    }
    const delay = Math.min(retries * 100, 3000);
    logger.warn('[redis] Reconnecting...', { retries, delayMs: delay });
    return delay;
  },
  reconnectOnError(err) {
    logger.error('[redis] Connection error', { message: err.message });
    return true;
  },
});

client.on('connect',      () => logger.info('[redis] Connected'));
client.on('ready',        () => logger.info('[redis] Ready'));
client.on('error',        (err) => logger.error('[redis] Error', { message: err.message }));
client.on('close',        () => logger.warn('[redis] Connection closed'));
client.on('reconnecting', (ms) => logger.warn('[redis] Reconnecting', { inMs: ms }));
client.on('end',          () => logger.warn('[redis] Connection ended'));

// ioredis connects automatically — no manual connect() needed
// Call this in app.js to confirm readiness before starting the server
export async function connectRedis() {
  if (client.status === 'ready') return;

  await new Promise((resolve, reject) => {
    client.once('ready', resolve);
    client.once('error', reject);
  });
}

export const redis = {
  async get(key) {
    return client.get(key);
  },
  // ioredis uses EX as positional arg: SET key value EX seconds
  async set(key, value, options = {}) {
    if (options.EX) return client.set(key, value, 'EX', options.EX);
    if (options.PX) return client.set(key, value, 'PX', options.PX);
    return client.set(key, value);
  },
  async del(key) {
    return client.del(key);
  },
  async exists(key) {
    return client.exists(key);
  },
  async expire(key, seconds) {
    return client.expire(key, seconds);
  },
  async incr(key) {
    return client.incr(key);
  },
};

export default client;