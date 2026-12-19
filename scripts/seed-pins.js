// Dev/demo: hashes a demo PIN into every staff_users row whose pin_hash is empty or not a real
// bcrypt hash ("$2b$10$demoHash1234" -> PIN 1234, else DEMO_PIN). No-op when NODE_ENV=production.
import { seedDemoPins } from '../src/services/auth.service.js';

const count = await seedDemoPins();
console.log(`Seeded demo PIN for ${count} staff user(s).`);
// Let the logger flush, then exit (the file transport keeps the event loop alive).
setTimeout(() => process.exit(0), 200);
