import * as inventoryService from '../services/inventory.service.js';
import { badRequest } from '../utils/AppError.js';
import { DEFAULT_GST_PERCENT, GST_RATES } from '../config/constants.js';
import { isMoneyInput, toMoneyText } from '../utils/money.js';

const SKU_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,39}$/;
const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

function parseBoolQuery(value, name) {
  if (value === undefined) return false;
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (['true', '1'].includes(text)) return true;
  if (['false', '0', ''].includes(text)) return false;
  throw badRequest(`${name} must be true or false`);
}

/** Required non-blank string (numbers are accepted and stringified). */
function requiredText(body, field, maxLength = 200) {
  const value = body[field];
  if (isBlank(value) || (typeof value !== 'string' && typeof value !== 'number')) {
    throw badRequest(`${field} is required and must be text`, { field });
  }
  const text = String(value).trim();
  if (text.length > maxLength) throw badRequest(`${field} must be at most ${maxLength} characters`, { field });
  return text;
}

function optionalText(body, field, maxLength = 200) {
  if (isBlank(body[field])) return null;
  return requiredText(body, field, maxLength);
}

/** Required whole number >= 0 (number or numeric string). */
function requiredInt(body, field) {
  const value = body[field];
  const num = typeof value === 'string' ? Number(value.trim()) : value;
  if (isBlank(value) || (typeof value !== 'number' && typeof value !== 'string') || !Number.isInteger(num) || num < 0) {
    throw badRequest(`${field} is required and must be a whole number greater than or equal to 0`, { field });
  }
  return num;
}

/** Required money amount >= 0 with at most 2 decimals (number or numeric string) -> "1200.00". */
function requiredMoney(body, field) {
  if (!isMoneyInput(body[field])) {
    throw badRequest(`${field} is required and must be an amount >= 0 with at most 2 decimals`, { field });
  }
  return toMoneyText(body[field]);
}

function parseExpiry(value) {
  if (isBlank(value)) return null;
  const text = typeof value === 'string' ? value.trim() : '';
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(text);
  const parsed = match ? new Date(text.length === 10 ? `${text}T00:00:00Z` : text) : null;
  if (!match || !parsed || Number.isNaN(parsed.getTime())) {
    throw badRequest('expiry_date must be a valid ISO date (YYYY-MM-DD) or null', { field: 'expiry_date' });
  }
  const dateOnly = text.slice(0, 10);
  // Reject impossible dates such as 2027-02-31 (Date would roll them over).
  if (new Date(`${dateOnly}T00:00:00Z`).toISOString().slice(0, 10) !== dateOnly) {
    throw badRequest('expiry_date must be a valid calendar date', { field: 'expiry_date' });
  }
  return dateOnly;
}

/** First defined value among the snake_case query param and its legacy camelCase alias. */
const queryParam = (query, name, alias) => (query[name] !== undefined ? query[name] : query[alias]);

/** GET /api/inventory?search=&low_stock=&expiring_soon=  (aliases: lowStock, expiringSoon) */
export async function list(req, res) {
  const { search } = req.query;
  if (search !== undefined && typeof search !== 'string') throw badRequest('search must be a single text value');
  const items = await inventoryService.listInventory({
    search,
    low_stock: parseBoolQuery(queryParam(req.query, 'low_stock', 'lowStock'), 'low_stock'),
    expiring_soon: parseBoolQuery(queryParam(req.query, 'expiring_soon', 'expiringSoon'), 'expiring_soon'),
  });
  res.json({ success: true, count: items.length, data: items });
}

/** GET /api/inventory/:sku */
export async function getOne(req, res) {
  const item = await inventoryService.getItemDetails(req.params.sku);
  res.json({ success: true, data: item });
}

/**
 * POST /api/inventory with exactly the inventory columns:
 *   { sku, item_name, category?, qty_available, qty_reserved? (default 0, <= qty_available),
 *     reorder_level, unit, rack_location, unit_price, gst_percent? (0|5|12|18|28, default 18),
 *     expiry_date? }
 * Money / percent are stored as text ("1200.00", "5.00"). 409 when the sku exists.
 */
export async function create(req, res) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Request body must be a JSON object');

  const sku = requiredText(body, 'sku', 40).toUpperCase();
  if (!SKU_PATTERN.test(sku)) {
    throw badRequest('sku may contain only letters, digits, dot, dash and underscore', { field: 'sku' });
  }
  const qtyAvailable = requiredInt(body, 'qty_available');
  const qtyReserved = isBlank(body.qty_reserved) ? 0 : requiredInt(body, 'qty_reserved');
  if (qtyReserved > qtyAvailable) {
    throw badRequest('qty_reserved cannot be more than qty_available', { field: 'qty_reserved' });
  }

  let gstPercent = DEFAULT_GST_PERCENT;
  if (!isBlank(body.gst_percent)) {
    const value = body.gst_percent;
    gstPercent = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
    if (!GST_RATES.includes(gstPercent)) {
      throw badRequest(`gst_percent must be one of ${GST_RATES.join(', ')}`, { field: 'gst_percent' });
    }
  }

  // Key order = column order of the inventory table.
  const item = await inventoryService.createItem({
    sku,
    item_name: requiredText(body, 'item_name'),
    category: optionalText(body, 'category', 100),
    qty_available: qtyAvailable,
    qty_reserved: qtyReserved,
    reorder_level: requiredInt(body, 'reorder_level'),
    unit: requiredText(body, 'unit', 30),
    rack_location: requiredText(body, 'rack_location', 60),
    unit_price: requiredMoney(body, 'unit_price'),
    gst_percent: toMoneyText(gstPercent),
    expiry_date: parseExpiry(body.expiry_date),
  });
  res.status(201).json({ success: true, data: item });
}
