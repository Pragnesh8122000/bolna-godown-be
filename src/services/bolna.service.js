import { env } from '../config/env.js';
import { BOLNA_BASE_URL, WAREHOUSE } from '../config/constants.js';
import { AppError, badRequest, notFound } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { findByPhone } from '../models/user.model.js';
import { InventoryModel, findBySku } from '../models/inventory.model.js';
import { PurchaseOrderModel } from '../models/purchaseOrder.model.js';
import { MetricsLogModel } from '../models/metricsLog.model.js';
import { getProfile } from './auth.service.js';
import { logMetric } from './metrics.service.js';
import { normalizePhone } from '../utils/phone.js';

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_TRANSCRIPT_CHARS = 4000;
const LOW_STOCK_CAP = 10;

export const ALERT_TYPES = Object.freeze(['low_stock', 'supplier_delivery_check', 'custom']);

// ---------------------------------------------------------------- Bolna HTTP client

/** Base URL. `process.env.BOLNA_BASE_URL` is a test/proxy override (e.g. a mock server). */
const baseUrl = () => String(process.env.BOLNA_BASE_URL || BOLNA_BASE_URL).replace(/\/+$/, '');

/**
 * POST `body` as JSON to Bolna. Resolves to the parsed response (raw text when not JSON).
 * 503 when not configured (no request is made), 504 on timeout, 502 on network error / non-2xx.
 * The API key is only ever put in the Authorization header; it is never logged or returned.
 */
async function bolnaRequest(path, body) {
  if (!env.BOLNA_API_KEY || !env.BOLNA_AGENT_ID) throw new AppError(503, 'Bolna is not configured');

  let response;
  try {
    response = await fetch(`${baseUrl()}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.BOLNA_API_KEY}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      logger.warn('Bolna request timed out', { path });
      throw new AppError(504, 'Bolna API timed out');
    }
    logger.warn('Bolna request failed', { path, error: err?.cause?.code ?? err?.message });
    throw new AppError(502, 'Bolna API unreachable');
  }

  let text = '';
  try {
    text = await response.text();
  } catch {
    /* treat as empty body */
  }
  let parsed = text;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      /* keep raw text */
    }
  } else {
    parsed = null;
  }

  if (!response.ok) {
    logger.warn('Bolna API error', { path, status: response.status });
    throw new AppError(502, 'Bolna API error', { status: response.status, body: parsed });
  }
  return parsed;
}

/** POST /web-call/session. `userData` is passed to the agent as prompt variables. */
export function createWebCallSession(userData) {
  return bolnaRequest('/web-call/session', { agent_id: env.BOLNA_AGENT_ID, user_data: userData });
}

/** POST /call. */
export function triggerOutboundCall({ recipientPhoneNumber, userData }) {
  return bolnaRequest('/call', {
    agent_id: env.BOLNA_AGENT_ID,
    recipient_phone_number: recipientPhoneNumber,
    user_data: userData,
  });
}

// ---------------------------------------------------------------- caller lookup

const UNKNOWN_CALLER = Object.freeze({
  authorized: 'false',
  caller_name: 'Guest',
  caller_role: 'unknown',
  warehouse_name: '',
  permissions: '',
});

/** Flat string map for Bolna's inbound caller identification. Never throws for unknown callers. */
export async function lookupCaller(contactNumber) {
  const user = normalizePhone(contactNumber) ? await findByPhone(contactNumber) : null;
  if (!user || !user.active) return { ...UNKNOWN_CALLER };
  return {
    authorized: 'true',
    caller_name: String(user.name ?? ''),
    caller_role: String(user.role ?? ''),
    warehouse_name: String(user.warehouseName ?? ''),
    permissions: (user.permissions ?? []).join(','),
  };
}

// ---------------------------------------------------------------- web call session

/** Starts a browser voice session for the logged-in user (profile read fresh from users.json). */
export async function startWebCallSession(userId) {
  const profile = await getProfile(userId);
  return createWebCallSession({
    id: profile.id,
    name: profile.name,
    role: profile.role,
    permissions: (profile.permissions ?? []).join(','),
    warehouseName: profile.warehouseName,
    contact_number: profile.contact_number,
  });
}

// ---------------------------------------------------------------- outbound alert

/** Validates/normalises a phone to E.164-ish. Throws 400. Bare 10-digit Indian numbers get +91. */
export function normalizeRecipientPhone(value) {
  const raw = String(value ?? '').trim();
  if (!raw) throw badRequest('recipient_phone_number is required');
  if (!/^\+?[\d\s\-()]+$/.test(raw)) throw badRequest('recipient_phone_number must contain only digits (optional leading +)');
  const hasPlus = raw.startsWith('+');
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    throw badRequest('recipient_phone_number must have 10 to 15 digits');
  }
  if (hasPlus) return `+${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  return `+${digits}`;
}

const lowStockItems = (items) => items.filter((i) => Number(i.qtyAvailable) <= Number(i.reorderLevel));

async function buildAlertContext({ alertType, sku, context, recipientPhone }) {
  const extra = context && typeof context === 'object' && !Array.isArray(context) ? context : {};
  let derived = {};

  if (alertType === 'low_stock') {
    if (sku) {
      const item = await findBySku(sku);
      if (!item) throw notFound(`SKU not found: ${sku}`);
      derived = {
        sku: item.sku,
        itemName: item.itemName,
        qtyAvailable: item.qtyAvailable,
        reorderLevel: item.reorderLevel,
        rackLocation: item.rackLocation,
        supplierName: item.supplierName,
      };
    } else {
      const all = lowStockItems(await InventoryModel.findAll());
      const top = all.slice(0, LOW_STOCK_CAP).map((i) => ({
        sku: i.sku,
        itemName: i.itemName,
        qtyAvailable: i.qtyAvailable,
        reorderLevel: i.reorderLevel,
        rackLocation: i.rackLocation,
        supplierName: i.supplierName,
      }));
      derived = {
        lowStockCount: all.length,
        lowStockItems: top,
        lowStockSummary: top.map((i) => `${i.itemName} (${i.qtyAvailable}/${i.reorderLevel})`).join('; '),
      };
    }
  } else if (alertType === 'supplier_delivery_check') {
    const wanted = normalizePhone(recipientPhone);
    const pos = await PurchaseOrderModel.find(
      (p) => String(p.status).toUpperCase() === 'OPEN' && normalizePhone(p.supplierPhone) === wanted,
    );
    derived = {
      openPurchaseOrders: pos.map((p) => ({
        poNumber: p.poNumber,
        supplierName: p.supplierName,
        total: p.total,
        createdAt: p.createdAt,
        items: (p.items ?? []).map((i) => ({ sku: i.sku, itemName: i.itemName, qty: i.qty })),
      })),
    };
    if (pos[0]) derived.supplierName = pos[0].supplierName;
  }
  // Server-derived data wins over caller-supplied free-form context.
  return { ...extra, ...derived };
}

/**
 * Builds the alert context and triggers the Bolna outbound call.
 * Resolves `{ call, alert }`. `user` is the authenticated req.user.
 */
export async function sendOutboundAlert({ user, recipientPhone, alertType, message, sku, context }) {
  const started = process.hrtime.bigint();
  const recipientPhoneNumber = normalizeRecipientPhone(recipientPhone);
  const profile = await getProfile(user.id);
  const alertContext = await buildAlertContext({ alertType, sku, context, recipientPhone: recipientPhoneNumber });

  const alert = {
    alert_type: alertType,
    message: message ?? null,
    ...alertContext,
    triggered_by: profile.name || profile.id,
    warehouse_name: profile.warehouseName || WAREHOUSE.name,
  };

  let call;
  try {
    call = await triggerOutboundCall({ recipientPhoneNumber, userData: alert });
  } catch (err) {
    logMetric({
      kind: 'tool',
      action: 'outbound_alert',
      callerPhone: recipientPhoneNumber,
      userId: user.id,
      latencyMs: Number(process.hrtime.bigint() - started) / 1e6,
      success: false,
      meta: { alertType, error: err.message, status: err.statusCode },
    });
    throw err;
  }
  logMetric({
    kind: 'tool',
    action: 'outbound_alert',
    callerPhone: recipientPhoneNumber,
    userId: user.id,
    latencyMs: Number(process.hrtime.bigint() - started) / 1e6,
    success: true,
    meta: { alertType, sku: sku ?? null },
  });
  return { call, alert: { recipient_phone_number: recipientPhoneNumber, ...alert } };
}

// ---------------------------------------------------------------- post-call webhook

const pick = (obj, ...keys) => {
  for (const k of keys) if (obj?.[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  return undefined;
};

function parseMaybeJson(value) {
  if (typeof value !== 'string') return value ?? null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

const toSeconds = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Pulls the fields we audit out of a Bolna post-call payload (tolerant of alternate names). */
export function parsePostCallPayload(body = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const executionId = pick(b, 'execution_id', 'executionId', 'id', 'call_id');
  const transcriptRaw = pick(b, 'transcript', 'transcription');
  let transcript = transcriptRaw === undefined ? null : typeof transcriptRaw === 'string' ? transcriptRaw : JSON.stringify(transcriptRaw);
  let transcriptTruncated = false;
  if (transcript && transcript.length > MAX_TRANSCRIPT_CHARS) {
    transcript = transcript.slice(0, MAX_TRANSCRIPT_CHARS);
    transcriptTruncated = true;
  }
  const phone = pick(b, 'recipient_phone_number', 'from_number', 'to_number', 'user_number');
  return {
    executionId: executionId === undefined ? null : String(executionId),
    agentId: pick(b, 'agent_id', 'agentId') ?? null,
    status: pick(b, 'status', 'call_status') ?? null,
    durationSec: toSeconds(pick(b, 'conversation_duration', 'duration')),
    summary: pick(b, 'summary') ?? null,
    extractedData: parseMaybeJson(pick(b, 'extracted_data', 'extractions', 'extractedData')),
    transcript,
    transcriptTruncated,
    callerPhone: phone === undefined ? null : normalizePhone(phone) || null,
  };
}

const inFlight = new Set();

/** Records the audit entry. Idempotent per executionId. Resolves `{ executionId, logged }` or `{ executionId, duplicate }`. */
export async function recordPostCall(parsed) {
  const { executionId, callerPhone, ...rest } = parsed;
  const isPostCall = (m) => m.kind === 'webhook' && m.action === 'post_call' && m.meta?.executionId === executionId;

  if (inFlight.has(executionId) || (await MetricsLogModel.findOne(isPostCall))) {
    return { executionId, duplicate: true };
  }
  inFlight.add(executionId);
  try {
    const stored = await logMetric({
      kind: 'webhook',
      action: 'post_call',
      callerPhone,
      success: true,
      meta: { executionId, ...rest, receivedAt: new Date().toISOString() },
    });
    if (!stored) throw new AppError(500, 'Could not record post-call data');
    return { executionId, logged: true };
  } finally {
    inFlight.delete(executionId);
  }
}

