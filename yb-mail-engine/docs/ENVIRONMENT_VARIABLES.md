# Environment variables

Authoritative commented list: `.env.example`. Required in production: `DATABASE_URL`, `PUBLIC_BASE_URL` (https), `MAIL_ENCRYPTION_KEY` (32 bytes, base64), `API_KEY_PEPPER`, `UNSUBSCRIBE_SECRET`. The server refuses to start without them.
Needed to actually send: `MAILJET_API_KEY`, `MAILJET_SECRET_KEY`, `MAILJET_DEFAULT_FROM_EMAIL`. Needed for webhooks: `WEBHOOK_BASIC_USER`, `WEBHOOK_BASIC_PASS`.
Tuning: worker (`WORKER_CONCURRENCY`, `WORKER_POLL_MS`, `RETRY_SCHEDULE_SECONDS`, `DEFAULT_MESSAGE_EXPIRY_SECONDS`), limits (`MAX_BODY_BYTES`, `BULK_MAX`), sessions (`ADMIN_SESSION_HOURS`, `ADMIN_LOGIN_MAX_FAILURES`, `ADMIN_LOCK_MINUTES`), `DEAD_LETTER_RETENTION_DAYS`, `LOG_LEVEL`.
Never commit real values.
