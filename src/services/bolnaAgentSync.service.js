// Pushes the code-defined tools, webhook URL and system prompt to the Bolna agent (`npm run bolna:sync`).
//
// Bolna's `PUT /v2/agent/{id}` REPLACES the whole agent, so we never build the body from scratch:
// we GET the agent, keep every field we do not own, and only swap in api_tools, webhook_url and the
// system prompt. All functions here are pure or take their I/O settings as arguments (no globals, no
// logging), so they can be tested against a mock server. Secrets are never logged or put in errors.
import { BOLNA_BASE_URL } from '../config/constants.js';
import { SYSTEM_PROMPT } from '../bolna/systemPrompt.js';
import { TOOL_NAMES, buildApiTools, trimUrl } from '../bolna/toolDefinitions.js';

/** Send `tools` as an array of objects (Bolna's schema). Flip with `--tools-as-string` if Bolna rejects it. */
export const TOOLS_AS_STRING_DEFAULT = false;
export const REQUEST_TIMEOUT_MS = 10_000;
/** Key of the first task inside `agent_prompts`. */
export const PROMPT_TASK_KEY = 'task_1';
export const WEBHOOK_PATH = '/api/bolna/post-call-webhook';

/** Read-only / server-managed fields: not part of `agent_config` (agent_prompts travels beside it). */
export const EXCLUDED_FROM_CONFIG = Object.freeze([
  'id',
  'created_at',
  'updated_at',
  'agent_status',
  'created_by',
  'creation_source',
  'parent_agent_id',
  'source_agent_id',
  'agent_prompts',
]);

export class BolnaSyncError extends Error {
  /** kind: usage | config | auth | not_found | client | server | timeout | network | invalid */
  constructor(kind, message, { status, details } = {}) {
    super(message);
    this.name = 'BolnaSyncError';
    this.kind = kind;
    this.status = status;
    this.details = details;
  }
}

// ---------------------------------------------------------------- small helpers

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (isPlain(a) && isPlain(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

/** Bolna API base URL: same override the rest of the app uses (`BOLNA_BASE_URL`, e.g. a mock server). */
export const resolveBaseUrl = () => String(process.env.BOLNA_BASE_URL || BOLNA_BASE_URL).replace(/\/+$/, '');

/** Replaces every given secret and any `Bearer <token>` in `text` with `***`. */
export function redact(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('***');
  }
  return out.replace(/Bearer\s+[^\s"',}]+/gi, 'Bearer ***');
}

const SECRET_KEY = /token|secret|authorization|api[_-]?key|password/i;

/** Parses `tools` that may be an array or a JSON string. Returns [] when it is neither. */
export function parseTools(tools) {
  if (Array.isArray(tools)) return tools;
  if (typeof tools === 'string') {
    try {
      const parsed = JSON.parse(tools);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** True when a token returned by Bolna looks masked (so it must not be compared literally). */
export const looksMasked = (token) => typeof token === 'string' && /[*•…]|x{4,}/i.test(token);

// ---------------------------------------------------------------- URL validation

/**
 * Validates the public URL argument. https only, except http for localhost / 127.0.0.1 / ::1.
 * Returns it without a trailing slash. Throws BolnaSyncError('usage').
 */
export function validatePublicUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new BolnaSyncError('usage', 'PUBLIC_URL is required, e.g. https://abc-def.trycloudflare.com');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new BolnaSyncError('usage', `PUBLIC_URL is not a valid URL: ${raw}`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new BolnaSyncError('usage', 'PUBLIC_URL must start with https:// (http:// is only allowed for localhost / 127.0.0.1).');
  }
  if (url.username || url.password) throw new BolnaSyncError('usage', 'PUBLIC_URL must not contain a username or password.');
  if (url.search || url.hash) throw new BolnaSyncError('usage', 'PUBLIC_URL must not contain a query string or fragment.');
  return trimUrl(`${url.origin}${url.pathname}`);
}

// ---------------------------------------------------------------- HTTP

async function bolnaRequest({ method, baseUrl, path, apiKey, body, timeoutMs = REQUEST_TIMEOUT_MS, secrets = [] }) {
  const allSecrets = [apiKey, ...secrets];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(`${String(baseUrl).replace(/\/+$/, '')}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError' || controller.signal.aborted) {
      throw new BolnaSyncError('timeout', `Bolna did not answer within ${Math.round(timeoutMs / 1000)} s (${method} ${path}).`);
    }
    const code = err?.cause?.code ?? err?.code;
    throw new BolnaSyncError('network', `Could not reach Bolna at ${baseUrl}${code ? ` (${code})` : ''}.`);
  } finally {
    clearTimeout(timer);
  }

  let text = '';
  try {
    text = await response.text();
  } catch {
    // body unreadable: treated as empty
  }
  if (!response.ok) {
    const shown = redact(text, allSecrets).slice(0, 1500);
    const status = response.status;
    const kind = status === 401 || status === 403 ? 'auth' : status === 404 ? 'not_found' : status >= 500 ? 'server' : 'client';
    throw new BolnaSyncError(kind, `Bolna answered HTTP ${status} to ${method} ${path}.`, { status, details: shown });
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new BolnaSyncError('invalid', `Bolna answered ${method} ${path} with something that is not JSON.`, {
      details: redact(text, allSecrets).slice(0, 300),
    });
  }
}

const agentPath = (agentId) => `/v2/agent/${encodeURIComponent(agentId)}`;

/** GET /v2/agent/{id}: the agent with its fields at the top level. */
export function getAgent({ baseUrl, apiKey, agentId, timeoutMs }) {
  return bolnaRequest({ method: 'GET', baseUrl, path: agentPath(agentId), apiKey, timeoutMs });
}

/** PUT /v2/agent/{id} with a body from mergeAgent()/toPutBody(). Resolves `{ agent_id, status }`. */
export function putAgent({ baseUrl, apiKey, agentId, body, timeoutMs, secrets }) {
  return bolnaRequest({ method: 'PUT', baseUrl, path: agentPath(agentId), apiKey, body, timeoutMs, secrets });
}

// ---------------------------------------------------------------- desired state

/**
 * What the code wants on the agent. The secret only lives inside the returned api_tools (as the
 * tools' `api_token`) and in a non-enumerable `secret` property (so logging the object leaks nothing).
 */
export function buildDesiredParts({
  publicUrl,
  secret,
  toolsAsString = TOOLS_AS_STRING_DEFAULT,
  withHeaders = false,
  systemPrompt = SYSTEM_PROMPT,
}) {
  if (!secret || !String(secret).trim()) throw new BolnaSyncError('config', 'BOLNA_WEBHOOK_SECRET is empty.');
  const url = validatePublicUrl(publicUrl);
  const desired = {
    publicUrl: url,
    apiTools: buildApiTools({ publicUrl: url, secret, toolsAsString, withHeaders }),
    webhookUrl: `${url}${WEBHOOK_PATH}`,
    systemPrompt,
    toolNames: [...TOOL_NAMES],
    toolsAsString,
    withHeaders,
  };
  Object.defineProperty(desired, 'secret', { value: secret, enumerable: false });
  return desired;
}

// ---------------------------------------------------------------- merge

/** GET shape -> PUT shape, changing nothing: `{ agent_config, agent_prompts? }`. Used for `--restore`. */
export function toPutBody(remote) {
  if (!isPlain(remote)) throw new BolnaSyncError('invalid', 'The agent data is not a JSON object.');
  const agentConfig = {};
  for (const [key, value] of Object.entries(remote)) {
    if (!EXCLUDED_FROM_CONFIG.includes(key)) agentConfig[key] = clone(value);
  }
  if (typeof agentConfig.agent_name !== 'string' || !agentConfig.agent_name) {
    throw new BolnaSyncError('invalid', 'The agent data has no agent_name (PUT requires it).');
  }
  if (!Array.isArray(agentConfig.tasks) || agentConfig.tasks.length === 0) {
    throw new BolnaSyncError('invalid', 'The agent data has no tasks (PUT requires them).');
  }
  const body = { agent_config: agentConfig };
  if (remote.agent_prompts !== undefined && remote.agent_prompts !== null) body.agent_prompts = clone(remote.agent_prompts);
  return body;
}

/**
 * Our tools replace those of the same name. A tool with another name that someone added by hand
 * (and its tools_params entry) is kept, never silently dropped.
 */
function mergeApiTools(existing, ours, asString) {
  if (!isPlain(existing)) return clone(ours);
  const ourNames = new Set(parseTools(ours.tools).map((t) => t.name));
  const foreignTools = parseTools(existing.tools).filter((t) => !ourNames.has(t?.name));
  const foreignParams = Object.fromEntries(
    Object.entries(isPlain(existing.tools_params) ? existing.tools_params : {}).filter(([name]) => !ourNames.has(name)),
  );
  const tools = [...parseTools(ours.tools), ...foreignTools];
  return {
    ...clone(existing),
    tools: asString ? JSON.stringify(tools) : tools,
    tools_params: { ...clone(ours.tools_params), ...clone(foreignParams) },
  };
}

/**
 * Builds the PUT body: every remote field we do not own stays as it is; only
 * tasks[0].tools_config.api_tools, webhook_url and agent_prompts.task_1.system_prompt change.
 */
export function mergeAgent(remote, desired, { skipPrompt = false, skipWebhook = false } = {}) {
  const body = toPutBody(remote);
  const task = body.agent_config.tasks[0];
  if (!isPlain(task)) throw new BolnaSyncError('invalid', 'tasks[0] of the agent is not an object.');
  task.tools_config = isPlain(task.tools_config) ? task.tools_config : {};
  task.tools_config.api_tools = mergeApiTools(task.tools_config.api_tools, desired.apiTools, desired.toolsAsString);

  if (!skipWebhook) body.agent_config.webhook_url = desired.webhookUrl;

  if (!skipPrompt) {
    const prompts = isPlain(body.agent_prompts) ? body.agent_prompts : {};
    prompts[PROMPT_TASK_KEY] = { ...(isPlain(prompts[PROMPT_TASK_KEY]) ? prompts[PROMPT_TASK_KEY] : {}), system_prompt: desired.systemPrompt };
    body.agent_prompts = prompts;
  }
  return body;
}

/** The agent as it would look after a PUT of `putBody` (GET shape), for diffing against `remote`. */
export function viewOfPutBody(remote, putBody) {
  const view = {};
  for (const key of EXCLUDED_FROM_CONFIG) {
    if (key !== 'agent_prompts' && Object.hasOwn(remote, key)) view[key] = remote[key];
  }
  Object.assign(view, clone(putBody.agent_config));
  if (putBody.agent_prompts !== undefined) view.agent_prompts = clone(putBody.agent_prompts);
  else if (Object.hasOwn(remote, 'agent_prompts')) view.agent_prompts = remote.agent_prompts;
  return view;
}

// ---------------------------------------------------------------- diff

const shorten = (s, n = 100) => (s.length > n ? `${s.slice(0, n)}…(${s.length} chars)` : s);

function show(path, value, secrets) {
  const last = path.split('.').pop().replace(/\[\d+\]$/, '');
  if (value === undefined) return '(absent)';
  if (value === null) return 'null';
  if (SECRET_KEY.test(last)) return '"***"';
  if (last === 'api_tools' && isPlain(value)) {
    const names = parseTools(value.tools).map((t) => t?.name);
    const urls = Object.values(isPlain(value.tools_params) ? value.tools_params : {}).map((p) => p?.url);
    return `{ ${names.length} tools: ${names.join(', ')}${urls.length ? `; urls: ${urls.join(', ')}` : ''} }`;
  }
  if (typeof value === 'string') return shorten(redact(JSON.stringify(value), secrets));
  const json = JSON.stringify(value, (key, v) => (key && SECRET_KEY.test(key) && v !== null && typeof v !== 'object' ? '***' : v));
  return shorten(redact(json, secrets));
}

/**
 * Human-readable list of changed paths between two agents (GET shape). One string per change:
 * `~ path: old -> new`, `+ path: value`, `- path: value`. Secret-looking keys and the given
 * `secrets` are masked. Long prompts show only their length.
 */
export function diffAgent(before, after, { secrets = [] } = {}) {
  const lines = [];
  const walk = (path, a, b) => {
    if (deepEqual(a, b)) return;
    if (isPlain(a) && isPlain(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const p = path ? `${path}.${key}` : key;
        if (!Object.hasOwn(a, key)) lines.push(`+ ${p}: ${show(p, b[key], secrets)}`);
        else if (!Object.hasOwn(b, key)) lines.push(`- ${p}: ${show(p, a[key], secrets)}`);
        else walk(p, a[key], b[key]);
      }
      return;
    }
    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
      a.forEach((item, i) => walk(`${path}[${i}]`, item, b[i]));
      return;
    }
    if (typeof a === 'string' && typeof b === 'string' && (a.length > 120 || b.length > 120)) {
      lines.push(`~ ${path}: text changed (${a.length} -> ${b.length} chars)`);
      return;
    }
    lines.push(`~ ${path}: ${show(path, a, secrets)} -> ${show(path, b, secrets)}`);
  };
  walk('', before, after);
  return lines;
}

// ---------------------------------------------------------------- verify

const result = (level, check, message) => ({ level, check, message });

/** Fields that must come back unchanged after our PUT (everything we do not own). */
function preservedView(agent, { skipPrompt, skipWebhook }) {
  const view = {};
  for (const [key, value] of Object.entries(agent ?? {})) {
    if (EXCLUDED_FROM_CONFIG.includes(key)) continue;
    if (key === 'webhook_url' && !skipWebhook) continue;
    view[key] = clone(value);
  }
  const task = view.tasks?.[0];
  if (isPlain(task?.tools_config)) delete task.tools_config.api_tools;
  const prompts = clone(agent?.agent_prompts);
  if (isPlain(prompts)) {
    if (!skipPrompt && isPlain(prompts[PROMPT_TASK_KEY])) delete prompts[PROMPT_TASK_KEY].system_prompt;
    view.agent_prompts = prompts;
  }
  return view;
}

/**
 * Checks a fresh GET of the agent against what we pushed. Returns `[{ level: 'PASS'|'WARN'|'FAIL', check, message }]`.
 * FAIL = what we own is not on the agent; WARN = something we do not own changed or vanished, or a check
 * that cannot be made exactly (a token Bolna masks is never compared literally).
 */
export function verifyAgent(afterGet, desired, { before, skipPrompt = false, skipWebhook = false } = {}) {
  const out = [];
  const task = afterGet?.tasks?.[0];
  const apiTools = task?.tools_config?.api_tools;

  // --- tools
  if (!isPlain(apiTools)) {
    out.push(result('FAIL', 'tools', 'api_tools is empty on the agent after the update.'));
  } else {
    const remoteTools = parseTools(apiTools.tools);
    const remoteParams = isPlain(apiTools.tools_params) ? apiTools.tools_params : {};
    const wantTools = parseTools(desired.apiTools.tools);
    for (const want of wantTools) {
      const name = want.name;
      const gotTool = remoteTools.find((t) => t?.name === name);
      const gotParams = remoteParams[name];
      const wantParams = desired.apiTools.tools_params[name];
      if (!gotTool) {
        out.push(result('FAIL', `tool ${name}`, 'missing from api_tools.tools.'));
        continue;
      }
      if (!gotParams) {
        out.push(result('FAIL', `tool ${name}`, 'missing from api_tools.tools_params.'));
        continue;
      }
      const problems = [];
      if (gotParams.url !== wantParams.url) problems.push(`url is ${gotParams.url ?? 'missing'}, expected ${wantParams.url}`);
      if (String(gotParams.method ?? '').toUpperCase() !== wantParams.method) problems.push(`method is ${gotParams.method ?? 'missing'}`);
      let gotBody;
      try {
        gotBody = JSON.parse(gotParams.param);
      } catch {
        problems.push('param is not valid JSON');
      }
      if (gotBody !== undefined && !deepEqual(gotBody, JSON.parse(wantParams.param))) problems.push('param template differs');
      if (problems.length) out.push(result('FAIL', `tool ${name}`, problems.join('; ')));
      else out.push(result('PASS', `tool ${name}`, `url and body template match (${gotParams.url}).`));

      const sameDefinition = deepEqual(gotTool.description, want.description) && deepEqual(gotTool.parameters, want.parameters);
      if (!sameDefinition) out.push(result('WARN', `tool ${name}`, 'description/parameters came back different from what we sent (Bolna may have normalised them).'));

      // api_token: never compare a masked value literally.
      const token = gotParams.api_token;
      if (token === undefined || token === null || token === '') {
        out.push(result('WARN', `tool ${name} token`, 'api_token is empty after the update; the tool would call us without the secret.'));
      } else if (token === wantParams.api_token) {
        out.push(result('PASS', `tool ${name} token`, 'api_token stored.'));
      } else if (looksMasked(token)) {
        out.push(result('PASS', `tool ${name} token`, 'api_token present (Bolna masks it, so it cannot be compared).'));
      } else {
        out.push(result('WARN', `tool ${name} token`, 'api_token differs from what we sent.'));
      }
    }
    const extra = remoteTools.map((t) => t?.name).filter((n) => !desired.toolNames.includes(n));
    if (extra.length) out.push(result('PASS', 'other tools', `kept tools we do not manage: ${extra.join(', ')}.`));
  }

  // --- webhook
  if (!skipWebhook) {
    if (afterGet?.webhook_url === desired.webhookUrl) out.push(result('PASS', 'webhook_url', desired.webhookUrl));
    else out.push(result('FAIL', 'webhook_url', `is ${afterGet?.webhook_url ?? 'null'}, expected ${desired.webhookUrl}.`));
  }

  // --- prompt
  if (!skipPrompt) {
    const got = afterGet?.agent_prompts?.[PROMPT_TASK_KEY]?.system_prompt;
    const norm = (s) => String(s ?? '').replace(/\r\n/g, '\n');
    if (got === desired.systemPrompt) out.push(result('PASS', 'system prompt', `${desired.systemPrompt.length} chars match.`));
    else if (norm(got).trim() === norm(desired.systemPrompt).trim()) out.push(result('WARN', 'system prompt', 'matches except for whitespace / line endings.'));
    else out.push(result('FAIL', 'system prompt', `differs (${String(got ?? '').length} chars on the agent, ${desired.systemPrompt.length} sent).`));
  }

  // --- everything we do not own must survive the PUT
  if (before) {
    const was = preservedView(before, { skipPrompt, skipWebhook });
    const now = preservedView(afterGet, { skipPrompt, skipWebhook });
    let lost = 0;
    for (const key of Object.keys(was)) {
      const note = key === 'webhook_headers' ? ' (this is where your manual x-bolna-secret webhook header lives: re-add it in the dashboard)' : '';
      if (!Object.hasOwn(now, key) && was[key] !== null && was[key] !== undefined) {
        out.push(result('WARN', `preserved ${key}`, `disappeared after the update${note}.`));
        lost++;
      } else if (!deepEqual(was[key], now[key] ?? null)) {
        out.push(result('WARN', `preserved ${key}`, `changed after the update${note}.`));
        lost++;
      }
    }
    if (lost === 0) out.push(result('PASS', 'preserved fields', `all ${Object.keys(was).length} untouched fields are unchanged.`));
  }
  return out;
}

export const summarizeVerification = (results) => ({
  pass: results.filter((r) => r.level === 'PASS').length,
  warn: results.filter((r) => r.level === 'WARN').length,
  fail: results.filter((r) => r.level === 'FAIL').length,
});
