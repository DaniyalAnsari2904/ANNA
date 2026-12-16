import { getPool, sql } from '../config/mssql.js';
import logger from '../utils/logger.js';
import { getBiometricCrypto } from '../utils/biometricCrypto.js';
import { createEmbeddingClient } from './embedding.client.js';

export const REQUIRED_CONSENT_VERSION = process.env.BIOMETRIC_CONSENT_VERSION ?? 'v1';
export const MODALITIES = ['face', 'voice'];

let embedding;
const getEmbedding = () => (embedding ??= createEmbeddingClient());

export class ConsentRequiredError extends Error {
  constructor() { super('Biometric consent required'); this.code = 'CONSENT_REQUIRED'; this.status = 403; }
}
export class ConsentVersionError extends Error {
  constructor() { super(`Consent version must be ${REQUIRED_CONSENT_VERSION}`); this.code = 'CONSENT_VERSION_MISMATCH'; this.status = 400; }
}

export async function getConsent(userId) {
  const r = await (await getPool()).request()
    .input('uid', sql.NVarChar(64), userId)
    .query('SELECT version, granted_at FROM dbo.BiometricConsents WHERE user_id = @uid');
  return r.recordset[0] ?? null;
}

export async function grantConsent(userId, version) {
  if (version !== REQUIRED_CONSENT_VERSION) throw new ConsentVersionError();
  await (await getPool()).request()
    .input('uid', sql.NVarChar(64), userId)
    .input('ver', sql.NVarChar(16), version)
    .query(`MERGE dbo.BiometricConsents WITH (HOLDLOCK) AS t
            USING (SELECT @uid AS user_id) AS s ON t.user_id = s.user_id
            WHEN MATCHED THEN UPDATE SET version = @ver, granted_at = SYSUTCDATETIME()
            WHEN NOT MATCHED THEN INSERT (user_id, version) VALUES (@uid, @ver);`);
  logger.info(`[biometric] consent granted user=${userId} version=${version}`);
}

/** Status only: never returns template bytes. */
export async function getStatus(userId) {
  const pool = await getPool();
  const [consent, tpl] = await Promise.all([
    getConsent(userId),
    pool.request().input('uid', sql.NVarChar(64), userId).query(
      `SELECT modality, model_name, model_version, dim, consistency_min, samples_used, updated_at
       FROM dbo.BiometricTemplates WHERE user_id = @uid`),
  ]);
  const byModality = Object.fromEntries(MODALITIES.map((m) => [m, null]));
  for (const row of tpl.recordset) {
    byModality[row.modality] = {
      modelName: row.model_name, modelVersion: row.model_version, dim: row.dim,
      consistencyMin: Number(row.consistency_min), samplesUsed: row.samples_used, updatedAt: row.updated_at,
    };
  }
  return {
    requiredConsentVersion: REQUIRED_CONSENT_VERSION,
    consent: consent ? { version: consent.version, grantedAt: consent.granted_at } : null,
    ...byModality,
  };
}

export async function enroll(userId, modality, files) {
  const consent = await getConsent(userId);
  if (!consent || consent.version !== REQUIRED_CONSENT_VERSION) throw new ConsentRequiredError();

  const t0 = Date.now();
  const emb = modality === 'face'
    ? await getEmbedding().enrollFace(files)
    : await getEmbedding().enrollVoice(files);

  const { keyId, blob } = getBiometricCrypto().encrypt(emb.template, { userId, modality, modelName: emb.modelName });

  await (await getPool()).request()
    .input('uid', sql.NVarChar(64), userId)
    .input('mod', sql.VarChar(8), modality)
    .input('mname', sql.NVarChar(64), emb.modelName)
    .input('mver', sql.NVarChar(32), emb.modelVersion)
    .input('dim', sql.Int, emb.dim)
    .input('kid', sql.VarChar(16), keyId)
    .input('blob', sql.VarBinary(sql.MAX), blob)
    .input('cons', sql.Decimal(5, 4), emb.consistencyMin)
    .input('n', sql.Int, emb.samplesUsed)
    .input('cver', sql.NVarChar(16), consent.version)
    .query(`MERGE dbo.BiometricTemplates WITH (HOLDLOCK) AS t
            USING (SELECT @uid AS user_id, @mod AS modality) AS s
              ON t.user_id = s.user_id AND t.modality = s.modality
            WHEN MATCHED THEN UPDATE SET model_name=@mname, model_version=@mver, dim=@dim, key_id=@kid,
              template_enc=@blob, consistency_min=@cons, samples_used=@n, consent_version=@cver,
              updated_at=SYSUTCDATETIME()
            WHEN NOT MATCHED THEN INSERT (user_id, modality, model_name, model_version, dim, key_id,
              template_enc, consistency_min, samples_used, consent_version)
              VALUES (@uid, @mod, @mname, @mver, @dim, @kid, @blob, @cons, @n, @cver);`);

  logger.info(`[biometric] enrolled user=${userId} modality=${modality} model=${emb.modelName} ` +
              `consistency=${emb.consistencyMin} ms=${Date.now() - t0}`);
  return { modality, modelName: emb.modelName, modelVersion: emb.modelVersion, dim: emb.dim,
           consistencyMin: emb.consistencyMin, samplesUsed: emb.samplesUsed };
}

/** Hard delete: templates and consent record. */
export async function deleteAll(userId) {
  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    await tx.request().input('uid', sql.NVarChar(64), userId)
      .query('DELETE FROM dbo.BiometricTemplates WHERE user_id = @uid');
    await tx.request().input('uid', sql.NVarChar(64), userId)
      .query('DELETE FROM dbo.BiometricConsents WHERE user_id = @uid');
    await tx.commit();
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
  logger.info(`[biometric] deleted all biometric data user=${userId}`);
}
/** Only a paired device receives the current, consented templates. */
export async function deviceEmbeddings(userId) {
  const { recordset } = await getPool().request()
    .input('uid', sql.NVarChar(64), userId)
    .input('version', sql.NVarChar(16), REQUIRED_CONSENT_VERSION)
    .query(`SELECT t.modality, t.model_name, t.model_version, t.dim, t.key_id, t.template_enc
            FROM dbo.BiometricTemplates t
            JOIN dbo.BiometricConsents c ON c.user_id = t.user_id AND c.version = t.consent_version
            WHERE t.user_id = @uid AND c.version = @version`);
  const result = { face: null, voice: null };
  for (const row of recordset) {
    if (!MODALITIES.includes(row.modality)) continue;
    const bytes = getBiometricCrypto().decrypt(Buffer.from(row.template_enc), row.key_id, {
      userId, modality: row.modality, modelName: row.model_name,
    });
    try {
      if (row.dim <= 0 || bytes.length !== row.dim * 4) throw new Error('Invalid template dimension');
      result[row.modality] = {
        modelName: row.model_name, modelVersion: row.model_version, dim: row.dim,
        templateBase64: bytes.toString('base64'),
      };
    } finally { bytes.fill(0); }
  }
  return result;
}
