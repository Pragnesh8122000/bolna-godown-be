import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';

/**
 * purchase_orders.json: { id, poNumber, supplierName, supplierPhone,
 *   items:[{ sku, itemName, qty, unitPrice, lineTotal }], total, status ("OPEN"), notes, createdBy, createdAt }
 */
export const PurchaseOrderModel = new JsonRepository(stubPath('purchase_orders.json'));

export const findById = (id) => PurchaseOrderModel.findOne((p) => p.id === id);

export default PurchaseOrderModel;
