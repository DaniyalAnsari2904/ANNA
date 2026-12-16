import express from 'express';
import { rateLimit } from 'express-rate-limit';
import * as c from '../controller/auth.controller.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();
const limiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.post('/signup', limiter, c.signup);
router.post('/login', limiter, c.login);
router.post('/google', limiter, c.google);
router.post('/qrcode', limiter, requireAuth, c.renewQr);
router.post('/device/pair', limiter, c.pair);
router.get('/device/embeddings', requireAuth, c.embeddings);
router.post('/refresh', limiter, c.refresh);
router.post('/logout', c.logout);
router.get('/me', requireAuth, c.me);

export default router;