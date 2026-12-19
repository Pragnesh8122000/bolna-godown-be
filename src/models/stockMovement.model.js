import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';

/**
 * stock_movements.json: { id, type (INWARD|DAMAGE|TRANSFER|SALE), sku, itemName, qty, fromLocation,
 *   toLocation, reason, reference, performedBy, source ("api"|"voice"), createdAt }
 */
export const StockMovementModel = new JsonRepository(stubPath('stock_movements.json'));

export const findById = (id) => StockMovementModel.findOne((m) => m.id === id);

export const findBySku = (sku) => {
  const wanted = String(sku ?? '').trim().toUpperCase();
  return StockMovementModel.find((m) => String(m.sku).toUpperCase() === wanted);
};

export default StockMovementModel;
