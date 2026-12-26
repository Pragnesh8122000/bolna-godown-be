import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env, isProduction } from '../config/env.js';
import { DEMO_PIN, permissionsForRole } from '../config/constants.js';
import { StaffUserModel, findByPhone, findById, toPublicUser } from '../models/staffUser.model.js';
import { tooManyRequests, unauthorized } from '../utils/AppError.js';
import { normalizePhone } from '../utils/phone.js';
import { blockedFor, recordFailure, recordSuccess } from '../utils/loginLimiter.js';
import { logger } from '../utils/logger.js';

const INVALID_CREDENTIALS = 'Invalid phone or PIN';
const PIN_PATTERN = /^\d{4,6}$/;
/** A real bcrypt hash ($2a$/$2b$/$2y$, cost, 53 chars of salt + digest). */
export const BCRYPT_HASH = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;
// Compared against when the phone is unknown (or its pin_hash is not usable), so timing does not
// reveal which phones are registered.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-pin', 10);

export const isBcryptHash = (value) => typeof value === 'string' && BCRYPT_HASH.test(value);

/** JWT payload: { id, role, permissions (from role), warehouse_name }. */
export function signToken(user) {
  const payload = {
    id: user.id,
    role: user.role,
    permissions: permissionsForRole(user.role),
    warehouse_name: user.warehouse_name,
  };
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN });
}

/**
 * Phone + PIN login. Resolves `{ token, user }` (user without pin_hash) or throws:
 *   401 "Invalid phone or PIN" for every credential failure (unknown phone, bad PIN format,
 *       wrong PIN, unusable hash), always after one bcrypt compare;
 *   429 with Retry-After when the phone or the client IP has too many recent failures.
 */
export async function login(phone, pin, { ip = null } = {}) {
  const phoneKey = normalizePhone(phone) || null;
  const keys = { phone: phoneKey, ip };
  const wait = blockedFor(keys);
  if (wait > 0) throw tooManyRequests('Too many failed login attempts. Please try again later.', wait);
  // Count the attempt before the first `await`, so requests arriving together cannot all pass the
  // check above. A successful login takes it back.
  recordFailure(keys);

  const pinText = typeof pin === 'string' ? pin.trim() : '';
  const user = phoneKey && phoneKey.length === 10 ? await findByPhone(phoneKey) : null;
  const usableHash = user && isBcryptHash(user.pin_hash) ? user.pin_hash : null;
  const ok = await bcrypt.compare(PIN_PATTERN.test(pinText) ? pinText : 'x', usableHash ?? DUMMY_HASH);

  if (!user || !usableHash || !PIN_PATTERN.test(pinText) || !ok) {
    throw unauthorized(INVALID_CREDENTIALS);
  }
  recordSuccess(keys);
  return { token: signToken(user), user: toPublicUser(user) };
}

/** Fresh profile from staff_users.json (never includes pin_hash; adds permissions). 401 if missing. */
export async function getProfile(userId) {
  const user = await findById(userId);
  if (!user) throw unauthorized('User no longer exists');
  return toPublicUser(user);
}

/** PIN to seed for a row: the digits of a "$2b$10$demoHash1234"-style placeholder, else DEMO_PIN. */
export function demoPinFor(pinHash) {
  const match = /demoHash(\d{4,6})(?!\d)/.exec(String(pinHash ?? ''));
  return match ? match[1] : DEMO_PIN;
}

/**
 * Dev/demo helper (no-op when NODE_ENV=production): every staff row whose pin_hash is empty or not
 * a real bcrypt hash gets a hashed demo PIN (the placeholder's digits, else DEMO_PIN).
 * Resolves to the number of rows seeded.
 */
export async function seedDemoPins() {
  if (isProduction) return 0;
  const before = await StaffUserModel.findAll();
  const todo = before.filter((u) => !isBcryptHash(u.pin_hash));
  if (todo.length === 0) return 0;

  const hashes = new Map();
  for (const user of todo) hashes.set(user.id, { pin: demoPinFor(user.pin_hash), hash: await bcrypt.hash(demoPinFor(user.pin_hash), 10) });

  const seeded = await StaffUserModel.mutate((users) => {
    const done = [];
    for (const user of users) {
      const entry = hashes.get(user.id);
      // Re-check under the lock: never overwrite a real hash written meanwhile.
      if (entry && !isBcryptHash(user.pin_hash)) {
        user.pin_hash = entry.hash;
        done.push({ phone: user.phone, pin: entry.pin });
      }
    }
    return { items: users, result: done };
  });
  for (const { phone, pin } of seeded) {
    // Only reachable outside production; still, keep the PIN out of any production log.
    logger.info(isProduction ? `${phone}: seeded demo PIN` : `${phone}: seeded demo PIN (PIN ${pin})`);
  }
  return seeded.length;
}
