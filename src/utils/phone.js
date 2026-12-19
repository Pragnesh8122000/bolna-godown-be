/**
 * Normalise a phone number for comparison: digits only, last 10 digits.
 * `+910000000001`, `0000000001` and `910000000001` all become `0000000001`.
 * Returns '' for empty / non-numeric input.
 */
export function normalizePhone(value) {
  if (value === null || value === undefined) return '';
  const digits = String(value).replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/** True when both numbers normalise to the same non-empty value. */
export function phonesMatch(a, b) {
  const na = normalizePhone(a);
  return na.length > 0 && na === normalizePhone(b);
}
