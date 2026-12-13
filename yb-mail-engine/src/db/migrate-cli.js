import { createDb } from './index.js';
import { migrate } from './migrate.js';
import { loadConfig } from '../config.js';

const cfg = loadConfig();
const db = await createDb(cfg.databaseUrl);
try {
  const ran = await migrate(db, { log: (m) => console.log(m) });
  console.log(ran.length ? `Done: ${ran.length} migration(s) applied.` : 'Database is up to date.');
} finally {
  await db.close();
}
