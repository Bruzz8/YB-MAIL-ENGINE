# What only you can do (in order)

Never paste API keys or passwords into chat. Put them in your host's secret manager / environment variables.

## 1. Give the engine a home
1. Create a **new, separate Postgres database** (for example a new database in your existing Neon account). Copy its connection string.
2. Pick a host that can run a long-lived Node.js process (see `DEPLOYMENT.md`). Cloudflare Workers/Pages cannot run this service as written.
3. Set the environment variables from `.env.example` (generate the three secrets with the commands shown there).
4. Deploy, then run `npm run migrate`, `npm run seed-projects` and `npm run bootstrap-admin` once. Sign in at `https://<your-url>/admin/`.

## 2. Mailjet
1. Create/open your Mailjet account and complete any verification it asks for. Confirm what your plan allows (the free allowance can change).
2. Add and verify the sender address (or the whole sending domain) in Mailjet.
3. Add the **exact** SPF and DKIM DNS records Mailjet shows you at your domain's DNS provider. Add a DMARC record (start with `p=none` and a reporting address). Wait for Mailjet to show them as valid.
4. Create an API key + secret in Mailjet (Account → API key management).
5. In your host's secrets set `MAILJET_API_KEY`, `MAILJET_SECRET_KEY`, `MAILJET_DEFAULT_FROM_EMAIL`. Restart.
6. In the console: **Providers → Edit allowance** (match your real plan), then **Check connection**.
7. **Webhooks:** in Mailjet's event settings add `https://<WEBHOOK_BASIC_USER>:<WEBHOOK_BASIC_PASS>@<your-url>/webhooks/mailjet` for sent, bounce, blocked, spam and unsub. Send a test email and confirm the message turns "delivered" (this also proves Mailjet's Basic-auth header works as expected).
8. In the console, open each project → **Sender identities** → add the From address → after Mailjet confirms it, **Mark verified**.

## 3. First real delivery test
Create an API key for HOW TO? in the console, then use **Templates → Send test** to your Gmail and to an Outlook address. Check: arrives in the inbox (not spam), correct sender and branding, readable on your phone, no duplicate. Only then connect HOW TO?.

## 4. Connect the products
- HOW TO?: follow `HOW_TO_INTEGRATION.md` (needs the repo linked or the change applied by you).
- YB-TECHKONNECT: share/link its repository so the contract can be applied to real code.
