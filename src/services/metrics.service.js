import { randomUUID } from 'node:crypto';
import { MetricsLogModel } from '../models/metricsLog.model.js';
import { METRICS_MAX_ENTRIES, INVOICE_STATUS, PO_STATUS } from '../config/constants.js';
import { InventoryModel, isLowStock } from '../models/inventory.model.js';
import { withFlags } from './inventory.service.js';
import { InvoiceModel } from '../models/invoice.model.js';
import { CustomerModel } from '../models/customer.model.js';
import { PurchaseOrderModel } from '../models/purchaseOrder.model.js';
import { logger } from '../utils/logger.js';
import { paiseToText, toPaise } from '../utils/money.js';

/**
 * metrics_logs row:
 * { id uuid, kind ("http"|"tool"|"webhook"), method, endpoint, status_code, latency_ms, user_id,
 *   caller_phone, action, success, meta (snake_case keys), created_at }
 */
const ENTRY_DEFAULTS = {
  kind: 'http',
  method: null,
  endpoint: null,
  status_code: null,
  latency_ms: null,
  user_id: null,
  caller_phone: null,
  action: null,
  success: true,
  meta: null,
};
const ENTRY_KEYS = Object.keys(ENTRY_DEFAULTS);

/** Fills id, created_at and defaults; keeps only the table's columns; rounds latency; coerces success. */
function buildRecord(entry = {}) {
  const record = { id: entry.id ?? randomUUID() };
  for (const key of ENTRY_KEYS) record[key] = entry[key] === undefined ? ENTRY_DEFAULTS[key] : entry[key];
  record.created_at = entry.created_at ?? new Date().toISOString();
  if (typeof record.latency_ms === 'number') record.latency_ms = Math.round(record.latency_ms * 100) / 100;
  record.success = Boolean(record.success);
  return record;
}

/** Keeps the newest METRICS_MAX_ENTRIES entries. */
const capEntries = (items) => (items.length > METRICS_MAX_ENTRIES ? items.slice(-METRICS_MAX_ENTRIES) : items);

/**
 * Entries waiting for the next save. Every save rewrites the whole file (about 2 MB when full), so
 * one save per second carries everything logged in that second, however many requests came in.
 */
const FLUSH_MS = 1000;
let pending = [];
let flushTimer = null;
let saving = Promise.resolve();

/**
 * Saves the waiting entries now. Saves run one after another, so the promise also covers a save that was
 * already running: shutdown can await it and exit without cutting one short.
 */
export function flushMetrics() {
  clearTimeout(flushTimer);
  flushTimer = null;
  saving = saving.then(savePending);
  return saving;
}

/** When the save fails the entries wait for the next one. */
async function savePending() {
  if (pending.length === 0) return;
  const batch = pending;
  pending = [];
  try {
    await MetricsLogModel.mutate((items) => capEntries([...items, ...batch]));
  } catch (err) {
    pending = capEntries([...batch, ...pending]);
    logger.error('Failed to record metric', { error: err.message });
  }
}

/**
 * Queue a metrics entry (fills id + created_at) and emit it as a structured log line. It reaches the
 * file, trimmed to the newest METRICS_MAX_ENTRIES, within about a second (see flushMetrics).
 * NEVER throws/rejects: failures are logged and swallowed,
 * so it is safe to call fire-and-forget (`logMetric(...)` without await) from the request path.
 * Resolves to the queued entry, or null on failure.
 */
export async function logMetric(entry = {}) {
  try {
    const record = buildRecord(entry);

    logger.info('metric', { metric: record });

    // A copy, so later changes to the caller's objects do not change the row, and a value that
    // cannot be copied fails here instead of blocking every later save.
    pending.push(structuredClone(record));
    flushTimer ??= setTimeout(flushMetrics, FLUSH_MS).unref();
    return record;
  } catch (err) {
    try {
      logger.error('Failed to record metric', { error: err.message });
    } catch {
      /* never throw */
    }
    return null;
  }
}

/**
 * Insert-or-update ONE metrics entry atomically (inside the repository lock, so concurrent callers
 * for the same logical entry can never create two). `match(item)` finds the existing entry;
 * `build(existing | null)` returns the entry fields to store (same shape as logMetric's argument).
 * An existing entry keeps its `id` and `created_at` and stays at its position in the file; a new one
 * is appended and the file is trimmed to METRICS_MAX_ENTRIES like logMetric does. Emits one
 * structured log line per call. Unlike logMetric this THROWS when the write fails (callers such as
 * the webhook must not acknowledge data that was not stored).
 * Resolves to `{ record, created }`.
 */
export async function upsertMetric(match, build) {
  const outcome = await MetricsLogModel.mutate((items) => {
    const index = items.findIndex(match);
    if (index === -1) {
      const record = buildRecord(build(null));
      return { items: capEntries([...items, record]), result: { record, created: true } };
    }
    const existing = items[index];
    const record = buildRecord({ ...build(structuredClone(existing)), id: existing.id, created_at: existing.created_at });
    items[index] = record;
    return { items, result: { record, created: false } };
  });
  logger.info('metric', { metric: outcome.record, created: outcome.created });
  return outcome;
}

/** Convenience wrapper for Bolna tool calls (kind "tool"). Never throws. */
export function logToolCall({ action, caller_phone = null, user_id = null, latency_ms = null, success = true, meta = null } = {}) {
  return logMetric({ kind: 'tool', action: action ?? null, caller_phone, user_id, latency_ms, success, meta });
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

const round2 = (n) => Math.round(n * 100) / 100;

/** Nearest-rank percentile of an ascending-sorted array. */
const percentile = (sorted, p) => (sorted.length === 0 ? 0 : sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]);

/** Live dashboard aggregates computed from the stub files (money summed in integer paise, returned as text). */
export async function getDashboard() {
  const [inventory, invoices, customers, purchaseOrders, metrics] = await Promise.all([
    InventoryModel.findAll(),
    InvoiceModel.findAll(),
    CustomerModel.findAll(),
    PurchaseOrderModel.findAll(),
    MetricsLogModel.findAll(),
  ]);

  const lowStock = inventory.filter(isLowStock);

  // Same rule as the inventory service: "expiring soon" = within EXPIRING_SOON_DAYS or already expired (IST days).
  const flagged = inventory.map((i) => withFlags(i));
  const expiringSoonCount = flagged.filter((i) => i.is_expiring_soon).length;
  const expiredCount = flagged.filter((i) => i.days_to_expiry !== null && i.days_to_expiry < 0).length;

  const inventoryValuePaise = inventory.reduce((sum, i) => sum + (Number(i.qty_available) || 0) * toPaise(i.unit_price), 0);

  const finalInvoices = invoices.filter((i) => i.status === INVOICE_STATUS.FINAL);
  const revenuePaise = finalInvoices.reduce((sum, i) => sum + toPaise(i.total), 0);

  const overduePaise = customers.reduce((sum, c) => sum + toPaise(c.overdue_balance ?? 0), 0);

  const voice = metrics.filter((m) => m.kind === 'tool' || m.kind === 'webhook');
  const recentVoiceToolCalls = voice
    .slice(-10)
    .reverse()
    .map((m) => ({
      created_at: m.created_at,
      action: m.action,
      caller_phone: m.caller_phone ?? null,
      success: m.success,
      latency_ms: m.latency_ms ?? null,
    }));

  const http = metrics.filter((m) => m.kind === 'http');
  const latencies = http.map((m) => Number(m.latency_ms)).filter(Number.isFinite).sort((a, b) => a - b);
  const averageApiLatencyMs = latencies.length ? round2(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;
  const failed = http.filter((m) => !m.success).length;

  return {
    total_skus: inventory.length,
    low_stock_count: lowStock.length,
    low_stock_items: lowStock.slice(0, 10).map((i) => ({
      sku: i.sku,
      item_name: i.item_name,
      qty_available: i.qty_available,
      qty_reserved: i.qty_reserved,
      reorder_level: i.reorder_level,
    })),
    expiring_soon_count: expiringSoonCount,
    expired_count: expiredCount,
    total_inventory_value: paiseToText(inventoryValuePaise),
    total_finalized_revenue: paiseToText(revenuePaise),
    final_invoice_count: finalInvoices.length,
    draft_invoice_count: invoices.filter((i) => i.status === INVOICE_STATUS.DRAFT).length,
    overdue_receivables: paiseToText(overduePaise),
    overdue_customer_count: customers.filter((c) => toPaise(c.overdue_balance ?? 0) > 0).length,
    open_purchase_orders: purchaseOrders.filter((p) => String(p.status).toUpperCase() === PO_STATUS.OPEN).length,
    recent_voice_tool_calls: recentVoiceToolCalls,
    voice_tool_call_count: voice.length,
    average_api_latency_ms: averageApiLatencyMs,
    p95_api_latency_ms: round2(percentile(latencies, 95)),
    http_request_count: http.length,
    error_rate: http.length ? Math.round((failed / http.length) * 10000) / 10000 : 0,
    generated_at: new Date().toISOString(),
  };
}
