import { timingSafeEqual, createHash } from 'node:crypto';
import { env } from '../config/env.js';
import { unauthorized } from '../utils/AppError.js';
import { findByPhone, toPublicUser } from '../models/user.model.js';
import { normalizePhone } from '../utils/phone.js';

/** Constant-time compare that is safe for different lengths (compares SHA-256 digests). */
function safeEqual(a, b) {
  const da = createHash('sha256').update(String(a)).digest();
  const db = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(da, db) && String(a).length === String(b).length;
}

function hasValidSecret(req) {
  const provided = req.get('x-bolna-secret');
  return typeof provided === 'string' && provided.length > 0 && safeEqual(provided, env.BOLNA_WEBHOOK_SECRET);
}

function readCallerPhone(req) {
  const pick = (src) => src?.contact_number ?? src?.callerPhone;
  const raw = pick(req.body) ?? pick(req.query);
  return raw === undefined || raw === null ? '' : String(raw);
}

/** Only checks the `x-bolna-secret` header (e.g. webhooks without a caller). 401 if wrong. */
export function verifyBolnaSecretOnly(req, _res, next) {
  if (!hasValidSecret(req)) return next(unauthorized('Invalid Bolna secret'));
  return next();
}

/**
 * Checks `x-bolna-secret`, then resolves the caller from `contact_number` / `callerPhone`
 * (req.body first, then req.query) against users.json. Sets:
 *   req.caller = { authorized, phone, user (no passwordHash) | null, role, permissions }
 * Unknown / missing / inactive phone is NOT a 401: authorized=false, role=null, permissions=[]
 * so tool controllers can answer politely via toolReply().
 */
export async function verifyBolnaAuth(req, _res, next) {
  if (!hasValidSecret(req)) return next(unauthorized('Invalid Bolna secret'));

  const rawPhone = readCallerPhone(req);
  const phone = normalizePhone(rawPhone);
  const user = phone ? await findByPhone(phone) : null;
  const active = Boolean(user && user.active);

  req.caller = {
    authorized: active,
    phone: phone || null,
    user: active ? toPublicUser(user) : null,
    role: active ? user.role : null,
    permissions: active ? [...(user.permissions ?? [])] : [],
  };
  return next();
}
