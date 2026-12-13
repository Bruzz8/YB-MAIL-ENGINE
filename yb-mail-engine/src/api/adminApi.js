// Administration API. Separate from the project API, separate identities, separate sessions.
// Every route checks the role's permission AND narrows data to the admin's allowed projects in SQL.
import express from 'express';
import { adminAuth, requirePerm, can, scopeIds, assertProjectAccess, clientIp, ROLE_PERMISSIONS } from './auth.js';
import { hit } from '../core/ratelimit.js';
import { audit } from '../core/audit.js';
import { badRequest, conflict, forbidden, notFound, tooMany, unauthorized } from '../core/errors.js';
import { hashPassword, verifyPassword, passwordProblems, randomToken, sha256Hex } from '../core/crypto.js';
import {
  assertEnum, assertInt, assertObject, assertUuid, clampPage, normalizeEmail, UUID_RE,
} from '../core/validation.js';
import * as P from '../core/projects.js';
import * as T from '../core/templateService.js';
import { projectUsage, providerUsage } from '../core/usage.js';
import { getSettings, setSetting, DEFAULT_SETTINGS } from '../core/settings.js';
import { getMessage, submitTestSend } from '../core/mailService.js';
import { cancelJob, retryJob } from '../workers/worker.js';

const ROLES = Object.keys(ROLE_PERMISSIONS);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

function dateRange(q) {
  const to = q.to ? new Date(q.to) : new Date();
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * 86400_000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) throw badRequest('invalid_range', 'Invalid date range');
  if (to - from > 366 * 86400_000) throw badRequest('invalid_range', 'Range may not exceed one year');
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

/** Builds a SQL fragment restricting rows to the admin's projects (and optionally one chosen project). */
function projectFilter(req, column, vals, chosen) {
  const parts = [];
  const ids = scopeIds(req.admin);
  if (ids) { vals.push(ids); parts.push(`${column} = ANY($${vals.length}::uuid[])`); }
  if (chosen) {
    assertUuid(chosen, 'project');
    assertProjectAccess(req.admin, chosen);
    vals.push(chosen); parts.push(`${column} = $${vals.length}`);
  }
  return parts;
}

export function adminApi(ctx) {
  const { db, cfg, cipher, providers, getWorker } = ctx;
  const r = express.Router();

  // ---------------- public: login ----------------
  r.post('/login', wrap(async (req, res) => {
    const { email, password } = assertObject(req.body);
    const ip = clientIp(req);
    const rl1 = await hit(db, `adminlogin:ip:${sha256Hex(ip).slice(0, 16)}`, 20, 900);
    const rl2 = await hit(db, `adminlogin:em:${sha256Hex(String(email).toLowerCase()).slice(0, 16)}`, 10, 900);
    if (!rl1.allowed || !rl2.allowed) throw tooMany('too_many_attempts', 'Too many sign-in attempts. Try again later.', Math.max(rl1.retryAfter, rl2.retryAfter));
    const generic = unauthorized('Incorrect email or password');
    if (typeof email !== 'string' || typeof password !== 'string') throw generic;
    const a = (await db.query('SELECT * FROM mail_admin_users WHERE lower(email) = $1', [email.trim().toLowerCase()])).rows[0];
    if (a?.locked_until && new Date(a.locked_until) > new Date()) throw tooMany('account_locked', 'This account is temporarily locked after repeated failures.', 900);
    const ok = await verifyPassword(password, a ? a.password_hash : 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==');
    if (!a || a.status !== 'active' || !ok) {
      if (a) {
        const n = a.failed_logins + 1;
        const lock = n >= cfg.limits.adminLoginMaxFailures;
        await db.query(`UPDATE mail_admin_users SET failed_logins = $2, locked_until = CASE WHEN $3 THEN now() + ($4 || ' minutes')::interval ELSE locked_until END WHERE id = $1`,
          [a.id, lock ? 0 : n, lock, String(cfg.limits.adminLockMinutes)]);
      }
      await audit(db, { actorType: 'admin', actorId: String(email).slice(0, 100), action: 'admin.login_failed', ip });
      throw generic;
    }
    const token = randomToken(32);
    await db.query(`INSERT INTO mail_admin_sessions (admin_id, token_hash, expires_at, ip) VALUES ($1,$2, now() + ($3 || ' hours')::interval, $4)`, [a.id, sha256Hex(token), String(cfg.adminSessionHours), ip]);
    await db.query('UPDATE mail_admin_users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [a.id]);
    await audit(db, { actorType: 'admin', actorId: a.email, action: 'admin.login', ip });
    res.cookie('ybm_session', token, { httpOnly: true, sameSite: 'strict', secure: cfg.cookieSecure, maxAge: cfg.adminSessionHours * 3600_000, path: '/' });
    res.json({ ok: true });
  }));

  // Lets the console learn "am I signed in?" without producing a 401 in the browser console.
  r.get('/session', wrap(async (req, res) => {
    const cookie = /(?:^|;\s*)ybm_session=([A-Za-z0-9_-]{20,100})/.exec(req.get('cookie') || '');
    const ok = cookie && (await db.query(`SELECT 1 FROM mail_admin_sessions s JOIN mail_admin_users a ON a.id = s.admin_id WHERE s.token_hash = $1 AND s.expires_at > now() AND a.status = 'active'`, [sha256Hex(cookie[1])])).rowCount > 0;
    res.json({ signedIn: Boolean(ok) });
  }));

  r.use(adminAuth(ctx));

  r.post('/logout', wrap(async (req, res) => {
    await db.query('DELETE FROM mail_admin_sessions WHERE id = $1', [req.admin.session_id]);
    res.clearCookie('ybm_session', { path: '/' });
    res.json({ ok: true });
  }));

  r.get('/me', wrap(async (req, res) => {
    const a = req.admin;
    res.json({ email: a.email, name: a.name, role: a.role, assigned_projects: a.assigned_projects, permissions: ROLE_PERMISSIONS[a.role] });
  }));

  // ---------------- dashboard ----------------
  r.get('/dashboard', requirePerm('projects.read'), wrap(async (req, res) => {
    const days = { today: 1, '7d': 7, '30d': 30, '90d': 90 }[req.query.range || '7d'] || 7;
    const vals = [days]; const pf = projectFilter(req, 'm.project_id', vals, req.query.project);
    const base = `m.created_at > now() - ($1::int * interval '1 day')${pf.length ? ' AND ' + pf.join(' AND ') : ''}`;
    const counts = (await db.query(`SELECT m.status, count(*)::int AS n FROM mail_messages m WHERE ${base} GROUP BY m.status`, vals)).rows;
    const by = Object.fromEntries(counts.map((c) => [c.status, c.n]));
    const total = counts.reduce((s, c) => s + c.n, 0);
    const bounced = (await db.query(`SELECT count(*)::int AS n FROM mail_messages m WHERE ${base} AND m.failure_category IN ('hard_bounce','soft_bounce')`, vals)).rows[0].n;
    const qv = []; const qf = projectFilter(req, 'project_id', qv, req.query.project);
    const queue = Object.fromEntries((await db.query(`SELECT state, count(*)::int AS n FROM mail_queue ${qf.length ? 'WHERE ' + qf.join(' AND ') : ''} GROUP BY state`, qv)).rows.map((x) => [x.state, x.n]));
    const retrying = (await db.query(`SELECT count(*)::int AS n FROM mail_queue WHERE state='pending' AND attempts > 0 ${qf.length ? 'AND ' + qf.join(' AND ') : ''}`, qv)).rows[0].n;
    const prov = (await db.query('SELECT * FROM mail_providers ORDER BY priority')).rows;
    const pu = await providerUsage(db);
    const lv = []; const lf = projectFilter(req, 'project_id', lv);
    const alerts = (await db.query(`SELECT id, at, severity, kind, message FROM mail_alerts WHERE acknowledged_at IS NULL ${lf.length ? 'AND (project_id IS NULL OR ' + lf.join(' AND ') + ')' : ''} ORDER BY at DESC LIMIT 10`, lv)).rows;
    const w = getWorker?.();
    res.json({
      range_days: days,
      metrics: {
        submitted: { value: total, source: 'Requests accepted into the engine in the selected range' },
        provider_accepted: { value: (by.accepted || 0) + (by.delivered || 0), source: 'Messages the provider accepted (this is NOT proof of inbox delivery)' },
        delivered: { value: by.delivered || 0, source: 'Confirmed by provider delivery events (webhook)' },
        failed: { value: (by.failed || 0) + (by.dead_lettered || 0), source: 'Permanently failed or dead-lettered' },
        deferred: { value: (by.deferred || 0) + (by.retrying || 0), source: 'Waiting for a retry or deferred by the provider' },
        bounced: { value: bounced, source: 'Hard or soft bounce events from the provider' },
        suppressed: { value: by.suppressed || 0, source: 'Not sent because the recipient is suppressed' },
        expired: { value: by.expired || 0, source: 'Expired before they could be sent (never sent late)' },
      },
      queue: { pending: queue.pending || 0, processing: queue.processing || 0, retrying, dead: queue.dead || 0 },
      provider: prov.map((p) => ({ name: p.name, status: p.status, enabled: p.enabled, daily_limit: p.daily_limit, monthly_limit: p.monthly_limit, last_success_at: p.last_success_at, last_failure_at: p.last_failure_at,
        used_today: pu.day_accepted, used_month: pu.month_accepted, remaining_today: Math.max(0, p.daily_limit - pu.day_accepted), remaining_month: Math.max(0, p.monthly_limit - pu.month_accepted) })),
      worker: w ? w.status() : null,
      alerts,
    });
  }));

  // ---------------- projects ----------------
  r.get('/projects', requirePerm('projects.read'), wrap(async (req, res) => {
    const rows = await P.listProjects(db, scopeIds(req.admin));
    res.json({ projects: rows.map(P.publicProject) });
  }));

  r.post('/projects', requirePerm('projects.create'), wrap(async (req, res) => {
    const p = await P.createProject(db, req.body, req.actor);
    res.status(201).json(P.publicProject(p));
  }));

  r.get('/projects/:id', requirePerm('projects.read'), wrap(async (req, res) => {
    assertUuid(req.params.id); assertProjectAccess(req.admin, req.params.id);
    const p = await P.getProject(db, req.params.id);
    res.json({ ...P.publicProject(p), senders: await P.listSenders(db, p.id), usage: await projectUsage(db, p.id) });
  }));

  r.patch('/projects/:id', wrap(async (req, res) => {
    assertUuid(req.params.id); assertProjectAccess(req.admin, req.params.id);
    const full = can(req.admin, 'projects.update');
    if (!full && !can(req.admin, 'projects.settings')) throw forbidden('Your role does not allow this action');
    // Limited roles may only touch presentation settings: never status, quotas or rate limits.
    const allowedKeys = full ? undefined : ['description', 'branding', 'reply_to'];
    const p = await P.updateProject(db, req.params.id, req.body, req.actor, { allowedKeys });
    res.json(P.publicProject(p));
  }));

  r.get('/projects/:id/usage', requirePerm('usage.read'), wrap(async (req, res) => {
    assertUuid(req.params.id); assertProjectAccess(req.admin, req.params.id);
    res.json(await projectUsage(db, req.params.id));
  }));

  // credentials (SUPER_ADMIN only)
  r.get('/projects/:id/credentials', requirePerm('credentials.manage'), wrap(async (req, res) => {
    assertUuid(req.params.id); res.json({ credentials: await P.listCredentials(db, req.params.id) });
  }));
  r.post('/projects/:id/credentials', requirePerm('credentials.manage'), wrap(async (req, res) => {
    assertUuid(req.params.id);
    const c = await P.createCredential(db, cfg, req.params.id, req.body || {}, req.actor);
    res.set('Cache-Control', 'no-store').status(201).json({ ...c, notice: 'Copy this key now. It is shown only once and cannot be retrieved later.' });
  }));
  r.post('/projects/:id/credentials/:cid/revoke', requirePerm('credentials.manage'), wrap(async (req, res) => {
    assertUuid(req.params.id); assertUuid(req.params.cid);
    await P.revokeCredential(db, req.params.id, req.params.cid, req.actor); res.json({ ok: true });
  }));
  r.post('/projects/:id/credentials/:cid/rotate', requirePerm('credentials.manage'), wrap(async (req, res) => {
    assertUuid(req.params.id); assertUuid(req.params.cid);
    const c = await P.rotateCredential(db, cfg, req.params.id, req.params.cid, { graceHours: req.body?.grace_hours ?? 24 }, req.actor);
    res.set('Cache-Control', 'no-store').status(201).json({ ...c, notice: 'Copy this key now. The old key keeps working only for the grace period.' });
  }));

  // senders
  r.post('/projects/:id/senders', requirePerm('senders.manage'), wrap(async (req, res) => {
    assertUuid(req.params.id); assertProjectAccess(req.admin, req.params.id);
    res.status(201).json(await P.createSender(db, req.params.id, assertObject(req.body), req.actor));
  }));
  r.get('/projects/:id/senders', requirePerm('projects.read'), wrap(async (req, res) => {
    assertUuid(req.params.id); assertProjectAccess(req.admin, req.params.id);
    res.json({ senders: await P.listSenders(db, req.params.id) });
  }));
  // "verified" is a record of what the provider confirmed. Only SUPER_ADMIN can mark it, never automatically.
  r.post('/projects/:id/senders/:sid/verify', requirePerm('providers.manage'), wrap(async (req, res) => {
    assertUuid(req.params.id); assertUuid(req.params.sid);
    res.json(await P.setSenderVerified(db, req.params.id, req.params.sid, req.body?.verified !== false, req.actor));
  }));

  // ---------------- templates ----------------
  const loadProject = async (req) => { assertUuid(req.params.id); assertProjectAccess(req.admin, req.params.id); return P.getProject(db, req.params.id); };

  r.get('/templates', requirePerm('templates.read'), wrap(async (req, res) => {
    const { limit, offset } = clampPage(req.query);
    if (req.query.project) { assertUuid(req.query.project, 'project'); assertProjectAccess(req.admin, req.query.project); }
    const rows = await T.listTemplates(db, { projectIds: scopeIds(req.admin), projectId: req.query.project, category: req.query.category, locale: req.query.locale, status: req.query.status, q: req.query.q, limit, offset });
    res.json({ templates: rows.map(({ project_id, id, slug, locale, category, status, active_version, name, subject, project_slug, updated_at }) => ({ id, project_id, project_slug, slug, locale, category, status, active_version, name, subject, updated_at })) });
  }));
  r.post('/projects/:id/templates', requirePerm('templates.write'), wrap(async (req, res) => {
    res.status(201).json(await T.createTemplate(db, await loadProject(req), req.body, req.actor));
  }));
  r.get('/projects/:id/templates/:tid', requirePerm('templates.read'), wrap(async (req, res) => {
    await loadProject(req); assertUuid(req.params.tid); res.json(await T.getTemplate(db, req.params.id, req.params.tid));
  }));
  r.post('/projects/:id/templates/:tid/versions', requirePerm('templates.write'), wrap(async (req, res) => {
    assertUuid(req.params.tid); res.status(201).json(await T.addVersion(db, await loadProject(req), req.params.tid, req.body, req.actor));
  }));
  r.post('/projects/:id/templates/:tid/activate', requirePerm('templates.write'), wrap(async (req, res) => {
    await loadProject(req); assertUuid(req.params.tid);
    await T.setActiveVersion(db, req.params.id, req.params.tid, assertInt(req.body?.version, { min: 1, max: 100000, field: 'version' }), req.actor); res.json({ ok: true });
  }));
  r.post('/projects/:id/templates/:tid/rollback', requirePerm('templates.write'), wrap(async (req, res) => {
    await loadProject(req); assertUuid(req.params.tid);
    await T.rollback(db, req.params.id, req.params.tid, assertInt(req.body?.version, { min: 1, max: 100000, field: 'version' }), req.actor); res.json({ ok: true });
  }));
  r.post('/projects/:id/templates/:tid/status', requirePerm('templates.write'), wrap(async (req, res) => {
    await loadProject(req); assertUuid(req.params.tid);
    await T.setTemplateStatus(db, req.params.id, req.params.tid, assertEnum(req.body?.status, ['active', 'inactive', 'archived'], 'status'), req.actor); res.json({ ok: true });
  }));
  r.post('/projects/:id/templates/:tid/restore', requirePerm('templates.write'), wrap(async (req, res) => {
    await loadProject(req); assertUuid(req.params.tid); await T.restoreTemplate(db, req.params.id, req.params.tid, req.actor); res.json({ ok: true });
  }));
  r.post('/projects/:id/templates/:tid/duplicate', requirePerm('templates.write'), wrap(async (req, res) => {
    assertUuid(req.params.tid); res.status(201).json(await T.duplicateTemplate(db, await loadProject(req), req.params.tid, req.body || {}, req.actor));
  }));
  r.get('/projects/:id/templates/:tid/compare', requirePerm('templates.read'), wrap(async (req, res) => {
    await loadProject(req); assertUuid(req.params.tid);
    res.json(await T.compareVersions(db, req.params.id, req.params.tid, Number(req.query.a), Number(req.query.b)));
  }));
  r.get('/projects/:id/templates/:tid/preview', requirePerm('templates.read'), wrap(async (req, res) => {
    const p = await loadProject(req); assertUuid(req.params.tid);
    res.json(await T.previewTemplateVersion(db, p, req.params.tid, req.query.version ? Number(req.query.version) : null));
  }));
  r.post('/projects/:id/templates/preview-draft', requirePerm('templates.read'), wrap(async (req, res) => {
    res.json(await T.previewDraft(db, await loadProject(req), assertObject(req.body)));
  }));
  r.post('/projects/:id/templates/:tid/test-send', requirePerm('templates.testsend'), wrap(async (req, res) => {
    const p = await loadProject(req); assertUuid(req.params.tid);
    const tpl = (await db.query('SELECT * FROM mail_templates WHERE id=$1 AND project_id=$2', [req.params.tid, p.id])).rows[0];
    if (!tpl) throw notFound('Template not found');
    const ver = (await db.query('SELECT * FROM mail_template_versions WHERE template_id=$1 AND version = COALESCE($2::int,$3::int)', [tpl.id, req.body?.version ?? null, tpl.active_version])).rows[0];
    if (!ver) throw notFound('Version not found');
    res.status(202).json(await submitTestSend(db, cfg, cipher, p, tpl, ver, req.body?.to, req.actor));
  }));

  // ---------------- messages & queue ----------------
  r.get('/messages', requirePerm('messages.read'), wrap(async (req, res) => {
    const { limit, offset } = clampPage(req.query);
    const vals = []; const where = projectFilter(req, 'm.project_id', vals, req.query.project);
    const add = (cond, v) => { vals.push(v); where.push(cond.replace('?', `$${vals.length}`)); };
    if (req.query.status) add('m.status = ?', req.query.status);
    if (req.query.category) add('m.category = ?', req.query.category);
    if (req.query.provider) add('m.provider = ?', req.query.provider);
    if (req.query.from) add('m.created_at >= ?', new Date(req.query.from));
    if (req.query.to) add('m.created_at <= ?', new Date(req.query.to));
    if (req.query.q) {
      const like = `%${String(req.query.q).replace(/[%_\\]/g, '\\$&')}%`;
      vals.push(like, like, like); const n = vals.length;
      where.push(`(lower(m.recipient_email) LIKE lower($${n - 2}) OR m.subject ILIKE $${n - 1} OR m.business_ref ILIKE $${n})`);
    }
    vals.push(limit, offset);
    const rows = (await db.query(
      `SELECT m.id, m.project_id, p.slug AS project, m.event_type, m.category, m.template_slug, m.recipient_email, m.subject, m.status, m.provider, m.provider_message_id,
              m.failure_category, m.business_ref, m.created_at, m.accepted_at, m.delivered_at,
              (SELECT count(*)::int FROM mail_delivery_attempts a WHERE a.message_id = m.id) AS attempts
       FROM mail_messages m JOIN mail_projects p ON p.id = m.project_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY m.created_at DESC, m.id LIMIT $${vals.length - 1} OFFSET $${vals.length}`, vals)).rows;
    res.json({ messages: rows, limit, offset });
  }));

  r.get('/messages/:id', requirePerm('messages.read'), wrap(async (req, res) => {
    if (!UUID_RE.test(req.params.id)) throw notFound('Message not found');
    const ref = (await db.query('SELECT project_id FROM mail_messages WHERE id = $1', [req.params.id])).rows[0];
    if (!ref) throw notFound('Message not found');
    assertProjectAccess(req.admin, ref.project_id);
    const m = await getMessage(db, ref.project_id, req.params.id);
    delete m.idempotency_key;
    res.json(m);
  }));

  r.get('/queue', requirePerm('queue.read'), wrap(async (req, res) => {
    const { limit, offset } = clampPage(req.query);
    const state = req.query.state ? assertEnum(req.query.state, ['pending', 'processing', 'done', 'dead', 'cancelled'], 'state') : null;
    const vals = []; const where = projectFilter(req, 'q.project_id', vals, req.query.project);
    if (state) { vals.push(state); where.push(`q.state = $${vals.length}`); } else where.push(`q.state IN ('pending','processing','dead')`);
    vals.push(limit, offset);
    const rows = (await db.query(
      `SELECT q.message_id, q.project_id, p.slug AS project, q.state, q.priority, q.attempts, q.max_attempts, q.next_attempt_at, q.expires_at, q.reconcile_required,
              q.created_at, extract(epoch FROM (now() - q.created_at))::int AS age_seconds, m.category, m.recipient_email, m.status, m.failure_category, m.last_error
       FROM mail_queue q JOIN mail_messages m ON m.id = q.message_id JOIN mail_projects p ON p.id = q.project_id
       WHERE ${where.join(' AND ')} ORDER BY q.created_at DESC LIMIT $${vals.length - 1} OFFSET $${vals.length}`, vals)).rows;
    res.json({ jobs: rows });
  }));
  r.post('/queue/:mid/cancel', requirePerm('queue.manage'), wrap(async (req, res) => {
    assertUuid(req.params.mid);
    if (!(await cancelJob(db, req.params.mid, scopeIds(req.admin), req.actor))) throw conflict('not_cancellable', 'Only pending jobs can be cancelled');
    res.json({ ok: true });
  }));
  r.post('/queue/:mid/retry', requirePerm('queue.manage'), wrap(async (req, res) => {
    assertUuid(req.params.mid);
    const out = await retryJob(db, req.params.mid, scopeIds(req.admin), req.actor);
    if (!out.ok) throw conflict(out.reason, out.reason === 'payload_expired' ? 'The message content was wiped after the retention period; ask the application to resend.' : 'Only dead-lettered jobs can be retried');
    res.json({ ok: true });
  }));

  // ---------------- providers ----------------
  r.get('/providers', requirePerm('providers.read'), wrap(async (req, res) => {
    const rows = (await db.query('SELECT * FROM mail_providers ORDER BY priority')).rows;
    const pu = await providerUsage(db);
    res.json({ providers: rows.map((p) => {
      const a = providers.get(p.name);
      return { name: p.name, enabled: p.enabled, priority: p.priority, status: p.status, configured: Boolean(a?.isConfigured()), daily_limit: p.daily_limit, monthly_limit: p.monthly_limit,
        used_today: pu.day_accepted, used_month: pu.month_accepted, remaining_today: Math.max(0, p.daily_limit - pu.day_accepted), remaining_month: Math.max(0, p.monthly_limit - pu.month_accepted),
        last_success_at: p.last_success_at, last_failure_at: p.last_failure_at, last_error: p.last_error, consecutive_failures: p.consecutive_failures,
        environment: cfg.env, note: 'Credentials are read from server environment variables and are never shown here.' };
    }) });
  }));
  r.patch('/providers/:name', requirePerm('providers.manage'), wrap(async (req, res) => {
    const b = assertObject(req.body);
    const row = (await db.query('SELECT * FROM mail_providers WHERE name = $1', [req.params.name])).rows[0];
    if (!row) throw notFound('Provider not found');
    const next = {
      enabled: b.enabled ?? row.enabled,
      priority: b.priority ?? row.priority,
      daily_limit: b.daily_limit ?? row.daily_limit,
      monthly_limit: b.monthly_limit ?? row.monthly_limit,
      status: b.paused === true ? 'paused' : (b.paused === false && row.status === 'paused' ? 'not_checked' : row.status),
    };
    assertInt(next.daily_limit, { min: 0, max: 10_000_000, field: 'daily_limit' }); assertInt(next.monthly_limit, { min: 0, max: 100_000_000, field: 'monthly_limit' }); assertInt(next.priority, { min: 1, max: 100, field: 'priority' });
    await db.query('UPDATE mail_providers SET enabled=$2, priority=$3, daily_limit=$4, monthly_limit=$5, status=$6, updated_at=now() WHERE name=$1', [row.name, Boolean(next.enabled), next.priority, next.daily_limit, next.monthly_limit, next.status]);
    await audit(db, { ...req.actor, action: 'provider.update', target: row.name, details: { enabled: next.enabled, daily_limit: next.daily_limit, monthly_limit: next.monthly_limit, paused: next.status === 'paused' } });
    res.json({ ok: true });
  }));
  r.post('/providers/:name/check', requirePerm('providers.manage'), wrap(async (req, res) => {
    const a = providers.get(req.params.name);
    if (!a) throw notFound('Provider not found');
    if (!a.isConfigured()) return res.json({ ok: false, status: 'not_configured', detail: 'Credentials are not configured on the server yet.' });
    const h = await a.healthCheck();
    await db.query(`UPDATE mail_providers SET status=$2, last_error=$3, updated_at=now(), last_success_at = CASE WHEN $4 THEN now() ELSE last_success_at END, last_failure_at = CASE WHEN $4 THEN last_failure_at ELSE now() END WHERE name=$1`, [a.name, h.status, h.ok ? null : h.detail, h.ok]);
    await audit(db, { ...req.actor, action: 'provider.check', target: a.name, details: { status: h.status } });
    res.json({ ok: h.ok, status: h.status, detail: h.detail, provider_senders: h.senders || [] });
  }));

  // ---------------- suppressions ----------------
  r.get('/suppressions', requirePerm('suppressions.read'), wrap(async (req, res) => {
    const { limit, offset } = clampPage(req.query);
    const vals = []; const ids = scopeIds(req.admin); const where = [];
    if (ids) { vals.push(ids); where.push(`(s.project_id = ANY($${vals.length}::uuid[]))`); }
    if (req.query.q) { vals.push(`%${String(req.query.q).replace(/[%_\\]/g, '\\$&')}%`); where.push(`s.email_lower LIKE lower($${vals.length})`); }
    vals.push(limit, offset);
    const rows = (await db.query(`SELECT s.id, s.scope_key, s.project_id, p.slug AS project, s.email_lower AS email, s.scope, s.reason, s.created_by, s.created_at
      FROM mail_suppressions s LEFT JOIN mail_projects p ON p.id = s.project_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY s.created_at DESC LIMIT $${vals.length - 1} OFFSET $${vals.length}`, vals)).rows;
    res.json({ suppressions: rows });
  }));
  r.post('/suppressions', requirePerm('suppressions.manage'), wrap(async (req, res) => {
    const b = assertObject(req.body);
    const email = normalizeEmail(b.email).toLowerCase();
    const scope = assertEnum(b.scope || 'all', ['all', 'optional'], 'scope');
    let projectId = b.project_id ? assertUuid(b.project_id, 'project_id') : null;
    if (projectId) assertProjectAccess(req.admin, projectId); else if (scopeIds(req.admin)) throw forbidden('Company-wide suppressions need a company-wide role');
    await db.query(`INSERT INTO mail_suppressions (scope_key, project_id, email_lower, scope, reason, created_by) VALUES ($1,$2,$3,$4,'manual',$5) ON CONFLICT (scope_key, email_lower, scope) DO NOTHING`,
      [projectId || '*', projectId, email, scope, req.admin.email]);
    await audit(db, { ...req.actor, action: 'suppression.add', projectId, target: email, details: { scope } });
    res.status(201).json({ ok: true });
  }));
  r.delete('/suppressions/:id', requirePerm('suppressions.manage'), wrap(async (req, res) => {
    const s = (await db.query('SELECT * FROM mail_suppressions WHERE id = $1', [Number(req.params.id) || 0])).rows[0];
    if (!s) throw notFound('Suppression not found');
    if (s.project_id) assertProjectAccess(req.admin, s.project_id); else if (scopeIds(req.admin)) throw forbidden();
    // A spam complaint is not lifted casually: SUPER_ADMIN only.
    if (s.reason === 'complaint' && req.admin.role !== 'SUPER_ADMIN') throw forbidden('Only a SUPER_ADMIN can lift a spam-complaint suppression');
    await db.query('DELETE FROM mail_suppressions WHERE id = $1', [s.id]);
    await audit(db, { ...req.actor, action: 'suppression.remove', projectId: s.project_id, target: s.email_lower, details: { reason: s.reason } });
    res.json({ ok: true });
  }));

  // ---------------- analytics (real data from mail_usage_daily / mail_messages) ----------------
  async function analytics(req) {
    const { from, to } = dateRange(req.query);
    const vals = [from, to]; const pf = projectFilter(req, 'u.project_id', vals, req.query.project);
    const cat = req.query.category ? (vals.push(String(req.query.category)), `AND u.category = $${vals.length}`) : '';
    const where = `u.day BETWEEN $1::date AND $2::date ${cat} ${pf.length ? 'AND ' + pf.join(' AND ') : ''}`;
    const sums = 'sum(submitted)::int AS submitted, sum(attempts)::int AS attempts, sum(accepted)::int AS accepted, sum(delivered)::int AS delivered, sum(failed)::int AS failed, sum(bounced)::int AS bounced, sum(complaints)::int AS complaints, sum(suppressed)::int AS suppressed';
    const daily = (await db.query(`SELECT u.day::text AS day, ${sums} FROM mail_usage_daily u WHERE ${where} GROUP BY u.day ORDER BY u.day`, vals)).rows;
    const byProject = (await db.query(`SELECT p.slug AS project, ${sums} FROM mail_usage_daily u JOIN mail_projects p ON p.id = u.project_id WHERE ${where} GROUP BY p.slug ORDER BY p.slug`, vals)).rows;
    const byCategory = (await db.query(`SELECT u.category, ${sums} FROM mail_usage_daily u WHERE ${where} GROUP BY u.category ORDER BY u.category`, vals)).rows;
    const mv = [from, to]; const mf = projectFilter(req, 'm.project_id', mv, req.query.project);
    const perf = (await db.query(
      `SELECT count(*)::int AS measured, COALESCE(round(avg(extract(epoch FROM (accepted_at - created_at)))::numeric,1),0)::float AS avg_seconds_to_accept,
              COALESCE(round(max(extract(epoch FROM (accepted_at - created_at)))::numeric,1),0)::float AS max_seconds_to_accept,
              COALESCE(round(100.0 * count(*) FILTER (WHERE EXISTS (SELECT 1 FROM mail_delivery_attempts a WHERE a.message_id = m.id AND a.attempt_no > 1)) / NULLIF(count(*),0),1),0)::float AS retry_rate_percent
       FROM mail_messages m WHERE m.accepted_at IS NOT NULL AND m.created_at::date BETWEEN $1::date AND $2::date ${mf.length ? 'AND ' + mf.join(' AND ') : ''}`, mv)).rows[0];
    const providerPerf = (await db.query(
      `SELECT m.provider, count(*)::int AS accepted, count(*) FILTER (WHERE m.status='delivered')::int AS delivered, count(*) FILTER (WHERE m.failure_category IN ('hard_bounce','soft_bounce'))::int AS bounced
       FROM mail_messages m WHERE m.provider IS NOT NULL AND m.created_at::date BETWEEN $1::date AND $2::date ${mf.length ? 'AND ' + mf.join(' AND ') : ''} GROUP BY m.provider`, mv)).rows;
    return { from, to, daily, by_project: byProject, by_category: byCategory, queue_performance: perf, provider_performance: providerPerf };
  }
  r.get('/analytics', requirePerm('analytics.read'), wrap(async (req, res) => res.json(await analytics(req))));
  // CSV export contains aggregate counts only: no recipient addresses or message content.
  r.get('/analytics.csv', requirePerm('analytics.read'), wrap(async (req, res) => {
    const a = await analytics(req);
    const head = ['day', 'submitted', 'attempts', 'accepted', 'delivered', 'failed', 'bounced', 'complaints', 'suppressed'];
    const csv = [head.join(','), ...a.daily.map((d) => head.map((h) => d[h]).join(','))].join('\n');
    await audit(db, { ...req.actor, action: 'report.export', details: { from: a.from, to: a.to } });
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="yb-mail-usage-${a.from}_${a.to}.csv"`).send(csv);
  }));

  // ---------------- audit, alerts ----------------
  r.get('/audit', requirePerm('audit.read'), wrap(async (req, res) => {
    const { limit, offset } = clampPage(req.query);
    const vals = []; const where = [];
    if (req.query.action) { vals.push(`${String(req.query.action).replace(/[%_\\]/g, '\\$&')}%`); where.push(`action LIKE $${vals.length}`); }
    vals.push(limit, offset);
    const rows = (await db.query(`SELECT id, at, actor_type, actor_id, action, project_id, target, details, ip FROM mail_audit_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY at DESC, id DESC LIMIT $${vals.length - 1} OFFSET $${vals.length}`, vals)).rows;
    res.json({ entries: rows });
  }));
  r.get('/alerts', requirePerm('alerts.read'), wrap(async (req, res) => {
    const vals = []; const ids = scopeIds(req.admin);
    const where = [req.query.all === '1' ? 'true' : 'acknowledged_at IS NULL'];
    if (ids) { vals.push(ids); where.push(`(project_id IS NULL OR project_id = ANY($1::uuid[]))`); }
    res.json({ alerts: (await db.query(`SELECT * FROM mail_alerts WHERE ${where.join(' AND ')} ORDER BY at DESC LIMIT 100`, vals)).rows });
  }));
  r.post('/alerts/:id/ack', requirePerm('alerts.manage'), wrap(async (req, res) => {
    await db.query('UPDATE mail_alerts SET acknowledged_at = now(), acknowledged_by = $2 WHERE id = $1 AND acknowledged_at IS NULL', [Number(req.params.id) || 0, req.admin.email]);
    res.json({ ok: true });
  }));

  // ---------------- administrators (SUPER_ADMIN) ----------------
  r.get('/admins', requirePerm('admins.manage'), wrap(async (req, res) => {
    res.json({ admins: (await db.query('SELECT id,email,name,role,assigned_projects,status,last_login_at,created_at FROM mail_admin_users ORDER BY email')).rows });
  }));
  r.post('/admins', requirePerm('admins.manage'), wrap(async (req, res) => {
    const b = assertObject(req.body);
    const email = normalizeEmail(b.email).toLowerCase();
    const role = assertEnum(b.role, ROLES, 'role');
    const problems = passwordProblems(b.password);
    if (problems.length) throw badRequest('weak_password', `Password needs ${problems.join(', ')}`);
    const assigned = Array.isArray(b.assigned_projects) ? b.assigned_projects.map((x) => assertUuid(x)) : [];
    if (role === 'PROJECT_ADMIN' && !assigned.length) throw badRequest('no_projects', 'A PROJECT_ADMIN must be assigned at least one project');
    try {
      const row = (await db.query('INSERT INTO mail_admin_users (email,name,password_hash,role,assigned_projects) VALUES ($1,$2,$3,$4,$5) RETURNING id,email,name,role,assigned_projects,status',
        [email, String(b.name || email).slice(0, 100), await hashPassword(b.password), role, assigned])).rows[0];
      await audit(db, { ...req.actor, action: 'admin.create', target: email, details: { role } });
      res.status(201).json(row);
    } catch (e) { if (/unique|duplicate/i.test(e.message)) throw conflict('admin_exists', 'An administrator with this email already exists'); throw e; }
  }));
  r.patch('/admins/:id', requirePerm('admins.manage'), wrap(async (req, res) => {
    assertUuid(req.params.id);
    const b = assertObject(req.body);
    const cur = (await db.query('SELECT * FROM mail_admin_users WHERE id=$1', [req.params.id])).rows[0];
    if (!cur) throw notFound('Administrator not found');
    const role = b.role ? assertEnum(b.role, ROLES, 'role') : cur.role;
    const status = b.status ? assertEnum(b.status, ['active', 'disabled'], 'status') : cur.status;
    const assigned = Array.isArray(b.assigned_projects) ? b.assigned_projects.map((x) => assertUuid(x)) : cur.assigned_projects;
    if (cur.id === req.admin.id && (role !== 'SUPER_ADMIN' || status !== 'active')) throw conflict('self_lockout', 'You cannot remove your own SUPER_ADMIN access');
    if (cur.role === 'SUPER_ADMIN' && (role !== 'SUPER_ADMIN' || status !== 'active')) {
      const others = (await db.query(`SELECT count(*)::int AS n FROM mail_admin_users WHERE role='SUPER_ADMIN' AND status='active' AND id <> $1`, [cur.id])).rows[0].n;
      if (!others) throw conflict('last_super_admin', 'There must always be at least one active SUPER_ADMIN');
    }
    let hash = cur.password_hash;
    if (b.password !== undefined) { const pr = passwordProblems(b.password); if (pr.length) throw badRequest('weak_password', `Password needs ${pr.join(', ')}`); hash = await hashPassword(b.password); }
    await db.query('UPDATE mail_admin_users SET role=$2,status=$3,assigned_projects=$4,password_hash=$5,name=$6 WHERE id=$1', [cur.id, role, status, assigned, hash, b.name ? String(b.name).slice(0, 100) : cur.name]);
    if (status !== 'active' || b.password !== undefined) await db.query('DELETE FROM mail_admin_sessions WHERE admin_id=$1', [cur.id]);
    await audit(db, { ...req.actor, action: 'admin.update', target: cur.email, details: { role, status, password_changed: b.password !== undefined } });
    res.json({ ok: true });
  }));

  // ---------------- settings, event types, system health ----------------
  r.get('/settings', requirePerm('projects.read'), wrap(async (req, res) => res.json({ settings: await getSettings(db), defaults: DEFAULT_SETTINGS })));
  r.put('/settings', requirePerm('settings.manage'), wrap(async (req, res) => {
    const b = assertObject(req.body);
    for (const [k, v] of Object.entries(b)) {
      if (!(k in DEFAULT_SETTINGS)) throw badRequest('invalid_setting', `Unknown setting "${k}"`);
      assertInt(v, { min: 0, max: 100000, field: k });
      await setSetting(db, k, v);
    }
    await audit(db, { ...req.actor, action: 'settings.update', details: b });
    res.json({ settings: await getSettings(db) });
  }));
  r.get('/event-types', requirePerm('projects.read'), wrap(async (req, res) => res.json({ event_types: (await db.query('SELECT * FROM mail_event_types ORDER BY category, code')).rows })));
  r.post('/event-types', requirePerm('eventtypes.manage'), wrap(async (req, res) => {
    const b = assertObject(req.body);
    if (typeof b.code !== 'string' || !/^[a-z0-9_]{2,64}$/.test(b.code)) throw badRequest('invalid_code', 'code must be lowercase letters, digits and underscores');
    if (typeof b.category !== 'string' || !/^[a-z0-9_]{2,40}$/.test(b.category)) throw badRequest('invalid_category', 'category is required');
    try { await db.query('INSERT INTO mail_event_types (code,category,description,optional) VALUES ($1,$2,$3,$4)', [b.code, b.category, String(b.description || '').slice(0, 200), Boolean(b.optional)]); }
    catch (e) { if (/unique|duplicate/i.test(e.message)) throw conflict('event_type_exists', 'Event type already exists'); throw e; }
    await audit(db, { ...req.actor, action: 'event_type.create', target: b.code, details: { optional: Boolean(b.optional) } });
    res.status(201).json({ ok: true });
  }));

  r.get('/health', requirePerm('projects.read'), wrap(async (req, res) => {
    const t0 = Date.now(); await db.query('SELECT 1'); const dbMs = Date.now() - t0;
    const oldest = (await db.query(`SELECT COALESCE(extract(epoch FROM (now() - min(next_attempt_at)))::int,0) AS s FROM mail_queue WHERE state='pending' AND next_attempt_at <= now()`)).rows[0].s;
    const w = getWorker?.();
    const prov = (await db.query('SELECT name, status FROM mail_providers ORDER BY priority')).rows;
    res.json({ api: 'ok', database: { status: 'ok', latency_ms: dbMs }, queue: { oldest_due_seconds: oldest }, worker: w ? w.status() : { running: false, note: 'Worker runs as a separate process or is disabled in this instance' }, providers: prov, version: '0.1.0' });
  }));

  return r;
}
