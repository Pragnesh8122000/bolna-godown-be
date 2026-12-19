import { Router } from 'express';
import * as invoiceTools from '../controllers/invoiceTools.controller.js';
import { verifyBolnaAuth } from '../middlewares/bolna.middleware.js';

// Bolna custom tools for invoicing. Always HTTP 200 (except 401 for a bad x-bolna-secret).
const router = Router();

router.post('/draft-invoice', verifyBolnaAuth, invoiceTools.draftInvoice);
router.post('/finalize-invoice', verifyBolnaAuth, invoiceTools.finalizeInvoice);

export default router;
