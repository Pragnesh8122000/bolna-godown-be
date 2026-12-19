/**
 * Next sequential id for a prefix, e.g. nextId('INV', invoices) -> 'INV-0004'.
 * Scans `existingItems[key]` for `${prefix}-<number>` and returns max + 1, zero-padded to 4.
 * Call this inside a repository lock (mutate / withLocks) so two writers can't get the same id.
 */
export function nextId(prefix, existingItems = [], key = 'id') {
  const pattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`);
  let max = 0;
  for (const item of existingItems) {
    const match = pattern.exec(String(item?.[key] ?? ''));
    if (match) max = Math.max(max, Number.parseInt(match[1], 10));
  }
  return `${prefix}-${String(max + 1).padStart(4, '0')}`;
}
