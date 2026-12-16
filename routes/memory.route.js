import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as c from '../controller/memory.controller.js';

const router = Router();

router.get('/', requireAuth, c.list);
router.put('/settings', requireAuth, c.setEnabled); // keep above '/:id'
router.post('/', requireAuth, c.add);
router.patch('/:id', requireAuth, c.edit);
router.delete('/:id', requireAuth, c.remove);
router.delete('/', requireAuth, c.clear);

export default router;
