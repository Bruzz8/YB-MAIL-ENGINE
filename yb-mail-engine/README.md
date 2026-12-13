# YB MAIL ENGINE

Central transactional email service for YB TECH COMPANY. Applications (HOW TO?, YB-TECHKONNECT, future products) send one authenticated API request; the engine validates it, renders a safe template, queues it in Postgres, delivers it through Mailjet, tracks the result and keeps usage inside your free allowance.

**What it does not do:** it never approves accounts, verifies payments, issues access tokens or touches balances. Applications make business decisions; the engine only sends the email.

## Status in one glance
See [docs/STATUS.md](docs/STATUS.md) for the honest per-requirement checklist and [docs/OWNER_ACTIONS.md](docs/OWNER_ACTIONS.md) for the few things only you can do (Mailjet account, DNS, secrets).

## Quick start (local trial, no accounts needed)
```bash
npm install
cp .env.example .env            # then fill in the three generated secrets
export $(grep -v '^#' .env | xargs)
export DATABASE_URL=pglite:./.local-db     # real Postgres in-process, for trying things out
npm run seed-projects           # event types + HOW TO? and YB-TECHKONNECT with starter templates
BOOTSTRAP_ADMIN_EMAIL=you@yourdomain.com BOOTSTRAP_ADMIN_PASSWORD='Choose-A-Strong-One-1' npm run bootstrap-admin
npm start                       # open http://localhost:8080/admin/
```
Without Mailjet credentials, emails are accepted and stay queued (the dashboard says so). Add the credentials later and they send.

## Production
Use a real Postgres (a **separate** Neon database is the natural fit) and a host that can run a long-lived Node process. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Commands
| Command | Purpose |
|---|---|
| `npm start` | API + admin console (+ embedded worker unless `RUN_EMBEDDED_WORKER=false`) |
| `npm run worker` | Worker only (run as a second process if you prefer) |
| `npm run migrate` | Apply database migrations |
| `npm run seed-projects` | Register event types and the two initial projects (idempotent) |
| `npm run bootstrap-admin` | Create the first SUPER_ADMIN (password via env, never printed) |
| `npm test` | 60 automated tests |

## Documentation
ARCHITECTURE · DATABASE · API · SECURITY · MAILJET_SETUP · DEPLOYMENT · INTEGRATION_GUIDE · HOW_TO_INTEGRATION · YB_TECHKONNECT_INTEGRATION · TEMPLATES · MONITORING · BACKUP_RECOVERY · TESTING · ENVIRONMENT_VARIABLES · ADMIN_GUIDE · PROVIDER_ADAPTERS · QUOTA_MANAGEMENT · TROUBLESHOOTING · RELEASE_NOTES — all in `docs/`. API spec: `docs/openapi.json` (also served at `/api/v1/openapi.json`).
