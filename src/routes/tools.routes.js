import { Router } from 'express';
import * as toolsController from '../controllers/tools.controller.js';
import { verifyBolnaAuth } from '../middlewares/bolna.middleware.js';

// Bolna Custom Tools (server-to-server). Always answer HTTP 200 via toolReply,
// except the 401 that verifyBolnaAuth issues for a bad secret.
const router = Router();

router.post('/check-inventory', verifyBolnaAuth, toolsController.checkInventory);
router.post('/log-stock-movement', verifyBolnaAuth, toolsController.logStockMovement);

export default router;
