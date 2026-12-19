import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';
import { normalizePhone } from '../utils/phone.js';

/**
 * customers.json (mirrors the existing PostgreSQL table; do not add columns):
 *   { id uuid, name, phone, email, gstin, address, overdue_balance numeric text, created_at }
 * The customer's state is derived from the first two digits of its GSTIN (utils/gst.js).
 */
export const CustomerModel = new JsonRepository(stubPath('customers.json'));

export const CUSTOMER_COLUMNS = Object.freeze(['id', 'name', 'phone', 'email', 'gstin', 'address', 'overdue_balance', 'created_at']);

export const findById = (id) => CustomerModel.findOne((c) => c.id === id);

export const findByPhone = (phone) => {
  const wanted = normalizePhone(phone);
  if (!wanted) return Promise.resolve(null);
  return CustomerModel.findOne((c) => normalizePhone(c.phone) === wanted);
};

export default CustomerModel;
