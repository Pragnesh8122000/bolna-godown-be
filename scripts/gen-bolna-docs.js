// Regenerates the prompt (section 5) and the four custom-function JSON blocks (section 6) of
// docs/bolna-setup.md from src/bolna/*. Usage:
//   npm run docs:bolna              rewrite the file
//   npm run docs:bolna -- --check   exit 1 if the file is out of date (writes nothing)
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderGeneratedDocs } from '../src/bolna/docsRender.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'docs/bolna-setup.md');
const check = process.argv.includes('--check');

const current = await fs.readFile(file, 'utf8');
let next;
try {
  next = renderGeneratedDocs(current);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

if (next === current) {
  console.log('docs/bolna-setup.md is up to date.');
} else if (check) {
  console.error('docs/bolna-setup.md is out of date. Run: npm run docs:bolna');
  process.exit(1);
} else {
  await fs.writeFile(file, next);
  console.log('Updated docs/bolna-setup.md (prompt + tool blocks) from src/bolna/*.');
}
