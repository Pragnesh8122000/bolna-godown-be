import * as poService from '../services/purchaseOrder.service.js';
import { badRequest } from '../utils/AppError.js';

const optionalString = (value, name) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw badRequest(`${name} must be a string`);
  return value.trim() || undefined;
};

/** GET /api/purchase-orders?status= -> { success, data: po[], count } */
export async function list(req, res) {
  const status = optionalString(req.query.status, 'status');
  const pos = await poService.listPurchaseOrders({ status });
  res.json({ success: true, data: pos, count: pos.length });
}

/**
 * POST /api/purchase-orders { items?, supplierName?, supplierPhone?, notes?, allowNonLowStock? }
 * -> 201 { success, data: po[], count } (one PO per supplier)
 */
export async function create(req, res) {
  const body = req.body ?? {};
  if (typeof body !== 'object' || Array.isArray(body)) throw badRequest('Body must be a JSON object');
  if (body.items !== undefined && body.items !== null && !Array.isArray(body.items)) {
    throw badRequest('items must be an array');
  }
  if (body.allowNonLowStock !== undefined && typeof body.allowNonLowStock !== 'boolean') {
    throw badRequest('allowNonLowStock must be a boolean');
  }
  const pos = await poService.createPurchaseOrders(
    {
      items: body.items ?? undefined,
      supplierName: optionalString(body.supplierName, 'supplierName'),
      supplierPhone: optionalString(body.supplierPhone, 'supplierPhone'),
      notes: optionalString(body.notes, 'notes'),
      allowNonLowStock: body.allowNonLowStock === true,
    },
    { userId: req.user.id },
  );
  res.status(201).json({ success: true, data: pos, count: pos.length });
}
