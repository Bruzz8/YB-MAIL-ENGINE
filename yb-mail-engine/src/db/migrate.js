import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.resolve(here, '../../database/migrations');

/** Apply pending migrations in order. Refuses to run if an applied migration file was edited. */
export async function migrate(db, { dir = MIGRATIONS_DIR, log = () => {} } = {}) {
  await db.exec(`CREATE TABLE IF NOT EXISTS mail_schema_migrations (
    version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  const files = (await readdir(dir)).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
  const applied = new Map((await db.query('SELECT version, checksum FROM mail_schema_migrations')).rows.map((r) => [r.version, r.checksum]));
  const ran = [];
  for (const file of files) {
    const sql = await readFile(path.join(dir, file), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    if (applied.has(file)) {
      if (applied.get(file) !== checksum) throw new Error(`Migration ${file} was modified after being applied; add a new migration instead.`);
      continue;
    }
    await db.tx(async (t) => {
      await t.exec(sql);
      await t.query('INSERT INTO mail_schema_migrations (version, checksum) VALUES ($1,$2)', [file, checksum]);
    });
    log(`applied ${file}`);
    ran.push(file);
  }
  return ran;
}
