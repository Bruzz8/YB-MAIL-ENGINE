// Provider registry. Connected projects never see provider details; only the worker uses these.
// To add a provider: implement { name, isConfigured, send, lookupByCustomId, healthCheck } and register it here.
import { createMailjetAdapter } from './mailjet.js';

export function createProviders(cfg, opts = {}) {
  const adapters = new Map();
  const mj = createMailjetAdapter(cfg, opts);
  adapters.set(mj.name, mj);
  if (opts.extra) for (const a of opts.extra) adapters.set(a.name, a); // tests can inject a controlled provider
  return adapters;
}

export async function ensureProviderRows(db, adapters, defaults = {}) {
  for (const a of adapters.values()) {
    await db.query(
      `INSERT INTO mail_providers (name, status, daily_limit, monthly_limit) VALUES ($1,$2,$3,$4) ON CONFLICT (name) DO NOTHING`,
      [a.name, a.isConfigured() ? 'not_checked' : 'not_configured', defaults.daily ?? 200, defaults.monthly ?? 6000]);
  }
}
