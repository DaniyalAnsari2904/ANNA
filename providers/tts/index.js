import { createProviderLoader } from '../../utils/providerLoader.js';

// Contract: synthesize(text, opts) -> { buffer, mimeType, provider, voice, chars }
export const getTtsProvider = createProviderLoader({
  kind: 'tts',
  envVar: 'TTS_PROVIDER',
  defaultName: 'google',
  loaders: { google: () => import('./google.js') },
  requiredMethod: 'synthesize',
});
