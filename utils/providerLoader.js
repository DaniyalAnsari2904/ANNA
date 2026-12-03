import logger from './logger.js';

export const createProviderLoader = ({ kind, envVar, defaultName, loaders, requiredMethod }) => {
  let cached;
  return async () => {
    if (cached) return cached;
    const name = (process.env[envVar] ?? defaultName).toLowerCase();
    const load = loaders[name];
    if (!load) throw new Error(`Unknown ${envVar} "${name}". Available: ${Object.keys(loaders).join(', ')}`);
    const mod = await load();
    if (typeof mod[requiredMethod] !== 'function') {
      throw new Error(`${kind} provider "${name}" must export ${requiredMethod}()`);
    }
    logger.info(`[${kind}] Provider loaded`, { provider: name });
    cached = mod;
    return mod;
  };
};