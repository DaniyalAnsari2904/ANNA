import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as c from '../controller/sessions.controller.js';

const router = Router();

router.get('/', requireAuth, c.list);
router.get('/:id/messages', requireAuth, c.messages);
router.patch('/:id', requireAuth, c.rename);
router.delete('/:id', requireAuth, c.remove);

export default router;
