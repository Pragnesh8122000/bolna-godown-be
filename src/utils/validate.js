import { badRequest } from './AppError.js';

const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/** Throws 400 listing every missing / blank field. */
export function requireFields(obj, fields) {
  const source = obj ?? {};
  const missing = fields.filter((f) => isBlank(source[f]));
  if (missing.length > 0) {
    throw badRequest(`Missing required field(s): ${missing.join(', ')}`, { missing });
  }
  return source;
}

/** Parses an integer > 0 (accepts numeric strings). Throws 400 otherwise. */
export function toPositiveInt(value, fieldName = 'value') {
  const num = typeof value === 'string' ? Number(value.trim()) : Number(value);
  if (isBlank(value) || !Number.isInteger(num) || num <= 0) {
    throw badRequest(`${fieldName} must be a positive whole number`);
  }
  return num;
}

/** Parses a finite number >= 0 (accepts numeric strings). Throws 400 otherwise. */
export function toNonNegativeNumber(value, fieldName = 'value') {
  const num = typeof value === 'string' ? Number(value.trim()) : Number(value);
  if (isBlank(value) || !Number.isFinite(num) || num < 0) {
    throw badRequest(`${fieldName} must be a number greater than or equal to 0`);
  }
  return num;
}
