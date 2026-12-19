// Renders the generated parts of docs/bolna-setup.md from the code in src/bolna/.
// Markers in the md (HTML comments, invisible when rendered):
//   <!-- BEGIN GENERATED:prompt -->            ... <!-- END GENERATED:prompt -->
//   <!-- BEGIN GENERATED:tool:check_inventory --> ... <!-- END GENERATED:tool:check_inventory -->
// Everything between a BEGIN/END pair is replaced; the rest of the md is hand-written.
import { SYSTEM_PROMPT } from './systemPrompt.js';
import { buildCustomFunctions } from './toolDefinitions.js';

export const DOC_URL_PLACEHOLDER = '<TUNNEL_URL>';
export const DOC_SECRET_PLACEHOLDER = '<BOLNA_WEBHOOK_SECRET>';

const isScalar = (value) => value === null || typeof value !== 'object';

/** JSON, 2-space indent, but arrays of scalars stay on one line (`"required": ["type", "item"]`). */
export function prettyJson(value, indent = 0) {
  const pad = '  '.repeat(indent);
  const pad1 = '  '.repeat(indent + 1);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (value.every(isScalar)) return `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
    return `[\n${value.map((v) => pad1 + prettyJson(v, indent + 1)).join(',\n')}\n${pad}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 0) return '{}';
    return `{\n${entries.map(([k, v]) => `${pad1}${JSON.stringify(k)}: ${prettyJson(v, indent + 1)}`).join(',\n')}\n${pad}}`;
  }
  return JSON.stringify(value);
}

/** Dashboard-style function blocks with placeholders (headers included: the dashboard form has the field). */
export function docToolBlocks() {
  const functions = buildCustomFunctions({
    publicUrl: DOC_URL_PLACEHOLDER,
    secret: DOC_SECRET_PLACEHOLDER,
    withHeaders: true,
  });
  return Object.fromEntries(functions.map((fn) => [fn.name, '```json\n' + prettyJson(fn) + '\n```']));
}

export const docPromptBlock = () => '```text\n' + SYSTEM_PROMPT + '\n```';

const markerPair = (id) => ({ begin: `<!-- BEGIN GENERATED:${id} -->`, end: `<!-- END GENERATED:${id} -->` });

/** Replaces the content of one marker pair. Throws when a marker is missing (so docs never drift silently). */
function replaceBlock(md, id, content) {
  const { begin, end } = markerPair(id);
  const from = md.indexOf(begin);
  const to = md.indexOf(end);
  if (from === -1 || to === -1 || to < from) throw new Error(`docs/bolna-setup.md: missing marker pair for "${id}" (${begin} ... ${end})`);
  return `${md.slice(0, from + begin.length)}\n${content}\n${md.slice(to)}`;
}

/** Returns the md with the prompt and every tool block regenerated. */
export function renderGeneratedDocs(md) {
  let out = replaceBlock(md, 'prompt', docPromptBlock());
  for (const [name, block] of Object.entries(docToolBlocks())) out = replaceBlock(out, `tool:${name}`, block);
  return out;
}
