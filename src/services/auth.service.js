import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env, isProduction } from '../config/env.js';
import { DEMO_PASSWORD } from '../config/constants.js';
import { UserModel, findByEmail, findById, toPublicUser } from '../models/user.model.js';
import { unauthorized } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

const INVALID_CREDENTIALS = 'Invalid email or password';
// Compared against when the user doesn't exist, so timing doesn't reveal valid emails.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

/** JWT payload: { id, role, permissions, warehouseName }. */
export function signToken(user) {
  const payload = {
    id: user.id,
    role: user.role,
    permissions: user.permissions ?? [],
    warehouseName: user.warehouseName,
  };
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN });
}

/** Verifies credentials. Resolves `{ token, user }` (user without passwordHash) or throws 401. */
export async function login(email, password) {
  const user = await findByEmail(email);
  const hash = user?.passwordHash || DUMMY_HASH;
  const ok = await bcrypt.compare(String(password ?? ''), hash);
  if (!user || !user.passwordHash || !ok || !user.active) {
    throw unauthorized(INVALID_CREDENTIALS);
  }
  return { token: signToken(user), user: toPublicUser(user) };
}

/** Fresh profile from users.json (never includes passwordHash). 401 if missing or inactive. */
export async function getProfile(userId) {
  const user = await findById(userId);
  if (!user) throw unauthorized('User no longer exists');
  if (!user.active) throw unauthorized('Account is inactive');
  return toPublicUser(user);
}

/**
 * Dev/demo helper: hashes DEMO_PASSWORD for every user whose passwordHash is empty.
 * No-op in production. Resolves to the number of users seeded.
 */
export async function seedDemoPasswords() {
  if (isProduction) return 0;
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const seeded = await UserModel.mutate((users) => {
    let count = 0;
    for (const user of users) {
      if (!user.passwordHash) {
        user.passwordHash = hash;
        count += 1;
      }
    }
    return { items: users, result: count };
  });
  if (seeded > 0) logger.info(`Seeded demo password for ${seeded} user(s)`);
  return seeded;
}
