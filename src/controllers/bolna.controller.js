import * as bolnaService from '../services/bolna.service.js';
import { badRequest } from '../utils/AppError.js';
import { requireFields } from '../utils/validate.js';

/** GET /api/bolna/caller-lookup?contact_number= -> flat string map (not wrapped). Always 200. */
export async function callerLookup(req, res) {
  const raw = req.query?.contact_number;
  const number = typeof raw === 'string' ? raw : '';
  res.json(await bolnaService.lookupCaller(number));
}

/**
 * POST /api/bolna/web-call-session -> THIN PROXY of Bolna's POST /web-call/session.
 * Bolna's body and HTTP status are returned unchanged (NOT wrapped in { success, data }), because
 * the @bolna/web-call browser SDK reads them directly: the session JSON on 2xx, and e.g. a 429
 * (-> "at_capacity") or 400 as-is. Our own failures (401 no JWT, 503 not configured, 502/504
 * network or timeout) keep the usual `{ success:false, error }` shape. The request body is ignored:
 * the agent's user_data comes only from the logged-in user's server-side profile.
 */
export async function webCallSession(req, res) {
  const { status, body } = await bolnaService.startWebCallSession(req.user.id);
  res.status(status);
  if (body === null || body === undefined) return res.end();
  return typeof body === 'string' ? res.type('text/plain').send(body) : res.json(body);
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

/**
 * POST /api/bolna/post-call-webhook (Bolna execution webhook, sent on EVERY status change of a call)
 * -> 200 { success, data: { execution_id, status, action: 'post_call'|'pre_call', created } }
 */
export async function postCallWebhook(req, res) {
  const parsed = bolnaService.parsePostCallPayload(req.body);
  if (!parsed.execution_id) throw badRequest('Execution id is required (id)');
  const data = await bolnaService.recordPostCall(parsed);
  res.json({ success: true, data });
}
