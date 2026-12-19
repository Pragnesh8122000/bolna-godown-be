import { Router } from 'express';
import * as invoiceController from '../controllers/invoice.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/rbac.middleware.js';
import { PERMISSIONS } from '../config/constants.js';

const router = Router();

router.use(authenticate);

router.get('/', requirePermission(PERMISSIONS.INVENTORY_READ), invoiceController.list);
router.post('/draft', requirePermission(PERMISSIONS.INVOICE_DRAFT), invoiceController.createDraft);
router.get('/:id', requirePermission(PERMISSIONS.INVENTORY_READ), invoiceController.getOne);
router.get('/:id/pdf', requirePermission(PERMISSIONS.INVENTORY_READ), invoiceController.pdf);
router.post('/:id/finalize', requirePermission(PERMISSIONS.INVOICE_FINALIZE), invoiceController.finalize);

export default router;
