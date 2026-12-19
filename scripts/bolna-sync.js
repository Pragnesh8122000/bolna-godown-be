// Pushes the tools, webhook URL and system prompt defined in src/bolna/* to the Bolna agent.
//
//   npm run bolna:sync -- <PUBLIC_URL> [--apply] [--tools-as-string] [--with-headers] [--skip-prompt] [--skip-webhook]
//   npm run bolna:sync -- --restore <backup.json> [--apply]
//
// Without --apply nothing is sent to Bolna except the read-only GET of the agent (dry run).
// Hidden helpers: --backup-dir <dir> (default .bolna-backups/), --timeout-ms <n> (default 10000).
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  BolnaSyncError,
  REQUEST_TIMEOUT_MS,
  TOOLS_AS_STRING_DEFAULT,
  buildDesiredParts,
  deepEqual,
  diffAgent,
  getAgent,
  looksMasked,
  mergeAgent,
  putAgent,
  resolveBaseUrl,
  summarizeVerification,
  toPutBody,
  validatePublicUrl,
  verifyAgent,
  viewOfPutBody,
} from '../src/services/bolnaAgentSync.service.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = `Usage:
  npm run bolna:sync -- <PUBLIC_URL> [--apply] [--tools-as-string] [--with-headers] [--skip-prompt] [--skip-webhook]
  npm run bolna:sync -- --restore <backup-file> [--apply]

  <PUBLIC_URL>        your public https URL, e.g. https://abc-def.trycloudflare.com (http only for localhost)
  --apply             really send the update (default is a dry run that sends nothing)
  --restore <file>    put a backup from .bolna-backups/ back on the agent
  --tools-as-string   send the tools list as a JSON string instead of an array (if Bolna rejects the array)
  --with-headers      also send headers { x-bolna-secret } with every tool (not in Bolna's documented schema)
  --skip-prompt       leave the system prompt untouched
  --skip-webhook      leave webhook_url untouched`;

class UsageError extends Error {}

const log = (line = '') => console.log(line);
const warn = (line = '') => console.error(line);

function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        apply: { type: 'boolean', default: false },
        restore: { type: 'string' },
        'tools-as-string': { type: 'boolean', default: false },
        'with-headers': { type: 'boolean', default: false },
        'skip-prompt': { type: 'boolean', default: false },
        'skip-webhook': { type: 'boolean', default: false },
        'backup-dir': { type: 'string' },
        'timeout-ms': { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    throw new UsageError(err.message);
  }
  const { values, positionals } = parsed;
  if (values.help) return { help: true };
  if (positionals.length > 1) throw new UsageError(`Unexpected extra argument: ${positionals[1]}`);
  if (values.restore) {
    if (positionals.length) throw new UsageError('--restore takes a backup file, not a PUBLIC_URL.');
    for (const flag of ['tools-as-string', 'with-headers', 'skip-prompt', 'skip-webhook']) {
      if (values[flag]) throw new UsageError(`--${flag} cannot be combined with --restore.`);
    }
  } else if (positionals.length === 0) {
    throw new UsageError('PUBLIC_URL is required.');
  }
  const timeoutMs = values['timeout-ms'] === undefined ? REQUEST_TIMEOUT_MS : Number.parseInt(values['timeout-ms'], 10);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new UsageError('--timeout-ms must be a positive number.');
  return {
    apply: values.apply,
    restore: values.restore,
    publicUrl: positionals[0],
    toolsAsString: values['tools-as-string'] || TOOLS_AS_STRING_DEFAULT,
    withHeaders: values['with-headers'],
    skipPrompt: values['skip-prompt'],
    skipWebhook: values['skip-webhook'],
    backupDir: path.resolve(values['backup-dir'] ?? path.join(root, '.bolna-backups')),
    timeoutMs,
  };
}

/** Loads .env through the app's config loader (real environment variables win over .env). */
async function loadConfig() {
  let env;
  try {
    ({ env } = await import('../src/config/env.js'));
  } catch (err) {
    throw new BolnaSyncError('config', `Configuration problem: ${err.message}`);
  }
  const missing = [];
  if (!env.BOLNA_API_KEY.trim()) missing.push('BOLNA_API_KEY');
  if (!env.BOLNA_AGENT_ID.trim()) missing.push('BOLNA_AGENT_ID');
  if (missing.length) {
    throw new BolnaSyncError('config', `Missing ${missing.join(' and ')} in .env. Set ${missing.length > 1 ? 'them' : 'it'} and run again.`);
  }
  return { apiKey: env.BOLNA_API_KEY.trim(), agentId: env.BOLNA_AGENT_ID.trim(), secret: env.BOLNA_WEBHOOK_SECRET };
}

async function saveBackup(dir, agentId, agent) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `agent-${agentId}-${stamp}.json`);
  await fs.writeFile(file, `${JSON.stringify(agent, null, 2)}\n`, { mode: 0o600 });
  await fs.chmod(file, 0o600);
  return file;
}

const shownPath = (file) => (file.startsWith(root + path.sep) ? path.relative(root, file) : file);

function explain(err, { agentId, backupFile } = {}) {
  if (!(err instanceof BolnaSyncError)) return `Unexpected error: ${err?.message ?? err}`;
  const lines = [];
  switch (err.kind) {
    case 'auth':
      lines.push(`Bolna rejected the API key (HTTP ${err.status}). Check BOLNA_API_KEY in .env (a key from the Bolna dashboard, API keys).`);
      break;
    case 'not_found':
      lines.push(`Bolna has no agent ${agentId ?? ''} (HTTP 404). Check BOLNA_AGENT_ID in .env.`);
      break;
    case 'client':
      lines.push(`Bolna refused the request (HTTP ${err.status}).`);
      break;
    default:
      lines.push(err.message);
  }
  if (err.details) lines.push(`Bolna said: ${err.details}`);
  if (err.kind === 'client' && /tools?/i.test(err.details ?? '')) {
    lines.push('Hint: if Bolna complains about the tools format, try again with --tools-as-string.');
  }
  if (backupFile && ['client', 'server', 'timeout', 'network'].includes(err.kind)) {
    lines.push(`Your agent was backed up first: ${shownPath(backupFile)}`);
  }
  return lines.join('\n');
}

function printVerification(results) {
  for (const r of results) log(`  ${r.level.padEnd(4)}  ${r.check}: ${r.message}`);
  const { pass, warn: warns, fail } = summarizeVerification(results);
  log(`  -> ${pass} passed, ${warns} warning(s), ${fail} failed.`);
  return fail === 0;
}

function printManualSteps() {
  log('');
  log('Still manual in the Bolna dashboard:');
  log('  - Extractions tab > webhook "Add headers": x-bolna-secret = your BOLNA_WEBHOOK_SECRET');
  log('  - Calling tab > Inbound Calling: caller lookup URL + auth token');
  log('  - Phone numbers: link your number to this agent');
}

function printDiff(before, putBody, secrets) {
  const lines = diffAgent(before, viewOfPutBody(before, putBody), { secrets });
  if (lines.length === 0) {
    log('No changes: the agent already matches.');
  } else {
    log(`Changes (${lines.length}):`);
    for (const line of lines) log(`  ${line}`);
  }
  return lines;
}

// ---------------------------------------------------------------- flows

async function runSync(opts, cfg, io) {
  const publicUrl = validatePublicUrl(opts.publicUrl);
  const desired = buildDesiredParts({
    publicUrl,
    secret: cfg.secret,
    toolsAsString: opts.toolsAsString,
    withHeaders: opts.withHeaders,
  });
  const secrets = [cfg.apiKey, cfg.secret];

  const before = await getAgent(io);
  log(`Agent: ${before.agent_name ?? '(unnamed)'} (${cfg.agentId})`);
  io.backupFile = await saveBackup(opts.backupDir, cfg.agentId, before);
  log(`Backup saved: ${shownPath(io.backupFile)}`);

  const flags = { skipPrompt: opts.skipPrompt, skipWebhook: opts.skipWebhook };
  const body = mergeAgent(before, desired, flags);
  log('');
  printDiff(before, body, secrets);
  log('');
  log(`Pushing: ${desired.toolNames.length} tools${opts.toolsAsString ? ' (tools as JSON string)' : ''}${opts.withHeaders ? ' + x-bolna-secret headers' : ''}` +
    `${opts.skipWebhook ? '' : ', webhook_url'}${opts.skipPrompt ? '' : ', system prompt'}. Tool auth: api_token "Bearer <BOLNA_WEBHOOK_SECRET>".`);

  if (!opts.apply) {
    log('');
    log('Dry run: nothing sent. Re-run with --apply to push.');
    return 0;
  }

  const answer = await putAgent({ ...io, body, secrets });
  log('');
  log(`Bolna answered: ${redactAnswer(answer, secrets)}`);

  const after = await getAgent(io);
  log('Verifying (fresh GET of the agent):');
  const ok = printVerification(verifyAgent(after, desired, { before, ...flags }));
  printManualSteps();
  return ok ? 0 : 1;
}

const redactAnswer = (answer) => {
  const status = typeof answer?.status === 'string' ? answer.status : null;
  return status ? `status "${status}"${answer.agent_id ? ` for agent ${answer.agent_id}` : ''}` : 'OK';
};

async function runRestore(opts, cfg, io) {
  let backup;
  try {
    backup = JSON.parse(await fs.readFile(path.resolve(opts.restore), 'utf8'));
  } catch (err) {
    throw new UsageError(`Cannot read backup file ${opts.restore}: ${err.code ?? err.message}`);
  }
  const backupId = backup?.id ?? backup?.agent_id;
  if (backupId && backupId !== cfg.agentId) {
    throw new UsageError(`That backup belongs to agent ${backupId}, not BOLNA_AGENT_ID (${cfg.agentId}). Refusing to restore it.`);
  }
  const body = backup?.agent_config ? { agent_config: backup.agent_config, ...(backup.agent_prompts ? { agent_prompts: backup.agent_prompts } : {}) } : toPutBody(backup);
  const secrets = [cfg.apiKey, cfg.secret];

  const before = await getAgent(io);
  log(`Agent: ${before.agent_name ?? '(unnamed)'} (${cfg.agentId})`);
  io.backupFile = await saveBackup(opts.backupDir, cfg.agentId, before);
  log(`Current state backed up first: ${shownPath(io.backupFile)}`);

  const masked = Object.values(body.agent_config?.tasks?.[0]?.tools_config?.api_tools?.tools_params ?? {}).some((p) => looksMasked(p?.api_token));
  if (masked) log('WARN  The backup holds a masked api_token (Bolna hides it when reading). Restoring stores that masked text; run bolna:sync afterwards to set the real token.');

  log('');
  printDiff(before, body, secrets);
  if (!opts.apply) {
    log('');
    log('Dry run: nothing sent. Re-run with --apply to restore.');
    return 0;
  }
  const answer = await putAgent({ ...io, body, secrets });
  log('');
  log(`Bolna answered: ${redactAnswer(answer)}`);
  const after = await getAgent(io);
  const same = deepEqual(toPutBody(after).agent_config, body.agent_config);
  log('Verifying (fresh GET of the agent):');
  if (same) log('  PASS  agent matches the backup.');
  else {
    log('  WARN  agent differs from the backup after the restore:');
    for (const line of diffAgent(viewOfPutBody(before, body), after, { secrets }).slice(0, 20)) log(`    ${line}`);
  }
  return 0;
}

// ---------------------------------------------------------------- main

async function main() {
  let opts;
  try {
    opts = parseCli(process.argv.slice(2));
  } catch (err) {
    warn(`${err.message}\n\n${USAGE}`);
    return 2;
  }
  if (opts.help) {
    log(USAGE);
    return 0;
  }

  const io = {};
  try {
    const cfg = await loadConfig();
    Object.assign(io, { baseUrl: resolveBaseUrl(), apiKey: cfg.apiKey, agentId: cfg.agentId, timeoutMs: opts.timeoutMs });
    log(`${opts.apply ? 'APPLY' : 'DRY RUN'} against ${io.baseUrl}`);
    return opts.restore ? await runRestore(opts, cfg, io) : await runSync(opts, cfg, io);
  } catch (err) {
    if (err instanceof UsageError || (err instanceof BolnaSyncError && err.kind === 'usage')) {
      warn(`${err.message}\n\n${USAGE}`);
      return 2;
    }
    warn(`\nFAILED: ${explain(err, io)}`);
    return 1;
  }
}

process.exitCode = await main();
