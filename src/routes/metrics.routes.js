import { Router } from 'express';
import * as metricsController from '../controllers/metrics.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/rbac.middleware.js';
import { PERMISSIONS } from '../config/constants.js';

const router = Router();

router.get('/dashboard', authenticate, requirePermission(PERMISSIONS.METRICS_READ), metricsController.dashboard);

export default router;
