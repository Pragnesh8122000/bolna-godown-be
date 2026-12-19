import { randomUUID } from 'node:crypto';
import { PurchaseOrderModel, PurchaseOrderItemModel, withItems } from '../models/purchaseOrder.model.js';
import { InventoryModel, skuMatcher, isLowStock } from '../models/inventory.model.js';
import { withLocks } from '../models/JsonRepository.js';
import { PO_STATUS } from '../config/constants.js';
import { badRequest, conflict, notFound } from '../utils/AppError.js';
import { toPositiveInt } from '../utils/validate.js';
import { isMoneyInput, paiseToText, toPaise } from '../utils/money.js';
import { nextDocumentNumber } from '../utils/documentNumber.js';

export { PO_STATUS };

/** Suggested reorder quantity: bring stock up to twice the reorder level (at least 1). */
export const defaultReorderQty = (item) => Math.max(Number(item.reorder_level) * 2 - Number(item.qty_available), 1);

const byNewest = (a, b) =>
  String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')) || String(b.id).localeCompare(String(a.id));

/** POs (with `items`) newest first, optionally filtered by status (case-insensitive). */
export async function listPurchaseOrders({ status } = {}) {
  const wanted = status ? String(status).trim().toUpperCase() : null;
  const lines = await PurchaseOrderItemModel.findAll();
  const pos = await PurchaseOrderModel.find((p) => !wanted || String(p.status).toUpperCase() === wanted);
  return pos.sort(byNewest).map((p) => withItems(p, lines));
}

/** Inventory items currently at/below reorder level. */
export async function getLowStockItems() {
  return InventoryModel.find(isLowStock);
}

/**
 * Creates ONE purchase order (purchase_orders + purchase_order_items in one withLocks transaction).
 * @param {{ supplier_name: string, supplier_phone?: string|null, items?: Array<{ sku: string, qty?: number,
 *           unit_price?: number|string }>, notes?: string|null, allow_non_low_stock?: boolean }} input
 *   items omitted / empty -> every low-stock item, qty = defaultReorderQty, unit_price = inventory unit_price
 * @param {{ user_id: string }} ctx
 * @returns {Promise<object>} the created PO with `items`
 * Errors: 400 missing supplier / not low-stock / bad qty or price / duplicate sku,
 *         404 unknown sku, 409 no low-stock items (auto mode).
 */
export async function createPurchaseOrder(input = {}, { user_id: userId } = {}) {
  const { supplier_name: supplierName, supplier_phone: supplierPhone, items, notes, allow_non_low_stock: allowNonLowStock = false } = input;
  if (typeof supplierName !== 'string' || !supplierName.trim()) {
    throw badRequest('supplier_name is required', { field: 'supplier_name' });
  }
  const inventory = await InventoryModel.findAll();
  let lines;

  if (items === undefined || items === null || (Array.isArray(items) && items.length === 0)) {
    const low = inventory.filter(isLowStock);
    if (low.length === 0) throw conflict('No low-stock items to order');
    lines = low.map((item) => ({ item, qty: defaultReorderQty(item), unitPaise: toPaise(item.unit_price) }));
  } else {
    if (!Array.isArray(items)) throw badRequest('items must be an array');
    const seen = new Set();
    const missing = [];
    const notLow = [];
    lines = [];
    items.forEach((line, index) => {
      if (!line || typeof line !== 'object') throw badRequest(`items[${index}] must be an object`);
      const sku = String(line.sku ?? '').trim();
      if (!sku) throw badRequest(`items[${index}].sku is required`);
      const item = inventory.find(skuMatcher(sku));
      if (!item) {
        missing.push(sku);
        return;
      }
      if (seen.has(item.sku)) throw badRequest(`Duplicate sku ${item.sku} in items`, { sku: item.sku });
      seen.add(item.sku);
      if (!isLowStock(item)) {
        notLow.push({ sku: item.sku, item_name: item.item_name, qty_available: item.qty_available, reorder_level: item.reorder_level });
      }
      const qty = line.qty === undefined || line.qty === null ? defaultReorderQty(item) : toPositiveInt(line.qty, `items[${index}].qty`);
      let unitPaise;
      if (line.unit_price === undefined || line.unit_price === null) {
        unitPaise = toPaise(item.unit_price);
      } else {
        if (!isMoneyInput(line.unit_price)) {
          throw badRequest(`items[${index}].unit_price must be an amount >= 0 with at most 2 decimals`);
        }
        unitPaise = toPaise(line.unit_price);
      }
      lines.push({ item, qty, unitPaise });
    });
    if (missing.length > 0) throw notFound(`Item(s) not found: ${missing.join(', ')}`, { missing });
    if (notLow.length > 0 && allowNonLowStock !== true) {
      throw badRequest(
        `Item(s) not low on stock: ${notLow.map((i) => i.sku).join(', ')}. Pass allow_non_low_stock: true to order them anyway.`,
        { not_low_stock: notLow },
      );
    }
  }

  const cleanNotes = notes === undefined || notes === null ? null : String(notes).trim() || null;
  const poId = randomUUID();

  return withLocks([PurchaseOrderModel, PurchaseOrderItemModel], async (tx) => {
    const pos = await tx.read(PurchaseOrderModel);
    const allLines = await tx.read(PurchaseOrderItemModel);
    const createdAt = new Date();
    let totalP = 0;
    const poLines = lines.map(({ item, qty, unitPaise }, index) => {
      const lineP = qty * unitPaise;
      totalP += lineP;
      return {
        id: randomUUID(),
        purchase_order_id: poId,
        line_no: index + 1,
        sku: item.sku,
        item_name: item.item_name,
        qty,
        unit_price: paiseToText(unitPaise),
        line_total: paiseToText(lineP),
      };
    });
    const po = {
      id: poId,
      po_number: nextDocumentNumber('PO', pos, 'po_number', createdAt),
      supplier_name: supplierName.trim(),
      supplier_phone: supplierPhone ?? null,
      total: paiseToText(totalP),
      status: PO_STATUS.OPEN,
      notes: cleanNotes,
      created_by: userId ?? null,
      created_at: createdAt.toISOString(),
    };
    // Child rows first (see withLocks flush order).
    tx.write(PurchaseOrderItemModel, [...allLines, ...poLines]);
    tx.write(PurchaseOrderModel, [...pos, po]);
    return { ...po, items: poLines };
  });
}
