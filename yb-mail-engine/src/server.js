import { loadConfig, assertConfig } from './config.js';
import { createDb } from './db/index.js';
import { migrate } from './db/migrate.js';
import { createLogger } from './core/logger.js';
import { makeCipher } from './core/crypto.js';
import { createProviders, ensureProviderRows } from './providers/index.js';
import { createApp } from './app.js';
import { Worker } from './workers/worker.js';
import { seedEventTypes } from './core/seed.js';

export async function buildContext(cfg, { logger = createLogger(), extraProviders, fetchImpl } = {}) {
  assertConfig(cfg);
  const db = await createDb(cfg.databaseUrl);
  await migrate(db, { log: (m) => logger.info(m) });
  await seedEventTypes(db);
  const cipher = makeCipher(cfg.encryptionKey);
  const providers = createProviders(cfg, { extra: extraProviders, fetchImpl });
  await ensureProviderRows(db, providers);
  const ctx = { db, cfg, cipher, providers, logger, getWorker: () => ctx.worker };
  return ctx;
}

export async function main() {
  const cfg = loadConfig();
  const logger = createLogger();
  const ctx = await buildContext(cfg, { logger });
  const app = createApp(ctx);
  const server = app.listen(cfg.port, () => logger.info('YB MAIL ENGINE listening', { port: cfg.port, env: cfg.env }));
  server.requestTimeout = 30_000; server.headersTimeout = 35_000; server.keepAliveTimeout = 65_000;
  if (cfg.worker.embedded) { ctx.worker = new Worker(ctx); ctx.worker.start(); }

  let closing = false;
  const shutdown = async (sig) => {
    if (closing) return; closing = true;
    logger.info('shutting down', { sig });
    server.close();
    if (ctx.worker) await ctx.worker.stop();
    await ctx.db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => logger.error('unhandledRejection', { err: e }));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
