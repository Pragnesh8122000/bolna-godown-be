import { InventoryModel, findBySku, skuMatcher } from '../models/inventory.model.js';
import { findBySku as findMovementsBySku } from '../models/stockMovement.model.js';
import { EXPIRING_SOON_DAYS } from '../config/constants.js';
import { conflict, notFound } from '../utils/AppError.js';
import { fuzzySearch, fuzzySearchWithScores } from '../utils/fuzzySearch.js';

const MS_PER_DAY = 86_400_000;
// The godown is in India: "today" for expiry purposes is the current calendar day in IST.
const IST_OFFSET_MS = 330 * 60 * 1000;

const SEARCH_KEYS = ['sku', 'itemName'];

/** Whole days from today (IST) to `expiryDate` (negative = already expired). null when no/invalid date. */
export function daysToExpiry(expiryDate, now = new Date()) {
  if (!expiryDate) return null;
  const expiry = Date.parse(`${String(expiryDate).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(expiry)) return null;
  const today = Math.floor((now.getTime() + IST_OFFSET_MS) / MS_PER_DAY) * MS_PER_DAY;
  return Math.round((expiry - today) / MS_PER_DAY);
}

export const isLowStock = (item) => Number(item.qtyAvailable) <= Number(item.reorderLevel);

/** Item + computed flags `isLowStock`, `isExpiringSoon` (includes already expired), `daysToExpiry`. */
export function withFlags(item, now = new Date()) {
  const days = daysToExpiry(item.expiryDate, now);
  return {
    ...item,
    isLowStock: isLowStock(item),
    isExpiringSoon: days !== null && days <= EXPIRING_SOON_DAYS,
    daysToExpiry: days,
  };
}

/**
 * Inventory list. Filters combine with AND:
 *   search        fuzzy match on sku / itemName (results then ordered by relevance)
 *   lowStock      qtyAvailable <= reorderLevel
 *   expiringSoon  expires within EXPIRING_SOON_DAYS (or already expired); no expiry = excluded
 */
export async function listInventory({ search, lowStock = false, expiringSoon = false } = {}) {
  const now = new Date();
  let items = await InventoryModel.findAll();
  if (search && String(search).trim()) items = fuzzySearch(items, String(search).trim(), SEARCH_KEYS);
  let flagged = items.map((item) => withFlags(item, now));
  if (lowStock) flagged = flagged.filter((item) => item.isLowStock);
  if (expiringSoon) flagged = flagged.filter((item) => item.isExpiringSoon);
  return flagged;
}

/** One SKU with flags and its latest 10 movements (newest first). 404 if unknown. */
export async function getItemDetails(sku) {
  const item = await findBySku(sku);
  if (!item) throw notFound(`Item ${String(sku).trim().toUpperCase()} was not found`);
  const movements = await findMovementsBySku(item.sku);
  movements.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)));
  return { ...withFlags(item), recentMovements: movements.slice(0, 10) };
}

/**
 * Adds a new SKU. `data` must already be validated/normalised by the controller
 * (sku uppercase+trimmed, numbers parsed). The duplicate check runs inside the repository lock,
 * so two concurrent creates of the same SKU cannot both succeed (the loser gets 409).
 */
export async function createItem(data) {
  const record = {
    sku: data.sku,
    itemName: data.itemName,
    category: data.category ?? null,
    unit: data.unit,
    qtyAvailable: data.qtyAvailable,
    reorderLevel: data.reorderLevel,
    unitPrice: data.unitPrice,
    gstRate: data.gstRate,
    hsnCode: data.hsnCode ?? null,
    rackLocation: data.rackLocation,
    expiryDate: data.expiryDate ?? null,
    supplierName: data.supplierName ?? null,
    supplierPhone: data.supplierPhone ?? null,
    updatedAt: new Date().toISOString(),
  };
  const created = await InventoryModel.mutate((items) => {
    if (items.some(skuMatcher(record.sku))) throw conflict(`An item with SKU ${record.sku} already exists`);
    items.push(record);
    return { items, result: record };
  });
  return withFlags(created);
}

/**
 * Fuzzy item lookup by spoken/typed name or SKU, best first: [{ item (with flags), score }].
 * An exact (case-insensitive) SKU match wins outright.
 */
export async function searchItems(query) {
  const text = String(query ?? '').trim();
  if (!text) return [];
  const items = await InventoryModel.findAll();
  const exact = items.find(skuMatcher(text));
  const now = new Date();
  if (exact) return [{ item: withFlags(exact, now), score: 1 }];
  return fuzzySearchWithScores(items, text, SEARCH_KEYS).map(({ item, score }) => ({ item: withFlags(item, now), score }));
}

/**
 * Decide whether a fuzzy result list is one clear answer.
 *   status 'none'      nothing scored >= minScore
 *   status 'single'    one match, or the best one clearly beats the runner-up (by `closeDelta`)
 *   status 'multiple'  several matches within `closeDelta` of the best; `matches` lists them (best first)
 */
export function classifyMatches(scored, { minScore = 0.55, closeDelta = 0.1 } = {}) {
  const viable = scored.filter((s) => s.score >= minScore);
  if (viable.length === 0) return { status: 'none', best: null, matches: [] };
  const best = viable[0];
  const close = viable.filter((s) => best.score - s.score <= closeDelta);
  if (close.length === 1) return { status: 'single', best: best.item, matches: [best.item] };
  return { status: 'multiple', best: null, matches: close.map((s) => s.item) };
}

/** Items at or below their reorder level (with flags), most depleted first. */
export async function listLowStock() {
  const items = await listInventory({ lowStock: true });
  const ratio = (i) => (Number(i.reorderLevel) > 0 ? Number(i.qtyAvailable) / Number(i.reorderLevel) : 0);
  return items.sort((a, b) => ratio(a) - ratio(b) || String(a.itemName).localeCompare(String(b.itemName)));
}
