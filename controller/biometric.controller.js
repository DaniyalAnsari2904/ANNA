import logger from '../utils/logger.js';
import * as svc from '../services/biometric.service.js';

const send = (res, err) => {
  if (err.code && err.status) return res.status(err.status).json({ code: err.code, message: err.message });
  logger.error(`[biometric] ${err.stack ?? err}`);
  return res.status(500).json({ code: 'INTERNAL', message: 'Internal error' });
};

const handle = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { send(res, e); } };

export const status = handle(async (req, res) => res.json(await svc.getStatus(req.auth.sub)));

export const grantConsent = handle(async (req, res) => {
  await svc.grantConsent(req.auth.sub, req.body?.version);
  res.status(201).json({ version: req.body.version });
});

export const enrollFace = handle(async (req, res) => {
  res.status(201).json(await svc.enroll(req.auth.sub, 'face', req.files ?? []));
});

export const enrollVoice = handle(async (req, res) => {
  res.status(201).json(await svc.enroll(req.auth.sub, 'voice', req.files ?? []));
});

export const remove = handle(async (req, res) => {
  await svc.deleteAll(req.auth.sub);
  res.status(204).end();
});