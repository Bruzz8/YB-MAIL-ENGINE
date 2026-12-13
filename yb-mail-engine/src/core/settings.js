export const DEFAULT_SETTINGS = {
  // Share of the provider's daily allowance held back for priority 0 (critical) and 1 (high) messages.
  reserve_percent: 20,
  // Warn administrators when provider usage reaches this share of the daily/monthly allowance.
  quota_warning_percent: 80,
  queue_backlog_alert: 50,
  bounce_rate_alert_percent: 8,
};

export async function getSettings(db) {
  const { rows } = await db.query('SELECT key, value FROM mail_settings');
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export async function setSetting(db, key, value) {
  if (!(key in DEFAULT_SETTINGS)) throw new Error(`unknown setting ${key}`);
  await db.query(
    `INSERT INTO mail_settings (key, value) VALUES ($1,$2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
}
