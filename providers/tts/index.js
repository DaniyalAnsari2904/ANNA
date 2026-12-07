import logger from '../../utils/logger.js';

const loaders = {
  google: () => import('./google.js'), // adjust to your existing Google provider file
  sarvam: () => import('./sarvam.js'),
};

let cached;
let cachedName;

export const getTtsProvider = async () => {
  const name = (process.env.TTS_PROVIDER ?? 'google').toLowerCase();
  if (cached && cachedName === name) return cached;

  const load = loaders[name];
  if (!load) throw new Error(`Unknown TTS_PROVIDER "${name}"`);

  const mod = await load();
  cached = mod.default ?? mod;
  cachedName = name;
  logger.info('[tts] provider loaded', { provider: name });
  return cached;
};