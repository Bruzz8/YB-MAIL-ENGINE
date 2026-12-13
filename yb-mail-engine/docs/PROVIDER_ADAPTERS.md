# Provider adapters

Interface (`src/providers/index.js`): `name`, `isConfigured()`, `send(message)`, `lookupByCustomId(id)`, `healthCheck()`.
`send` returns `{ ok: true, ... }` or `{ ok: false, kind: 'temporary' | 'permanent' | 'config' | 'ambiguous', errorClass, message, httpStatus }`. `ambiguous` (the request may have been received) triggers reconcile via `lookupByCustomId` before any retry.
To add a provider: implement the interface, register it, add a webhook parser, add tests with a fake of its HTTP API. Failover between providers is deliberately **not** automatic.
