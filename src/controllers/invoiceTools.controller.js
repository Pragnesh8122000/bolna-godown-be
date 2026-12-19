import { performance } from 'node:perf_hooks';
import * as invoiceService from '../services/invoice.service.js';
import { logToolCall } from '../services/metrics.service.js';
import { toolReply } from '../utils/voiceResponse.js';
import { AppError } from '../utils/AppError.js';
import { ROLES } from '../config/constants.js';
import { logger } from '../utils/logger.js';
import { cleanToolBody } from '../utils/toolInput.js';
import { toPaise } from '../utils/money.js';
import { ItemParseError, parseItemLine, parseSpokenItems } from '../utils/spokenItems.js';

/** A failure with a ready-to-speak message (never leaves this controller). */
class SpokenError extends Error {
  constructor(message, data = null) {
    super(message);
    this.data = data;
  }
}

const GENERIC_APOLOGY = 'Sorry, something went wrong on our side. Please try again in a moment.';

/** "1942.50" (or 1942.5) -> "1942 rupees and 50 paise". */
export function spokenAmount(amount) {
  let totalPaise = 0;
  try {
    totalPaise = Math.abs(toPaise(amount ?? 0));
  } catch {
    totalPaise = 0;
  }
  const rupees = Math.floor(totalPaise / 100);
  const paise = totalPaise % 100;
  return paise ? `${rupees} rupees and ${paise} paise` : `${rupees} rupees`;
}

/** "INV/2026-27/0003" -> "INV 2026-27 0003" (no slashes for TTS). */
const spokenRef = (ref) => String(ref ?? '').replace(/\//g, ' ');

/** Strip characters that TTS would read out awkwardly. */
const speakable = (text) =>
  String(text ?? '')
    .replace(/[*_`#[\]{}<>|~]/g, '')
    .replace(/₹\s?([\d,]+(?:\.\d+)?)/g, (_m, n) => spokenAmount(Number(n.replace(/,/g, ''))))
    .replace(/\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Converts a service AppError into a short spoken message. */
function messageForAppError(err, { actionWord }) {
  const short = err.details?.short;
  if (Array.isArray(short) && short.length > 0) {
    const parts = short
      .slice(0, 3)
      .map((s) => `${s.item_name ?? s.sku} has only ${s.sellable} free to sell but ${s.requested} are needed`);
    return `Sorry, there is not enough stock to ${actionWord}. ${parts.join(', ')}.`;
  }
  const msg = speakable(err.message);
  const missing = /^(.+?) not found\.?$/i.exec(msg);
  if (err.statusCode === 404 && missing) {
    return `Sorry, I could not find ${missing[1].charAt(0).toLowerCase()}${missing[1].slice(1)}.`;
  }
  if (err.statusCode === 404 || err.statusCode === 409) {
    if (/[.?!]$/.test(msg)) return msg;
    const lead = /^I\b/.test(msg) ? msg : `${msg.charAt(0).toLowerCase()}${msg.slice(1)}`;
    return `Sorry, ${lead}.`;
  }
  return `Sorry, I could not ${actionWord}. ${msg}${/[.?!]$/.test(msg) ? '' : '.'}`;
}

/**
 * Wraps a tool: measures latency, enforces owner-only access, converts errors to polite speech,
 * always replies 200 via toolReply and always logs the call with logToolCall.
 */
function ownerTool(action, { actionWord, deniedMessage, unknownCallerMessage }, handler) {
  return async (req, res) => {
    const start = performance.now();
    const caller = req.caller ?? { authorized: false, phone: null, user: null, role: null };
    let reply;
    const meta = { role: caller.role ?? null };
    try {
      if (!caller.authorized) {
        meta.reason = 'unknown_caller';
        throw new SpokenError(unknownCallerMessage, { authorized: false });
      }
      if (caller.role !== ROLES.OWNER) {
        meta.reason = 'not_owner';
        throw new SpokenError(deniedMessage, { authorized: false });
      }
      // Placeholder values ("None", "", unfilled "%(x)s") count as missing (idempotent after cleanToolInput).
      const { message, data } = await handler(cleanToolBody(req.body), caller, meta);
      reply = { success: true, message, data: { authorized: true, ...data } };
    } catch (err) {
      if (err instanceof SpokenError) {
        reply = { success: false, message: err.message, data: err.data ?? { authorized: true } };
      } else if (err instanceof AppError) {
        meta.status_code = err.statusCode;
        meta.error = err.message;
        reply = {
          success: false,
          message: messageForAppError(err, { actionWord }),
          data: { authorized: true, error: err.message, details: err.details ?? null },
        };
      } else {
        logger.error(`Tool ${action} failed: ${err?.message}`, { stack: err?.stack });
        meta.error = 'internal';
        reply = { success: false, message: GENERIC_APOLOGY, data: { authorized: caller.authorized && caller.role === ROLES.OWNER } };
      }
    }
    logToolCall({
      action,
      caller_phone: caller.phone ?? null,
      user_id: caller.user?.id ?? null,
      latency_ms: performance.now() - start,
      success: reply.success,
      meta,
    });
    return toolReply(res, reply);
  };
}

const pick = (obj, ...keys) => {
  for (const key of keys) {
    const v = obj?.[key];
    if (v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '')) return v;
  }
  return undefined;
};

const NEED_ITEMS = 'Please tell me which items and how many of each to put on the invoice.';

const unclearLine = (line) =>
  new SpokenError(`Sorry, I could not understand ${line}. Please tell me each item with its quantity, for example Toor Dal times 2.`);

/** Plain text -> [{ item, qty }]; an unparseable line becomes a spoken error naming that line. */
function parsePlainItems(text) {
  try {
    return parseSpokenItems(text);
  } catch (err) {
    if (err instanceof ItemParseError) throw unclearLine(err.line);
    throw err;
  }
}

/**
 * `items` may be:
 *   - an array of { sku | item | item_name | name, qty | quantity } objects (or of plain-text lines);
 *   - a JSON string of one (Bolna sometimes sends strings);
 *   - plain text such as "Basmati Rice 25kg x 5, Tur Dal x 2" (see utils/spokenItems.js).
 * When `items` is absent, a single `item` + `qty` / `quantity` pair is accepted.
 */
function parseItems(body) {
  let items = pick(body, 'items');

  if (items === undefined) {
    const single = pick(body, 'item', 'item_name', 'itemName');
    if (single === undefined) throw new SpokenError(NEED_ITEMS);
    return [{ item: single, qty: pick(body, 'qty', 'quantity') }];
  }

  if (typeof items === 'string') {
    const trimmed = items.trim();
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        items = JSON.parse(trimmed);
      } catch {
        throw new SpokenError('Sorry, I could not understand the items. Please tell me each item and its quantity again.');
      }
    } else {
      items = parsePlainItems(trimmed);
    }
  }
  if (items && !Array.isArray(items) && typeof items === 'object') items = [items];
  if (!Array.isArray(items) || items.length === 0) throw new SpokenError(NEED_ITEMS);

  // Array elements that are plain text ("Tur Dal x 2") are parsed line by line.
  return items.flatMap((raw) => {
    if (typeof raw !== 'string') return [raw];
    try {
      return [parseItemLine(raw)];
    } catch (err) {
      if (err instanceof ItemParseError) throw unclearLine(err.line);
      throw err;
    }
  });
}

function parseQty(raw, label) {
  const n = typeof raw === 'string' ? Number(raw.trim()) : Number(raw);
  if (raw === undefined || raw === null || raw === '' || !Number.isInteger(n) || n <= 0) {
    throw new SpokenError(`Please tell me a whole number quantity for ${label}.`);
  }
  return n;
}

/** POST /api/tools/draft-invoice */
export const draftInvoice = ownerTool(
  'draft_invoice',
  {
    actionWord: 'create the draft invoice',
    deniedMessage: 'Sorry, only the warehouse owner can create invoices. Please ask the owner to do this.',
    unknownCallerMessage:
      'Sorry, I could not recognise your number, and only the warehouse owner can create invoices. Please ask the owner to do this.',
  },
  async (body, caller, meta) => {
    const customerId = pick(body, 'customer_id', 'customerId');
    const customerName = pick(body, 'customer', 'customer_name', 'customerName');
    if (!customerId && !customerName) throw new SpokenError('Which customer is this invoice for?');
    if (customerName !== undefined && typeof customerName !== 'string') {
      throw new SpokenError('Please tell me the customer name again.');
    }
    const customer = await invoiceService.resolveCustomer({ id: customerId, name: customerName });

    const rawItems = parseItems(body);
    const lines = [];
    for (const raw of rawItems) {
      const query = raw && typeof raw === 'object' ? pick(raw, 'sku', 'item', 'item_name', 'itemName', 'name') : undefined;
      if (!query || typeof query !== 'string') throw new SpokenError('Please tell me the name of each item.');
      const item = await invoiceService.resolveItem(query);
      lines.push({ sku: item.sku, qty: parseQty(pick(raw, 'qty', 'quantity'), item.item_name) });
    }

    const { invoice, warnings } = await invoiceService.createDraft(
      { customer_id: customer.id, items: lines },
      { user_id: caller.user.id },
    );
    meta.invoice_id = invoice.id;
    meta.invoice_number = invoice.invoice_number;

    const count = invoice.items.length;
    let message = `Draft invoice ${spokenRef(invoice.invoice_number)} is ready for ${customer.name} with ${count} ${count === 1 ? 'item' : 'items'}, total ${spokenAmount(invoice.total)} including GST.`;
    if (toPaise(customer.overdue_balance ?? 0) > 0) {
      message += ` Please note, this customer has an overdue balance of ${spokenAmount(customer.overdue_balance)}.`;
    }
    message += ' Shall I finalize it?';
    return {
      message,
      data: {
        invoice_id: invoice.id,
        invoice_number: invoice.invoice_number,
        status: invoice.status,
        customer_id: customer.id,
        customer_name: customer.name,
        items: invoice.items.map((i) => ({ sku: i.sku, item_name: i.item_name, qty: i.qty, line_total: i.line_total })),
        subtotal: invoice.subtotal,
        gst_total: invoice.gst_total,
        total: invoice.total,
        warnings,
      },
    };
  },
);

/** POST /api/tools/finalize-invoice */
export const finalizeInvoice = ownerTool(
  'finalize_invoice',
  {
    actionWord: 'finalize the invoice',
    deniedMessage: 'Sorry, only the warehouse owner can finalize invoices. Please ask the owner to do this.',
    unknownCallerMessage:
      'Sorry, I could not recognise your number, and only the warehouse owner can finalize invoices. Please ask the owner to do this.',
  },
  async (body, caller, meta) => {
    const ref = pick(body, 'invoice_id', 'invoiceId', 'invoice_number', 'invoiceNumber');
    if (ref === undefined) throw new SpokenError('Which invoice should I finalize? Please tell me the invoice number.');
    meta.ref = String(ref);
    const { invoice, low_stock_after: lowStockAfter } = await invoiceService.finalizeInvoice(String(ref), {
      user_id: caller.user.id,
      source: 'voice',
    });
    meta.invoice_id = invoice.id;
    meta.invoice_number = invoice.invoice_number;

    let message = `Invoice ${spokenRef(invoice.invoice_number)} for ${invoice.customer_name} is finalized, total ${spokenAmount(invoice.total)}, and stock has been updated.`;
    if (lowStockAfter.length > 0) {
      const names = lowStockAfter.slice(0, 3).map((i) => i.item_name);
      const more = lowStockAfter.length > 3 ? ` and ${lowStockAfter.length - 3} more` : '';
      message += ` Heads up, ${names.join(', ')}${more} ${lowStockAfter.length === 1 ? 'is' : 'are'} now low on stock.`;
    }
    return {
      message,
      data: {
        invoice_id: invoice.id,
        invoice_number: invoice.invoice_number,
        status: invoice.status,
        total: invoice.total,
        finalized_at: invoice.finalized_at,
        low_stock_after: lowStockAfter,
      },
    };
  },
);
