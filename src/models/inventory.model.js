import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';

/**
 * inventory.json: { sku, itemName, category, unit, qtyAvailable, reorderLevel, unitPrice, gstRate,
 *                   hsnCode, rackLocation, expiryDate, supplierName, supplierPhone, updatedAt }
 * Primary key: sku.
 */
export const InventoryModel = new JsonRepository(stubPath('inventory.json'));

/** Case-insensitive, whitespace-trimmed SKU match. Usable inside tx arrays too: items.find(skuMatcher(sku)). */
export const skuMatcher = (sku) => {
  const wanted = String(sku ?? '').trim().toUpperCase();
  return (item) => String(item.sku).toUpperCase() === wanted;
};

export const findBySku = (sku) => InventoryModel.findOne(skuMatcher(sku));

export default InventoryModel;
