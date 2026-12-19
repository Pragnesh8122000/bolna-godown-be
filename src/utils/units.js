/**
 * Spoken quantities. `inventory.unit` holds what the godown writes on the register, usually a
 * plural ("bags", "tins", "cartons"), sometimes a singular ("bag") or an abbreviation ("kg").
 *   spokenQty(42, 'bags') -> "42 bags"   spokenQty(1, 'bags') -> "1 bag"   spokenQty(3, 'bag') -> "3 bags"
 */
const NON_PLURAL_UNITS = /^(kg|g|l|ltr|ml|mtr|m|pcs|nos)$/i;

function singular(word) {
  if (/(x|ch|sh|ss)es$/i.test(word)) return word.slice(0, -2);
  if (/[^s]s$/i.test(word)) return word.slice(0, -1);
  return word;
}

function plural(word) {
  if (/[^s]s$/i.test(word)) return word;
  return /(s|x|ch|sh)$/i.test(word) ? `${word}es` : `${word}s`;
}

export function unitWord(unit, qty) {
  const word = String(unit || 'unit').trim() || 'unit';
  if (NON_PLURAL_UNITS.test(word)) return word;
  return Number(qty) === 1 ? singular(word) : plural(word);
}

export const spokenQty = (qty, unit) => `${qty} ${unitWord(unit, qty)}`;
