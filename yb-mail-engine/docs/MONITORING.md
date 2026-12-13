# Monitoring

- Dashboard: queue depth, oldest pending, accepted/delivered/failed/bounced, quota use, worker heartbeat, open alerts.
- Alerts (deduplicated): provider auth failure, provider down, quota near/at limit, queue backlog, dead letters, spam complaints, worker stalled.
- `GET /api/v1/health` for uptime checks (use a free external pinger).
- Logs are structured JSON on stdout with secrets redacted and recipients masked; ship them with your host's log tools.
- Delivery, bounce and complaint rates are on the Analytics page; CSV export contains no addresses.
