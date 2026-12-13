// Creates the first SUPER_ADMIN. The password is read from the environment (never from argv, never printed).
//   BOOTSTRAP_ADMIN_EMAIL=you@yourdomain.com BOOTSTRAP_ADMIN_PASSWORD='...' npm run bootstrap-admin
import { loadConfig } from '../config.js';
import { createDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { hashPassword, passwordProblems } from '../core/crypto.js';
import { normalizeEmail } from '../core/validation.js';
import { audit } from '../core/audit.js';

const cfg = loadConfig();
const db = await createDb(cfg.databaseUrl);
try {
  await migrate(db);
  const email = normalizeEmail(process.env.BOOTSTRAP_ADMIN_EMAIL || '').toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || '';
  const problems = passwordProblems(password);
  if (problems.length) throw new Error(`BOOTSTRAP_ADMIN_PASSWORD needs ${problems.join(', ')}`);
  const exists = (await db.query('SELECT 1 FROM mail_admin_users WHERE lower(email) = $1', [email])).rowCount;
  if (exists) throw new Error('An administrator with that email already exists');
  await db.query(`INSERT INTO mail_admin_users (email, name, password_hash, role) VALUES ($1,$2,$3,'SUPER_ADMIN')`, [email, process.env.BOOTSTRAP_ADMIN_NAME || 'Owner', await hashPassword(password)]);
  await audit(db, { actorType: 'system', action: 'admin.bootstrap', target: email });
  console.log(`SUPER_ADMIN created for ${email}. Sign in at /admin/ and remove BOOTSTRAP_ADMIN_PASSWORD from your environment.`);
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await db.close(); }
