# Security

- API keys: `ybk.<id>.<secret>`; only an HMAC-SHA256 (with `API_KEY_PEPPER`) is stored; shown once; scopes, expiry, revoke, rotate with grace period.
- Admin: scrypt passwords, lockout after repeated failures, HttpOnly + SameSite=Strict cookie, `X-YB-Admin: 1` CSRF header, roles (SUPER_ADMIN, EMAIL_ADMIN, PROJECT_ADMIN, SUPPORT_OPERATOR, AUDITOR). **No built-in MFA**: protect `/admin` with your host's access control.
- Secrets in the environment only. Logger redacts keys, codes, passwords, tokens; recipients masked.
- Templates: placeholder-only engine, HTML escaping, dangerous markup rejected on save, sensitive variables banned from subjects, header injection (CRLF) blocked.
- Queue payloads encrypted at rest (AES-256-GCM, `MAIL_ENCRYPTION_KEY`) and wiped after completion.
- Webhooks: Mailjet does not sign events, so the URL carries Basic-auth credentials; events are de-duplicated by hash.
- Audit log is append-only (database trigger). Sensitive actions are recorded.
- Rate limits are stored in Postgres, so they survive restarts.
- Not done: row-level security, MFA, external penetration test. Do not claim them.
- Rotating `MAIL_ENCRYPTION_KEY` strands queued payloads: drain the queue first.
