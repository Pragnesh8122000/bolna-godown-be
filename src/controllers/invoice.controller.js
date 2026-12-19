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

/** GET /api/invoices?status=&customer_id= -> { success, data: invoice[] (each with items), count } */
export async function list(req, res) {
  const status = optionalString(req.query.status, 'status');
  const customerId = optionalString(req.query.customer_id, 'customer_id');
  const invoices = await invoiceService.listInvoices({ status, customer_id: customerId });
  res.json({ success: true, data: invoices, count: invoices.length });
}

/** GET /api/invoices/:id (id or invoice_number) -> { success, data: invoice with items } */
export async function getOne(req, res) {
  const invoice = await invoiceService.getInvoice(req.params.id);
  res.json({ success: true, data: invoice });
}

/** POST /api/invoices/draft { customer_id, items:[{ sku, qty }] } -> 201 { success, data: invoice, warnings } */
export async function createDraft(req, res) {
  const body = requireFields(req.body, ['customer_id', 'items']);
  if (typeof body.customer_id !== 'string') throw badRequest('customer_id must be a string');
  if (!Array.isArray(body.items) || body.items.length === 0) throw badRequest('items must be a non-empty array');
  const { invoice, warnings } = await invoiceService.createDraft(
    { customer_id: body.customer_id, items: body.items },
    { user_id: req.user.id },
  );
  res.status(201).json({ success: true, data: invoice, warnings });
}

/** POST /api/invoices/:id/finalize -> { success, data: { invoice, movements, low_stock_after } } */
export async function finalize(req, res) {
  const result = await invoiceService.finalizeInvoice(req.params.id, { user_id: req.user.id, source: 'api' });
  res.json({ success: true, data: result });
}

/** GET /api/invoices/:id/pdf -> streamed application/pdf */
export async function pdf(req, res) {
  const { invoice, customer } = await invoiceService.getInvoiceWithCustomer(req.params.id);
  const doc = buildInvoicePdf(invoice, customer);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${pdfFileName(invoice.invoice_number)}"`);
  res.setHeader('Cache-Control', 'no-store');
  doc.on('error', (err) => {
    logger.error(`PDF stream failed for ${invoice.invoice_number}: ${err.message}`, { stack: err.stack });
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
