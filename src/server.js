import { app } from './app.js';
import { env } from './config/env.js';
import { logger } from './utils/logger.js';
import { seedDemoPins } from './services/auth.service.js';
import { flushMetrics } from './services/metrics.service.js';

async function start() {
  await seedDemoPins();

  const server = app.listen(env.PORT, () => {
    logger.info(`BolStock API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`${signal} received, shutting down`);
    server.close(async (err) => {
      if (err) logger.error('Error during shutdown', { error: err.message });
      await flushMetrics();
      process.exit(err ? 1 : 0);
    });
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection', { error: reason instanceof Error ? reason.stack : String(reason) });
  });
}

start().catch((err) => {
  logger.error('Failed to start server', { error: err.stack });
  process.exit(1);
});
