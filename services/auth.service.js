import argon2 from 'argon2';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { getPool, sql } from '../config/mssql.js';
import { signAccess } from '../utils/jwt.js';
import { AppError } from '../utils/errors.js';
import logger from '../utils/logger.js';
import { deviceEmbeddings } from './biometric.service.js';
import { syncProfile } from './userMemory.service.js';

const REFRESH_TTL_DAYS = Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 30);
const sha256 = (v) => createHash('sha256').update(v).digest('hex');
const normEmail = (e) => e.trim().toLowerCase();
const isDup = (e) => e?.number === 2601 || e?.number === 2627;

const googleClient = new OAuth2Client();
const googleAudiences = () =>
  (process.env.GOOGLE_CLIENT_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

let dummyHash; // lets unknown emails burn the same CPU as real ones
const getDummyHash = async () =>
  (dummyHash ??= await argon2.hash('anna-dummy-password', { type: argon2.argon2id }));

const publicUser = (r) => ({
  id: r.id.toLowerCase(),
  householdId: r.household_id.toLowerCase(),
  email: r.email,
  role: r.role,
  fullName: r.full_name,
  language: r.language,
});

// Profile -> ANNA's memory. syncProfile never throws, so login/signup can never fail because of it.
const rememberProfile = (row) =>
  syncProfile({ userId: row.id, fullName: row.full_name, language: row.language });

const pairingCode = () => ({
  qrcode: randomBytes(32).toString('base64url'),
  qrcodeExpiresAt: new Date(Date.now() + 120_000),
});

const issueTokens = async (row, { deviceId = null, pairing = false } = {}) => {
  const user = publicUser(row);
  const refreshToken = randomBytes(32).toString('base64url');
  const accessToken = signAccess(user, deviceId);
  const code = pairing ? pairingCode() : null;
  await getPool().request()
    .input('uid', sql.UniqueIdentifier, user.id)
    .input('h', sql.Char(64), sha256(refreshToken))
    .input('days', sql.Int, REFRESH_TTL_DAYS)
    .input('device', sql.UniqueIdentifier, deviceId)
    .input('pair', sql.Char(64), code ? sha256(code.qrcode) : null)
    .input('until', sql.DateTime2(3), code?.qrcodeExpiresAt ?? null)
    .query(`INSERT INTO RefreshTokens(user_id, token_hash, expires_at, device_id, pair_hash, pair_expires_at)
            VALUES (@uid, @h, DATEADD(day, @days, SYSUTCDATETIME()), @device, @pair, @until)`);
  return { accessToken, refreshToken, user, ...code, ...(deviceId ? { deviceId } : {}) };
};

// Replace a stale QR without making the user sign in again.
export async function renewPairingCode(userId, refreshToken) {
  const code = pairingCode();
  const { rowsAffected } = await getPool().request()
    .input('uid', sql.UniqueIdentifier, userId)
    .input('h', sql.Char(64), sha256(refreshToken))
    .input('pair', sql.Char(64), sha256(code.qrcode))
    .input('until', sql.DateTime2(3), code.qrcodeExpiresAt)
    .query(`UPDATE RefreshTokens SET pair_hash=@pair, pair_expires_at=@until
            WHERE user_id=@uid AND token_hash=@h AND device_id IS NULL
              AND revoked_at IS NULL AND expires_at > SYSUTCDATETIME()`);
  if (!rowsAffected[0]) throw new AppError(401, 'INVALID_REFRESH', 'Invalid mobile session');
  return code;
}

export async function pairDevice(qrcode) {
  // Claim atomically. Even simultaneous scans can issue only one device session.
  const { recordset } = await getPool().request()
    .input('pair', sql.Char(64), sha256(qrcode))
    .query(`UPDATE RefreshTokens SET pair_hash=NULL, pair_expires_at=NULL
            OUTPUT inserted.user_id
            WHERE pair_hash=@pair AND device_id IS NULL AND revoked_at IS NULL
              AND pair_expires_at > SYSUTCDATETIME() AND expires_at > SYSUTCDATETIME()`);
  const uid = recordset[0]?.user_id;
  const row = uid && (await getPool().request().input('id', sql.UniqueIdentifier, uid)
    .query(`SELECT id, household_id, email, role, full_name, language
            FROM Users WHERE id=@id AND status='active'`)).recordset[0];
  if (!row) throw new AppError(401, 'INVALID_QRCODE', 'Invalid or expired pairing code');
  const embeddings = await deviceEmbeddings(row.id.toLowerCase());
  return { ...await issueTokens(row, { deviceId: randomUUID() }), embeddings };
}

// First account in a household is always its admin; members join via invite (step 2).
const createAccount = async ({ email, passwordHash = null, googleSub = null, fullName = null, language = null }) => {
  const tx = new sql.Transaction(getPool());
  await tx.begin();
  try {
    const hid = (await new sql.Request(tx).query('INSERT INTO Households OUTPUT inserted.id DEFAULT VALUES'))
      .recordset[0].id;
    const row = (await new sql.Request(tx)
      .input('hid', sql.UniqueIdentifier, hid)
      .input('email', sql.NVarChar(255), email)
      .input('ph', sql.NVarChar(255), passwordHash)
      .input('gs', sql.NVarChar(64), googleSub)
      .input('fn', sql.NVarChar(120), fullName)
      .input('lang', sql.VarChar(10), language)
      .query(`INSERT INTO Users(household_id, email, password_hash, google_sub, role, full_name, language)
              OUTPUT inserted.* VALUES (@hid, @email, @ph, @gs, 'admin', @fn, @lang)`)).recordset[0];
    await tx.commit();
    return row;
  } catch (e) {
    await tx.rollback().catch(() => {});
    if (isDup(e)) throw new AppError(409, 'ACCOUNT_EXISTS', 'An account with this email already exists');
    throw e;
  }
};

const findByEmail = async (email) =>
  (await getPool().request().input('e', sql.NVarChar(255), email)
    .query(`SELECT * FROM Users WHERE email=@e AND status='active'`)).recordset[0];

export const signupWithPassword = async ({ email, password, fullName, language }) => {
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  const row = await createAccount({ email: normEmail(email), passwordHash, fullName, language });
  logger.info('[auth] Signup', { userId: row.id.toLowerCase(), method: 'password' });
  await rememberProfile(row);
  return issueTokens(row, { pairing: true });
};

export const loginWithPassword = async ({ email, password }) => {
  const row = await findByEmail(normEmail(email));
  const ok = await argon2.verify(row?.password_hash ?? (await getDummyHash()), password).catch(() => false);
  if (!row || !row.password_hash || !ok) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }
  await rememberProfile(row);
  return issueTokens(row, { pairing: true });
};

export const loginWithGoogle = async ({ idToken, fullName, language }) => {
  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({ idToken, audience: googleAudiences() });
    payload = ticket.getPayload();
  } catch (e) {
    logger.warn('[auth] Google token rejected', { message: e.message });
    throw new AppError(401, 'INVALID_GOOGLE_TOKEN', 'Google sign-in failed');
  }
  if (!payload?.email || !payload.email_verified) {
    throw new AppError(401, 'INVALID_GOOGLE_TOKEN', 'Google account email is not verified');
  }
  const email = normEmail(payload.email);

  let row = (await getPool().request().input('gs', sql.NVarChar(64), payload.sub)
    .query(`SELECT * FROM Users WHERE google_sub=@gs AND status='active'`)).recordset[0];

  if (!row) {
    // Never auto-link to an existing password account: email signup isn't verified,
    // so linking would allow pre-registration takeover.
    if (await findByEmail(email)) {
      throw new AppError(409, 'ACCOUNT_EXISTS', 'An account with this email exists. Log in with your password.');
    }
    row = await createAccount({ email, googleSub: payload.sub, fullName: fullName ?? payload.name ?? null, language });
    logger.info('[auth] Signup', { userId: row.id.toLowerCase(), method: 'google' });
  }
  await rememberProfile(row);
  return issueTokens(row, { pairing: true });
};

// Rotation: the UPDATE..OUTPUT revokes atomically, so a token can be used only once.
export const refreshSession = async ({ refreshToken }) => {
  const r = await getPool().request().input('h', sql.Char(64), sha256(refreshToken)).query(`
    UPDATE RefreshTokens SET revoked_at = SYSUTCDATETIME()
    OUTPUT inserted.user_id, inserted.device_id
    WHERE token_hash=@h AND revoked_at IS NULL AND expires_at > SYSUTCDATETIME()`);
  const uid = r.recordset[0]?.user_id;
  const row = uid && (await getPool().request().input('id', sql.UniqueIdentifier, uid)
    .query(`SELECT * FROM Users WHERE id=@id AND status='active'`)).recordset[0];
  if (!row) throw new AppError(401, 'INVALID_REFRESH', 'Session expired, please log in again');
  return issueTokens(row, { deviceId: r.recordset[0].device_id?.toLowerCase() });
};

export const logout = async ({ refreshToken }) => {
  await getPool().request().input('h', sql.Char(64), sha256(refreshToken))
    .query(`UPDATE RefreshTokens SET revoked_at = SYSUTCDATETIME() WHERE token_hash=@h AND revoked_at IS NULL`);
};