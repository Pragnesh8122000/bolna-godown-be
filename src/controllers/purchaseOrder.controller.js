import * as poService from '../services/purchaseOrder.service.js';
import { badRequest } from '../utils/AppError.js';
import { toE164 } from '../utils/phone.js';

const optionalString = (value, name) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw badRequest(`${name} must be a string`, { field: name });
  return value.trim() || undefined;
};

/** GET /api/purchase-orders?status= -> { success, data: po[] (each with items), count } */
export async function list(req, res) {
  const status = optionalString(req.query.status, 'status');
  const pos = await poService.listPurchaseOrders({ status });
  res.json({ success: true, data: pos, count: pos.length });
}

/**
 * POST /api/purchase-orders
 *   { supplier_name, supplier_phone?, items?:[{ sku, qty?, unit_price? }], notes?, allow_non_low_stock? }
 * -> 201 { success, data: po with items }. Without items: ONE PO with every low-stock item.
 */
export async function create(req, res) {
  const body = req.body ?? {};
  if (typeof body !== 'object' || Array.isArray(body)) throw badRequest('Body must be a JSON object');
  if (body.items !== undefined && body.items !== null && !Array.isArray(body.items)) {
    throw badRequest('items must be an array', { field: 'items' });
  }
  if (body.allow_non_low_stock !== undefined && typeof body.allow_non_low_stock !== 'boolean') {
    throw badRequest('allow_non_low_stock must be a boolean', { field: 'allow_non_low_stock' });
  }
  const supplierName = optionalString(body.supplier_name, 'supplier_name');
  if (!supplierName) throw badRequest('supplier_name is required', { field: 'supplier_name' });
  if (supplierName.length > 200) throw badRequest('supplier_name must be at most 200 characters', { field: 'supplier_name' });

  let supplierPhone = null;
  const rawPhone = optionalString(body.supplier_phone, 'supplier_phone');
  if (rawPhone) {
    const digits = rawPhone.replace(/\D/g, '');
    if (!/^\+?[\d\s\-()]+$/.test(rawPhone) || digits.length < 10 || digits.length > 15) {
      throw badRequest('supplier_phone must be a phone number with 10 to 15 digits', { field: 'supplier_phone' });
    }
    supplierPhone = toE164(rawPhone, { assumeIndia: true });
  }

  const po = await poService.createPurchaseOrder(
    {
      supplier_name: supplierName,
      supplier_phone: supplierPhone,
      items: body.items ?? undefined,
      notes: optionalString(body.notes, 'notes'),
      allow_non_low_stock: body.allow_non_low_stock === true,
    },
    { user_id: req.user.id },
  );
  res.status(201).json({ success: true, data: po });
}
