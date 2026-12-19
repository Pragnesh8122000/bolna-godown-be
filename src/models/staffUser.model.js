import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';
import { normalizePhone } from '../utils/phone.js';
import { permissionsForRole } from '../config/constants.js';

/**
 * staff_users.json (mirrors the existing PostgreSQL table; do not add columns):
 *   { id uuid, phone E.164 text, name, role, pin_hash, warehouse_name, created_at }
 * Permissions are derived from `role` in code (ROLE_PERMISSIONS). Every row is an active user.
 */
export const StaffUserModel = new JsonRepository(stubPath('staff_users.json'));

export const STAFF_USER_COLUMNS = Object.freeze(['id', 'phone', 'name', 'role', 'pin_hash', 'warehouse_name', 'created_at']);

/** Phone lookup by the last 10 digits (normalizePhone). Includes pin_hash: strip before returning to clients. */
export const findByPhone = (phone) => {
  const wanted = normalizePhone(phone);
  if (!wanted) return Promise.resolve(null);
  return StaffUserModel.findOne((u) => normalizePhone(u.phone) === wanted);
};

export const findById = (id) => StaffUserModel.findOne((u) => u.id === id);

/** API-safe copy: the row without pin_hash, plus the computed `permissions` of its role. */
export const toPublicUser = (user) => {
  if (!user) return null;
  const { pin_hash: _omit, ...rest } = user;
  return { ...rest, permissions: permissionsForRole(user.role) };
};

export default StaffUserModel;
