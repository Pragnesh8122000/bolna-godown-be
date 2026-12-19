import { InvoiceModel } from '../models/invoice.model.js';
import { InventoryModel, skuMatcher } from '../models/inventory.model.js';
import { CustomerModel } from '../models/customer.model.js';
import { StockMovementModel } from '../models/stockMovement.model.js';
import { withLocks } from '../models/JsonRepository.js';
import { INVOICE_STATUS, MOVEMENT_TYPES, WAREHOUSE } from '../config/constants.js';
import { badRequest, conflict, notFound } from '../utils/AppError.js';
import { nextId } from '../utils/id.js';
import { toPositiveInt } from '../utils/validate.js';
import { fuzzySearchWithScores } from '../utils/fuzzySearch.js';

// ---------------------------------------------------------------- money helpers (integer paise)

/** Rupees (number) -> integer paise. */
export const toPaise = (rupees) => Math.round(Number(rupees) * 100);

/** Integer paise -> rupees number with at most 2 decimals. */
export const fromPaise = (paise) => Math.round(paise) / 100;

/** GST on a taxable amount, both in paise, rounded half-up to the paisa (exact integer math). */
function gstPaise(taxablePaise, gstRate) {
  const rateBp = Math.round(Number(gstRate) * 100); // 5% -> 500 basis points (supports 0.25 etc.)
  return Math.round((taxablePaise * rateBp) / 10000);
}

// ---------------------------------------------------------------- document numbers

/** Indian financial year label for a date, e.g. 2026-12-19 -> "2026-27", 2027-02-01 -> "2026-27". */
export function financialYearLabel(date = new Date()) {
  const year = date.getFullYear();
  const start = date.getMonth() >= 3 ? year : year - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

/**
 * Next sequential document number in the current financial year, e.g. "INV/2026-27/0003".
 * Scans `items[key]` for `${prefix}/${fy}/<n>`. Call it under the repository lock.
 */
export function nextDocumentNumber(prefix, items, key, date = new Date()) {
  const head = `${prefix}/${financialYearLabel(date)}/`;
  let max = 0;
  for (const item of items) {
    const value = String(item?.[key] ?? '');
    if (!value.startsWith(head)) continue;
    const n = Number.parseInt(value.slice(head.length), 10);
    if (Number.isInteger(n)) max = Math.max(max, n);
  }
  return `${head}${String(max + 1).padStart(4, '0')}`;
}

// ---------------------------------------------------------------- lookups

const compactRef = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Finds an invoice by id ("INV-0002"), invoiceNumber ("INV/2026-27/0002"), a loosely typed /
 * spoken form of either ("inv 2026-27 0002") or, if unique, just its sequence number ("2").
 * Works on a plain array so it can be used inside transactions.
 */
export function findInvoiceIn(invoices, ref) {
  const raw = String(ref ?? '').trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  const exact = invoices.find((i) => String(i.id).toUpperCase() === upper || String(i.invoiceNumber).toUpperCase() === upper);
  if (exact) return exact;
  const compact = compactRef(raw);
  if (!compact) return null;
  const loose = invoices.find((i) => compactRef(i.id) === compact || compactRef(i.invoiceNumber) === compact);
  if (loose) return loose;
  if (/^\d+$/.test(compact)) {
    const n = Number.parseInt(compact, 10);
    const bySeq = invoices.filter((i) => Number.parseInt(String(i.invoiceNumber).split('/').pop(), 10) === n);
    if (bySeq.length === 1) return bySeq[0];
  }
  return null;
}

const byNewest = (a, b) =>
  String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')) || String(b.id).localeCompare(String(a.id));

/** All invoices newest first, optionally filtered by status / customerId (case-insensitive). */
export async function listInvoices({ status, customerId } = {}) {
  const wantStatus = status ? String(status).trim().toUpperCase() : null;
  const wantCustomer = customerId ? String(customerId).trim().toUpperCase() : null;
  const invoices = await InvoiceModel.find(
    (i) =>
      (!wantStatus || String(i.status).toUpperCase() === wantStatus) &&
      (!wantCustomer || String(i.customerId).toUpperCase() === wantCustomer),
  );
  return invoices.sort(byNewest);
}

/** One invoice by id or invoiceNumber. 404 if missing. */
export async function getInvoice(ref) {
  const invoice = findInvoiceIn(await InvoiceModel.findAll(), ref);
  if (!invoice) throw notFound(`Invoice ${ref} not found`);
  return invoice;
}

/** Invoice plus its customer record (customer may be null if it was deleted), for the PDF. */
export async function getInvoiceWithCustomer(ref) {
  const invoice = await getInvoice(ref);
  const customer = await CustomerModel.findOne((c) => c.id === invoice.customerId);
  return { invoice, customer };
}

// ---------------------------------------------------------------- voice-friendly resolution

const AMBIGUITY_GAP = 0.12;
/** Minimum fuzzy score to accept a spoken name (0.6 rejects e.g. "Reliance Fresh" -> "Mumbai Fresh Wholesale"). */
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
    const wanted = String(id).trim().toUpperCase();
    const found = customers.find((c) => String(c.id).toUpperCase() === wanted);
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
  const exact = items.filter((i) => String(i.itemName).trim().toLowerCase() === text.toLowerCase());
  if (exact.length === 1) return exact[0];
  const { match, candidates } = pickFuzzy(items, text, ['itemName', 'sku']);
  if (match) return match;
  if (candidates) {
    const names = candidates.slice(0, 3).map((i) => i.itemName);
    throw conflict(`I found more than one item matching ${text}: ${listNames(names)}. Which one did you mean?`, {
      candidates: candidates.slice(0, 3).map((i) => ({ sku: i.sku, itemName: i.itemName })),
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

/** Builds priced invoice lines + totals (rupees, 2 dp) from inventory snapshots. */
export function priceInvoice(lines, customer) {
  const intraState = String(customer.stateCode ?? String(customer.gstin ?? '').slice(0, 2)) === WAREHOUSE.stateCode;
  let subtotalP = 0;
  let gstTotalP = 0;
  const items = lines.map(({ item, qty }) => {
    const unitP = toPaise(item.unitPrice);
    const lineSubtotalP = qty * unitP;
    const lineGstP = gstPaise(lineSubtotalP, item.gstRate);
    subtotalP += lineSubtotalP;
    gstTotalP += lineGstP;
    return {
      sku: item.sku,
      itemName: item.itemName,
      hsnCode: item.hsnCode,
      qty,
      unitPrice: fromPaise(unitP),
      gstRate: Number(item.gstRate),
      lineSubtotal: fromPaise(lineSubtotalP),
      lineGst: fromPaise(lineGstP),
      lineTotal: fromPaise(lineSubtotalP + lineGstP),
    };
  });
  // Intra-state: split into CGST + SGST halves; any odd paisa goes to CGST.
  const sgstP = intraState ? Math.floor(gstTotalP / 2) : 0;
  const cgstP = intraState ? gstTotalP - sgstP : 0;
  const igstP = intraState ? 0 : gstTotalP;
  return {
    intraState,
    items,
    subtotal: fromPaise(subtotalP),
    cgst: fromPaise(cgstP),
    sgst: fromPaise(sgstP),
    igst: fromPaise(igstP),
    gstTotal: fromPaise(gstTotalP),
    total: fromPaise(subtotalP + gstTotalP),
  };
}

/** Shortfalls of `lines` ([{ sku, qty }]) against an inventory array. */
function findShortages(lines, inventory) {
  const needed = new Map();
  for (const { sku, qty } of lines) {
    const key = String(sku).toUpperCase();
    needed.set(key, { sku, qty: (needed.get(key)?.qty ?? 0) + qty });
  }
  const short = [];
  for (const { sku, qty } of needed.values()) {
    const item = inventory.find(skuMatcher(sku));
    const available = item ? Number(item.qtyAvailable) || 0 : 0;
    if (available < qty) short.push({ sku: item?.sku ?? sku, itemName: item?.itemName ?? null, requested: qty, available });
  }
  return short;
}

const formatRupees = (n) =>
  `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// ---------------------------------------------------------------- draft / finalize

/**
 * Creates a DRAFT invoice. Does not reserve or deduct stock.
 * @param {{ customerId: string, items: Array<{ sku: string, qty: number|string }> }} input
 * @param {{ userId: string }} ctx
 * @returns {Promise<{ invoice: object, warnings: string[] }>}
 * Errors: 400 bad items, 404 unknown customer / sku, 409 insufficient stock (details.short).
 */
export async function createDraft({ customerId, items }, { userId } = {}) {
  const lines = normalizeLines(items);
  const wantedCustomer = String(customerId ?? '').trim().toUpperCase();
  if (!wantedCustomer) throw badRequest('customerId is required');
  const customer = await CustomerModel.findOne((c) => String(c.id).toUpperCase() === wantedCustomer);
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
  const overdue = Number(customer.overdueBalance) || 0;
  if (overdue > 0) warnings.push(`Customer has an overdue balance of ${formatRupees(overdue)}`);

  const priced = priceInvoice(resolved, customer);
  const now = new Date();
  const invoice = await InvoiceModel.insert((existing) => ({
    id: nextId('INV', existing),
    invoiceNumber: nextDocumentNumber('INV', existing, 'invoiceNumber', now),
    status: INVOICE_STATUS.DRAFT,
    customerId: customer.id,
    customerName: customer.name,
    customerGstin: customer.gstin ?? null,
    placeOfSupply: `${customer.state} (${customer.stateCode})`,
    items: priced.items,
    subtotal: priced.subtotal,
    cgst: priced.cgst,
    sgst: priced.sgst,
    igst: priced.igst,
    gstTotal: priced.gstTotal,
    total: priced.total,
    warnings,
    createdBy: userId ?? null,
    createdAt: now.toISOString(),
    finalizedBy: null,
    finalizedAt: null,
  }));
  return { invoice, warnings };
}

/**
 * Finalizes a DRAFT invoice in one transaction over invoices + inventory + stock movements:
 * re-checks stock, deducts qtyAvailable, appends one SALE movement per line, marks FINAL.
 * @param {string} ref invoice id or invoiceNumber
 * @param {{ userId: string, source?: 'api'|'voice' }} ctx
 * @returns {Promise<{ invoice: object, movements: object[], lowStockAfter: object[] }>}
 * Errors: 404 missing, 409 already FINAL, 409 insufficient stock (details.short; nothing changes).
 */
export async function finalizeInvoice(ref, { userId, source = 'api' } = {}) {
  return withLocks([InvoiceModel, InventoryModel, StockMovementModel], async (tx) => {
    const invoices = await tx.read(InvoiceModel);
    const invoice = findInvoiceIn(invoices, ref);
    if (!invoice) throw notFound(`Invoice ${ref} not found`);
    if (invoice.status === INVOICE_STATUS.FINAL) {
      throw conflict(`Invoice ${invoice.invoiceNumber} is already finalized`, { invoiceNumber: invoice.invoiceNumber });
    }
    if (invoice.status !== INVOICE_STATUS.DRAFT) {
      throw conflict(`Invoice ${invoice.invoiceNumber} cannot be finalized from status ${invoice.status}`);
    }

    const inventory = await tx.read(InventoryModel);
    const short = findShortages(invoice.items, inventory);
    if (short.length > 0) {
      throw conflict(`Insufficient stock to finalize ${invoice.invoiceNumber}: ${short.map((s) => s.sku).join(', ')}`, {
        invoiceNumber: invoice.invoiceNumber,
        short,
      });
    }

    const movements = await tx.read(StockMovementModel);
    const now = new Date().toISOString();
    const created = [];
    const touched = new Set();
    for (const line of invoice.items) {
      const item = inventory.find(skuMatcher(line.sku));
      item.qtyAvailable = (Number(item.qtyAvailable) || 0) - line.qty;
      item.updatedAt = now;
      touched.add(item.sku);
      const movement = {
        id: nextId('MOV', movements),
        type: MOVEMENT_TYPES.SALE,
        sku: item.sku,
        itemName: item.itemName,
        qty: line.qty,
        fromLocation: item.rackLocation ?? null,
        toLocation: null,
        reason: 'Invoice finalized',
        reference: invoice.invoiceNumber,
        performedBy: userId ?? null,
        source: source === 'voice' ? 'voice' : 'api',
        createdAt: now,
      };
      movements.push(movement);
      created.push(movement);
    }

    invoice.status = INVOICE_STATUS.FINAL;
    invoice.finalizedBy = userId ?? null;
    invoice.finalizedAt = now;

    tx.write(InventoryModel, inventory);
    tx.write(StockMovementModel, movements);
    tx.write(InvoiceModel, invoices);

    const lowStockAfter = inventory
      .filter((i) => touched.has(i.sku) && Number(i.qtyAvailable) <= Number(i.reorderLevel))
      .map((i) => ({ sku: i.sku, itemName: i.itemName, qtyAvailable: i.qtyAvailable, reorderLevel: i.reorderLevel }));

    return { invoice, movements: created, lowStockAfter };
  });
}
