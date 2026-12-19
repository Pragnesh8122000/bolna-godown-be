import { JsonRepository } from './JsonRepository.js';
import { stubPath } from './paths.js';
import { normalizePhone } from '../utils/phone.js';

/** customers.json: { id, name, gstin, phone, email, address, state, stateCode, overdueBalance, creditLimit } */
export const CustomerModel = new JsonRepository(stubPath('customers.json'));

export const findById = (id) => CustomerModel.findOne((c) => c.id === id);

export const findByPhone = (phone) => {
  const wanted = normalizePhone(phone);
  if (!wanted) return Promise.resolve(null);
  return CustomerModel.findOne((c) => normalizePhone(c.phone) === wanted);
};

export default CustomerModel;
