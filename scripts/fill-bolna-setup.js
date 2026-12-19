// Writes docs/bolna-setup.local.md: docs/bolna-setup.md with the live tunnel URL, the webhook
// secret from .env and an owner test token filled in. The output is git-ignored (it holds the
// secret). Usage: npm run bolna:setup -- https://<random>.trycloudflare.com [--out <file>]
// The prompt and tool blocks are re-rendered from src/bolna/* first, so the filled copy always
// matches the code even if `npm run docs:bolna` was not run.
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { env } from '../src/config/env.js';
import { signToken } from '../src/services/auth.service.js';
import { StaffUserModel } from '../src/models/staffUser.model.js';
import { renderGeneratedDocs } from '../src/bolna/docsRender.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } });
const url = String(positionals[0] ?? '').trim().replace(/\/+$/, '');

if (!/^https:\/\/[^\s/]+$/.test(url)) {
  console.error('Usage: npm run bolna:setup -- https://<random>.trycloudflare.com');
  process.exit(1);
}

const template = renderGeneratedDocs(await fs.readFile(path.join(root, 'docs/bolna-setup.md'), 'utf8'));

// Test token for the owner, signed with this server's JWT_SECRET (valid for JWT_EXPIRES_IN).
const owner = (await StaffUserModel.findAll()).find((u) => u.role === 'owner');
const jwt = owner ? signToken(owner) : '<JWT>';

const banner = [
  '> **Filled-in copy for this machine. Contains your Bolna secret: do not commit or share.**',
  `> Generated ${new Date().toISOString()} for \`${url}\`. Re-run \`npm run bolna:setup -- <new URL>\` when the tunnel URL changes.`,
  `> Owner test token (valid ${env.JWT_EXPIRES_IN}) is filled in wherever \`<JWT>\` appeared.`,
  '',
].join('\n');

const filled = template
  .replaceAll('<TUNNEL_URL>', url)
  .replaceAll('<BOLNA_WEBHOOK_SECRET>', env.BOLNA_WEBHOOK_SECRET)
  .replaceAll('<JWT>', jwt);

const out = values.out ? path.resolve(values.out) : path.join(root, 'docs/bolna-setup.local.md');
await fs.writeFile(out, `${banner}\n${filled}`, { mode: 0o600 });
await fs.chmod(out, 0o600);
console.log(`Wrote ${out.startsWith(root + path.sep) ? path.relative(root, out) : out} for ${url}`);
