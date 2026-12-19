import { HSN_BY_CATEGORY, HSN_BY_SKU, STATE_CODES, WAREHOUSE } from '../config/constants.js';

/**
 * GST helpers that DERIVE what the existing tables do not store:
 *   - state code / place of supply from a customer's GSTIN (customers has no state columns);
 *   - HSN code from an inventory item's category or a per-SKU override (inventory has no hsn column).
 */

/** 15-character GSTIN: 2-digit state, PAN (5 letters, 4 digits, 1 letter), entity, 'Z', checksum. */
export const GSTIN_PATTERN = /^(\d{2})[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** True when `gstin` is well-formed and starts with a known state code. */
export const isValidGstin = (gstin) => stateCodeFromGstin(gstin) !== null;

/** "27AABCS1429B1Z5" -> "27"; null when the GSTIN is missing, malformed or has an unknown state code. */
export function stateCodeFromGstin(gstin) {
  const match = GSTIN_PATTERN.exec(String(gstin ?? '').trim().toUpperCase());
  if (!match) return null;
  return Object.hasOwn(STATE_CODES, match[1]) ? match[1] : null;
}

/** "27" -> "Maharashtra" (null for unknown codes). */
export const stateName = (code) => (code && Object.hasOwn(STATE_CODES, String(code)) ? STATE_CODES[String(code)] : null);

/** "27" -> "Maharashtra (27)"; unknown code -> the code itself; empty -> "-". */
export function stateLabel(code) {
  if (!code) return '-';
  const name = stateName(code);
  return name ? `${name} (${code})` : String(code);
}

/**
 * Place of supply for a customer: the state code of a valid GSTIN, otherwise the warehouse state
 * (treated as an intra-state sale) with `assumed: true` so the caller can add an invoice warning.
 */
export function placeOfSupplyFor(customer) {
  const code = stateCodeFromGstin(customer?.gstin);
  if (code) return { state_code: code, assumed: false };
  return { state_code: WAREHOUSE.state_code, assumed: true };
}

const HSN_BY_CATEGORY_LOWER = new Map(Object.entries(HSN_BY_CATEGORY).map(([k, v]) => [k.trim().toLowerCase(), v]));

/** HSN code for an inventory row: per-SKU override, then category (case-insensitive), else null. */
export function hsnFor(item) {
  const sku = String(item?.sku ?? '').trim().toUpperCase();
  if (sku && Object.hasOwn(HSN_BY_SKU, sku)) return HSN_BY_SKU[sku];
  const category = String(item?.category ?? '').trim().toLowerCase();
  return HSN_BY_CATEGORY_LOWER.get(category) ?? null;
}
