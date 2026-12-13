// Usage counters. Each state is counted separately and never treated as interchangeable:
// submitted != attempts != accepted != delivered. Only provider *acceptance* consumes quota.
const FIELDS = new Set(['submitted', 'attempts', 'accepted', 'delivered', 'failed', 'bounced', 'complaints', 'suppressed']);

export async function bump(db, projectId, category, field, n = 1, now = new Date()) {
  if (!FIELDS.has(field)) throw new Error(`unknown usage field ${field}`);
  const day = now.toISOString().slice(0, 10);
  await db.query(
    `INSERT INTO mail_usage_daily (project_id, day, category, ${field}) VALUES ($1,$2,$3,$4)
     ON CONFLICT (project_id, day, category) DO UPDATE SET ${field} = mail_usage_daily.${field} + EXCLUDED.${field}`,
    [projectId, day, category, n],
  );
}

const monthStart = (now) => `${now.toISOString().slice(0, 7)}-01`;

export async function projectUsage(db, projectId, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const { rows } = await db.query(
    `SELECT
       COALESCE(SUM(submitted)  FILTER (WHERE day = $2::date),0)::int AS day_submitted,
       COALESCE(SUM(accepted)   FILTER (WHERE day = $2::date),0)::int AS day_accepted,
       COALESCE(SUM(delivered)  FILTER (WHERE day = $2::date),0)::int AS day_delivered,
       COALESCE(SUM(failed)     FILTER (WHERE day = $2::date),0)::int AS day_failed,
       COALESCE(SUM(suppressed) FILTER (WHERE day = $2::date),0)::int AS day_suppressed,
       COALESCE(SUM(submitted),0)::int  AS month_submitted,
       COALESCE(SUM(accepted),0)::int   AS month_accepted,
       COALESCE(SUM(delivered),0)::int  AS month_delivered,
       COALESCE(SUM(failed),0)::int     AS month_failed,
       COALESCE(SUM(suppressed),0)::int AS month_suppressed
     FROM mail_usage_daily WHERE project_id = $1 AND day >= $3::date`,
    [projectId, day, monthStart(now)],
  );
  return rows[0];
}

/** Company-wide provider consumption: accepted today / this month (+ messages currently in flight). */
export async function providerUsage(db, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const { rows } = await db.query(
    `SELECT COALESCE(SUM(accepted) FILTER (WHERE day = $1::date),0)::int AS day_accepted,
            COALESCE(SUM(accepted),0)::int AS month_accepted
     FROM mail_usage_daily WHERE day >= $2::date`,
    [day, monthStart(now)],
  );
  const inflight = (await db.query(`SELECT count(*)::int AS n FROM mail_queue WHERE state = 'processing'`)).rows[0].n;
  return { ...rows[0], inflight };
}
