import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectApi } from './api/projectApi.js';
import { adminApi } from './api/adminApi.js';
import { checkWebhookAuth, processMailjetEvents } from './webhooks/mailjet.js';
import { verifyUnsubscribe } from './core/crypto.js';
import { HttpError, tooMany } from './core/errors.js';
import { clientIp } from './api/auth.js';
import { hit } from './core/ratelimit.js';
import { audit } from './core/audit.js';
import { escapeHtml } from './core/templates.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function createApp(ctx) {
  const { db, cfg, logger } = ctx;
  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Strict-Transport-Security': 'max-age=15552000; includeSubDomains',
      'Cache-Control': 'no-store',
    });
    next();
  });
  // Hard request timeout so a slow client cannot hold connections open.
  app.use((req, res, next) => { req.setTimeout(30_000); res.setTimeout(30_000); next(); });
  // Provider webhooks (Mailjet Event API). Mailjet does not sign events, so the documented protection is
  // HTTP Basic credentials over HTTPS. The raw text is parsed here so large MessageIDs keep their exact digits.
  // (Registered before the global JSON parser on purpose.)
  app.post('/webhooks/mailjet', express.text({ type: () => true, limit: cfg.limits.bodyBytes }), async (req, res, next) => {
    try {
      checkWebhookAuth(cfg, req.get('authorization'));
      res.json(await processMailjetEvents(db, typeof req.body === 'string' ? req.body : '{}'));
    } catch (e) { next(e); }
  });

  app.use(express.json({ limit: cfg.limits.bodyBytes, type: ['application/json', 'application/*+json'] }));
  app.use(express.urlencoded({ extended: false, limit: '4kb' }));

  // Public, minimal liveness check: no internals exposed.
  app.get('/api/v1/health', async (req, res) => {
    try { await db.query('SELECT 1'); res.json({ status: 'ok' }); } catch { res.status(503).json({ status: 'unavailable' }); }
  });

  app.get('/api/v1/openapi.json', (req, res) => res.sendFile(path.resolve(here, '../docs/openapi.json')));
  app.use('/api/v1', projectApi(ctx));
  app.use('/admin/api', adminApi(ctx));

  // Unsubscribe (optional emails only). GET shows a confirm page, POST performs it (also RFC 8058 one-click).
  const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font-family:Arial,Helvetica,sans-serif;background:#f1f3f4;margin:0;padding:24px;color:#202124}main{max-width:480px;margin:40px auto;background:#fff;padding:28px;border-radius:8px}button{background:#1a73e8;color:#fff;border:0;border-radius:6px;padding:12px 20px;font-size:16px;cursor:pointer}</style></head><body><main><h1 style="font-size:20px">${escapeHtml(title)}</h1>${body}</main></body></html>`;
  app.get('/u/:token', (req, res) => {
    const t = verifyUnsubscribe(cfg.unsubscribeSecret, req.params.token);
    res.set('Content-Type', 'text/html; charset=utf-8').status(t ? 200 : 400).send(t
      ? page('Unsubscribe', `<p>Stop receiving optional emails (news and announcements) at <strong>${escapeHtml(t.email)}</strong>?</p><p style="font-size:14px;color:#5f6368">You will still receive important account, security and purchase emails.</p><form method="post"><button type="submit">Yes, unsubscribe me</button></form>`)
      : page('Invalid link', '<p>This unsubscribe link is not valid.</p>'));
  });
  app.post('/u/:token', async (req, res, next) => {
    try {
      const rl = await hit(db, `unsub:${clientIp(req)}`, 30, 600);
      if (!rl.allowed) throw tooMany('rate_limited', 'Too many requests', rl.retryAfter);
      const t = verifyUnsubscribe(cfg.unsubscribeSecret, req.params.token);
      if (!t) return res.status(400).set('Content-Type', 'text/html; charset=utf-8').send(page('Invalid link', '<p>This unsubscribe link is not valid.</p>'));
      const proj = (await db.query('SELECT id FROM mail_projects WHERE id = $1', [t.projectId])).rows[0];
      if (proj) {
        await db.query(`INSERT INTO mail_suppressions (scope_key, project_id, email_lower, scope, reason, created_by) VALUES ($1,$2,$3,'optional','unsubscribe','recipient') ON CONFLICT (scope_key, email_lower, scope) DO NOTHING`, [proj.id, proj.id, t.email]);
        await audit(db, { actorType: 'system', actorId: 'recipient', action: 'suppression.unsubscribe', projectId: proj.id, details: { scope: 'optional' } });
      }
      res.set('Content-Type', 'text/html; charset=utf-8').send(page('You are unsubscribed', '<p>You will no longer receive optional emails. Important account and purchase emails will continue.</p>'));
    } catch (e) { next(e); }
  });

  // Admin web app (static). Served with a strict CSP; contains no secrets.
  app.use('/admin', (req, res, next) => {
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    next();
  }, express.static(path.resolve(here, '../public/admin'), { index: 'index.html', maxAge: 0, etag: true, setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
  app.get('/', (req, res) => res.redirect('/admin/'));

  app.use((req, res) => res.status(404).json({ error: { code: 'not_found', message: 'Not found' } }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) {
      if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
      return res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
    }
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: { code: 'payload_too_large', message: 'Request body is too large' } });
    if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) return res.status(400).json({ error: { code: 'invalid_json', message: 'Request body is not valid JSON' } });
    logger.error('unhandled request error', { path: req.path, err });
    return res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong. Please try again.' } });
  });

  return app;
}
