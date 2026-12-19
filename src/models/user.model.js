import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';
import { normalizePhone } from '../utils/phone.js';

/** users.json: { id, name, email, passwordHash, role, permissions[], warehouseName, contact_number, active } */
export const UserModel = new JsonRepository(stubPath('users.json'));

/** Case-insensitive email lookup. Includes passwordHash — strip it before returning to clients. */
export const findByEmail = (email) => {
  const wanted = String(email ?? '').trim().toLowerCase();
  if (!wanted) return Promise.resolve(null);
  return UserModel.findOne((u) => String(u.email).toLowerCase() === wanted);
};

/** Phone lookup on contact_number using normalizePhone (last 10 digits). */
export const findByPhone = (phone) => {
  const wanted = normalizePhone(phone);
  if (!wanted) return Promise.resolve(null);
  return UserModel.findOne((u) => normalizePhone(u.contact_number) === wanted);
};

export const findById = (id) => UserModel.findOne((u) => u.id === id);

/** Copy of a user without passwordHash (safe for API responses / req.caller). */
export const toPublicUser = (user) => {
  if (!user) return null;
  const { passwordHash, ...rest } = user;
  return rest;
};

export default UserModel;
