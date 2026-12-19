/**
 * Dependency-free fuzzy matching tuned for voice/typed lookups of SKUs and item names.
 *
 *   fuzzyScore('basmti rice', 'Basmati Rice 25kg') // ~0.9
 *   fuzzyScore('sku1001', 'SKU-1001')              // 1
 *   fuzzySearch(inventory, 'basmti', ['item_name', 'sku'])  // items sorted by best score
 */

const normalize = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const compact = (s) => normalize(s).replace(/\s+/g, '');
const tokenize = (s) => normalize(s).split(' ').filter(Boolean);

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const curr = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[b.length];
}

const similarity = (a, b) => {
  const max = Math.max(a.length, b.length);
  return max === 0 ? 1 : 1 - levenshtein(a, b) / max;
};

/** Similarity of one query token against one text token. */
function tokenSimilarity(q, t) {
  if (q === t) return 1;
  if (q.length >= 2 && t.startsWith(q)) return 0.85 + 0.15 * (q.length / t.length);
  if (q.length >= 3 && t.includes(q)) return 0.8;
  const sim = similarity(q, t);
  // Very short tokens must match exactly; one typo in 3 letters is not a match.
  if (q.length <= 2) return sim === 1 ? 1 : 0;
  return sim;
}

/** Case-insensitive fuzzy score in [0, 1]. */
export function fuzzyScore(query, text) {
  const cq = compact(query);
  const ct = compact(text);
  if (!cq || !ct) return 0;
  if (cq === ct) return 1;

  let best = 0;

  // Substring of the compacted text (handles "sku1001" vs "SKU-1001", "rice" in "Basmati Rice").
  if (cq.length >= 2 && ct.includes(cq)) {
    best = Math.max(best, 0.75 + 0.25 * (cq.length / ct.length));
  }

  // Token matching: every query token is matched against its best text token.
  const qTokens = tokenize(query);
  const tTokens = tokenize(text);
  if (qTokens.length && tTokens.length) {
    const perToken = qTokens.map((q) => Math.max(...tTokens.map((t) => tokenSimilarity(q, t))));
    const avg = perToken.reduce((sum, s) => sum + s, 0) / perToken.length;
    // Penalise when some query tokens found nothing useful.
    const weakTokens = perToken.filter((s) => s < 0.5).length;
    best = Math.max(best, avg * (1 - 0.2 * (weakTokens / qTokens.length)));
  }

  // Whole-string typo tolerance (e.g. "sku1010" vs "sku1001").
  if (cq.length >= 4) {
    best = Math.max(best, similarity(cq, ct) * 0.9);
  }

  return Math.min(1, Math.max(0, best));
}

const readKey = (item, key) => {
  if (typeof key === 'function') return key(item);
  return String(key)
    .split('.')
    .reduce((acc, part) => (acc == null ? undefined : acc[part]), item);
};

/**
 * Same as fuzzySearch but returns `[{ item, score, key }]` (best score per item).
 */
export function fuzzySearchWithScores(items, query, keys, { threshold = 0.4 } = {}) {
  if (!Array.isArray(items) || !compact(query)) return [];
  const results = [];
  for (const item of items) {
    let bestScore = 0;
    let bestKey = null;
    for (const key of keys) {
      const value = readKey(item, key);
      if (value === undefined || value === null) continue;
      const score = fuzzyScore(query, value);
      if (score > bestScore) {
        bestScore = score;
        bestKey = typeof key === 'function' ? null : key;
      }
    }
    if (bestScore >= threshold) results.push({ item, score: bestScore, key: bestKey });
  }
  return results.sort((a, b) => b.score - a.score);
}

/**
 * Filter + sort `items` by best fuzzy score over `keys` (property names, dotted paths
 * or `(item) => string` functions). Items below `threshold` are dropped.
 */
export function fuzzySearch(items, query, keys, options = {}) {
  return fuzzySearchWithScores(items, query, keys, options).map((r) => r.item);
}

export default fuzzySearch;
