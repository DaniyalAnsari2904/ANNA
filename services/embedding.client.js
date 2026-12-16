import logger from '../utils/logger.js';

/** Error from the embedding service or the hop to it. `code` is safe to return to clients. */
export class EmbeddingError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'EmbeddingError';
    this.status = status;
    this.code = code;
  }
}

export function createEmbeddingClient({
  baseUrl = process.env.EMBEDDING_URL,
  apiKey = process.env.EMBEDDING_API_KEY,
  timeoutMs = Number(process.env.EMBEDDING_TIMEOUT_MS ?? 30000),
  fetchImpl = fetch,
} = {}) {
  if (!baseUrl || !apiKey) throw new Error('EMBEDDING_URL and EMBEDDING_API_KEY are required');

  async function enroll(path, field, files) {
    const form = new FormData();
    for (const f of files) form.append(field, new Blob([f.buffer], { type: f.mimetype }), f.originalname || 'sample');

    let res;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'X-API-Key': apiKey },
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      logger.error(`[embedding] unreachable ${path}: ${err.name}`);
      throw new EmbeddingError(503, 'EMBEDDING_UNAVAILABLE', 'Embedding service unavailable');
    }

    const body = await res.json().catch(() => null);

    if (res.status === 401) {
      logger.error('[embedding] service rejected API key (config mismatch)');
      throw new EmbeddingError(503, 'EMBEDDING_UNAVAILABLE', 'Embedding service unavailable');
    }
    if (!res.ok) {
      // Service enrollment errors: { code, message } with 413/422. Pass the reason through, never payloads.
      if (body?.code && (res.status === 422 || res.status === 413)) {
        throw new EmbeddingError(res.status, String(body.code).toUpperCase(), body.message ?? 'Sample rejected');
      }
      logger.error(`[embedding] unexpected ${res.status} on ${path}`);
      throw new EmbeddingError(502, 'EMBEDDING_FAILED', 'Embedding service error');
    }

    const template = body?.template_b64 ? Buffer.from(body.template_b64, 'base64') : null;
    if (!template || !Number.isInteger(body.dim) || template.length !== body.dim * 4) {
      logger.error(`[embedding] malformed response on ${path}`);
      throw new EmbeddingError(502, 'EMBEDDING_FAILED', 'Embedding service returned an invalid template');
    }
    return {
      modelName: body.model_name,
      modelVersion: String(body.model_version),
      dim: body.dim,
      template,
      consistencyMin: body.consistency_min,
      samplesUsed: body.samples_used,
    };
  }

  return {
    enrollFace: (files) => enroll('/v1/face/enroll', 'images', files),
    enrollVoice: (files) => enroll('/v1/voice/enroll', 'clips', files),
  };
}