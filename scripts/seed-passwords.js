import { seedDemoPasswords } from '../src/services/auth.service.js';

const count = await seedDemoPasswords();
console.log(`Seeded demo password for ${count} user(s).`);
// Let the logger flush, then exit (the file transport keeps the event loop alive).
setTimeout(() => process.exit(0), 200);
