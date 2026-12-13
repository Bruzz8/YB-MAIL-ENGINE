# Backup and recovery

- Everything lives in Postgres. Enable your database host's automatic backups/point-in-time recovery, and take a manual `pg_dump` before upgrades. **Not configured from the build session.**
- Back up `MAIL_ENCRYPTION_KEY`, `API_KEY_PEPPER`, `UNSUBSCRIBE_SECRET` separately and securely. Without the pepper all API keys stop working; without the encryption key queued payloads are unreadable.
- Restore drill: restore dump to a new database, set env, `npm run migrate` (no-op if current), start, confirm `/api/v1/health` and admin login. Test this before you depend on it.
- After a restore, messages stuck in `processing` are recovered by lock expiry; ambiguous ones are reconciled with Mailjet before any resend.
