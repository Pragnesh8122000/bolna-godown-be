import { Router } from 'express';
import * as invoiceTools from '../controllers/invoiceTools.controller.js';
import { cleanToolInput, verifyBolnaAuth } from '../middlewares/bolna.middleware.js';

// Bolna custom tools for invoicing. Always HTTP 200 (except 401 for a bad x-bolna-secret).
const router = Router();

router.post('/draft-invoice', cleanToolInput, verifyBolnaAuth, invoiceTools.draftInvoice);
router.post('/finalize-invoice', cleanToolInput, verifyBolnaAuth, invoiceTools.finalizeInvoice);

export default router;
