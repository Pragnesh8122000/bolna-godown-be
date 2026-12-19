import { randomUUID } from 'node:crypto';
import { MetricsLogModel } from '../models/metricsLog.model.js';
import { METRICS_MAX_ENTRIES, INVOICE_STATUS } from '../config/constants.js';
import { InventoryModel } from '../models/inventory.model.js';
import { withFlags } from './inventory.service.js';
import { InvoiceModel } from '../models/invoice.model.js';
import { CustomerModel } from '../models/customer.model.js';
import { PurchaseOrderModel } from '../models/purchaseOrder.model.js';
import { logger } from '../utils/logger.js';

/**
 * Metrics entry shape (metrics_logs.json):
 * { id, timestamp, kind ("http"|"tool"|"webhook"), method, endpoint, statusCode, latencyMs,
 *   userId, callerPhone, action, success, meta }
 */
const ENTRY_DEFAULTS = {
  kind: 'http',
  method: null,
  endpoint: null,
  statusCode: null,
  latencyMs: null,
  userId: null,
  callerPhone: null,
  action: null,
  success: true,
  meta: null,
};

/** Fills id, timestamp and defaults; rounds latency; coerces success to boolean. */
function buildRecord(entry = {}) {
  const record = {
    id: `MET-${randomUUID()}`,
    timestamp: new Date().toISOString(),
    ...ENTRY_DEFAULTS,
    ...entry,
  };
  if (typeof record.latencyMs === 'number') record.latencyMs = Math.round(record.latencyMs * 100) / 100;
  record.success = Boolean(record.success);
  return record;
}

/** Keeps the newest METRICS_MAX_ENTRIES entries. */
const capEntries = (items) => (items.length > METRICS_MAX_ENTRIES ? items.slice(-METRICS_MAX_ENTRIES) : items);

/**
 * Append a metrics entry (fills id + timestamp), trimmed to the newest METRICS_MAX_ENTRIES, and
 * emit it as a structured log line. NEVER throws/rejects: failures are logged and swallowed,
 * so it is safe to call fire-and-forget (`logMetric(...)` without await) from the request path.
 * Resolves to the stored entry, or null on failure.
 */
export async function logMetric(entry = {}) {
  try {
    const record = buildRecord(entry);

    logger.info('metric', { metric: record });

    await MetricsLogModel.mutate((items) => capEntries([...items, record]));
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
 * An existing entry keeps its `id` and `timestamp` and stays at its position in the file; a new one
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
    const record = buildRecord({ ...build(structuredClone(existing)), id: existing.id, timestamp: existing.timestamp });
    items[index] = record;
    return { items, result: { record, created: false } };
  });
  logger.info('metric', { metric: outcome.record, created: outcome.created });
  return outcome;
}

/** Convenience wrapper for Bolna tool calls (kind "tool"). Never throws. */
export function logToolCall({ action, callerPhone = null, userId = null, latencyMs = null, success = true, meta = null } = {}) {
  return logMetric({ kind: 'tool', action: action ?? null, callerPhone, userId, latencyMs, success, meta });
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

const toPaise = (rupees) => Math.round((Number(rupees) || 0) * 100);
const fromPaise = (paise) => paise / 100;
const round2 = (n) => Math.round(n * 100) / 100;

/** Nearest-rank percentile of an ascending-sorted array. */
const percentile = (sorted, p) => (sorted.length === 0 ? 0 : sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]);

/** Live dashboard aggregates computed from the stub files (money summed in integer paise). */
export async function getDashboard() {
  const [inventory, invoices, customers, purchaseOrders, metrics] = await Promise.all([
    InventoryModel.findAll(),
    InvoiceModel.findAll(),
    CustomerModel.findAll(),
    PurchaseOrderModel.findAll(),
    MetricsLogModel.findAll(),
  ]);

  const lowStock = inventory.filter((i) => Number(i.qtyAvailable) <= Number(i.reorderLevel));

  // Same rule as the inventory service: "expiring soon" = within EXPIRING_SOON_DAYS or already expired (IST days).
  const flagged = inventory.map((i) => withFlags(i));
  const expiringSoonCount = flagged.filter((i) => i.isExpiringSoon).length;
  const expiredCount = flagged.filter((i) => i.daysToExpiry !== null && i.daysToExpiry < 0).length;

  const inventoryValuePaise = inventory.reduce((sum, i) => sum + toPaise(Number(i.qtyAvailable) * Number(i.unitPrice)), 0);

  const finalInvoices = invoices.filter((i) => i.status === INVOICE_STATUS.FINAL);
  const revenuePaise = finalInvoices.reduce((sum, i) => sum + toPaise(i.total), 0);

  const overduePaise = customers.reduce((sum, c) => sum + toPaise(c.overdueBalance), 0);

  const voice = metrics.filter((m) => m.kind === 'tool' || m.kind === 'webhook');
  const recentVoiceToolCalls = voice
    .slice(-10)
    .reverse()
    .map((m) => ({
      timestamp: m.timestamp,
      action: m.action,
      callerPhone: m.callerPhone ?? null,
      success: m.success,
      latencyMs: m.latencyMs ?? null,
    }));

  const http = metrics.filter((m) => m.kind === 'http');
  const latencies = http.map((m) => Number(m.latencyMs)).filter(Number.isFinite).sort((a, b) => a - b);
  const averageApiLatencyMs = latencies.length ? round2(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;
  const failed = http.filter((m) => !m.success).length;

  return {
    totalSkus: inventory.length,
    lowStockCount: lowStock.length,
    lowStockItems: lowStock.slice(0, 10).map((i) => ({
      sku: i.sku,
      itemName: i.itemName,
      qtyAvailable: i.qtyAvailable,
      reorderLevel: i.reorderLevel,
    })),
    expiringSoonCount,
    expiredCount,
    totalInventoryValue: fromPaise(inventoryValuePaise),
    totalFinalizedRevenue: fromPaise(revenuePaise),
    finalInvoiceCount: finalInvoices.length,
    draftInvoiceCount: invoices.filter((i) => i.status === INVOICE_STATUS.DRAFT).length,
    overdueReceivables: fromPaise(overduePaise),
    overdueCustomerCount: customers.filter((c) => toPaise(c.overdueBalance) > 0).length,
    openPurchaseOrders: purchaseOrders.filter((p) => String(p.status).toUpperCase() === 'OPEN').length,
    recentVoiceToolCalls,
    voiceToolCallCount: voice.length,
    averageApiLatencyMs,
    p95ApiLatencyMs: round2(percentile(latencies, 95)),
    httpRequestCount: http.length,
    errorRate: http.length ? Math.round((failed / http.length) * 10000) / 10000 : 0,
    generatedAt: new Date().toISOString(),
  };
}
