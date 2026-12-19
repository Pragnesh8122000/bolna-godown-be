import { timingSafeEqual, createHash } from 'node:crypto';
import { env } from '../config/env.js';
import { unauthorized } from '../utils/AppError.js';
import { findByPhone, toPublicUser } from '../models/staffUser.model.js';
import { permissionsForRole } from '../config/constants.js';
import { normalizePhone } from '../utils/phone.js';
import { cleanToolBody } from '../utils/toolInput.js';

/** Constant-time compare that is safe for different lengths (compares SHA-256 digests). */
function safeEqual(a, b) {
  const da = createHash('sha256').update(String(a)).digest();
  const db = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(da, db) && String(a).length === String(b).length;
}

/** Token of an `Authorization: Bearer <token>` header (scheme case-insensitive, trimmed), or ''. */
function bearerToken(req) {
  const header = req.get('authorization');
  if (typeof header !== 'string') return '';
  const match = /^\s*Bearer\s+(\S.*?)\s*$/i.exec(header);
  return match ? match[1] : '';
}

/**
 * The shared secret may arrive as `x-bolna-secret: <secret>` (custom functions / webhooks) or as
 * `Authorization: Bearer <secret>` (the only option Bolna's inbound caller lookup offers).
 * Both are compared in constant time against BOLNA_WEBHOOK_SECRET. Never read from the query string.
 */
function hasValidSecret(req) {
  const candidates = [req.get('x-bolna-secret'), bearerToken(req)];
  let ok = false;
  for (const candidate of candidates) {
    // No short-circuit: evaluate every candidate so timing does not reveal which header matched.
    if (typeof candidate === 'string' && candidate.length > 0 && safeEqual(candidate, env.BOLNA_WEBHOOK_SECRET)) ok = true;
  }
  return ok;
}

function readCallerPhone(req) {
  // contact_number is what Bolna sends; caller_phone / callerPhone are accepted aliases.
  const pick = (src) => src?.contact_number ?? src?.caller_phone ?? src?.callerPhone;
  const raw = pick(req.body) ?? pick(req.query);
  return raw === undefined || raw === null ? '' : String(raw);
}

/** Only checks the shared secret (x-bolna-secret or Bearer; e.g. webhooks, caller lookup). 401 if wrong. */
export function verifyBolnaSecretOnly(req, _res, next) {
  if (!hasValidSecret(req)) return next(unauthorized('Invalid Bolna secret'));
  return next();
}

/**
 * Checks the shared secret (`x-bolna-secret` or `Authorization: Bearer`), then resolves the caller from
 * `contact_number` (aliases `caller_phone`, `callerPhone`; req.body first, then req.query) against
 * staff_users.phone (last 10 digits). Sets:
 *   req.caller = { authorized, phone, user (no pin_hash) | null, role, permissions (from role) }
 * Unknown / missing phone is NOT a 401: authorized=false, role=null, permissions=[]
 * so tool controllers can answer politely via toolReply().
 */
export async function verifyBolnaAuth(req, _res, next) {
  if (!hasValidSecret(req)) return next(unauthorized('Invalid Bolna secret'));

  const rawPhone = readCallerPhone(req);
  const phone = normalizePhone(rawPhone);
  const user = phone ? await findByPhone(phone) : null;

  req.caller = {
    authorized: Boolean(user),
    phone: phone || null,
    user: user ? toPublicUser(user) : null,
    role: user ? user.role : null,
    permissions: user ? permissionsForRole(user.role) : [],
  };
  return next();
}

/**
 * Replaces req.body with a cleaned copy (see utils/toolInput.js): "None" / "null" / "" / unfilled
 * "%(name)s" placeholders become missing. Mount BEFORE verifyBolnaAuth on every /api/tools route
 * so caller resolution also sees clean values.
 */
export function cleanToolInput(req, _res, next) {
  req.body = cleanToolBody(req.body);
  next();
}
