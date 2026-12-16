import 'dotenv/config';
import { createProviderLoader } from '../../utils/providerLoader.js';

// Contract: generate(messages, opts) -> { content, model }. Optional: generateStream().
// One loader shared by chat, titles and memory extraction, so they always use the same provider.
export const getLlm = createProviderLoader({
  kind: 'llm',
  envVar: 'LLM_PROVIDER',
  defaultName: 'openrouter',
  loaders: {
    gemini:     () => import('./gemini.js'),
    cerebras:   () => import('./cerebras.js'),
    openrouter: () => import('./openrouter.provider.js'),
  },
  requiredMethod: 'generate',
});

export const llmProviderKey = () => (process.env.LLM_PROVIDER ?? 'openrouter').toLowerCase();
