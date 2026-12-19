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

/**
 * E.164-style string: "+" followed by the digits of `value`, or '' when there are no digits.
 * A `+` that was decoded to a space by a query string (" 910000000001") still works, since only
 * digits are kept. With `{ assumeIndia: true }`, bare 10-digit (or 0-prefixed 11-digit) numbers
 * get the +91 country code; use that for numbers we stored ourselves, not for caller input.
 */
export function toE164(value, { assumeIndia = false } = {}) {
  if (value === null || value === undefined) return '';
  const digits = String(value).replace(/\D/g, '');
  if (!digits) return '';
  if (assumeIndia && !/^\s*\+/.test(String(value))) {
    if (digits.length === 10) return `+91${digits}`;
    if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  }
  return `+${digits}`;
}
