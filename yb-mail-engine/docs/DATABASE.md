# Database

Schema: `database/migrations/001_core.sql`, applied by `npm run migrate` (checksummed; editing an applied migration is refused). Add changes as new numbered files.

| Group | Tables |
|---|---|
| Projects | `mail_projects`, `mail_senders`, `mail_project_credentials` (hash only), `mail_event_types` |
| Templates | `mail_templates`, `mail_template_versions` (immutable versions, one active) |
| Messages | `mail_messages` (unique project+idempotency key), `mail_queue`, `mail_delivery_attempts`, `mail_webhook_events` |
| Control | `mail_suppressions`, `mail_usage_daily`, `mail_rate_limits`, `mail_providers`, `mail_settings` |
| Admin | `mail_admin_users`, `mail_admin_sessions`, `mail_audit_logs` (append-only trigger), `mail_alerts` |

Message statuses: pending, processing, accepted, delivered, deferred, retrying, failed, suppressed, cancelled, expired, dead_lettered.

Retention: queue payloads are wiped at completion; dead letters are purged after `DEAD_LETTER_RETENTION_DAYS`. Audit logs are never deleted by the app.
Use a **separate** database from any project's own database.
