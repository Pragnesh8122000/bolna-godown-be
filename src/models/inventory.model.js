import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';

/**
 * inventory.json (mirrors the existing PostgreSQL table; do not add columns). Primary key: sku.
 *   { sku, item_name, category, qty_available int, qty_reserved int, reorder_level int, unit,
 *     rack_location, unit_price numeric text, gst_percent numeric text, expiry_date "YYYY-MM-DD"|null,
 *     updated_at }
 * qty_reserved is maintained outside this API: our code reads it but never changes it.
 * Computed in code, never stored: qty_sellable, is_low_stock, is_expiring_soon, days_to_expiry, hsn_code.
 */
export const InventoryModel = new JsonRepository(stubPath('inventory.json'));

export const INVENTORY_COLUMNS = Object.freeze([
  'sku', 'item_name', 'category', 'qty_available', 'qty_reserved', 'reorder_level', 'unit',
  'rack_location', 'unit_price', 'gst_percent', 'expiry_date', 'updated_at',
]);

/** Case-insensitive, whitespace-trimmed SKU match. Usable inside tx arrays too: items.find(skuMatcher(sku)). */
export const skuMatcher = (sku) => {
  const wanted = String(sku ?? '').trim().toUpperCase();
  return (item) => String(item.sku).toUpperCase() === wanted;
};

export const findBySku = (sku) => InventoryModel.findOne(skuMatcher(sku));

/** Stock that can be sold or written off a draft: qty_available - qty_reserved, never below 0. */
export const qtySellable = (item) => Math.max((Number(item.qty_available) || 0) - (Number(item.qty_reserved) || 0), 0);

/** Low stock = qty_available <= reorder_level (reserved stock does not change this). */
export const isLowStock = (item) => Number(item.qty_available) <= Number(item.reorder_level);

export default InventoryModel;
