import { loadConfig } from '../config.js';
import { createDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { seedAll } from '../core/seed.js';

const cfg = loadConfig();
const db = await createDb(cfg.databaseUrl);
try {
  await migrate(db);
  const projects = await seedAll(db, { actorType: 'system', actorId: 'seed' });
  console.log(`Seeded event types and projects: ${projects.map((p) => p.slug).join(', ')}`);
  console.log('Next: in the admin, set each project\'s sender, branding, and create its API key.');
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await db.close(); }
