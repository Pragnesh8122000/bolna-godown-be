import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';

/**
 * invoices.json:
 *   { id uuid, invoice_number "INV/2026-27/0001", status DRAFT|FINAL, customer_id, customer_name,
 *     customer_gstin, place_of_supply (2-digit state code), subtotal, cgst, sgst, igst, gst_total,
 *     total (money text), warnings string[], created_by, created_at, finalized_by, finalized_at }
 * Lines live in invoice_items.json (InvoiceItemModel). API responses attach them as `items`.
 */
export const InvoiceModel = new JsonRepository(stubPath('invoices.json'));

export const INVOICE_COLUMNS = Object.freeze([
  'id', 'invoice_number', 'status', 'customer_id', 'customer_name', 'customer_gstin', 'place_of_supply',
  'subtotal', 'cgst', 'sgst', 'igst', 'gst_total', 'total', 'warnings', 'created_by', 'created_at',
  'finalized_by', 'finalized_at',
]);

/**
 * invoice_items.json:
 *   { id uuid, invoice_id, line_no int (from 1), sku, item_name, hsn_code|null, qty int,
 *     unit_price, gst_percent, line_subtotal, line_gst, line_total (money / percent text) }
 */
export const InvoiceItemModel = new JsonRepository(stubPath('invoice_items.json'));

export const INVOICE_ITEM_COLUMNS = Object.freeze([
  'id', 'invoice_id', 'line_no', 'sku', 'item_name', 'hsn_code', 'qty', 'unit_price', 'gst_percent',
  'line_subtotal', 'line_gst', 'line_total',
]);

const byLineNo = (a, b) => a.line_no - b.line_no;

/** Lines of one invoice (from an array), sorted by line_no. */
export const linesOf = (allLines, invoiceId) => allLines.filter((l) => l.invoice_id === invoiceId).sort(byLineNo);

/** Invoice row + `items` (its lines sorted by line_no) for API responses. */
export const withItems = (invoice, allLines) => ({ ...invoice, items: linesOf(allLines, invoice.id) });

export default InvoiceModel;
