// In-app alerts (visible in the admin dashboard). Email is NOT the only alert channel, because the
// engine cannot be trusted to report its own email failures by email.
export async function raiseAlert(db, { severity = 'warning', kind, message, projectId = null, dedupeKey }) {
  const key = dedupeKey || `${kind}:${projectId || '*'}`;
  const r = await db.query(
    `INSERT INTO mail_alerts (severity, kind, message, project_id, dedupe_key) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (dedupe_key) WHERE acknowledged_at IS NULL DO NOTHING RETURNING id`,
    [severity, kind, message, projectId, key],
  );
  return r.rowCount > 0;
}

/** Clears an open alert automatically when its condition has gone away. */
export async function resolveAlert(db, dedupeKey, by = 'system') {
  await db.query(`UPDATE mail_alerts SET acknowledged_at = now(), acknowledged_by = $2 WHERE dedupe_key = $1 AND acknowledged_at IS NULL`, [dedupeKey, by]);
}
