import crypto from 'node:crypto';

const NONCE_LEN = 12;
const TAG_LEN = 16;

/** Parse BIOMETRIC_KEYS="k1:<base64 32B>,k2:<base64 32B>" into a Map. */
export function parseKeyring(raw) {
  if (!raw) throw new Error('BIOMETRIC_KEYS is not set');
  const ring = new Map();
  for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    const i = part.indexOf(':');
    if (i < 1) throw new Error('BIOMETRIC_KEYS entries must look like id:base64key');
    const id = part.slice(0, i);
    const key = Buffer.from(part.slice(i + 1), 'base64');
    if (key.length !== 32) throw new Error(`Biometric key "${id}" must be 32 bytes`);
    ring.set(id, key);
  }
  if (ring.size === 0) throw new Error('BIOMETRIC_KEYS is empty');
  return ring;
}

/** Binds a ciphertext to its owner, modality and model: a copied row will not decrypt elsewhere. */
const aad = ({ userId, modality, modelName }) => Buffer.from(`${userId}|${modality}|${modelName}`, 'utf8');

export function createBiometricCrypto({ keys, activeKeyId }) {
  const ring = typeof keys === 'string' ? parseKeyring(keys) : keys;
  if (!ring.has(activeKeyId)) throw new Error(`BIOMETRIC_ACTIVE_KEY "${activeKeyId}" not in BIOMETRIC_KEYS`);

  return {
    activeKeyId,
    encrypt(plain, ctx) {
      const nonce = crypto.randomBytes(NONCE_LEN);
      const cipher = crypto.createCipheriv('aes-256-gcm', ring.get(activeKeyId), nonce, { authTagLength: TAG_LEN });
      cipher.setAAD(aad(ctx));
      const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
      return { keyId: activeKeyId, blob: Buffer.concat([nonce, cipher.getAuthTag(), ct]) };
    },
    decrypt(blob, keyId, ctx) {
      const key = ring.get(keyId);
      if (!key) throw new Error(`Unknown biometric key id "${keyId}"`);
      const nonce = blob.subarray(0, NONCE_LEN);
      const tag = blob.subarray(NONCE_LEN, NONCE_LEN + TAG_LEN);
      const ct = blob.subarray(NONCE_LEN + TAG_LEN);
      const d = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_LEN });
      d.setAAD(aad(ctx));
      d.setAuthTag(tag);
      return Buffer.concat([d.update(ct), d.final()]);
    },
  };
}

let shared;
/** Lazy singleton from env so a missing key fails at first use with a clear message, and tests can inject. */
export function getBiometricCrypto() {
  shared ??= createBiometricCrypto({
    keys: process.env.BIOMETRIC_KEYS,
    activeKeyId: process.env.BIOMETRIC_ACTIVE_KEY,
  });
  return shared;
}