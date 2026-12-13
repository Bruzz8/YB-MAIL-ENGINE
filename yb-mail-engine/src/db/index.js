// Database abstraction: node-postgres in production, PGlite (real Postgres compiled to WASM)
// for tests and local trials. Both expose the same tiny interface:
//   db.query(sql, params) -> { rows, rowCount }
//   db.exec(sql)          -> run a multi-statement script
//   db.tx(async (t) => {})-> t has query/exec and is committed or rolled back atomically
import pg from 'pg';

pg.types.setTypeParser(20, (v) => Number(v)); // int8 (count(*), bigserial) -> number

function normalize(res) {
  const rows = res.rows ?? [];
  // node-postgres reports the number of rows for SELECT too; PGlite reports affectedRows = 0 for SELECT.
  // Normalise so `rowCount` means the same thing on both.
  return { rows, rowCount: rows.length || res.rowCount || res.affectedRows || 0 };
}

export async function createDb(url) {
  if (!url) throw new Error('DATABASE_URL is not set');
  if (url.startsWith('pglite:')) {
    const { PGlite } = await import('@electric-sql/pglite');
    const target = url.slice('pglite:'.length);
    const lite = new PGlite(target && target !== 'memory' ? target : undefined);
    await lite.waitReady;
    const wrap = (c) => ({
      query: async (sql, params = []) => normalize(await c.query(sql, params)),
      exec: async (sql) => { await c.exec(sql); },
    });
    const base = wrap(lite);
    return {
      kind: 'pglite',
      ...base,
      tx: (fn) => lite.transaction(async (t) => fn(wrap(t))),
      close: () => lite.close(),
    };
  }
  const pool = new pg.Pool({
    connectionString: url,
    max: Number(process.env.DB_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 20_000,
    ssl: /sslmode=disable/.test(url) || /localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: true },
  });
  const wrapClient = (c) => ({
    query: async (sql, params = []) => normalize(await c.query(sql, params)),
    exec: async (sql) => { await c.query(sql); },
  });
  return {
    kind: 'pg',
    ...wrapClient(pool),
    tx: async (fn) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn(wrapClient(c));
        await c.query('COMMIT');
        return out;
      } catch (e) {
        try { await c.query('ROLLBACK'); } catch { /* ignore */ }
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}
