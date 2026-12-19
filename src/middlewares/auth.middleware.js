import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { unauthorized } from '../utils/AppError.js';

/**
 * Requires `Authorization: Bearer <jwt>`.
 * Sets `req.user = { id, role, permissions: string[], warehouse_name }` (from the token payload).
 */
export function authenticate(req, _res, next) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (!/^Bearer$/i.test(scheme || '') || !token) {
    return next(unauthorized('Authentication required'));
  }
  try {
    const payload = jwt.verify(token.trim(), env.JWT_SECRET);
    req.user = {
      id: payload.id,
      role: payload.role,
      permissions: Array.isArray(payload.permissions) ? payload.permissions : [],
      warehouse_name: payload.warehouse_name ?? null,
    };
    return next();
  } catch (err) {
    return next(unauthorized(err.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token'));
  }
}

export default authenticate;
