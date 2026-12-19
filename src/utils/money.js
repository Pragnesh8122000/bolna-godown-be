/**
 * Money and percentages are stored and returned as numeric TEXT with exactly two decimals
 * ("1200.00", "5.00"), the way the PostgreSQL driver returns `numeric`. All arithmetic happens in
 * integer paise (or basis points for percentages) so no floating-point error ever reaches a total.
 *
 *   toPaise("1200.50") -> 120050      toPaise(1200.5) -> 120050
 *   paiseToText(120050) -> "1200.50"  toMoneyText(5) -> "5.00"
 *   gstPaise(600000, "5.00") -> 30000
 */

const MONEY_TEXT = /^-?\d+(?:\.\d+)?$/;
/** Accepted on input: non-negative, at most two decimals. */
const MONEY_INPUT_TEXT = /^\d+(?:\.\d{1,2})?$/;

/**
 * Numeric text or number -> integer paise. Text is parsed digit by digit (no float), extra
 * decimals are rounded half-up. Throws TypeError for anything that is not a finite number.
 */
export function toPaise(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`Not a money value: ${value}`);
    // toPrecision(15) strips binary noise (1.005 * 100 = 100.49999999999999 -> 100.5).
    return Math.round(Number((value * 100).toPrecision(15)));
  }
  if (typeof value === 'bigint') return Number(value) * 100;
  const text = String(value ?? '').trim();
  if (!MONEY_TEXT.test(text)) throw new TypeError(`Not a money value: ${JSON.stringify(value)}`);
  const negative = text.startsWith('-');
  const [whole, frac = ''] = text.replace('-', '').split('.');
  let paise = Number(whole) * 100 + Number(frac.padEnd(2, '0').slice(0, 2));
  if (frac.length > 2 && Number(frac[2]) >= 5) paise += 1;
  return negative ? -paise : paise;
}

/** Integer paise -> "1234.50" (always two decimals, "-" for negatives). */
export function paiseToText(paise) {
  const n = Math.round(Number(paise) || 0);
  const abs = Math.abs(n);
  return `${n < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Any money value (number or numeric text) -> canonical text, e.g. 5 -> "5.00". */
export const toMoneyText = (value) => paiseToText(toPaise(value));

/** True for a number / numeric string >= 0 with at most two decimals (what the API accepts). */
export function isMoneyInput(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
  return typeof value === 'string' && MONEY_INPUT_TEXT.test(value.trim());
}

/** Sum of money values -> integer paise. */
export const sumPaise = (values) => values.reduce((sum, v) => sum + toPaise(v), 0);

/** Percentage ("5.00" or 5) -> basis points (500). */
export const toBasisPoints = (percent) => toPaise(percent);

/** GST on a taxable amount in paise, rounded half-up to the paisa (exact integer math). */
export function gstPaise(taxablePaise, gstPercent) {
  return Math.round((taxablePaise * toBasisPoints(gstPercent)) / 10000);
}

/** "₹12,500.00" (Indian digit grouping) for warnings and logs. */
export function formatRupees(value) {
  return `₹${formatIndianNumber(value)}`;
}

/** Indian digit grouping with 2 decimals, e.g. "1234567.5" -> "12,34,567.50". */
export function formatIndianNumber(value) {
  const n = toPaise(value ?? 0);
  const abs = Math.abs(n);
  const rupees = String(Math.floor(abs / 100));
  const paise = String(abs % 100).padStart(2, '0');
  const last3 = rupees.slice(-3);
  const rest = rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${n < 0 ? '-' : ''}${rest ? `${rest},${last3}` : last3}.${paise}`;
}
