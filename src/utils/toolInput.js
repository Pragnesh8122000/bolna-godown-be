/**
 * Bolna fills a custom function's `param` template with Python-style formatting, so a value the
 * LLM did not supply can arrive as the literal text "None", "null", "undefined", "" or even the
 * unfilled template `%(name)s`. These helpers turn all of those into `undefined` ("missing") so
 * tool handlers can ask a polite follow-up question instead of using the junk as data.
 * Booleans ("True"/"False"), numbers and other real values are left untouched.
 */

const PLACEHOLDERS = new Set(['none', 'null', 'undefined', 'nil']);
// `%(name)s` (unfilled param placeholder) or `{name}` / `{{name}}` (unfilled prompt variable).
const UNFILLED_TEMPLATE = /^(?:%\([^)]*\)[sif]|\{\{?\s*[a-z_][a-z0-9_]*\s*\}?\})$/i;

const isPlainObject = (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

/** One value -> itself, or `undefined` when it is a placeholder. Recurses into plain objects / arrays. */
export function cleanToolValue(value) {
  if (typeof value === 'string') {
    const t = value.trim();
    if (t === '' || PLACEHOLDERS.has(t.toLowerCase()) || UNFILLED_TEMPLATE.test(t)) return undefined;
    return value;
  }
  if (Array.isArray(value)) return value.map(cleanToolValue).filter((v) => v !== undefined);
  if (isPlainObject(value)) {
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      const cleaned = cleanToolValue(v);
      if (cleaned !== undefined) out[key] = cleaned;
    }
    return out;
  }
  return value;
}

/** A request body -> a fresh plain object without placeholder values (`{}` for non-object bodies). */
export function cleanToolBody(body) {
  return isPlainObject(body) ? cleanToolValue(body) : {};
}
