// The godown is in India: dates for document numbers use the IST calendar day.
const IST_OFFSET_MS = 330 * 60 * 1000;

/** Indian financial year label (April-March, IST), e.g. 2026-12-19 -> "2026-27", 2027-02-01 -> "2026-27". */
export function financialYearLabel(date = new Date()) {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? year : year - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

/**
 * Next sequential human document number in the current financial year, e.g. "INV/2026-27/0003".
 * Scans `items[key]` for `${prefix}/${fy}/<n>`. Call it under the repository lock (mutate /
 * withLocks) so two writers can never get the same number.
 */
export function nextDocumentNumber(prefix, items, key, date = new Date()) {
  const head = `${prefix}/${financialYearLabel(date)}/`;
  let max = 0;
  for (const item of items) {
    const value = String(item?.[key] ?? '');
    if (!value.startsWith(head)) continue;
    const n = Number.parseInt(value.slice(head.length), 10);
    if (Number.isInteger(n)) max = Math.max(max, n);
  }
  return `${head}${String(max + 1).padStart(4, '0')}`;
}
