import { deviceEmbeddings } from '../services/biometric.service.js';
import { AppError } from '../utils/errors.js';
import { z } from 'zod';
import * as auth from '../services/auth.service.js';

const email = z.string().email().max(255);
const fullName = z.string().trim().min(1).max(120).optional();
const language = z.string().max(10).optional();

const signupSchema = z.object({ email, password: z.string().min(10).max(128), fullName, language });
const loginSchema = z.object({ email, password: z.string().min(1).max(128) });
const googleSchema = z.object({ idToken: z.string().min(20), fullName, language });
const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });

export const signup = async (req, res) =>
  res.status(201).json(await auth.signupWithPassword(signupSchema.parse(req.body)));
export const login = async (req, res) => res.json(await auth.loginWithPassword(loginSchema.parse(req.body)));
export const google = async (req, res) => res.json(await auth.loginWithGoogle(googleSchema.parse(req.body)));
export const refresh = async (req, res) => res.json(await auth.refreshSession(refreshSchema.parse(req.body)));
export const logout = async (req, res) => {
  await auth.logout(refreshSchema.parse(req.body));
  res.status(204).end();
};
export const me = (req, res) =>
  res.json({ userId: req.auth.sub, householdId: req.auth.hid, role: req.auth.role });
const pairingSchema = z.object({ qrcode: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();

export const pair = async (req, res) => {
  const { qrcode } = pairingSchema.parse(req.body);
  res.json(await auth.pairDevice(qrcode));
};

export const renewQr = async (req, res) => {
  if (req.auth.deviceId) throw new AppError(403, 'MOBILE_REQUIRED', 'Mobile login required');
  const { refreshToken } = refreshSchema.parse(req.body);
  res.json(await auth.renewPairingCode(req.auth.sub, refreshToken));
};

export const embeddings = async (req, res) => {
  if (!req.auth.deviceId) throw new AppError(403, 'DEVICE_REQUIRED', 'Paired device required');
  res.json({ embeddings: await deviceEmbeddings(req.auth.sub) });
};
