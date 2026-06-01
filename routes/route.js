import express from 'express';
import { chat } from '../controller/controller.js';

const router = express.Router();

router.post('/text-only', chat);

export default router;