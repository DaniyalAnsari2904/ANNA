import { createProviderLoader } from '../../utils/providerLoader.js';

// Contract: transcribe(buffer, { mimeType }) -> { text, confidence|null, language|null, provider, model }
export const getSttProvider = createProviderLoader({
  kind: 'stt',
  envVar: 'STT_PROVIDER',
  defaultName: 'google',
  loaders: { google: () => import('./google.js') },
  requiredMethod: 'transcribe',
});