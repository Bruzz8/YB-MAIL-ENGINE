import { authenticateApiKey } from '../core/projects.js';
import { hit } from '../core/ratelimit.js';
import { forbidden, tooMany, unauthorized } from '../core/errors.js';
import { sha256Hex } from '../core/crypto.js';

export const ROLE_PERMISSIONS = {
  SUPER_ADMIN: ['*'],
  EMAIL_ADMIN: ['projects.read', 'projects.settings', 'senders.manage', 'templates.read', 'templates.write', 'templates.testsend', 'messages.read', 'queue.read', 'queue.manage',
    'usage.read', 'analytics.read', 'providers.read', 'suppressions.read', 'suppressions.manage', 'alerts.read', 'alerts.manage'],
  PROJECT_ADMIN: ['projects.read', 'projects.settings', 'templates.read', 'templates.write', 'templates.testsend', 'messages.read', 'usage.read', 'analytics.read',
    'suppressions.read', 'alerts.read'],
  SUPPORT_OPERATOR: ['projects.read', 'messages.read', 'queue.read', 'suppressions.read', 'templates.read'],
  AUDITOR: ['projects.read', 'templates.read', 'messages.read', 'queue.read', 'usage.read', 'analytics.read', 'providers.read', 'suppressions.read', 'alerts.read', 'audit.read'],
};
/** Roles whose data is limited to explicitly assigned projects. */
export const PROJECT_SCOPED_ROLES = new Set(['PROJECT_ADMIN']);

export const can = (admin, perm) => {
  const p = ROLE_PERMISSIONS[admin.role] || [];
  return p.includes('*') || p.includes(perm);
};

/** null = company-wide access; array = only these project ids. */
export const scopeIds = (admin) => (PROJECT_SCOPED_ROLES.has(admin.role) ? admin.assigned_projects : null);

export function assertProjectAccess(admin, projectId) {
  const ids = scopeIds(admin);
  if (ids && !ids.includes(projectId)) throw forbidden('You do not have access to this project');
}

export const clientIp = (req) => req.ip || req.socket?.remoteAddress || 'unknown';

/** Project API authentication. Failed attempts are rate limited per IP to stop key guessing. */
export function projectAuth({ db, cfg }) {
  return async (req, res, next) => {
    try {
      const ip = clientIp(req);
      const m = /^Bearer\s+(\S+)$/.exec(req.get('authorization') || '');
      const raw = m ? m[1] : req.get('x-api-key');
      const found = raw ? await authenticateApiKey(db, cfg, raw) : null;
      if (!found) {
        const rl = await hit(db, `authfail:${sha256Hex(ip).slice(0, 16)}`, 30, 300);
        if (!rl.allowed) throw tooMany('too_many_auth_failures', 'Too many failed authentication attempts', rl.retryAfter);
        throw unauthorized('Invalid or missing API key');
      }
      req.project = found.project;
      req.credential = found.credential;
      next();
    } catch (e) { next(e); }
  };
}

export const requireScope = (scope) => (req, res, next) =>
  (req.credential?.scopes.includes(scope) ? next() : next(forbidden(`This API key lacks the "${scope}" scope`)));

export function adminAuth({ db, cfg }) {
  return async (req, res, next) => {
    try {
      const cookie = /(?:^|;\s*)ybm_session=([A-Za-z0-9_-]{20,100})/.exec(req.get('cookie') || '');
      if (!cookie) throw unauthorized();
      const row = (await db.query(
        `SELECT s.id AS session_id, a.* FROM mail_admin_sessions s JOIN mail_admin_users a ON a.id = s.admin_id
         WHERE s.token_hash = $1 AND s.expires_at > now() AND a.status = 'active'`, [sha256Hex(cookie[1])])).rows[0];
      if (!row) throw unauthorized('Session expired. Please sign in again.');
      // CSRF defence in depth (cookie is also SameSite=Strict): state-changing calls need a custom header.
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('x-yb-admin') !== '1') throw forbidden('Missing CSRF header');
      req.admin = row;
      req.actor = { actorType: 'admin', actorId: row.email, ip: clientIp(req) };
      next();
    } catch (e) { next(e); }
  };
}

export const requirePerm = (perm) => (req, res, next) => (can(req.admin, perm) ? next() : next(forbidden('Your role does not allow this action')));
