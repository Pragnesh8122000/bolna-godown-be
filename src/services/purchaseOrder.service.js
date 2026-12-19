import { PurchaseOrderModel } from '../models/purchaseOrder.model.js';
import { InventoryModel, skuMatcher } from '../models/inventory.model.js';
import { badRequest, conflict, notFound } from '../utils/AppError.js';
import { nextId } from '../utils/id.js';
import { toPositiveInt, toNonNegativeNumber } from '../utils/validate.js';
import { nextDocumentNumber, toPaise, fromPaise } from './invoice.service.js';

export const PO_STATUS = Object.freeze({ OPEN: 'OPEN' });

const isLowStock = (item) => Number(item.qtyAvailable) <= Number(item.reorderLevel);

/** Suggested reorder quantity: bring stock up to twice the reorder level (at least 1). */
export const defaultReorderQty = (item) =>
  Math.max(Number(item.reorderLevel) * 2 - Number(item.qtyAvailable), 1);

const byNewest = (a, b) =>
  String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')) || String(b.id).localeCompare(String(a.id));

/** POs newest first, optionally filtered by status (case-insensitive). */
export async function listPurchaseOrders({ status } = {}) {
  const wanted = status ? String(status).trim().toUpperCase() : null;
  const pos = await PurchaseOrderModel.find((p) => !wanted || String(p.status).toUpperCase() === wanted);
  return pos.sort(byNewest);
}

/** Inventory items currently at/below reorder level. */
export async function getLowStockItems() {
  return InventoryModel.find(isLowStock);
}

/**
 * Creates purchase order(s) for low-stock items, ONE PO PER SUPPLIER.
 * @param {{ items?: Array<{ sku: string, qty?: number, unitPrice?: number }>, supplierName?: string,
 *           supplierPhone?: string, notes?: string, allowNonLowStock?: boolean }} input
 * @param {{ userId: string }} ctx
 * @returns {Promise<object[]>} the created POs
 * Errors: 409 no low-stock items (auto mode), 404 unknown sku, 400 not low-stock / bad qty / duplicate sku.
 */
export async function createPurchaseOrders(input = {}, { userId } = {}) {
  const { items, supplierName, supplierPhone, notes, allowNonLowStock = false } = input;
  const inventory = await InventoryModel.findAll();
  let lines;

  if (items === undefined || items === null || (Array.isArray(items) && items.length === 0)) {
    const low = inventory.filter(isLowStock);
    if (low.length === 0) throw conflict('No low-stock items to order');
    lines = low.map((item) => ({ item, qty: defaultReorderQty(item), unitPrice: Number(item.unitPrice) }));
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
        notLow.push({ sku: item.sku, itemName: item.itemName, qtyAvailable: item.qtyAvailable, reorderLevel: item.reorderLevel });
      }
      const qty = line.qty === undefined || line.qty === null ? defaultReorderQty(item) : toPositiveInt(line.qty, `items[${index}].qty`);
      const unitPrice =
        line.unitPrice === undefined || line.unitPrice === null
          ? Number(item.unitPrice)
          : toNonNegativeNumber(line.unitPrice, `items[${index}].unitPrice`);
      lines.push({ item, qty, unitPrice });
    });
    if (missing.length > 0) throw notFound(`Item(s) not found: ${missing.join(', ')}`, { missing });
    if (notLow.length > 0 && allowNonLowStock !== true) {
      throw badRequest(`Item(s) not low on stock: ${notLow.map((i) => i.sku).join(', ')}. Pass allowNonLowStock: true to order them anyway.`, {
        notLowStock: notLow,
      });
    }
  }

  // Group into one PO per supplier.
  const groups = new Map();
  const explicitSupplier = typeof supplierName === 'string' && supplierName.trim() !== '' ? supplierName.trim() : null;
  for (const line of lines) {
    const name = explicitSupplier ?? (line.item.supplierName || 'Unknown supplier');
    if (!groups.has(name)) groups.set(name, { supplierName: name, phones: new Set(), lines: [] });
    const group = groups.get(name);
    if (line.item.supplierPhone && (!explicitSupplier || line.item.supplierName === explicitSupplier)) {
      group.phones.add(line.item.supplierPhone);
    }
    group.lines.push(line);
  }

  const explicitPhone = typeof supplierPhone === 'string' && supplierPhone.trim() !== '' ? supplierPhone.trim() : null;
  const cleanNotes = notes === undefined || notes === null ? null : String(notes).trim() || null;

  return PurchaseOrderModel.mutate((existing) => {
    const createdAt = new Date();
    const created = [];
    for (const group of groups.values()) {
      let totalP = 0;
      const poItems = group.lines.map(({ item, qty, unitPrice }) => {
        const lineP = qty * toPaise(unitPrice);
        totalP += lineP;
        return { sku: item.sku, itemName: item.itemName, qty, unitPrice: fromPaise(toPaise(unitPrice)), lineTotal: fromPaise(lineP) };
      });
      const po = {
        id: nextId('PO', existing),
        poNumber: nextDocumentNumber('PO', existing, 'poNumber', createdAt),
        supplierName: group.supplierName,
        supplierPhone: explicitPhone ?? (group.phones.size === 1 ? [...group.phones][0] : null),
        items: poItems,
        total: fromPaise(totalP),
        status: PO_STATUS.OPEN,
        notes: cleanNotes,
        createdBy: userId ?? null,
        createdAt: createdAt.toISOString(),
      };
      existing.push(po);
      created.push(po);
    }
    return { items: existing, result: created };
  });
}
