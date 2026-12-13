import express from 'express';
import { chat } from '../controller/controller.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

router.post('/text-only', requireAuth, chat);

export default router;