import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';

/**
 * purchase_orders.json:
 *   { id uuid, po_number "PO/2026-27/0001", supplier_name, supplier_phone|null, total money text,
 *     status "OPEN", notes|null, created_by, created_at }
 * The supplier lives on the PO (inventory has no supplier columns).
 */
export const PurchaseOrderModel = new JsonRepository(stubPath('purchase_orders.json'));

export const PURCHASE_ORDER_COLUMNS = Object.freeze([
  'id', 'po_number', 'supplier_name', 'supplier_phone', 'total', 'status', 'notes', 'created_by', 'created_at',
]);

/** purchase_order_items.json: { id uuid, purchase_order_id, line_no int, sku, item_name, qty int, unit_price, line_total } */
export const PurchaseOrderItemModel = new JsonRepository(stubPath('purchase_order_items.json'));

export const PURCHASE_ORDER_ITEM_COLUMNS = Object.freeze([
  'id', 'purchase_order_id', 'line_no', 'sku', 'item_name', 'qty', 'unit_price', 'line_total',
]);

/** PO row + `items` (its lines sorted by line_no) for API responses. */
export const withItems = (po, allLines) => ({
  ...po,
  items: allLines.filter((l) => l.purchase_order_id === po.id).sort((a, b) => a.line_no - b.line_no),
});

export const findById = (id) => PurchaseOrderModel.findOne((p) => p.id === id);

export default PurchaseOrderModel;
