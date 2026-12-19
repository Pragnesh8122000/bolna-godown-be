import { timingSafeEqual, createHash } from 'node:crypto';
import * as bolnaService from '../services/bolna.service.js';
import { badRequest } from '../utils/AppError.js';
import { requireFields } from '../utils/validate.js';
import { env } from '../config/env.js';

const sha = (v) => createHash('sha256').update(String(v)).digest();

/**
 * Fallback for Bolna's inbound lookup, which may not support custom headers: when no
 * `x-bolna-secret` header is sent, accept `?secret=` (constant-time compare) and hand it to the
 * normal verifyBolnaSecretOnly check by setting the header. Wrong secrets are still rejected there.
 */
export function acceptSecretFromQuery(req, _res, next) {
  const q = req.query?.secret;
  if (!req.get('x-bolna-secret') && typeof q === 'string' && q.length > 0) {
    const ok = timingSafeEqual(sha(q), sha(env.BOLNA_WEBHOOK_SECRET)) && q.length === env.BOLNA_WEBHOOK_SECRET.length;
    // Only promote a correct secret; a wrong one leaves the header absent -> 401.
    if (ok) req.headers['x-bolna-secret'] = q;
  }
  next();
}

/** GET /api/bolna/caller-lookup?contact_number= -> flat string map (not wrapped). Always 200. */
export async function callerLookup(req, res) {
  const raw = req.query?.contact_number;
  const number = typeof raw === 'string' ? raw : '';
  res.json(await bolnaService.lookupCaller(number));
}

/** POST /api/bolna/web-call-session -> { success, data: <bolna payload> } */
export async function webCallSession(req, res) {
  const data = await bolnaService.startWebCallSession(req.user.id);
  res.json({ success: true, data });
}

/** POST /api/bolna/outbound-alert -> 202 { success, data: { call, alert } } */
export async function outboundAlert(req, res) {
  const body = req.body ?? {};
  const phone = body.recipient_phone_number ?? body.phone;
  requireFields({ recipient_phone_number: phone, alert_type: body.alert_type }, ['recipient_phone_number', 'alert_type']);
  if (!bolnaService.ALERT_TYPES.includes(body.alert_type)) {
    throw badRequest(`alert_type must be one of: ${bolnaService.ALERT_TYPES.join(', ')}`);
  }
  if (body.message !== undefined && body.message !== null && typeof body.message !== 'string') {
    throw badRequest('message must be a string');
  }
  if (body.sku !== undefined && body.sku !== null && typeof body.sku !== 'string') {
    throw badRequest('sku must be a string');
  }
  if (body.context !== undefined && body.context !== null && (typeof body.context !== 'object' || Array.isArray(body.context))) {
    throw badRequest('context must be an object');
  }
  if (body.alert_type === 'custom' && !String(body.message ?? '').trim()) {
    throw badRequest('message is required for a custom alert');
  }

  const data = await bolnaService.sendOutboundAlert({
    user: req.user,
    recipientPhone: phone,
    alertType: body.alert_type,
    message: body.message?.trim() || undefined,
    sku: body.sku?.trim() || undefined,
    context: body.context ?? undefined,
  });
  res.status(202).json({ success: true, data });
}

/** POST /api/bolna/post-call-webhook -> 200 { success, data: { executionId, logged | duplicate } } */
export async function postCallWebhook(req, res) {
  const parsed = bolnaService.parsePostCallPayload(req.body);
  if (!parsed.executionId) throw badRequest('execution_id is required');
  const data = await bolnaService.recordPostCall(parsed);
  res.json({ success: true, data });
}
