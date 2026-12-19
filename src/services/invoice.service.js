import { randomUUID } from 'node:crypto';
import { InvoiceModel, InvoiceItemModel, linesOf, withItems } from '../models/invoice.model.js';
import { InventoryModel, skuMatcher, qtySellable, isLowStock } from '../models/inventory.model.js';
import { CustomerModel } from '../models/customer.model.js';
import { StockMovementModel } from '../models/stockMovement.model.js';
import { withLocks } from '../models/JsonRepository.js';
import { INVOICE_STATUS, MOVEMENT_SOURCES, MOVEMENT_TYPES, WAREHOUSE } from '../config/constants.js';
import { badRequest, conflict, notFound } from '../utils/AppError.js';
import { toPositiveInt } from '../utils/validate.js';
import { fuzzySearchWithScores } from '../utils/fuzzySearch.js';
import { formatRupees, gstPaise, paiseToText, toMoneyText, toPaise } from '../utils/money.js';
import { hsnFor, placeOfSupplyFor, stateLabel } from '../utils/gst.js';
import { nextDocumentNumber } from '../utils/documentNumber.js';

// ---------------------------------------------------------------- lookups

const compactRef = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Finds an invoice by id (uuid), invoice_number ("INV/2026-27/0002"), a loosely typed / spoken
 * form of either ("inv 2026-27 0002") or, if unique, just its sequence number ("2").
 * Works on a plain array so it can be used inside transactions.
 */
export function findInvoiceIn(invoices, ref) {
  const raw = String(ref ?? '').trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  const exact = invoices.find((i) => String(i.id).toUpperCase() === upper || String(i.invoice_number).toUpperCase() === upper);
  if (exact) return exact;
  const compact = compactRef(raw);
  if (!compact) return null;
  const loose = invoices.find((i) => compactRef(i.id) === compact || compactRef(i.invoice_number) === compact);
  if (loose) return loose;
  if (/^\d+$/.test(compact)) {
    const n = Number.parseInt(compact, 10);
    const bySeq = invoices.filter((i) => Number.parseInt(String(i.invoice_number).split('/').pop(), 10) === n);
    if (bySeq.length === 1) return bySeq[0];
  }
  return null;
}

const byNewest = (a, b) =>
  String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')) || String(b.id).localeCompare(String(a.id));

/** All invoices (with `items`) newest first, optionally filtered by status / customer_id (case-insensitive). */
export async function listInvoices({ status, customer_id } = {}) {
  const wantStatus = status ? String(status).trim().toUpperCase() : null;
  const wantCustomer = customer_id ? String(customer_id).trim().toLowerCase() : null;
  const lines = await InvoiceItemModel.findAll();
  const invoices = await InvoiceModel.find(
    (i) =>
      (!wantStatus || String(i.status).toUpperCase() === wantStatus) &&
      (!wantCustomer || String(i.customer_id).toLowerCase() === wantCustomer),
  );
  return invoices.sort(byNewest).map((i) => withItems(i, lines));
}

/** One invoice (with `items`) by id or invoice_number. 404 if missing. */
export async function getInvoice(ref) {
  // Lines first: drafts flush invoice_items before invoices, so a visible invoice always has its lines.
  const lines = await InvoiceItemModel.findAll();
  const invoice = findInvoiceIn(await InvoiceModel.findAll(), ref);
  if (!invoice) throw notFound(`Invoice ${ref} not found`);
  return withItems(invoice, lines);
}

/** Invoice (with items) plus its customer record (customer may be null if it was deleted), for the PDF. */
export async function getInvoiceWithCustomer(ref) {
  const invoice = await getInvoice(ref);
  const customer = await CustomerModel.findOne((c) => c.id === invoice.customer_id);
  return { invoice, customer };
}

// ---------------------------------------------------------------- voice-friendly resolution

const AMBIGUITY_GAP = 0.12;
/** Minimum fuzzy score to accept a spoken name (0.6 rejects loose matches such as "Reliance Fresh" -> "Mehta Supermart"). */
const MATCH_THRESHOLD = 0.6;

/** Picks a single fuzzy match or reports ambiguity. Returns { match } | { candidates } | {}. */
function pickFuzzy(items, query, keys) {
  const scored = fuzzySearchWithScores(items, query, keys, { threshold: MATCH_THRESHOLD });
  if (scored.length === 0) return {};
  const [top, second] = scored;
  if (!second || (top.score >= 0.97 && second.score < 0.97) || top.score - second.score >= AMBIGUITY_GAP) {
    return { match: top.item };
  }
  return { candidates: scored.filter((s) => top.score - s.score < AMBIGUITY_GAP).map((s) => s.item) };
}

const listNames = (names) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;

/**
 * Resolves a customer by exact id, else by name (exact, then fuzzy).
 * 404 when none matches, 409 (details.candidates) when the name is ambiguous.
 */
export async function resolveCustomer({ id, name } = {}) {
  const customers = await CustomerModel.findAll();
  if (id !== undefined && id !== null && String(id).trim() !== '') {
    const wanted = String(id).trim().toLowerCase();
    const found = customers.find((c) => String(c.id).toLowerCase() === wanted);
    if (found) return found;
    if (!name) throw notFound(`Customer ${id} not found`);
  }
  const query = String(name ?? '').trim();
  if (!query) throw badRequest('Customer name or id is required');
  const exact = customers.filter((c) => String(c.name).trim().toLowerCase() === query.toLowerCase());
  if (exact.length === 1) return exact[0];
  const { match, candidates } = pickFuzzy(customers, query, ['name']);
  if (match) return match;
  if (candidates) {
    const names = candidates.slice(0, 3).map((c) => c.name);
    throw conflict(`I found more than one customer matching ${query}: ${listNames(names)}. Which one did you mean?`, {
      candidates: candidates.slice(0, 3).map((c) => ({ id: c.id, name: c.name })),
    });
  }
  throw notFound(`I could not find a customer named ${query}`);
}

/**
 * Resolves an inventory item by exact sku, else by item name (exact, then fuzzy).
 * 404 when none matches, 409 (details.candidates) when ambiguous.
 */
export async function resolveItem(query, inventory = null) {
  const items = inventory ?? (await InventoryModel.findAll());
  const text = String(query ?? '').trim();
  if (!text) throw badRequest('Item name or sku is required');
  const bySku = items.find(skuMatcher(text));
  if (bySku) return bySku;
  const exact = items.filter((i) => String(i.item_name).trim().toLowerCase() === text.toLowerCase());
  if (exact.length === 1) return exact[0];
  const { match, candidates } = pickFuzzy(items, text, ['item_name', 'sku']);
  if (match) return match;
  if (candidates) {
    const names = candidates.slice(0, 3).map((i) => i.item_name);
    throw conflict(`I found more than one item matching ${text}: ${listNames(names)}. Which one did you mean?`, {
      candidates: candidates.slice(0, 3).map((i) => ({ sku: i.sku, item_name: i.item_name })),
    });
  }
  throw notFound(`I could not find an item called ${text}`);
}

// ---------------------------------------------------------------- calculations

/**
 * Validates and merges requested lines: non-empty array, positive integer qty, sku present.
 * Duplicate SKUs (case-insensitive) are merged by summing qty. Returns [{ sku, qty }].
 */
export function normalizeLines(items) {
  if (!Array.isArray(items) || items.length === 0) throw badRequest('items must be a non-empty array');
  const merged = new Map();
  items.forEach((line, index) => {
    if (!line || typeof line !== 'object') throw badRequest(`items[${index}] must be an object`);
    const sku = String(line.sku ?? '').trim();
    if (!sku) throw badRequest(`items[${index}].sku is required`);
    const qty = toPositiveInt(line.qty, `items[${index}].qty`);
    const key = sku.toUpperCase();
    const prev = merged.get(key);
    merged.set(key, { sku: prev?.sku ?? sku, qty: (prev?.qty ?? 0) + qty });
  });
  return [...merged.values()];
}

/**
 * Prices invoice lines from inventory snapshots, all in integer paise.
 * `placeOfSupply` is the 2-digit state code; equal to the warehouse state -> CGST + SGST halves
 * (an odd paisa goes to CGST), otherwise IGST. Returns lines WITHOUT ids (invoice_items shape
 * minus id / invoice_id) and the totals as money text.
 */
export function priceInvoice(resolved, placeOfSupply) {
  const intraState = String(placeOfSupply) === WAREHOUSE.state_code;
  let subtotalP = 0;
  let gstTotalP = 0;
  const lines = resolved.map(({ item, qty }, index) => {
    const unitP = toPaise(item.unit_price);
    const lineSubtotalP = qty * unitP;
    const lineGstP = gstPaise(lineSubtotalP, item.gst_percent);
    subtotalP += lineSubtotalP;
    gstTotalP += lineGstP;
    return {
      line_no: index + 1,
      sku: item.sku,
      item_name: item.item_name,
      hsn_code: hsnFor(item),
      qty,
      unit_price: paiseToText(unitP),
      gst_percent: toMoneyText(item.gst_percent),
      line_subtotal: paiseToText(lineSubtotalP),
      line_gst: paiseToText(lineGstP),
      line_total: paiseToText(lineSubtotalP + lineGstP),
    };
  });
  const sgstP = intraState ? Math.floor(gstTotalP / 2) : 0;
  const cgstP = intraState ? gstTotalP - sgstP : 0;
  const igstP = intraState ? 0 : gstTotalP;
  return {
    intra_state: intraState,
    lines,
    subtotal: paiseToText(subtotalP),
    cgst: paiseToText(cgstP),
    sgst: paiseToText(sgstP),
    igst: paiseToText(igstP),
    gst_total: paiseToText(gstTotalP),
    total: paiseToText(subtotalP + gstTotalP),
  };
}

/**
 * Shortfalls of `lines` ([{ sku, qty }]) against an inventory array, using qty_sellable
 * (qty_available - qty_reserved): reserved stock belongs to someone else.
 */
function findShortages(lines, inventory) {
  const needed = new Map();
  for (const { sku, qty } of lines) {
    const key = String(sku).toUpperCase();
    needed.set(key, { sku, qty: (needed.get(key)?.qty ?? 0) + Number(qty) });
  }
  const short = [];
  for (const { sku, qty } of needed.values()) {
    const item = inventory.find(skuMatcher(sku));
    const sellable = item ? qtySellable(item) : 0;
    if (sellable < qty) {
      short.push({
        sku: item?.sku ?? sku,
        item_name: item?.item_name ?? null,
        requested: qty,
        sellable,
        qty_available: item?.qty_available ?? 0,
        qty_reserved: item?.qty_reserved ?? 0,
      });
    }
  }
  return short;
}

// ---------------------------------------------------------------- draft / finalize

/**
 * Creates a DRAFT invoice (invoices + invoice_items, one withLocks transaction). Does not reserve
 * or deduct stock. HSN codes are snapshotted onto the lines now.
 * @param {{ customer_id: string, items: Array<{ sku: string, qty: number|string }> }} input
 * @param {{ user_id: string }} ctx
 * @returns {Promise<{ invoice: object, warnings: string[] }>} invoice includes `items`
 * Errors: 400 bad items, 404 unknown customer / sku, 409 insufficient sellable stock (details.short).
 */
export async function createDraft({ customer_id: customerId, items }, { user_id: userId } = {}) {
  const lines = normalizeLines(items);
  const wantedCustomer = String(customerId ?? '').trim().toLowerCase();
  if (!wantedCustomer) throw badRequest('customer_id is required');
  const customer = await CustomerModel.findOne((c) => String(c.id).toLowerCase() === wantedCustomer);
  if (!customer) throw notFound(`Customer ${customerId} not found`);

  const inventory = await InventoryModel.findAll();
  const resolved = lines.map(({ sku, qty }) => {
    const item = inventory.find(skuMatcher(sku));
    if (!item) throw notFound(`Item ${sku} not found`, { sku });
    return { item, qty };
  });

  const short = findShortages(resolved.map(({ item, qty }) => ({ sku: item.sku, qty })), inventory);
  if (short.length > 0) {
    throw conflict(`Insufficient stock for ${short.map((s) => s.sku).join(', ')}`, { short });
  }

  const warnings = [];
  if (toPaise(customer.overdue_balance ?? 0) > 0) {
    warnings.push(`Customer has an overdue balance of ${formatRupees(customer.overdue_balance)}`);
  }
  const pos = placeOfSupplyFor(customer);
  if (pos.assumed) {
    warnings.push(
      `Customer has no valid GSTIN, so the place of supply was assumed to be ${stateLabel(pos.state_code)}: intra-state, CGST + SGST`,
    );
  }

  const priced = priceInvoice(resolved, pos.state_code);
  const now = new Date();
  const invoiceId = randomUUID();

  const invoice = await withLocks([InvoiceModel, InvoiceItemModel], async (tx) => {
    const invoices = await tx.read(InvoiceModel);
    const allLines = await tx.read(InvoiceItemModel);
    const row = {
      id: invoiceId,
      invoice_number: nextDocumentNumber('INV', invoices, 'invoice_number', now),
      status: INVOICE_STATUS.DRAFT,
      customer_id: customer.id,
      customer_name: customer.name,
      customer_gstin: customer.gstin ?? null,
      place_of_supply: pos.state_code,
      subtotal: priced.subtotal,
      cgst: priced.cgst,
      sgst: priced.sgst,
      igst: priced.igst,
      gst_total: priced.gst_total,
      total: priced.total,
      warnings,
      created_by: userId ?? null,
      created_at: now.toISOString(),
      finalized_by: null,
      finalized_at: null,
    };
    const newLines = priced.lines.map((line) => ({ id: randomUUID(), invoice_id: invoiceId, ...line }));
    // Child rows first (see withLocks flush order).
    tx.write(InvoiceItemModel, [...allLines, ...newLines]);
    tx.write(InvoiceModel, [...invoices, row]);
    return { ...row, items: newLines };
  });
  return { invoice, warnings };
}

/**
 * Finalizes a DRAFT invoice in one transaction over invoices + invoice_items (read) + inventory +
 * stock_movements: re-checks qty_sellable, deducts qty_available (qty_reserved untouched), appends
 * one SALE movement per line, marks FINAL.
 * @param {string} ref invoice id or invoice_number
 * @param {{ user_id: string, source?: 'api'|'voice' }} ctx
 * @returns {Promise<{ invoice: object, movements: object[], low_stock_after: object[] }>}
 * Errors: 404 missing, 409 already FINAL, 409 insufficient stock (details.short; nothing changes).
 */
export async function finalizeInvoice(ref, { user_id: userId, source = MOVEMENT_SOURCES.API } = {}) {
  return withLocks([InvoiceModel, InvoiceItemModel, InventoryModel, StockMovementModel], async (tx) => {
    const invoices = await tx.read(InvoiceModel);
    const invoice = findInvoiceIn(invoices, ref);
    if (!invoice) throw notFound(`Invoice ${ref} not found`);
    if (invoice.status === INVOICE_STATUS.FINAL) {
      throw conflict(`Invoice ${invoice.invoice_number} is already finalized`, { invoice_number: invoice.invoice_number });
    }
    if (invoice.status !== INVOICE_STATUS.DRAFT) {
      throw conflict(`Invoice ${invoice.invoice_number} cannot be finalized from status ${invoice.status}`);
    }
    const lines = linesOf(await tx.read(InvoiceItemModel), invoice.id);
    if (lines.length === 0) throw conflict(`Invoice ${invoice.invoice_number} has no lines`);

    const inventory = await tx.read(InventoryModel);
    const short = findShortages(lines, inventory);
    if (short.length > 0) {
      throw conflict(`Insufficient stock to finalize ${invoice.invoice_number}: ${short.map((s) => s.sku).join(', ')}`, {
        invoice_number: invoice.invoice_number,
        short,
      });
    }

    const movements = await tx.read(StockMovementModel);
    const now = new Date().toISOString();
    const created = [];
    const touched = new Set();
    for (const line of lines) {
      const item = inventory.find(skuMatcher(line.sku));
      item.qty_available = (Number(item.qty_available) || 0) - line.qty;
      item.updated_at = now;
      touched.add(item.sku);
      const movement = {
        id: randomUUID(),
        type: MOVEMENT_TYPES.SALE,
        sku: item.sku,
        qty: line.qty,
        from_location: item.rack_location ?? null,
        to_location: null,
        reason: 'Invoice finalized',
        reference: invoice.invoice_number,
        performed_by: userId ?? null,
        source: source === MOVEMENT_SOURCES.VOICE ? MOVEMENT_SOURCES.VOICE : MOVEMENT_SOURCES.API,
        created_at: now,
      };
      movements.push(movement);
      created.push(movement);
    }

    invoice.status = INVOICE_STATUS.FINAL;
    invoice.finalized_by = userId ?? null;
    invoice.finalized_at = now;

    tx.write(InventoryModel, inventory);
    tx.write(StockMovementModel, movements);
    tx.write(InvoiceModel, invoices);

    const lowStockAfter = inventory
      .filter((i) => touched.has(i.sku) && isLowStock(i))
      .map((i) => ({ sku: i.sku, item_name: i.item_name, qty_available: i.qty_available, reorder_level: i.reorder_level }));

    return { invoice: { ...invoice, items: lines }, movements: created, low_stock_after: lowStockAfter };
  });
}
