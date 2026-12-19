import { env } from '../config/env.js';
import { BOLNA_BASE_URL, WAREHOUSE } from '../config/constants.js';
import { AppError, badRequest, notFound } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { findByPhone } from '../models/user.model.js';
import { InventoryModel, findBySku } from '../models/inventory.model.js';
import { PurchaseOrderModel } from '../models/purchaseOrder.model.js';
import { getProfile } from './auth.service.js';
import { logMetric, upsertMetric } from './metrics.service.js';
import { normalizePhone, toE164 } from '../utils/phone.js';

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
 *
 * With `{ passThrough: true }` the upstream answer is handed back untouched as `{ status, body }`
 * for ANY HTTP status Bolna returns (2xx and 4xx alike; used by the thin web-call proxy). Our own
 * failures (503 not configured, 504 timeout, 502 unreachable) still throw AppErrors, and so does an
 * upstream 5xx, 401 or 403 (502), because those are gateway or key problems rather than answers to relay.
 * The API key is only ever put in the Authorization header; it is never logged or returned.
 */
async function bolnaRequest(path, body, { passThrough = false } = {}) {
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
    logger.warn('Bolna API error', { path, status: response.status, body: parsed });
    // 401/403 from Bolna mean OUR API key is wrong; relaying them would look like an expired user
    // login to the browser, so they become a 502 like 5xx.
    if (!passThrough || response.status >= 500 || response.status === 401 || response.status === 403) {
      throw new AppError(502, 'Bolna API error', { status: response.status, body: parsed });
    }
  }
  return passThrough ? { status: response.status, body: parsed } : parsed;
}

/**
 * POST /web-call/session. `userData` is passed to the agent as prompt variables.
 * Resolves to Bolna's `{ status, body }` as-is (the browser SDK needs e.g. a 429 to reach it).
 */
export function createWebCallSession(userData) {
  return bolnaRequest('/web-call/session', { agent_id: env.BOLNA_AGENT_ID, user_data: userData }, { passThrough: true });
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

/**
 * Flat string map for Bolna's inbound caller identification (each key becomes a prompt variable).
 * Never throws for unknown callers. `contact_number` is E.164 ("+" + digits): as stored on the
 * user for a known caller, the incoming number otherwise ("" when none). A "+" that arrived raw in
 * the query string and was decoded to a space is fine: only digits matter.
 */
export async function lookupCaller(contactNumber) {
  const user = normalizePhone(contactNumber) ? await findByPhone(contactNumber) : null;
  if (!user || !user.active) return { ...UNKNOWN_CALLER, contact_number: toE164(contactNumber) };
  return {
    authorized: 'true',
    caller_name: String(user.name ?? ''),
    caller_role: String(user.role ?? ''),
    warehouse_name: String(user.warehouseName ?? ''),
    permissions: (user.permissions ?? []).join(','),
    contact_number: toE164(user.contact_number, { assumeIndia: true }),
  };
}

// ---------------------------------------------------------------- web call session

/**
 * Starts a browser voice session for the logged-in user (profile read fresh from users.json).
 * Identity comes only from the server-side profile, never from the client request.
 * Resolves to Bolna's `{ status, body }` unchanged.
 */
export async function startWebCallSession(userId) {
  const profile = await getProfile(userId);
  // Same variable names as lookupCaller(), so one agent prompt serves phone and web calls.
  return createWebCallSession({
    authorized: 'true',
    user_id: String(profile.id ?? ''),
    caller_name: String(profile.name ?? ''),
    caller_role: String(profile.role ?? ''),
    warehouse_name: String(profile.warehouseName ?? ''),
    permissions: (profile.permissions ?? []).join(','),
    contact_number: toE164(profile.contact_number, { assumeIndia: true }),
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
    contact_number: recipientPhoneNumber,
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


// ---------------------------------------------------------------- execution webhook
//
// Bolna POSTs the execution object to our webhook on EVERY status change of a call (same `id`
// each time): queued -> initiated -> ringing -> in-progress -> call-disconnected -> completed ...
// Only `completed` carries transcript / summary / extracted_data / cost. The same URL may also get
// "pre-call" webhooks: status `in-progress` plus extra custom fields. We keep ONE audit entry per
// execution (kind "webhook", action "post_call"), updated in place on each delivery, and a
// separate "pre_call" entry for custom-field deliveries.

/** Statuses after which Bolna sends nothing more for the call. */
const TERMINAL_STATUSES = new Set(['completed', 'no-answer', 'busy', 'failed', 'canceled', 'stopped', 'error', 'balance-low']);
/** Terminal statuses that count as a failed call in the audit trail. */
const FAILURE_STATUSES = new Set(['failed', 'error', 'balance-low']);
/** Delivery order of the non-terminal statuses (later is "more advanced"). */
const NON_TERMINAL_ORDER = ['scheduled', 'queued', 'initiated', 'ringing', 'in-progress', 'call-disconnected'];
const MAX_STATUS_HISTORY = 20;
/** Entry meta keys we manage ourselves (not merged like the payload-derived fields). */
const AUDIT_ONLY_KEYS = ['executionId', 'status', 'statusHistory', 'deliveryCount', 'receivedAt', 'lastReceivedAt'];
const MAX_CUSTOM_FIELDS = 30;
const MAX_CUSTOM_VALUE_CHARS = 1000;

/**
 * Top-level keys of a standard Bolna execution object (plus the id aliases we accept). Any other
 * top-level key on an `in-progress` delivery means it is a pre-call webhook with custom fields.
 */
const KNOWN_EXECUTION_KEYS = new Set([
  'id', 'execution_id', 'executionId', 'run_id', 'call_id',
  'agent_id', 'agentId', 'batch_id', 'campaign_id', 'status', 'call_status', 'smart_status',
  'conversation_time', 'conversation_duration', 'duration', 'total_cost', 'cost_breakdown', 'usage_breakdown',
  'transcript', 'transcription', 'summary', 'extracted_data', 'extractedData', 'extractions',
  'error_message', 'termination_reason', 'answered_by_voice_mail',
  'user_number', 'agent_number', 'provider', 'request_sid',
  'created_at', 'updated_at', 'scheduled_at', 'initiated_at', 'rescheduled_at', 'deleted',
  'retry_count', 'retry_history', 'retry_config', 'workflow_retries', 'rescheduled',
  'telephony_data', 'context_details', 'transfer_call_data', 'latency_data', 'batch_run_details',
  'tool_call_logs', 'agent_context_details', 'agent_version_id',
]);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** First present (not undefined / null / '') value among `keys` of `obj`. */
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

const toNumber = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

const toText = (v) => (v === undefined || v === null ? null : String(v));

/** "In-Progress" / "in_progress" -> "in-progress". */
const normalizeStatus = (v) => {
  const s = String(v ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  return s || null;
};

/** Higher = more final. completed > other terminal > non-terminal (by delivery order) > unknown/none. */
function statusRank(status) {
  if (!status) return 0;
  if (status === 'completed') return 100;
  if (TERMINAL_STATUSES.has(status)) return 50;
  const i = NON_TERMINAL_ORDER.indexOf(status);
  return i === -1 ? 5 : i + 1;
}

/** Truncates a long custom-field value for storage. */
function shrink(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text !== undefined && text.length > MAX_CUSTOM_VALUE_CHARS ? `${text.slice(0, MAX_CUSTOM_VALUE_CHARS)}…` : value;
}

/**
 * Pulls the fields we audit out of a Bolna execution webhook body.
 * Returns `{ executionId, kind: 'post_call' | 'pre_call', status, customFields, callerPhone, fields }`
 * where `fields` holds the values stored in the audit entry's meta (null = not present in this delivery).
 */
export function parsePostCallPayload(body = {}) {
  const b = isObject(body) ? body : {};
  const telephony = isObject(parseMaybeJson(b.telephony_data)) ? parseMaybeJson(b.telephony_data) : {};
  const context = isObject(parseMaybeJson(b.context_details)) ? parseMaybeJson(b.context_details) : {};

  const executionId = pick(b, 'id', 'execution_id', 'executionId', 'run_id');
  const status = normalizeStatus(pick(b, 'status', 'call_status'));

  const transcriptRaw = pick(b, 'transcript', 'transcription');
  let transcript = transcriptRaw === undefined ? null : typeof transcriptRaw === 'string' ? transcriptRaw : JSON.stringify(transcriptRaw);
  let transcriptTruncated = false;
  if (transcript && transcript.length > MAX_TRANSCRIPT_CHARS) {
    transcript = transcript.slice(0, MAX_TRANSCRIPT_CHARS);
    transcriptTruncated = true;
  }

  const callType = toText(pick(telephony, 'call_type'))?.toLowerCase() ?? null;
  const fromNumber = toText(pick(telephony, 'from_number'));
  const toNumberValue = toText(pick(telephony, 'to_number'));
  const recipient = toText(pick(context, 'recipient_phone_number'));
  const userNumber = toText(pick(b, 'user_number'));
  const agentNumber = toText(pick(b, 'agent_number'));

  // Who is on the other end: inbound -> the caller (from), outbound -> the recipient (to).
  const candidates =
    callType === 'inbound'
      ? [fromNumber, userNumber]
      : callType === 'outbound'
        ? [toNumberValue, recipient, userNumber]
        : [userNumber, recipient, toText(pick(b, 'contact_number', 'recipient_phone_number'))];
  const callerPhone = candidates.map((c) => normalizePhone(c)).find(Boolean) || null;

  const customKeys = Object.keys(b).filter((k) => !KNOWN_EXECUTION_KEYS.has(k));
  const customFields = {};
  for (const k of customKeys.slice(0, MAX_CUSTOM_FIELDS)) customFields[k] = shrink(b[k]);

  const extracted = parseMaybeJson(pick(b, 'extracted_data', 'extractedData', 'extractions'));

  return {
    executionId: executionId === undefined ? null : String(executionId),
    kind: status === 'in-progress' && customKeys.length > 0 ? 'pre_call' : 'post_call',
    status,
    customFields,
    callerPhone,
    fields: {
      agentId: toText(pick(b, 'agent_id', 'agentId')),
      terminationReason: toText(pick(b, 'termination_reason')),
      errorMessage: toText(pick(b, 'error_message')),
      durationSec: toNumber(pick(b, 'conversation_duration')) ?? toNumber(pick(telephony, 'duration')),
      totalCostCents: toNumber(pick(b, 'total_cost')),
      summary: toText(pick(b, 'summary')),
      extractedData: extracted,
      transcript,
      transcriptTruncated,
      callType,
      fromNumber,
      toNumber: toNumberValue,
      recipientPhoneNumber: recipient,
      userNumber,
      agentNumber,
      recordingUrl: toText(pick(telephony, 'recording_url')),
      hangupBy: toText(pick(telephony, 'hangup_by')),
      hangupReason: toText(pick(telephony, 'hangup_reason')),
    },
  };
}

const isEmpty = (v) =>
  v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || (isObject(v) && Object.keys(v).length === 0);

/**
 * Merges a new delivery into the stored fields.
 *  - incoming status ranks at least as high as the stored one: its non-empty values overwrite;
 *  - incoming ranks lower (e.g. a late `in-progress` after `completed`): it may only FILL fields
 *    that are still empty, never overwrite;
 *  - empty incoming values never erase stored ones.
 * `transcriptTruncated` always travels with the transcript it describes.
 */
function mergeFields(stored, incoming, incomingWins) {
  const out = { ...stored };
  for (const [key, value] of Object.entries(incoming)) {
    if (key === 'transcriptTruncated') continue;
    if (isEmpty(value)) continue;
    if (incomingWins || isEmpty(out[key])) {
      out[key] = value;
      if (key === 'transcript') out.transcriptTruncated = incoming.transcriptTruncated;
    }
  }
  if (out.transcriptTruncated === undefined) out.transcriptTruncated = false;
  return out;
}

/**
 * Records one webhook delivery. Atomic per execution: the lookup and the write happen inside the
 * metrics repository lock, so concurrent deliveries for one id always end up in a single entry.
 * Resolves `{ executionId, status, action: 'post_call'|'pre_call', created }` where `status` is the
 * entry's effective (most final) status after this delivery.
 */
export async function recordPostCall(parsed) {
  const { executionId, kind, status, customFields, callerPhone, fields } = parsed;
  const now = new Date().toISOString();
  const match = (m) => m.kind === 'webhook' && m.action === kind && m.meta?.executionId === executionId;

  const { record, created } = await upsertMetric(match, (existing) => {
    const old = existing?.meta ?? {};

    if (kind === 'pre_call') {
      return {
        kind: 'webhook',
        action: 'pre_call',
        callerPhone: callerPhone ?? existing?.callerPhone ?? null,
        success: true,
        meta: {
          executionId,
          status,
          agentId: fields.agentId ?? old.agentId ?? null,
          customFields: { ...(old.customFields ?? {}), ...customFields },
          deliveryCount: (old.deliveryCount ?? 0) + 1,
          receivedAt: old.receivedAt ?? now,
          lastReceivedAt: now,
        },
      };
    }

    const oldStatus = old.status ?? null;
    const incomingWins = !existing || statusRank(status) >= statusRank(oldStatus);
    const storedFields = { ...old };
    for (const key of AUDIT_ONLY_KEYS) delete storedFields[key];
    const merged = mergeFields(storedFields, fields, incomingWins);
    const finalStatus = incomingWins ? (status ?? oldStatus) : oldStatus;

    const history = Array.isArray(old.statusHistory) ? [...old.statusHistory] : [];
    if (status && history[history.length - 1]?.status !== status) history.push({ status, receivedAt: now });

    return {
      kind: 'webhook',
      action: 'post_call',
      callerPhone: incomingWins ? (callerPhone ?? existing?.callerPhone ?? null) : (existing?.callerPhone ?? callerPhone ?? null),
      success: !FAILURE_STATUSES.has(finalStatus),
      meta: {
        executionId,
        status: finalStatus,
        ...merged,
        statusHistory: history.slice(-MAX_STATUS_HISTORY),
        deliveryCount: (old.deliveryCount ?? 0) + 1,
        receivedAt: old.receivedAt ?? now,
        lastReceivedAt: now,
      },
    };
  });

  return { executionId, status: record.meta.status ?? null, action: kind, created };
}
