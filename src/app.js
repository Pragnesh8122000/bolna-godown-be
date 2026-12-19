import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { env } from './config/env.js';
import { requestMetrics } from './middlewares/metrics.middleware.js';
import { notFoundHandler, errorHandler } from './middlewares/error.middleware.js';
import apiRoutes from './routes/index.js';

function corsOptions() {
  const origins = env.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean);
  if (origins.length === 0 || origins.includes('*')) return { origin: true };
  return { origin: origins.length === 1 ? origins[0] : origins };
}

export const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet());
app.use(cors(corsOptions()));
app.use(express.json({ limit: '1mb' }));
app.use(requestMetrics);

app.get('/health', (_req, res) => {
  res.json({ success: true, data: { status: 'ok', uptime_sec: Math.round(process.uptime()), timestamp: new Date().toISOString() } });
});

app.use('/api', apiRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
