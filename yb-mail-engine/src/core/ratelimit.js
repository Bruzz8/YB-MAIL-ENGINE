// Fixed-window rate limiting stored in Postgres so it stays correct with more than one instance.
export async function hit(db, bucket, limit, windowSeconds, now = Date.now()) {
  const windowMs = windowSeconds * 1000;
  const start = new Date(Math.floor(now / windowMs) * windowMs);
  const { rows } = await db.query(
    `INSERT INTO mail_rate_limits (bucket, window_start, count) VALUES ($1,$2,1)
     ON CONFLICT (bucket, window_start) DO UPDATE SET count = mail_rate_limits.count + 1 RETURNING count`,
    [bucket, start],
  );
  const count = rows[0].count;
  return {
    allowed: count <= limit,
    remaining: Math.max(0, limit - count),
    retryAfter: Math.max(1, Math.ceil((start.getTime() + windowMs - now) / 1000)),
  };
}

export async function purgeOldWindows(db, olderThanSeconds = 7200) {
  await db.query(`DELETE FROM mail_rate_limits WHERE window_start < now() - ($1 || ' seconds')::interval`, [String(olderThanSeconds)]);
}
