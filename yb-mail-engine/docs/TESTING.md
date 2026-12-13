# Testing

`npm test` runs 60 tests (pipeline 17, security 25, admin flows 18) against real Postgres (PGlite, in-process) with a scripted fake Mailjet. No network, no real email. CI: `.github/workflows/ci.yml`.

Covers: validation, idempotency races, templates/XSS, queue restart and crash recovery, retries, quotas, suppression, webhooks, big Mailjet IDs, auth/roles/CSRF, audit immutability, cross-project isolation.

Not covered: real Mailjet, real inboxes, multi-connection Postgres soak, load, human UI use, penetration testing. See `STATUS.md`.
Local trial without a database server: `DATABASE_URL=pglite:./.local-db npm start`.
