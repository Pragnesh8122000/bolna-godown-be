import dotenv from 'dotenv';

dotenv.config({ quiet: true });

const REQUIRED = ['JWT_SECRET', 'BOLNA_WEBHOOK_SECRET'];

const missing = REQUIRED.filter((key) => !process.env[key] || !process.env[key].trim());
if (missing.length > 0) {
  throw new Error(
    `Missing required environment variable(s): ${missing.join(', ')}. ` +
      'Copy .env.example to .env and fill them in.',
  );
}

const toInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const env = Object.freeze({
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: toInt(process.env.PORT, 4000),
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '8h',
  BOLNA_API_KEY: process.env.BOLNA_API_KEY || '',
  BOLNA_AGENT_ID: process.env.BOLNA_AGENT_ID || '',
  BOLNA_WEBHOOK_SECRET: process.env.BOLNA_WEBHOOK_SECRET,
  CORS_ORIGIN: process.env.CORS_ORIGIN || '*',
  LOG_LEVEL: process.env.LOG_LEVEL || 'info',
});

export const isProduction = env.NODE_ENV === 'production';

export default env;
