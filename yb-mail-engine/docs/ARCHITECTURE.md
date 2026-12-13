# Architecture

One Node.js service (Express) plus an optional separate worker process, backed by one PostgreSQL database.

```
Project backend ──HTTPS + API key──▶ /api/v1/emails/send ──▶ validate → idempotency → template render
                                                             → quota/rate checks → suppression check
                                                             → mail_messages + mail_queue (payload encrypted)
Worker (tick) ──FOR UPDATE SKIP LOCKED──▶ claim job ──▶ provider adapter (Mailjet v3.1) ──▶ accepted / retry / dead-letter
Mailjet ──Basic-auth webhook──▶ /webhooks/mailjet ──▶ delivered / bounce / spam / unsub ──▶ suppression list
Admin SPA (/admin) ──cookie session + CSRF header──▶ /admin/api/*
```

## Layout
- `src/api` project API, admin API, auth. `src/core` all business logic (templates, mail service, projects, quotas, audit, alerts). `src/providers` adapter interface and Mailjet. `src/workers` queue worker. `src/webhooks` provider event intake. `public/admin` the dashboard (no build step).
- Money, access and approvals are **not** in this service. It only sends email on request.

## Key decisions
- **Postgres is the queue.** No extra infrastructure; jobs survive restarts. Claiming uses `FOR UPDATE SKIP LOCKED`; stuck locks expire.
- **Idempotency** is a unique (project, key) constraint. Same key + same request returns the original message; same key + different request returns 409.
- **Ambiguous sends** (timeout after the request left) are marked `reconcile_required`; the worker asks Mailjet by `CustomID` before any resend, so a timeout never causes a duplicate.
- **"accepted" is not "delivered".** `delivered` is only set from a provider event.
- **Payload encryption.** Recipient variables (e.g. codes) are AES-256-GCM encrypted in the queue and wiped when the job finishes.
- **Project isolation.** Every query is scoped by the project resolved from the API key; admin roles can be project-scoped. Row-level security is not used.
- **Provider independence.** Adapter interface: `name, isConfigured, send, lookupByCustomId, healthCheck`. Automatic failover is intentionally not built (duplicate risk).
