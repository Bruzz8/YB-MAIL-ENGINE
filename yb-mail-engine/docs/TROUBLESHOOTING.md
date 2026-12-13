# Troubleshooting

| Symptom | Check |
|---|---|
| Messages stay `pending` | Mailjet keys unset, provider unconfigured/paused, worker not running, quota reached (Quotas page) |
| `provider auth` alert | Wrong/rotated Mailjet key; fix env and restart |
| 401 on send | Key revoked/expired/typo; header must be `Bearer ybk.…` |
| 409 idempotency_conflict | Same key reused with different content: use a new key per logical email |
| 422 unknown template/event | Register/activate it in the admin |
| Webhook 401 | Basic user/pass in Mailjet URL differ from env |
| Accepted but never delivered | Look at bounce/blocked events; check sender/domain verification and spam folder |
| Server will not start | Missing required env (message names it) |
| Admin locked | Wait `ADMIN_LOCK_MINUTES` (the lock expires by itself) |
