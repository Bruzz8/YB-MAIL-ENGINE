# Project API

Base: `PUBLIC_BASE_URL/api/v1`. Auth: `Authorization: Bearer ybk.<id>.<secret>` (or `x-api-key`). Machine-readable spec: `docs/openapi.json` (also served at `/api/v1/openapi.json`).

| Method | Path | Scope | Purpose |
|---|---|---|---|
| POST | `/emails/send` | send | queue one email (202; 200 for a safe duplicate) |
| POST | `/emails/bulk` | send | up to `BULK_MAX` items; 207 with per-item results |
| GET | `/emails/:id` | read | status of one of **your** messages |
| GET | `/projects/:id/usage` | read | your quota usage |
| GET | `/templates` | read | your templates |
| POST | `/templates/preview` | read | render a draft safely |
| GET | `/providers/status` | read | provider health summary |
| GET | `/health` | none | liveness |

## Send
```json
{ "event_type": "purchase_recovery_code", "template": "purchase-recovery", "locale": "en",
  "recipient": { "email": "a@example.com", "name": "Amina" },
  "variables": { "verification_code": "123456", "verification_expiry": "10 minutes" },
  "idempotency_key": "recovery-<your request id>", "priority": "critical" }
```
Errors use `{ "error": { "code", "message", "details?" } }`. Codes: 400 invalid input, 401 bad key, 403 wrong project/scope, 404, 409 `idempotency_conflict`, 422 unknown event/template/variables, 429 rate/quota (`Retry-After`).
Responses never contain provider secrets, other projects' data or verification codes.
