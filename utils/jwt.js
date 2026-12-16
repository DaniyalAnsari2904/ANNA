import jwt from 'jsonwebtoken';

const ISSUER = 'anna';

const secret = () => {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error('JWT_SECRET must be set (32+ chars)');
  return s;
};

export const signAccess = (user, deviceId = null) =>
  jwt.sign({ hid: user.householdId, role: user.role, ...(deviceId ? { deviceId } : {}) }, secret(), {
    subject: user.id,
    issuer: ISSUER,
    algorithm: 'HS256',
    expiresIn: process.env.ACCESS_TOKEN_TTL ?? '15m',
  });

export const verifyAccess = (token) => {
  const p = jwt.verify(token, secret(), { algorithms: ['HS256'], issuer: ISSUER });
  return { sub: p.sub, hid: p.hid, role: p.role, deviceId: p.deviceId ?? null };
};