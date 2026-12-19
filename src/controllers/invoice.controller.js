import * as invoiceService from '../services/invoice.service.js';
import { buildInvoicePdf, pdfFileName } from '../services/pdf.service.js';
import { badRequest } from '../utils/AppError.js';
import { requireFields } from '../utils/validate.js';
import { logger } from '../utils/logger.js';

const optionalString = (value, name) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw badRequest(`${name} must be a string`);
  return value.trim() || undefined;
};

/** GET /api/invoices?status=&customerId= -> { success, data: invoice[], count } */
export async function list(req, res) {
  const status = optionalString(req.query.status, 'status');
  const customerId = optionalString(req.query.customerId, 'customerId');
  const invoices = await invoiceService.listInvoices({ status, customerId });
  res.json({ success: true, data: invoices, count: invoices.length });
}

/** GET /api/invoices/:id (id or invoiceNumber) -> { success, data: invoice } */
export async function getOne(req, res) {
  const invoice = await invoiceService.getInvoice(req.params.id);
  res.json({ success: true, data: invoice });
}

/** POST /api/invoices/draft { customerId, items:[{ sku, qty }] } -> 201 { success, data: invoice, warnings } */
export async function createDraft(req, res) {
  const body = requireFields(req.body, ['customerId', 'items']);
  if (typeof body.customerId !== 'string') throw badRequest('customerId must be a string');
  if (!Array.isArray(body.items) || body.items.length === 0) throw badRequest('items must be a non-empty array');
  const { invoice, warnings } = await invoiceService.createDraft(
    { customerId: body.customerId, items: body.items },
    { userId: req.user.id },
  );
  res.status(201).json({ success: true, data: invoice, warnings });
}

/** POST /api/invoices/:id/finalize -> { success, data: { invoice, movements, lowStockAfter } } */
export async function finalize(req, res) {
  const result = await invoiceService.finalizeInvoice(req.params.id, { userId: req.user.id, source: 'api' });
  res.json({ success: true, data: result });
}

/** GET /api/invoices/:id/pdf -> streamed application/pdf */
export async function pdf(req, res) {
  const { invoice, customer } = await invoiceService.getInvoiceWithCustomer(req.params.id);
  const doc = buildInvoicePdf(invoice, customer);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${pdfFileName(invoice.invoiceNumber)}"`);
  res.setHeader('Cache-Control', 'no-store');
  doc.on('error', (err) => {
    logger.error(`PDF stream failed for ${invoice.invoiceNumber}: ${err.message}`, { stack: err.stack });
    if (!res.headersSent) {
      res.removeHeader('Content-Disposition');
      res.status(500).json({ success: false, error: { message: 'Could not generate the invoice PDF' } });
    } else {
      res.destroy(err);
    }
  });
  res.on('close', () => {
    if (!res.writableFinished) doc.unpipe(res);
  });
  doc.pipe(res);
}
