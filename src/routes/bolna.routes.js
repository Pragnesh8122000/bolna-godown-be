import { Router } from 'express';
import * as bolnaController from '../controllers/bolna.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/rbac.middleware.js';
import { verifyBolnaSecretOnly } from '../middlewares/bolna.middleware.js';
import { PERMISSIONS } from '../config/constants.js';

const router = Router();

router.get('/caller-lookup', bolnaController.acceptSecretFromQuery, verifyBolnaSecretOnly, bolnaController.callerLookup);
router.post('/web-call-session', authenticate, bolnaController.webCallSession);
router.post('/outbound-alert', authenticate, requirePermission(PERMISSIONS.CALL_OUTBOUND), bolnaController.outboundAlert);
router.post('/post-call-webhook', verifyBolnaSecretOnly, bolnaController.postCallWebhook);

export default router;
