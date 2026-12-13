# Quota management

Zero-cost objective: the engine never buys or upgrades anything. Only provider-**accepted** messages consume allowance.
Layers: per-project per-minute rate limit; per-project daily and monthly quotas; per-recipient hourly limit; global provider allowance with a 20% reserve kept for `critical`/`high` mail (recovery codes, security). When a limit is hit, messages wait (or are expired per `expires_in_seconds`) and an alert is raised.
Set the provider daily limit (Providers page) and the reserve percentage to match your **current** Mailjet plan (verify on Mailjet; plans change). Quota counters are the engine's own estimate, not Mailjet's.
