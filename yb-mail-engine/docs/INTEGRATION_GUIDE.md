# Integrating a project

1. Admin → Projects → Register (slug, name, default locale, branding, quotas).
2. Add a sender (must be verified at Mailjet first).
3. Create an API key (shown once). Store it as a server-side secret in that project's backend, never in browser code or a public repo.
4. Choose event types and templates (starters are seeded; edit or add your own).
5. Call `POST /api/v1/emails/send` with a stable `idempotency_key` derived from your own record id. Treat 202/200 as "queued", not "delivered". Retry on network errors/5xx/429 with the **same** key.
6. Never put secrets, full tokens or passwords in variables; codes belong only in templates designed for them.
7. Your own app remains the authority for payments, approvals and access: only call the engine after your decision is made.
See `examples/howto-client.js`.
