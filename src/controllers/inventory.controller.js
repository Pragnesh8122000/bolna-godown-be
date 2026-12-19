import * as inventoryService from '../services/inventory.service.js';
import { badRequest } from '../utils/AppError.js';
import { toNonNegativeNumber } from '../utils/validate.js';

const GST_RATES = [0, 5, 12, 18, 28];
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

/** Required finite number >= 0; only numbers and numeric strings are accepted. */
function requiredNumber(body, field) {
  const value = body[field];
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw badRequest(`${field} is required and must be a number greater than or equal to 0`, { field });
  }
  return toNonNegativeNumber(value, field);
}

function parseExpiry(value) {
  if (isBlank(value)) return null;
  const text = typeof value === 'string' ? value.trim() : '';
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(text);
  const parsed = match ? new Date(text.length === 10 ? `${text}T00:00:00Z` : text) : null;
  if (!match || !parsed || Number.isNaN(parsed.getTime())) {
    throw badRequest('expiryDate must be a valid ISO date (YYYY-MM-DD) or null', { field: 'expiryDate' });
  }
  const dateOnly = text.slice(0, 10);
  // Reject impossible dates such as 2027-02-31 (Date would roll them over).
  if (new Date(`${dateOnly}T00:00:00Z`).toISOString().slice(0, 10) !== dateOnly) {
    throw badRequest('expiryDate must be a valid calendar date', { field: 'expiryDate' });
  }
  return dateOnly;
}

/** GET /api/inventory?search=&lowStock=&expiringSoon= */
export async function list(req, res) {
  const { search } = req.query;
  if (search !== undefined && typeof search !== 'string') throw badRequest('search must be a single text value');
  const items = await inventoryService.listInventory({
    search,
    lowStock: parseBoolQuery(req.query.lowStock, 'lowStock'),
    expiringSoon: parseBoolQuery(req.query.expiringSoon, 'expiringSoon'),
  });
  res.json({ success: true, count: items.length, data: items });
}

/** GET /api/inventory/:sku */
export async function getOne(req, res) {
  const item = await inventoryService.getItemDetails(req.params.sku);
  res.json({ success: true, data: item });
}

/** POST /api/inventory */
export async function create(req, res) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Request body must be a JSON object');

  const sku = requiredText(body, 'sku', 40).toUpperCase();
  if (!SKU_PATTERN.test(sku)) {
    throw badRequest('sku may contain only letters, digits, dot, dash and underscore', { field: 'sku' });
  }
  const itemName = requiredText(body, 'itemName');
  const unit = requiredText(body, 'unit', 30);
  const rackLocation = requiredText(body, 'rackLocation', 30).toUpperCase();
  const qtyAvailable = requiredNumber(body, 'qtyAvailable');
  const reorderLevel = requiredNumber(body, 'reorderLevel');
  const unitPrice = requiredNumber(body, 'unitPrice');

  let gstRate = 18;
  if (!isBlank(body.gstRate)) {
    if (typeof body.gstRate !== 'number' && typeof body.gstRate !== 'string') {
      throw badRequest(`gstRate must be one of ${GST_RATES.join(', ')}`, { field: 'gstRate' });
    }
    gstRate = Number(body.gstRate);
    if (!GST_RATES.includes(gstRate)) throw badRequest(`gstRate must be one of ${GST_RATES.join(', ')}`, { field: 'gstRate' });
  }

  const item = await inventoryService.createItem({
    sku,
    itemName,
    category: optionalText(body, 'category', 100),
    unit,
    qtyAvailable,
    reorderLevel,
    unitPrice,
    gstRate,
    hsnCode: optionalText(body, 'hsnCode', 20),
    rackLocation,
    expiryDate: parseExpiry(body.expiryDate),
    supplierName: optionalText(body, 'supplierName', 200),
    supplierPhone: optionalText(body, 'supplierPhone', 30),
  });
  res.status(201).json({ success: true, data: item });
}
