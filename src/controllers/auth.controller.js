import * as authService from '../services/auth.service.js';
import { requireFields } from '../utils/validate.js';
import { badRequest } from '../utils/AppError.js';

/**
 * POST /api/auth/login { phone, pin } -> { success, token, user }
 * phone is matched by its last 10 digits; pin is 4-6 digits. Every credential failure is the same
 * 401 "Invalid phone or PIN"; too many failures -> 429 with Retry-After.
 */
export async function login(req, res) {
  const body = requireFields(req.body, ['phone', 'pin']);
  if (typeof body.phone !== 'string' || (typeof body.pin !== 'string' && typeof body.pin !== 'number')) {
    throw badRequest('phone must be a string and pin a string of digits');
  }
  const { token, user } = await authService.login(body.phone, String(body.pin), { ip: req.ip ?? null });
  res.json({ success: true, token, user });
}

/** GET /api/auth/me -> { success, data: profile } (fresh from staff_users.json, no pin_hash, + permissions) */
export async function me(req, res) {
  const profile = await authService.getProfile(req.user.id);
  res.json({ success: true, data: profile });
}
