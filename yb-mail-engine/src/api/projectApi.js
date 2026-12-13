// Public project API (what HOW TO?, YB-TECHKONNECT and future apps call). Everything here is scoped to
// the project that owns the API key: there is no way to name another project's id and get its data.
import express from 'express';
import { projectAuth, requireScope } from './auth.js';
import { submitEmail, submitBulk, getMessage } from '../core/mailService.js';
import { projectUsage } from '../core/usage.js';
import { forbidden, notFound, badRequest } from '../core/errors.js';
import { previewDraft } from '../core/templateService.js';
import { UUID_RE } from '../core/validation.js';

export function projectApi(ctx) {
  const { db, cfg, cipher } = ctx;
  const r = express.Router();
  r.use(projectAuth(ctx));

  r.post('/emails/send', requireScope('send'), async (req, res, next) => {
    try {
      const out = await submitEmail(db, cfg, cipher, req.project, req.body);
      res.status(out.duplicate ? 200 : 202).json(out);
    } catch (e) { next(e); }
  });

  r.post('/emails/bulk', requireScope('send'), async (req, res, next) => {
    try { res.status(207).json(await submitBulk(db, cfg, cipher, req.project, req.body)); } catch (e) { next(e); }
  });

  r.get('/emails/:id', requireScope('read'), async (req, res, next) => {
    try {
      if (!UUID_RE.test(req.params.id)) throw notFound('Message not found');
      const m = await getMessage(db, req.project.id, req.params.id);
      // Delivery state and metadata only: never bodies, codes, tokens or the idempotency internals.
      delete m.idempotency_key;
      res.json(m);
    } catch (e) { next(e); }
  });

  r.get('/projects/:id/usage', requireScope('read'), async (req, res, next) => {
    try {
      if (req.params.id !== req.project.id && req.params.id !== req.project.slug) throw forbidden('You can only read your own project usage');
      const u = await projectUsage(db, req.project.id);
      res.json({ project_id: req.project.id, limits: { daily: req.project.daily_quota, monthly: req.project.monthly_quota }, usage: u });
    } catch (e) { next(e); }
  });

  r.get('/templates', requireScope('read'), async (req, res, next) => {
    try {
      const { rows } = await db.query(
        `SELECT t.slug, t.locale, t.category, v.name, v.variables FROM mail_templates t
         JOIN mail_template_versions v ON v.template_id = t.id AND v.version = t.active_version
         WHERE t.project_id = $1 AND t.status = 'active' ORDER BY t.slug, t.locale`, [req.project.id]);
      res.json({ templates: rows.map((t) => ({ slug: t.slug, locale: t.locale, category: t.category, name: t.name, variables: t.variables })) });
    } catch (e) { next(e); }
  });

  r.post('/templates/preview', requireScope('read'), async (req, res, next) => {
    try {
      if (!req.body || typeof req.body.template !== 'string') throw badRequest('invalid_template', 'template (slug) is required');
      const tpl = (await db.query(
        `SELECT v.* FROM mail_templates t JOIN mail_template_versions v ON v.template_id = t.id AND v.version = t.active_version
         WHERE t.project_id = $1 AND t.slug = $2 AND t.locale = $3 AND t.status = 'active'`,
        [req.project.id, req.body.template, req.body.locale || req.project.default_locale])).rows[0];
      if (!tpl) throw notFound('Template not found');
      const out = await previewDraft(db, req.project, { subject: tpl.subject, preview_text: tpl.preview_text, html_body: tpl.html_body, text_body: tpl.text_body, variables: tpl.variables });
      res.json({ subject: out.subject, html: out.html, text: out.text, sample_data: true });
    } catch (e) { next(e); }
  });

  r.get('/providers/status', requireScope('read'), async (req, res, next) => {
    try {
      const p = (await db.query('SELECT status FROM mail_providers WHERE enabled ORDER BY priority LIMIT 1')).rows[0];
      // Deliberately coarse: projects learn whether sending works, not which provider or its limits.
      res.json({ sending: p && ['healthy', 'not_checked'].includes(p.status) ? 'available' : 'degraded' });
    } catch (e) { next(e); }
  });

  return r;
}
