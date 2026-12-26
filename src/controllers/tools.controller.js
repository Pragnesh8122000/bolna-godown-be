import * as inventoryService from '../services/inventory.service.js';
import * as stockService from '../services/stock.service.js';
import { logToolCall } from '../services/metrics.service.js';
import { MOVEMENT_PERMISSION, MOVEMENT_TYPES, PERMISSIONS, ROLES } from '../config/constants.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { toolReply } from '../utils/voiceResponse.js';
import { cleanToolBody } from '../utils/toolInput.js';
import { spokenQty } from '../utils/units.js';

/** Roles that may record stock movements by voice. */
const VOICE_MOVEMENT_ROLES = [ROLES.FLOOR_STAFF, ROLES.OWNER];
// Also the limit for `data.items`: the reply goes to the voice agent, so it holds the items it names
// and the full `count`, not hundreds of rows nobody will hear.
const MAX_LISTED_LOW_STOCK = 5;
const MAX_LISTED_MATCHES = 3;
const GENERIC_APOLOGY = 'Sorry, something went wrong on my side. Please try again in a moment.';

// ------------------------------------------------------------------ speech helpers

function joinSpoken(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const text = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

/** First non-empty value among `keys` (snake_case / camelCase aliases) in `body`. */
function pick(body, ...keys) {
  for (const key of keys) {
    const value = text(body?.[key]);
    if (value) return value;
  }
  return '';
}

function parseFlag(value) {
  if (value === true || value === 1) return true;
  return typeof value === 'string' && ['true', 'yes', '1'].includes(value.trim().toLowerCase());
}

/** Trimmed structured item for the voice agent (item must carry withFlags' computed fields). */
const toolItem = (item) => ({
  sku: item.sku,
  item_name: item.item_name,
  qty_available: item.qty_available,
  qty_reserved: item.qty_reserved,
  qty_sellable: item.qty_sellable,
  unit: item.unit,
  reorder_level: item.reorder_level,
  rack_location: item.rack_location,
  is_low_stock: item.is_low_stock,
  expiry_date: item.expiry_date ?? null,
});

/** "42 bags in stock, 8 reserved, 34 free to sell" / "28 bags in stock, all free to sell". */
function stockPhrase(item) {
  const reserved = Number(item.qty_reserved) || 0;
  if (reserved <= 0) return `${spokenQty(item.qty_available, item.unit)} in stock, all free to sell`;
  return `${spokenQty(item.qty_available, item.unit)} in stock, ${reserved} reserved, ${item.qty_sellable} free to sell`;
}

function expiryNote(item) {
  if (!item.is_expiring_soon || item.days_to_expiry === null) return '';
  const d = item.days_to_expiry;
  if (d < 0) return ` It expired ${Math.abs(d)} ${Math.abs(d) === 1 ? 'day' : 'days'} ago.`;
  if (d === 0) return ' It expires today.';
  return ` It expires in ${d} ${d === 1 ? 'day' : 'days'}.`;
}

// ------------------------------------------------------------------ runner

/**
 * Runs a tool handler and ALWAYS answers HTTP 200 through toolReply, logging one kind:"tool" metric
 * with the measured latency. A handler returns { success, message, data?, meta? }.
 * AppErrors (4xx) become a spoken failure message; anything else is logged and apologised for.
 */
async function runTool(req, res, action, handler) {
  const started = process.hrtime.bigint();
  let outcome;
  try {
    // Placeholder values ("None", "", unfilled "%(x)s") count as missing (idempotent after cleanToolInput).
    outcome = await handler(cleanToolBody(req.body), req.caller);
  } catch (err) {
    if (err instanceof AppError && err.statusCode < 500) {
      outcome = { success: false, message: err.message, meta: { error: err.statusCode } };
    } else {
      logger.error(`Tool ${action} failed`, { error: err?.message, stack: err?.stack });
      outcome = { success: false, message: GENERIC_APOLOGY, meta: { error: 'unexpected' } };
    }
  }
  logToolCall({
    action,
    caller_phone: req.caller?.phone ?? null,
    user_id: req.caller?.user?.id ?? null,
    latency_ms: Number(process.hrtime.bigint() - started) / 1e6,
    success: Boolean(outcome.success),
    meta: outcome.meta ?? null,
  });
  return toolReply(res, { success: outcome.success, message: outcome.message, data: outcome.data ?? null });
}

const unrecognisedCaller = () => ({
  success: false,
  message: "Sorry, I could not recognise your phone number, so I can't do that for you.",
  meta: { reason: 'unauthorized' },
});

// ------------------------------------------------------------------ check-inventory

async function checkInventory(body, caller) {
  if (!caller?.authorized) return unrecognisedCaller();
  if (!caller.permissions.includes(PERMISSIONS.INVENTORY_READ)) {
    return {
      success: false,
      message: 'Sorry, your account does not have permission to check stock.',
      meta: { reason: 'forbidden' },
    };
  }

  const lowStock = parseFlag(body.check_low_stock ?? body.checkLowStock);
  const query = pick(body, 'query', 'item', 'item_name', 'itemName');

  if (lowStock) {
    const items = await inventoryService.listLowStock();
    if (items.length === 0) {
      return {
        success: true,
        message: 'Good news, no item is below its reorder level right now.',
        data: { items: [], count: 0 },
        meta: { mode: 'low_stock', count: 0 },
      };
    }
    const listed = items.slice(0, MAX_LISTED_LOW_STOCK).map((i) => `${i.item_name} with ${spokenQty(i.qty_available, i.unit)}`);
    const more = items.length - listed.length;
    const head = items.length === 1 ? 'One item is running low' : `${items.length} items are running low`;
    const tail = more > 0 ? `, and ${more} more.` : '.';
    return {
      success: true,
      message: `${head}: ${listed.join(', ')}${tail}`,
      data: { items: items.slice(0, MAX_LISTED_LOW_STOCK).map(toolItem), count: items.length },
      meta: { mode: 'low_stock', count: items.length },
    };
  }

  if (!query) {
    return {
      success: false,
      message: 'Which item would you like me to check? Please tell me the item name.',
      meta: { reason: 'missing_query' },
    };
  }

  const verdict = inventoryService.classifyMatches(await inventoryService.searchItems(query));
  if (verdict.status === 'none') {
    return {
      success: false,
      message: `Sorry, I could not find any item matching ${query}.`,
      data: { items: [], count: 0 },
      meta: { mode: 'search', matches: 0 },
    };
  }
  if (verdict.status === 'single') {
    const item = verdict.best;
    let message = `${item.item_name}: ${stockPhrase(item)}, at rack ${item.rack_location}.`;
    if (item.is_low_stock) message += ` That is at or below the reorder level of ${item.reorder_level}, so stock is running low.`;
    message += expiryNote(item);
    return {
      success: true,
      message,
      data: { items: [toolItem(item)], count: 1 },
      meta: { mode: 'search', matches: 1, sku: item.sku },
    };
  }

  const shown = verdict.matches.slice(0, MAX_LISTED_MATCHES);
  const more = verdict.matches.length - shown.length;
  const named = shown.map((i) => `${i.item_name} with ${spokenQty(i.qty_sellable, i.unit)} free to sell`);
  return {
    success: true,
    message: `I found ${verdict.matches.length} similar items: ${joinSpoken(named)}${more > 0 ? `, and ${more} more` : ''}. Which one do you mean?`,
    data: { items: shown.map(toolItem), count: verdict.matches.length },
    meta: { mode: 'search', matches: verdict.matches.length },
  };
}

export function checkInventoryHandler(req, res) {
  return runTool(req, res, 'check_inventory', checkInventory);
}

// ------------------------------------------------------------------ log-stock-movement

function movementMessage(type, item, movement, qty) {
  const low = item.is_low_stock && type !== MOVEMENT_TYPES.TRANSFER ? ` Note that ${item.item_name} is now at or below its reorder level.` : '';
  if (type === MOVEMENT_TYPES.INWARD) {
    return `Done. Added ${spokenQty(qty, item.unit)} of ${item.item_name}. Stock is now ${spokenQty(item.qty_available, item.unit)}.`;
  }
  if (type === MOVEMENT_TYPES.DAMAGE) {
    return `Done. Recorded ${spokenQty(qty, item.unit)} of ${item.item_name} as damaged. Stock is now ${spokenQty(item.qty_available, item.unit)}.${low}`;
  }
  return `Done. Moved ${item.item_name} from rack ${movement.from_location} to rack ${movement.to_location}. Stock stays at ${spokenQty(item.qty_available, item.unit)}.`;
}

async function logStockMovement(body, caller) {
  if (!caller?.authorized) {
    return {
      success: false,
      message: "Sorry, I could not recognise your phone number, so I can't record stock changes for you.",
      meta: { reason: 'unauthorized' },
    };
  }
  if (!VOICE_MOVEMENT_ROLES.includes(caller.role)) {
    return {
      success: false,
      message: 'Sorry, only warehouse floor staff and the owner can record stock changes by phone.',
      meta: { reason: 'forbidden_role' },
    };
  }

  let type;
  try {
    type = stockService.parseMovementType(pick(body, 'type', 'movement_type', 'movementType'));
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    return {
      success: false,
      message: 'Please tell me what kind of entry this is: inward, damage or transfer.',
      meta: { reason: 'invalid_type' },
    };
  }

  const required = MOVEMENT_PERMISSION[type];
  if (!caller.permissions.includes(required)) {
    return {
      success: false,
      message: `Sorry, you are not allowed to record a ${type.toLowerCase()} entry.`,
      meta: { reason: 'forbidden_permission', type },
    };
  }

  // Resolve the item: exact SKU first, otherwise fuzzy on whichever name/SKU text was given.
  const skuText = pick(body, 'sku');
  const nameText = pick(body, 'item', 'item_name', 'itemName', 'query', 'product');
  const lookup = nameText || skuText;
  if (!lookup) {
    return { success: false, message: 'Which item is this for? Please tell me the item name.', meta: { reason: 'missing_item', type } };
  }
  const verdict = inventoryService.classifyMatches(await inventoryService.searchItems(skuText || nameText));
  let resolved = verdict;
  if (verdict.status !== 'single' && skuText && nameText) {
    resolved = inventoryService.classifyMatches(await inventoryService.searchItems(nameText));
  }
  if (resolved.status === 'none') {
    return { success: false, message: `Sorry, I could not find any item matching ${lookup}.`, meta: { reason: 'item_not_found', type } };
  }
  if (resolved.status === 'multiple') {
    const shown = resolved.matches.slice(0, MAX_LISTED_MATCHES).map((i) => i.item_name);
    const more = resolved.matches.length - shown.length;
    return {
      success: false,
      message: `I found several items: ${joinSpoken(shown)}${more > 0 ? `, and ${more} more` : ''}. Which one do you mean?`,
      data: { items: resolved.matches.slice(0, MAX_LISTED_MATCHES).map(toolItem), count: resolved.matches.length },
      meta: { reason: 'ambiguous_item', type, matches: resolved.matches.length },
    };
  }

  const target = resolved.best;
  const qtyRaw = body.qty ?? body.quantity;
  const { movement, item } = await stockService.recordMovement(
    {
      type,
      sku: target.sku,
      qty: typeof qtyRaw === 'number' ? qtyRaw : text(qtyRaw),
      to_location: pick(body, 'to_location', 'toLocation', 'location', 'rack'),
      reason: pick(body, 'reason'),
      reference: pick(body, 'reference'),
    },
    { actor_id: caller.user.id, source: 'voice' },
  );

  return {
    success: true,
    message: movementMessage(type, item, movement, movement.qty),
    data: { movement, item: toolItem(item) },
    meta: { type, sku: item.sku, qty: movement.qty, movement_id: movement.id },
  };
}

export function logStockMovementHandler(req, res) {
  return runTool(req, res, 'log_stock_movement', logStockMovement);
}

// Public names used by tools.routes.js
export { checkInventoryHandler as checkInventory, logStockMovementHandler as logStockMovement };
