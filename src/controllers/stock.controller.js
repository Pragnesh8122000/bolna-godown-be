import * as stockService from '../services/stock.service.js';
import { MOVEMENT_PERMISSION } from '../config/constants.js';
import { badRequest, forbidden } from '../utils/AppError.js';

function singleString(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw badRequest(`${name} must be a single text value`);
  return value.trim() || undefined;
}

/** GET /api/stock/movements?type=&sku=&limit= */
export async function list(req, res) {
  const rawType = singleString(req.query.type, 'type');
  const type = rawType ? stockService.parseMovementType(rawType, { allowSale: true }) : undefined;
  const sku = singleString(req.query.sku, 'sku');

  let limit = stockService.DEFAULT_LIST_LIMIT;
  const rawLimit = singleString(req.query.limit, 'limit');
  if (rawLimit !== undefined) {
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1) throw badRequest('limit must be a positive whole number');
    limit = Math.min(limit, stockService.MAX_LIST_LIMIT);
  }

  const movements = await stockService.listMovements({ type, sku, limit });
  res.json({ success: true, count: movements.length, data: movements });
}

/**
 * POST /api/stock/movement { type, sku, qty?, to_location?, reason?, reference? }
 * Order: validate type (400) -> permission for that type (403) -> body/business validation.
 */
export async function create(req, res) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Request body must be a JSON object');

  const type = stockService.parseMovementType(body.type);
  const required = MOVEMENT_PERMISSION[type];
  if (!req.user.permissions?.includes(required)) throw forbidden('Forbidden', { required });

  const result = await stockService.recordMovement(
    { type, sku: body.sku, qty: body.qty, to_location: body.to_location, reason: body.reason, reference: body.reference },
    { actor_id: req.user.id, source: 'api' },
  );
  res.status(201).json({ success: true, data: result });
}
