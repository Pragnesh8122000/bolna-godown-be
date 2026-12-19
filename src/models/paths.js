import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Absolute directory holding the JSON stub "tables". */
export const STUBS_DIR = path.resolve(__dirname, '../stubs');

export const stubPath = (fileName) => path.join(STUBS_DIR, fileName);
