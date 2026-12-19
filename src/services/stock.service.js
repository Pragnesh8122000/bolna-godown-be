import { InventoryModel, skuMatcher } from '../models/inventory.model.js';
import { StockMovementModel } from '../models/stockMovement.model.js';
import { withLocks } from '../models/JsonRepository.js';
import { randomUUID } from 'node:crypto';
import { MOVEMENT_SOURCES, MOVEMENT_TYPES } from '../config/constants.js';
import { badRequest, conflict, notFound } from '../utils/AppError.js';
import { spokenQty } from '../utils/units.js';
import { withFlags } from './inventory.service.js';

export const MAX_TEXT_LENGTH = 500;
export const MAX_LIST_LIMIT = 500;
export const DEFAULT_LIST_LIMIT = 100;

const ALL_TYPES = Object.values(MOVEMENT_TYPES);

/**
 * Normalises a movement type (case-insensitive) and checks it is a known one.
 * `allowSale: false` (default) is for recording: SALE is only created by invoice finalization.
 * Throws 400 AppError (speakable message) otherwise.
 */
export function parseMovementType(value, { allowSale = false } = {}) {
  const type = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!type) throw badRequest(`Please specify the movement type: ${recordableTypes().join(', ')}`, { field: 'type' });
  if (!ALL_TYPES.includes(type)) {
    throw badRequest(`Unknown movement type. Use one of: ${recordableTypes().join(', ')}`, { field: 'type' });
  }
  if (type === MOVEMENT_TYPES.SALE && !allowSale) {
    throw badRequest('Sales are recorded automatically when an invoice is finalized, so they cannot be entered here', {
      field: 'type',
    });
  }
  return type;
}

function recordableTypes() {
  return ALL_TYPES.filter((t) => t !== MOVEMENT_TYPES.SALE);
}

const qtyText = (item, qty) => spokenQty(qty, item.unit);

function parsePositiveInt(value) {
  const ok = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');
  const num = ok ? Number(value) : NaN;
  return Number.isInteger(num) && num > 0 ? num : null;
}

function optionalText(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' && typeof value !== 'number') throw badRequest(`${label} must be text`, { field: label });
  const text = String(value).trim();
  if (text.length > MAX_TEXT_LENGTH) throw badRequest(`${label} is too long`, { field: label });
  return text || null;
}

const sameRack = (a, b) => String(a ?? '').trim().toUpperCase() === String(b ?? '').trim().toUpperCase();

/**
 * Movements, newest first, optionally filtered by `type` (already normalised) and exact `sku`.
 * `limit` defaults to 100 and is capped at 500.
 */
export async function listMovements({ type, sku, limit = DEFAULT_LIST_LIMIT } = {}) {
  const wantedSku = sku ? String(sku).trim().toUpperCase() : null;
  const movements = await StockMovementModel.find(
    (m) => (!type || m.type === type) && (!wantedSku || String(m.sku).toUpperCase() === wantedSku),
  );
  movements.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id)));
  const cap = Math.min(Math.max(Number(limit) || DEFAULT_LIST_LIMIT, 1), MAX_LIST_LIMIT);
  return movements.slice(0, cap);
}

/**
 * THE single place where manual stock movements are applied (HTTP endpoint and Bolna voice tool).
 * Permission checks are the caller's job; everything else is validated here.
 *
 *   recordMovement({ type, sku, qty, to_location, reason, reference }, { actor_id, source })
 *     type        INWARD | DAMAGE | TRANSFER (case-insensitive; SALE rejected)
 *     INWARD      qty positive integer, adds to qty_available (rack unchanged)
 *     DAMAGE      qty positive integer, subtracts from qty_available (409 if more than
 *                 qty_available), reason required. qty_reserved is never changed.
 *     TRANSFER    to_location required and different from the current rack (case-insensitive);
 *                 qty ignored (the movement records the full current qty_available)
 *     source      'api' (default) | 'voice'
 *   -> { movement, item }  (item = updated inventory row with the computed fields of withFlags)
 *
 * Inventory and movement log are changed together under withLocks (all-or-nothing).
 */
export async function recordMovement(input = {}, { actor_id: actorId = null, source = MOVEMENT_SOURCES.API } = {}) {
  const type = parseMovementType(input.type);
  const skuText = typeof input.sku === 'string' ? input.sku.trim() : '';
  if (!skuText) throw badRequest('Please specify which item (SKU) this is for', { field: 'sku' });

  let qty = null;
  let toLocation = null;
  if (type === MOVEMENT_TYPES.INWARD || type === MOVEMENT_TYPES.DAMAGE) {
    qty = parsePositiveInt(input.qty);
    if (qty === null) throw badRequest('Quantity must be a positive whole number', { field: 'qty' });
  }
  const reason = optionalText(input.reason, 'reason');
  const reference = optionalText(input.reference, 'reference');
  if (type === MOVEMENT_TYPES.DAMAGE && !reason) {
    throw badRequest('A reason is required for a damage entry', { field: 'reason' });
  }
  if (type === MOVEMENT_TYPES.TRANSFER) {
    const target = optionalText(input.to_location, 'to_location');
    if (!target) throw badRequest('Please give the new rack location to move the stock to', { field: 'to_location' });
    toLocation = target;
  }

  const performedBy = actorId ?? null;
  const origin = source === MOVEMENT_SOURCES.VOICE ? MOVEMENT_SOURCES.VOICE : MOVEMENT_SOURCES.API;

  return withLocks([InventoryModel, StockMovementModel], async (tx) => {
    const inventory = await tx.read(InventoryModel);
    const index = inventory.findIndex(skuMatcher(skuText));
    if (index === -1) throw notFound(`Item ${skuText.toUpperCase()} was not found`);

    const item = inventory[index];
    const now = new Date().toISOString();
    const movement = {
      id: randomUUID(),
      type,
      sku: item.sku,
      qty,
      from_location: null,
      to_location: null,
      reason,
      reference,
      performed_by: performedBy,
      source: origin,
      created_at: now,
    };

    if (type === MOVEMENT_TYPES.INWARD) {
      item.qty_available += qty;
      movement.to_location = item.rack_location;
    } else if (type === MOVEMENT_TYPES.DAMAGE) {
      if (qty > item.qty_available) {
        throw conflict(
          `Cannot record damage of ${qtyText(item, qty)} for ${item.item_name}, only ${qtyText(item, item.qty_available)} in stock`,
          { qty_available: item.qty_available, requested: qty },
        );
      }
      item.qty_available -= qty;
      movement.from_location = item.rack_location;
    } else {
      if (sameRack(toLocation, item.rack_location)) {
        throw badRequest(`${item.item_name} is already at rack ${item.rack_location}`, { field: 'to_location' });
      }
      movement.qty = item.qty_available;
      movement.from_location = item.rack_location;
      movement.to_location = toLocation;
      item.rack_location = toLocation;
    }
    item.updated_at = now;

    const movements = await tx.read(StockMovementModel);
    const saved = movement;
    movements.push(saved);

    tx.write(InventoryModel, inventory);
    tx.write(StockMovementModel, movements);
    return { movement: saved, item: withFlags(item) };
  });
}
