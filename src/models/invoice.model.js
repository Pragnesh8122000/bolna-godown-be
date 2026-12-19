import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';

/**
 * invoices.json: { id, invoiceNumber, status (DRAFT|FINAL), customerId, customerName, customerGstin,
 *   placeOfSupply, items:[{ sku, itemName, hsnCode, qty, unitPrice, gstRate, lineSubtotal, lineGst, lineTotal }],
 *   subtotal, cgst, sgst, igst, gstTotal, total, warnings[], createdBy, createdAt, finalizedBy, finalizedAt }
 */
export const InvoiceModel = new JsonRepository(stubPath('invoices.json'));

export const findById = (id) => InvoiceModel.findOne((i) => i.id === id);

export const findByNumber = (invoiceNumber) => {
  const wanted = String(invoiceNumber ?? '').trim().toUpperCase();
  return InvoiceModel.findOne((i) => String(i.invoiceNumber).toUpperCase() === wanted);
};

export default InvoiceModel;
