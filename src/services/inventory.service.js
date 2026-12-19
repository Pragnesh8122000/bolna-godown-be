import { InventoryModel, findBySku, skuMatcher, qtySellable, isLowStock } from '../models/inventory.model.js';
import { findBySku as findMovementsBySku } from '../models/stockMovement.model.js';
import { EXPIRING_SOON_DAYS } from '../config/constants.js';
import { conflict, notFound } from '../utils/AppError.js';
import { fuzzySearch, fuzzySearchWithScores } from '../utils/fuzzySearch.js';
import { hsnFor } from '../utils/gst.js';

export { qtySellable, isLowStock };

const MS_PER_DAY = 86_400_000;
// The godown is in India: "today" for expiry purposes is the current calendar day in IST.
const IST_OFFSET_MS = 330 * 60 * 1000;

const SEARCH_KEYS = ['sku', 'item_name'];

/** Whole days from today (IST) to `expiryDate` (negative = already expired). null when no/invalid date. */
export function daysToExpiry(expiryDate, now = new Date()) {
  if (!expiryDate) return null;
  const expiry = Date.parse(`${String(expiryDate).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(expiry)) return null;
  const today = Math.floor((now.getTime() + IST_OFFSET_MS) / MS_PER_DAY) * MS_PER_DAY;
  return Math.round((expiry - today) / MS_PER_DAY);
}

/**
 * Stored inventory row + computed (never stored) fields:
 *   qty_sellable, is_low_stock, is_expiring_soon (includes already expired), days_to_expiry, hsn_code.
 */
export function withFlags(item, now = new Date()) {
  const days = daysToExpiry(item.expiry_date, now);
  return {
    ...item,
    qty_sellable: qtySellable(item),
    is_low_stock: isLowStock(item),
    is_expiring_soon: days !== null && days <= EXPIRING_SOON_DAYS,
    days_to_expiry: days,
    hsn_code: hsnFor(item),
  };
}

/**
 * Inventory list. Filters combine with AND:
 *   search         fuzzy match on sku / item_name (results then ordered by relevance)
 *   low_stock      qty_available <= reorder_level
 *   expiring_soon  expires within EXPIRING_SOON_DAYS (or already expired); no expiry = excluded
 */
export async function listInventory({ search, low_stock = false, expiring_soon = false } = {}) {
  const now = new Date();
  let items = await InventoryModel.findAll();
  if (search && String(search).trim()) items = fuzzySearch(items, String(search).trim(), SEARCH_KEYS);
  let flagged = items.map((item) => withFlags(item, now));
  if (low_stock) flagged = flagged.filter((item) => item.is_low_stock);
  if (expiring_soon) flagged = flagged.filter((item) => item.is_expiring_soon);
  return flagged;
}

const byNewest = (a, b) => String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id));

/** One SKU with computed fields and its latest 10 movements (newest first). 404 if unknown. */
export async function getItemDetails(sku) {
  const item = await findBySku(sku);
  if (!item) throw notFound(`Item ${String(sku).trim().toUpperCase()} was not found`);
  const movements = await findMovementsBySku(item.sku);
  movements.sort(byNewest);
  return { ...withFlags(item), recent_movements: movements.slice(0, 10) };
}

/**
 * Adds a new SKU. `record` must already be validated and normalised by the controller and have
 * EXACTLY the inventory columns (money as text). The duplicate check runs inside the repository
 * lock, so two concurrent creates of the same SKU cannot both succeed (the loser gets 409).
 */
export async function createItem(record) {
  const row = { ...record, updated_at: new Date().toISOString() };
  const created = await InventoryModel.mutate((items) => {
    if (items.some(skuMatcher(row.sku))) throw conflict(`An item with SKU ${row.sku} already exists`);
    items.push(row);
    return { items, result: row };
  });
  return withFlags(created);
}

/**
 * Fuzzy item lookup by spoken/typed name or SKU, best first: [{ item (with computed fields), score }].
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

/** Items at or below their reorder level (with computed fields), most depleted first. */
export async function listLowStock() {
  const items = await listInventory({ low_stock: true });
  const ratio = (i) => (Number(i.reorder_level) > 0 ? Number(i.qty_available) / Number(i.reorder_level) : 0);
  return items.sort((a, b) => ratio(a) - ratio(b) || String(a.item_name).localeCompare(String(b.item_name)));
}
