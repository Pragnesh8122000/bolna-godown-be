/**
 * Parses spoken / typed item lists such as "Basmati Rice 25kg x 5, 2 x toor dal and Sugar 50kg - 1"
 * into [{ item, qty }]. Dependency-free; used by the voice invoice tool when Bolna sends plain
 * text instead of a JSON array (custom-function params can only be strings / numbers / booleans).
 *
 * Lines are separated by commas, semicolons, newlines, or the word "and" (only where the text
 * before it is already a complete `item + quantity` line, so "Salt and Pepper x 2" stays whole).
 * Each line is one of:
 *   <item> x <qty>   <item> × <qty>   <item> * <qty>   <qty> x <item>   <qty> <item>
 *   <item> - <qty>   <item>: <qty>
 * <qty> is a positive whole number (digits, or the words one..twenty). Item names may contain
 * digits and "x" (e.g. "Basmati Rice 25kg", "Carton (48 x 100g)"): the quantity separator is
 * always the LAST "x <int>" at the very end of the line.
 */

/** A line that could not be understood; `line` is the offending text (for a spoken error). */
export class ItemParseError extends Error {
  constructor(line, reason = 'unparseable') {
    super(`Could not parse item line: ${line}`);
    this.name = 'ItemParseError';
    this.line = line;
    this.reason = reason;
  }
}

const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20,
};
const QTY = `(\\d+|${Object.keys(NUMBER_WORDS).join('|')})`;

// Patterns are tried in this order. Each returns [itemText, qtyText] via named groups.
const PATTERNS = [
  // <item> x 5 | <item> × 5 | <item>*5   (letter x needs whitespace before it: "Wax 5" is not a separator)
  new RegExp(`^(?<item>.*\\S)(?:\\s+x|\\s*[×*])\\s*(?<qty>${QTY})$`, 'i'),
  // 5 x <item> | 5x <item> | 5 × <item>
  new RegExp(`^(?<qty>${QTY})\\s*(?:x\\s+|[×*]\\s*)(?<item>\\S.*)$`, 'i'),
  // <item> - 5 | <item> – 5
  new RegExp(`^(?<item>.*\\S)(?:\\s+-|\\s*[–—])\\s*(?<qty>${QTY})$`, 'i'),
  // <item>: 5
  new RegExp(`^(?<item>.*\\S)\\s*:\\s*(?<qty>${QTY})$`, 'i'),
  // 5 <item>   ("500ml Oil" is not "500 ml Oil": the number must be a whole token)
  new RegExp(`^(?<qty>${QTY})\\s+(?<item>\\S.*)$`, 'i'),
];

const toQty = (text) => {
  const t = String(text).toLowerCase();
  return Object.hasOwn(NUMBER_WORDS, t) ? NUMBER_WORDS[t] : Number.parseInt(t, 10);
};

const tidy = (text) =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .replace(/^and\s+/i, '')
    .replace(/\s+and$/i, '')
    .trim();

/** One line -> { item, qty } or null when no pattern fits. Throws ItemParseError for qty 0 / empty item. */
function matchLine(rawLine) {
  const line = tidy(rawLine);
  if (!line) return null;
  for (const pattern of PATTERNS) {
    const m = pattern.exec(line);
    if (!m) continue;
    const item = tidy(m.groups.item);
    const qty = toQty(m.groups.qty);
    if (!item || /^\d+$/.test(item)) continue;
    if (!Number.isInteger(qty) || qty <= 0) throw new ItemParseError(line, 'quantity');
    return { item, qty };
  }
  return null;
}

/** Splits one hard-separated chunk on " and ", but only after a complete `item + qty` line. */
function splitOnAnd(chunk) {
  const pieces = chunk.split(/\s+and\s+/i);
  const lines = [];
  let current = '';
  for (const piece of pieces) {
    current = current ? `${current} and ${piece}` : piece;
    let complete = false;
    try {
      complete = matchLine(current) !== null;
    } catch {
      complete = true; // looks like a line (bad quantity): let the final parse report it
    }
    if (complete) {
      lines.push(current);
      current = '';
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** Splits free text into candidate lines (empty ones dropped). */
export function splitItemLines(text) {
  return String(text ?? '')
    .split(/[\n\r;,]+/)
    .flatMap(splitOnAnd)
    .map(tidy)
    .filter(Boolean);
}

/** Parses ONE line. Throws ItemParseError when it cannot be understood. */
export function parseItemLine(line) {
  const parsed = matchLine(line);
  if (!parsed) throw new ItemParseError(tidy(line));
  return parsed;
}

/** Parses a plain-text list into [{ item, qty }]. [] when the text has no lines. */
export function parseSpokenItems(text) {
  return splitItemLines(text).map(parseItemLine);
}
