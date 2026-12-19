import { Router } from 'express';
import * as stockController from '../controllers/stock.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/rbac.middleware.js';
import { PERMISSIONS } from '../config/constants.js';

const router = Router();

router.use(authenticate);

router.get('/movements', requirePermission(PERMISSIONS.INVENTORY_READ), stockController.list);
// Permission depends on the movement type, so the controller checks it (after validating `type`).
router.post('/movement', stockController.create);

export default router;
