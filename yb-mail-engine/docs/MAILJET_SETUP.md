# Mailjet setup (owner steps)

Nothing here has been done from the build session. Do not paste keys into chat; put them only in your host's secret manager.

1. Create a Mailjet account (free plan; the engine never upgrades a plan). Confirm the current free limits on Mailjet's own pricing page: they change.
2. Account → API Key Management: copy the API key and secret into `MAILJET_API_KEY` / `MAILJET_SECRET_KEY` on the host.
3. Senders & Domains: add your sending domain (or at least one sender address). Mailjet shows the **exact** SPF and DKIM DNS records to publish. Copy them from Mailjet; this project does not invent them. Add a DMARC record according to your policy.
4. Wait until Mailjet shows the domain/sender as verified. Only then mark the sender verified in the admin console (Projects → senders), and set `MAILJET_DEFAULT_FROM_EMAIL` to it.
5. Webhook: in Mailjet → Event tracking (Event API), add the URL `https://WEBHOOK_BASIC_USER:WEBHOOK_BASIC_PASS@YOUR_HOST/webhooks/mailjet` for events sent, bounce, blocked, spam, unsub (opens/clicks are not used). Pick a long random user/pass.
6. Send a test from the admin console (template page → test send) to a Gmail and an Outlook address. Check inbox vs spam, headers (SPF/DKIM pass), and that a `delivered`/`sent` event arrives.
7. **Confirm on the first real event** that Mailjet actually sent the Basic-auth header (watch System health / server logs). If events are rejected with 401, re-check the URL credentials.
8. Watch quota on Usage & quotas. When near the limit mail waits in the queue; nothing upgrades automatically.
