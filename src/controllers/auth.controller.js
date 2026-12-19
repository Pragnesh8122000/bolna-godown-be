import * as authService from '../services/auth.service.js';
import { requireFields } from '../utils/validate.js';
import { badRequest } from '../utils/AppError.js';

/** POST /api/auth/login { email, password } -> { success, token, user } */
export async function login(req, res) {
  const body = requireFields(req.body, ['email', 'password']);
  if (typeof body.email !== 'string' || typeof body.password !== 'string') {
    throw badRequest('email and password must be strings');
  }
  const { token, user } = await authService.login(body.email, body.password);
  res.json({ success: true, token, user });
}

/** GET /api/auth/me -> { success, data: profile } (fresh from users.json, no passwordHash) */
export async function me(req, res) {
  const profile = await authService.getProfile(req.user.id);
  res.json({ success: true, data: profile });
}
