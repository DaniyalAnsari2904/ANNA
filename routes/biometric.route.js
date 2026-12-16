import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';     // ADAPT: your JWT middleware; must set req.user.id
import { uploadField } from '../middleware/upload.js';
import * as c from '../controller/biometric.controller.js';

const router = Router();

router.get('/me/biometrics', requireAuth, c.status);
router.post('/me/biometric-consent', requireAuth, c.grantConsent);
router.delete('/me/biometrics', requireAuth, c.remove);
router.post('/enroll/face', requireAuth, uploadField('images'), c.enrollFace);
router.post('/enroll/voice', requireAuth, uploadField('clips'), c.enrollVoice);

export default router;