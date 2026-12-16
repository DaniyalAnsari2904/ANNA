import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createBiometricCrypto, parseKeyring } from '../utils/biometricCrypto.js';
import { createEmbeddingClient, EmbeddingError } from '../services/embedding.client.js';

const k = (n) => crypto.randomBytes(32).toString('base64');
const ctx = { userId: 'u1', modality: 'face', modelName: 'auraface-v1' };

test('crypto round trip, blob is 28 bytes larger than plaintext', () => {
  const c = createBiometricCrypto({ keys: `k1:${k()}`, activeKeyId: 'k1' });
  const plain = crypto.randomBytes(2048);
  const { keyId, blob } = c.encrypt(plain, ctx);
  assert.equal(blob.length, 2048 + 28);
  assert.deepEqual(c.decrypt(blob, keyId, ctx), plain);
});

test('ciphertext is bound to user, modality and model', () => {
  const c = createBiometricCrypto({ keys: `k1:${k()}`, activeKeyId: 'k1' });
  const { keyId, blob } = c.encrypt(Buffer.alloc(16, 1), ctx);
  for (const bad of [{ ...ctx, userId: 'u2' }, { ...ctx, modality: 'voice' }, { ...ctx, modelName: 'x' }]) {
    assert.throws(() => c.decrypt(blob, keyId, bad));
  }
});

test('tampering is detected', () => {
  const c = createBiometricCrypto({ keys: `k1:${k()}`, activeKeyId: 'k1' });
  const { keyId, blob } = c.encrypt(Buffer.alloc(32, 7), ctx);
  blob[blob.length - 1] ^= 1;
  assert.throws(() => c.decrypt(blob, keyId, ctx));
});

test('key rotation: old rows still decrypt after the active key changes', () => {
  const keys = `k1:${k()},k2:${k()}`;
  const old = createBiometricCrypto({ keys, activeKeyId: 'k1' }).encrypt(Buffer.alloc(8, 3), ctx);
  const now = createBiometricCrypto({ keys, activeKeyId: 'k2' });
  assert.equal(now.encrypt(Buffer.alloc(8), ctx).keyId, 'k2');
  assert.deepEqual(now.decrypt(old.blob, old.keyId, ctx), Buffer.alloc(8, 3));
});

test('keyring validation', () => {
  assert.throws(() => parseKeyring(''));
  assert.throws(() => parseKeyring('k1:c2hvcnQ='));
  assert.throws(() => createBiometricCrypto({ keys: `k1:${k()}`, activeKeyId: 'k9' }));
});

const file = { buffer: Buffer.from('x'), mimetype: 'image/jpeg', originalname: 'a.jpg' };
const json = (status, body) => async () => new Response(JSON.stringify(body), { status });
const mk = (fetchImpl) => createEmbeddingClient({ baseUrl: 'http://e', apiKey: 'k', fetchImpl });

test('embedding client parses a valid template', async () => {
  const tpl = Buffer.alloc(2048, 1).toString('base64');
  const r = await mk(json(200, { model_name: 'auraface-v1', model_version: '1', dim: 512,
    template_b64: tpl, consistency_min: 0.69, samples_used: 3 })).enrollFace([file]);
  assert.equal(r.dim, 512);
  assert.equal(r.template.length, 2048);
});

test('embedding client passes through sample rejections', async () => {
  await assert.rejects(mk(json(422, { code: 'inconsistent_samples', message: 'no' })).enrollFace([file]),
    (e) => e instanceof EmbeddingError && e.status === 422 && e.code === 'INCONSISTENT_SAMPLES');
});

test('embedding client maps outages and bad keys to 503', async () => {
  await assert.rejects(mk(async () => { throw new Error('ECONNREFUSED'); }).enrollFace([file]),
    (e) => e.status === 503 && e.code === 'EMBEDDING_UNAVAILABLE');
  await assert.rejects(mk(json(401, { detail: 'unauthorized' })).enrollFace([file]),
    (e) => e.status === 503);
});

test('embedding client rejects a template whose length does not match dim', async () => {
  await assert.rejects(mk(json(200, { dim: 512, template_b64: Buffer.alloc(10).toString('base64') })).enrollFace([file]),
    (e) => e.status === 502);
});