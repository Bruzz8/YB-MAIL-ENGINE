// Standalone worker process: `npm run worker` (use this when the web process cannot run background loops).
import { loadConfig } from '../config.js';
import { buildContext } from '../server.js';
import { Worker } from './worker.js';
import { createLogger } from '../core/logger.js';

const cfg = loadConfig();
const logger = createLogger();
const ctx = await buildContext(cfg, { logger });
const worker = new Worker(ctx);
worker.start();
const stop = async (sig) => { logger.info('worker shutting down', { sig }); await worker.stop(); await ctx.db.close(); process.exit(0); };
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
