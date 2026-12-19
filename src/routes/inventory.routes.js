import { Router } from 'express';
import * as inventoryController from '../controllers/inventory.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/rbac.middleware.js';
import { PERMISSIONS } from '../config/constants.js';

const router = Router();

router.use(authenticate);

router.get('/', requirePermission(PERMISSIONS.INVENTORY_READ), inventoryController.list);
router.get('/:sku', requirePermission(PERMISSIONS.INVENTORY_READ), inventoryController.getOne);
router.post('/', requirePermission(PERMISSIONS.INVENTORY_WRITE), inventoryController.create);

export default router;
