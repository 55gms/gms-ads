import { createApp } from './app.js';
import { pruneGmsAssertions } from './auth/gms.js';
import { pruneRefreshTokens } from './auth/session.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { logger } from './logger.js';
import { startBillingSweep, stopBillingSweep } from './services/billing.js';
import { pruneIngestBatches } from './services/ingest.js';
import { startVideoPoller, stopVideoPoller } from './services/video/assets.js';
import { pruneSessions } from './services/video/sessions.js';

async function main() {
  // Migrations run on boot so a deploy never serves against an old schema.
  await migrate();

  const server = createApp().listen(config.port, () => {
    logger.info('ad server listening', { port: config.port, publicBaseUrl: config.publicBaseUrl, env: config.isProd ? 'production' : 'development' });
  });
  server.keepAliveTimeout = 65_000;

  const housekeeping = () =>
    Promise.all([pruneIngestBatches(), pruneRefreshTokens(), pruneGmsAssertions(), pruneSessions(), pool.query("DELETE FROM edge_instances WHERE last_seen_at < now() - interval '1 day'")]).catch((err) =>
      logger.error('housekeeping failed', { error: err.message })
    );
  housekeeping();
  const timer = setInterval(housekeeping, 6 * 60 * 60 * 1000);
  timer.unref();
  // Catches Bunny processing changes even when no webhook arrives.
  startVideoPoller();
  startBillingSweep();

  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down', { signal });
    clearInterval(timer);
    stopVideoPoller();
    const sweep = stopBillingSweep();
    // Stop accepting connections, let in-flight requests finish, then close the pool.
    server.close(async () => {
      await sweep;
      await pool.end().catch(() => {});
      process.exit(0);
    });
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => logger.error('unhandled rejection', { error: String(reason?.message || reason) }));

main().catch((err) => {
  logger.error('startup failed', { error: err.message });
  process.exit(1);
});
