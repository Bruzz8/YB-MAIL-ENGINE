# Deployment

**Cloudflare Workers/Pages cannot run this service as written** (long-lived Node process, `pg` TCP connections, polling worker). Use a Node host that stays running (a small VPS, Render, Railway, Fly.io, a container host, etc.; check each one's current free tier and sleep behaviour: a host that sleeps will delay the queue).

1. Create a **new, separate** Postgres database (for example a new Neon database). Never reuse a project's own database.
2. Set the environment variables from `.env.example` (see `ENVIRONMENT_VARIABLES.md`). Generate `MAIL_ENCRYPTION_KEY`, `API_KEY_PEPPER`, `UNSUBSCRIBE_SECRET` yourself. Keep them safe: losing the pepper invalidates all API keys.
3. Build from the `Dockerfile`, or `npm ci --omit=dev && npm start`.
4. Once: `npm run migrate`, `npm run seed-projects`, `npm run bootstrap-admin` (then delete `BOOTSTRAP_ADMIN_PASSWORD`).
5. Serve over HTTPS only; set `PUBLIC_BASE_URL`, `TRUST_PROXY=true`, `COOKIE_SECURE=true`.
6. Worker: `RUN_EMBEDDED_WORKER=true` runs it inside the web process. To scale, set it false and run `npm run worker` separately (run a two-worker test first).
7. Check `GET /api/v1/health`, log in to `/admin`, create a project key, send a test.
8. Put `/admin` behind extra access control (MFA) at your host/proxy.
Status: **not deployed from the build session.**
