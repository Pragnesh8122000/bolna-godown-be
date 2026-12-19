import { Router } from 'express';
import * as poController from '../controllers/purchaseOrder.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/rbac.middleware.js';
import { PERMISSIONS } from '../config/constants.js';

const router = Router();

router.use(authenticate);

router.get('/', requirePermission(PERMISSIONS.INVENTORY_READ), poController.list);
router.post('/', requirePermission(PERMISSIONS.PO_CREATE), poController.create);

export default router;
