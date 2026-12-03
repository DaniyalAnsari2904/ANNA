import logger from '../utils/logger.js';
import { getSttProvider } from '../providers/stt/index.js';
import { getTtsProvider } from '../providers/tts/index.js';

/**
 * Pays the cold-start cost (auth, DNS, TLS, channel setup) at server start instead
 * of on the first user's voice message. Fire-and-forget: never blocks startup and
 * never throws. The logged `ms` is also a direct measurement of the cold-start cost.
 * Disable with WARMUP=false.
 */
export const warmUpProviders = async () => {
  if (process.env.WARMUP === 'false') return;

  const targets = [['stt', getSttProvider], ['tts', getTtsProvider]];
  await Promise.all(
    targets.map(async ([kind, load]) => {
      const t = Date.now();
      try {
        const provider = await load();
        if (typeof provider.warmUp !== 'function') return;
        await provider.warmUp();
        logger.info(`[warmup] ${kind} ready`, { ms: Date.now() - t });
      } catch (err) {
        logger.warn(`[warmup] ${kind} failed — first real request will be slow`, { message: err.message, ms: Date.now() - t });
      }
    })
  );
};
