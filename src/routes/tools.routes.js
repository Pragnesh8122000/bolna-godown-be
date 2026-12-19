import { Router } from 'express';
import * as toolsController from '../controllers/tools.controller.js';
import { cleanToolInput, verifyBolnaAuth } from '../middlewares/bolna.middleware.js';

// Bolna Custom Tools (server-to-server). Always answer HTTP 200 via toolReply,
// except the 401 that verifyBolnaAuth issues for a bad secret.
// cleanToolInput runs first: Bolna's "None" / "" / unfilled "%(x)s" placeholders become missing values.
const router = Router();

router.post('/check-inventory', cleanToolInput, verifyBolnaAuth, toolsController.checkInventory);
router.post('/log-stock-movement', cleanToolInput, verifyBolnaAuth, toolsController.logStockMovement);

export default router;
