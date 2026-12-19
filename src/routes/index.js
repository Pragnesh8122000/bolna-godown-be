import { Router } from 'express';
import authRoutes from './auth.routes.js';
import bolnaRoutes from './bolna.routes.js';
import inventoryRoutes from './inventory.routes.js';
import stockRoutes from './stock.routes.js';
import invoiceRoutes from './invoice.routes.js';
import purchaseOrderRoutes from './purchaseOrder.routes.js';
import metricsRoutes from './metrics.routes.js';
import toolsRoutes from './tools.routes.js';
import invoiceToolsRoutes from './invoiceTools.routes.js';

const router = Router();

router.use('/auth', authRoutes);
router.use('/bolna', bolnaRoutes);
router.use('/inventory', inventoryRoutes);
router.use('/stock', stockRoutes);
router.use('/invoices', invoiceRoutes);
router.use('/purchase-orders', purchaseOrderRoutes);
router.use('/metrics', metricsRoutes);
// Voice tools: two routers share /tools (inventory+stock tools, then invoice tools).
router.use('/tools', toolsRoutes);
router.use('/tools', invoiceToolsRoutes);

export default router;
