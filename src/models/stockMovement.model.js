import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';

/**
 * stock_movements.json:
 *   { id uuid, type INWARD|DAMAGE|TRANSFER|SALE, sku, qty int, from_location, to_location, reason,
 *     reference, performed_by (staff uuid), source api|voice, created_at }
 */
export const StockMovementModel = new JsonRepository(stubPath('stock_movements.json'));

export const STOCK_MOVEMENT_COLUMNS = Object.freeze([
  'id', 'type', 'sku', 'qty', 'from_location', 'to_location', 'reason', 'reference', 'performed_by', 'source', 'created_at',
]);

export const findById = (id) => StockMovementModel.findOne((m) => m.id === id);

export const findBySku = (sku) => {
  const wanted = String(sku ?? '').trim().toUpperCase();
  return StockMovementModel.find((m) => String(m.sku).toUpperCase() === wanted);
};

export default StockMovementModel;
