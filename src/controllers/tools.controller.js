import * as inventoryService from '../services/inventory.service.js';
import * as stockService from '../services/stock.service.js';
import { logToolCall } from '../services/metrics.service.js';
import { MOVEMENT_PERMISSION, MOVEMENT_TYPES, PERMISSIONS, ROLES } from '../config/constants.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { toolReply } from '../utils/voiceResponse.js';
import { cleanToolBody } from '../utils/toolInput.js';

/** Roles that may record stock movements by voice. */
const VOICE_MOVEMENT_ROLES = [ROLES.FLOOR_STAFF, ROLES.OWNER];
const MAX_LISTED_LOW_STOCK = 5;
const MAX_LISTED_MATCHES = 3;
const GENERIC_APOLOGY = 'Sorry, something went wrong on my side. Please try again in a moment.';

// ------------------------------------------------------------------ speech helpers

const NON_PLURAL_UNITS = /^(kg|g|l|ltr|ml|mtr|m|pcs|nos)$/i;

function unitWord(unit, qty) {
  const word = String(unit || 'unit').trim() || 'unit';
  if (qty === 1 || NON_PLURAL_UNITS.test(word)) return word;
  return /(s|x|ch|sh)$/i.test(word) ? `${word}es` : `${word}s`;
}

const spokenQty = (qty, unit) => `${qty} ${unitWord(unit, Number(qty))}`;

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

/** Trimmed structured item for the voice agent. */
const toolItem = (item) => ({
  sku: item.sku,
  itemName: item.itemName,
  qtyAvailable: item.qtyAvailable,
  unit: item.unit,
  reorderLevel: item.reorderLevel,
  rackLocation: item.rackLocation,
  isLowStock: item.isLowStock,
  expiryDate: item.expiryDate ?? null,
});

function expiryNote(item) {
  if (!item.isExpiringSoon || item.daysToExpiry === null) return '';
  const d = item.daysToExpiry;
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
  const latencyMs = Number(process.hrtime.bigint() - started) / 1e6;

  logToolCall({
    action,
    callerPhone: req.caller?.phone ?? null,
    userId: req.caller?.user?.id ?? null,
    latencyMs,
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
    const listed = items.slice(0, MAX_LISTED_LOW_STOCK).map((i) => `${i.itemName} with ${spokenQty(i.qtyAvailable, i.unit)}`);
    const more = items.length - listed.length;
    const head = items.length === 1 ? 'One item is running low' : `${items.length} items are running low`;
    const tail = more > 0 ? `, and ${more} more.` : '.';
    return {
      success: true,
      message: `${head}: ${listed.join(', ')}${tail}`,
      data: { items: items.map(toolItem), count: items.length },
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
    let message = `${item.itemName}: ${spokenQty(item.qtyAvailable, item.unit)} available at rack ${item.rackLocation}.`;
    if (item.isLowStock) message += ` That is at or below the reorder level of ${item.reorderLevel}, so stock is running low.`;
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
  const named = shown.map((i) => `${i.itemName} with ${spokenQty(i.qtyAvailable, i.unit)}`);
  return {
    success: true,
    message: `I found ${verdict.matches.length} similar items: ${joinSpoken(named)}${more > 0 ? `, and ${more} more` : ''}. Which one do you mean?`,
    data: { items: verdict.matches.map(toolItem), count: verdict.matches.length },
    meta: { mode: 'search', matches: verdict.matches.length },
  };
}

export function checkInventoryHandler(req, res) {
  return runTool(req, res, 'check_inventory', checkInventory);
}

// ------------------------------------------------------------------ log-stock-movement

function movementMessage(type, item, movement, qty) {
  const low = item.isLowStock && type !== MOVEMENT_TYPES.TRANSFER ? ` Note that ${item.itemName} is now at or below its reorder level.` : '';
  if (type === MOVEMENT_TYPES.INWARD) {
    return `Done. Added ${spokenQty(qty, item.unit)} of ${item.itemName}. Stock is now ${spokenQty(item.qtyAvailable, item.unit)}.`;
  }
  if (type === MOVEMENT_TYPES.DAMAGE) {
    return `Done. Recorded ${spokenQty(qty, item.unit)} of ${item.itemName} as damaged. Stock is now ${spokenQty(item.qtyAvailable, item.unit)}.${low}`;
  }
  return `Done. Moved ${item.itemName} from rack ${movement.fromLocation} to rack ${movement.toLocation}. Stock stays at ${spokenQty(item.qtyAvailable, item.unit)}.`;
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
    const shown = resolved.matches.slice(0, MAX_LISTED_MATCHES).map((i) => i.itemName);
    const more = resolved.matches.length - shown.length;
    return {
      success: false,
      message: `I found several items: ${joinSpoken(shown)}${more > 0 ? `, and ${more} more` : ''}. Which one do you mean?`,
      data: { items: resolved.matches.map(toolItem), count: resolved.matches.length },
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
      toLocation: pick(body, 'to_location', 'toLocation', 'location', 'rack'),
      reason: pick(body, 'reason'),
      reference: pick(body, 'reference'),
    },
    { actorId: caller.user.id, source: 'voice' },
  );

  return {
    success: true,
    message: movementMessage(type, item, movement, movement.qty),
    data: { movement, item: toolItem(item) },
    meta: { type, sku: item.sku, qty: movement.qty, movementId: movement.id },
  };
}

export function logStockMovementHandler(req, res) {
  return runTool(req, res, 'log_stock_movement', logStockMovement);
}

// Public names used by tools.routes.js
export { checkInventoryHandler as checkInventory, logStockMovementHandler as logStockMovement };
