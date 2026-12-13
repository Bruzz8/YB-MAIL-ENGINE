# Master checklist (status terms from the specification)

Legend: **[VERIFIED]** implemented and covered by passing automated tests · **[AWAITING TESTING]** implemented and checked automatically, needs owner verification · **[BLOCKED — OWNER ACTION]** needs your account/DNS/credentials · **[INCOMPLETE]** not done.

Automated result: **60 of 60 tests pass** (`npm test`). Tests run against real PostgreSQL (PGlite, Postgres compiled to WebAssembly) with a scripted stand-in for the Mailjet HTTP API. **No real email has been sent yet.**

| # | Requirement | Status | Evidence / note |
|---|---|---|---|
| 1 | Existing repositories inspected | **[INCOMPLETE]** | GitHub was not linked to this session, so `how-to-marketplace` and YB-TECHKONNECT could not be read. Nothing here assumes their internals. |
| 2 | Architecture documented | VERIFIED | `docs/ARCHITECTURE.md` describes what exists. |
| 3 | Project registration | VERIFIED | Admin API/UI; test "register a brand-new project…". |
| 4 | Project isolation (backend + queries) | VERIFIED | Cross-project tests (messages, usage, templates, send-as, suppressions, admin scoping). Database row-level security is **not** implemented (application-level scoping only). |
| 5 | Secure project authentication | VERIFIED | Hashed keys, scopes, expiry, revocation tests. |
| 6 | Credential rotation / revocation | VERIFIED | Rotation with grace period; tests. |
| 7 | Mailjet adapter (official v3.1 API) | VERIFIED against a stand-in | Request format and error classification tested. **Not yet tested against the real Mailjet.** |
| 8 | Mailjet authentication tested | **[BLOCKED — OWNER ACTION]** | Needs your API key/secret. |
| 9 | Sender identity verified | **[BLOCKED — OWNER ACTION]** | Verified only by Mailjet; the engine records it only when an administrator confirms. |
| 10 | Domain authentication (SPF/DKIM/DMARC) | **[BLOCKED — OWNER ACTION]** | Use the exact records Mailjet shows you; see `MAILJET_SETUP.md`. |
| 11 | Templates, variable validation, safe rendering | VERIFIED | XSS/injection/CRLF tests; versioning, rollback, preview, test-send. |
| 12 | Queue, worker, restart survival, crash recovery | VERIFIED | Restart, crash-reconcile, expiry tests. Multi-process claiming relies on `FOR UPDATE SKIP LOCKED`; tests use one connection, so run a two-worker soak test on real Postgres before heavy use. |
| 13 | Retry schedule 1m/5m/15m/1h/6h, dead-letter | VERIFIED | Schedule test. |
| 14 | Idempotency, no duplicate sends after timeouts | VERIFIED | Race, conflict, ambiguous-timeout and reconcile tests. |
| 15 | Rate limiting, quotas (project, recipient, provider) | VERIFIED | Quota/reserve/flood tests. |
| 16 | Webhooks (auth, replay, forged events) | VERIFIED against sample payloads | Mailjet does not sign events; Basic auth is the documented protection. Confirm on the first real delivery. |
| 17 | Suppression (hard bounce, complaint, unsubscribe, soft ≠ suppress) | VERIFIED | Tests. |
| 18 | Admin auth, roles, audit (append-only) | VERIFIED | Role matrix, lockout, CSRF, trigger tests. **MFA is not built in**: put the console behind your host's access control for MFA. |
| 19 | Admin console (all 17 sections) | AWAITING TESTING | Rendered in a real browser at desktop and phone width with no console errors; not exercised by a human. |
| 20 | Real analytics, alerts | VERIFIED | Dashboard/analytics/CSV tests (no addresses in CSV). |
| 21 | Multilingual (English + Swahili) | VERIFIED | Locale selection tests. Have a Swahili speaker review wording. |
| 22 | Real external inbox delivery (Gmail + Outlook) | **[BLOCKED — OWNER ACTION]** | Needs Mailjet live. Checklist in `OWNER_ACTIONS.md`. |
| 23 | HOW TO? recovery integration | **[INCOMPLETE]** | Guide and client written (`HOW_TO_INTEGRATION.md`, `examples/`). No change was made to the HOW TO? repo. |
| 24 | YB-TECHKONNECT integration | **[INCOMPLETE]** | Contract documented only. |
| 25 | Deployment verified | **[INCOMPLETE]** | Nothing deployed from this session. |
| 26 | Bulk/campaign management, extra providers, failover | Not built | Phase 6; the adapter interface is ready. Failover is deliberately not implemented because it risks duplicates. |
