// Project registration, sender identities and per-project API credentials.
import { audit } from './audit.js';
import { badRequest, conflict, notFound } from './errors.js';
import { generateApiKey, parseApiKey, hashApiSecret, safeEqual } from './crypto.js';
import {
  normalizeEmail, assertEnum, assertInt, assertHttpUrl, assertHexColor, assertLocale, assertObject, emailDomain,
} from './validation.js';
import { BUILTINS } from './templates.js';

const ENVS = ['development', 'staging', 'production'];
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

export function publicProject(p) {
  return {
    id: p.id, slug: p.slug, name: p.name, description: p.description, parent_org: p.parent_org, status: p.status,
    environment: p.environment, allowed_domains: p.allowed_domains, reply_to: p.reply_to, default_locale: p.default_locale,
    branding: p.branding, custom_variables: p.custom_variables, rate_limit_per_minute: p.rate_limit_per_minute,
    daily_quota: p.daily_quota, monthly_quota: p.monthly_quota, recipient_hourly_limit: p.recipient_hourly_limit,
    admin_contact: p.admin_contact, created_at: p.created_at, last_activity_at: p.last_activity_at,
  };
}

function cleanBranding(b = {}) {
  assertObject(b, 'branding');
  const out = {};
  if (b.logo_url) out.logo_url = assertHttpUrl(b.logo_url, { https: true, field: 'branding.logo_url' });
  if (b.website_url) out.website_url = assertHttpUrl(b.website_url, { https: true, field: 'branding.website_url' });
  if (b.primary_color) out.primary_color = assertHexColor(b.primary_color, 'branding.primary_color');
  if (b.support_email) out.support_email = normalizeEmail(b.support_email, 'branding.support_email');
  return out;
}

function cleanDomains(list) {
  if (!Array.isArray(list) || list.length > 20) throw badRequest('invalid_domains', 'allowed_domains must be an array (max 20)');
  return [...new Set(list.map((d) => {
    const v = String(d).trim().toLowerCase();
    if (!DOMAIN_RE.test(v)) throw badRequest('invalid_domains', `"${d}" is not a valid domain`);
    return v;
  }))];
}

function cleanCustomVars(list) {
  if (!Array.isArray(list) || list.length > 50) throw badRequest('invalid_variables', 'custom_variables must be an array (max 50)');
  return [...new Set(list.map((n) => {
    if (typeof n !== 'string' || !/^[a-z][a-z0-9_]{1,40}$/.test(n) || BUILTINS.has(n) || n.endsWith('_html')) throw badRequest('invalid_variables', `"${n}" is not a valid custom variable name`);
    return n;
  }))];
}

export async function createProject(db, input, actor) {
  assertObject(input);
  const slug = String(input.slug || '');
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) throw badRequest('invalid_slug', 'slug must be lowercase letters, digits and dashes (2-41 chars)');
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100) throw badRequest('invalid_name', 'name is required (max 100 characters)');
  const row = {
    description: String(input.description || '').slice(0, 500),
    parent_org: String(input.parent_org || 'YB TECH COMPANY').slice(0, 100),
    environment: assertEnum(input.environment || 'production', ENVS, 'environment'),
    allowed_domains: cleanDomains(input.allowed_domains || []),
    reply_to: input.reply_to ? normalizeEmail(input.reply_to, 'reply_to') : null,
    default_locale: assertLocale(input.default_locale || 'en'),
    branding: cleanBranding(input.branding || {}),
    custom_variables: cleanCustomVars(input.custom_variables || []),
    rate_limit_per_minute: assertInt(input.rate_limit_per_minute ?? 60, { min: 1, max: 6000, field: 'rate_limit_per_minute' }),
    daily_quota: assertInt(input.daily_quota ?? 100, { min: 0, max: 1_000_000, field: 'daily_quota' }),
    monthly_quota: assertInt(input.monthly_quota ?? 2000, { min: 0, max: 10_000_000, field: 'monthly_quota' }),
    recipient_hourly_limit: assertInt(input.recipient_hourly_limit ?? 10, { min: 1, max: 1000, field: 'recipient_hourly_limit' }),
    admin_contact: input.admin_contact ? normalizeEmail(input.admin_contact, 'admin_contact') : null,
  };
  try {
    const { rows } = await db.query(
      `INSERT INTO mail_projects (slug,name,description,parent_org,environment,allowed_domains,reply_to,default_locale,branding,custom_variables,
         rate_limit_per_minute,daily_quota,monthly_quota,recipient_hourly_limit,admin_contact)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [slug, input.name.trim(), row.description, row.parent_org, row.environment, row.allowed_domains, row.reply_to, row.default_locale,
        JSON.stringify(row.branding), row.custom_variables, row.rate_limit_per_minute, row.daily_quota, row.monthly_quota, row.recipient_hourly_limit, row.admin_contact],
    );
    await audit(db, { ...actor, action: 'project.create', projectId: rows[0].id, target: slug });
    return rows[0];
  } catch (e) {
    if (e.code === '23505' || /duplicate key|unique/i.test(e.message)) throw conflict('slug_taken', 'A project with this slug already exists');
    throw e;
  }
}

const PATCHABLE = {
  name: (v) => { if (typeof v !== 'string' || !v.trim() || v.length > 100) throw badRequest('invalid_name', 'invalid name'); return v.trim(); },
  description: (v) => String(v).slice(0, 500),
  status: (v) => assertEnum(v, ['active', 'suspended', 'disabled'], 'status'),
  allowed_domains: cleanDomains,
  reply_to: (v) => (v ? normalizeEmail(v, 'reply_to') : null),
  default_locale: assertLocale,
  branding: cleanBranding,
  custom_variables: cleanCustomVars,
  rate_limit_per_minute: (v) => assertInt(v, { min: 1, max: 6000, field: 'rate_limit_per_minute' }),
  daily_quota: (v) => assertInt(v, { min: 0, max: 1_000_000, field: 'daily_quota' }),
  monthly_quota: (v) => assertInt(v, { min: 0, max: 10_000_000, field: 'monthly_quota' }),
  recipient_hourly_limit: (v) => assertInt(v, { min: 1, max: 1000, field: 'recipient_hourly_limit' }),
  admin_contact: (v) => (v ? normalizeEmail(v, 'admin_contact') : null),
};

export async function updateProject(db, id, patch, actor, { allowedKeys } = {}) {
  assertObject(patch);
  const sets = []; const vals = []; const changed = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in PATCHABLE)) throw badRequest('invalid_field', `"${k}" cannot be changed`);
    if (allowedKeys && !allowedKeys.includes(k)) throw badRequest('invalid_field', `"${k}" cannot be changed with your role`);
    const clean = PATCHABLE[k](v);
    vals.push(k === 'branding' ? JSON.stringify(clean) : clean);
    sets.push(`${k} = $${vals.length}${k === 'branding' ? '::jsonb' : ''}`);
    changed.push(k);
  }
  if (!sets.length) throw badRequest('empty_patch', 'Nothing to update');
  vals.push(id);
  const { rows } = await db.query(`UPDATE mail_projects SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
  if (!rows[0]) throw notFound('Project not found');
  await audit(db, { ...actor, action: 'project.update', projectId: id, target: rows[0].slug, details: { fields: changed, status: patch.status } });
  return rows[0];
}

export async function getProject(db, id) {
  const { rows } = await db.query('SELECT * FROM mail_projects WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Project not found');
  return rows[0];
}

export async function listProjects(db, restrictToIds = null) {
  const { rows } = restrictToIds
    ? await db.query('SELECT * FROM mail_projects WHERE id = ANY($1::uuid[]) ORDER BY name', [restrictToIds])
    : await db.query('SELECT * FROM mail_projects ORDER BY name');
  return rows;
}

// ---- Sender identities ---------------------------------------------------------------------------
export async function createSender(db, projectId, { email, name, is_default = false }, actor) {
  const project = await getProject(db, projectId);
  const e = normalizeEmail(email, 'email');
  if (project.allowed_domains.length && !project.allowed_domains.includes(emailDomain(e))) {
    throw badRequest('domain_not_allowed', `Sender domain must be one of: ${project.allowed_domains.join(', ')}`);
  }
  if (typeof name !== 'string' || !name.trim() || name.length > 100) throw badRequest('invalid_name', 'sender name is required');
  try {
    if (is_default) await db.query('UPDATE mail_senders SET is_default = false WHERE project_id = $1', [projectId]);
    const { rows } = await db.query(
      `INSERT INTO mail_senders (project_id,email,name,is_default) VALUES ($1,$2,$3,$4) RETURNING *`,
      [projectId, e, name.replace(/[\r\n<>"]/g, '').trim(), Boolean(is_default)],
    );
    await audit(db, { ...actor, action: 'sender.create', projectId, target: e });
    return rows[0];
  } catch (err) {
    if (/unique|duplicate/i.test(err.message)) throw conflict('sender_exists', 'That sender already exists for this project');
    throw err;
  }
}

export async function setSenderVerified(db, projectId, senderId, verified, actor) {
  const { rows } = await db.query('UPDATE mail_senders SET verified = $3 WHERE id = $2 AND project_id = $1 RETURNING *', [projectId, senderId, Boolean(verified)]);
  if (!rows[0]) throw notFound('Sender not found');
  await audit(db, { ...actor, action: 'sender.verification', projectId, target: rows[0].email, details: { verified: Boolean(verified) } });
  return rows[0];
}

export async function listSenders(db, projectId) {
  return (await db.query('SELECT * FROM mail_senders WHERE project_id = $1 ORDER BY is_default DESC, email', [projectId])).rows;
}

// ---- API credentials -------------------------------------------------------------------------------
export async function createCredential(db, cfg, projectId, { label = '', expires_at = null, scopes = ['send', 'read'] } = {}, actor) {
  const project = await getProject(db, projectId);
  const valid = ['send', 'read'];
  if (!Array.isArray(scopes) || !scopes.length || scopes.some((s) => !valid.includes(s))) throw badRequest('invalid_scopes', 'scopes must be a subset of send, read');
  let exp = null;
  if (expires_at) { exp = new Date(expires_at); if (Number.isNaN(exp.getTime()) || exp <= new Date()) throw badRequest('invalid_expiry', 'expires_at must be a future date'); }
  const { key, prefix, hash } = generateApiKey(cfg.apiKeyPepper);
  const { rows } = await db.query(
    `INSERT INTO mail_project_credentials (project_id,label,key_prefix,key_hash,environment,scopes,expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, key_prefix, label, environment, scopes, status, expires_at, created_at`,
    [projectId, String(label).slice(0, 80), prefix, hash, project.environment, scopes, exp],
  );
  await audit(db, { ...actor, action: 'credential.create', projectId, target: rows[0].id, details: { prefix, label } });
  // The full key is returned exactly once and can never be retrieved again.
  return { ...rows[0], api_key: key };
}

export async function revokeCredential(db, projectId, credentialId, actor) {
  const { rows } = await db.query(
    `UPDATE mail_project_credentials SET status='revoked', revoked_at = now() WHERE id = $2 AND project_id = $1 RETURNING id, key_prefix`,
    [projectId, credentialId],
  );
  if (!rows[0]) throw notFound('Credential not found');
  await audit(db, { ...actor, action: 'credential.revoke', projectId, target: credentialId, details: { prefix: rows[0].key_prefix } });
}

/** Issue a new key and let the old one keep working for `graceHours` so the app can be redeployed. */
export async function rotateCredential(db, cfg, projectId, credentialId, { graceHours = 24 } = {}, actor) {
  assertInt(graceHours, { min: 0, max: 168, field: 'grace_hours' });
  const old = (await db.query('SELECT * FROM mail_project_credentials WHERE id = $2 AND project_id = $1 AND status = $3', [projectId, credentialId, 'active'])).rows[0];
  if (!old) throw notFound('Active credential not found');
  const fresh = await createCredential(db, cfg, projectId, { label: old.label, scopes: old.scopes }, actor);
  if (graceHours === 0) {
    await revokeCredential(db, projectId, credentialId, actor);
  } else {
    await db.query(`UPDATE mail_project_credentials SET expires_at = now() + ($3 || ' hours')::interval WHERE id = $2 AND project_id = $1`, [projectId, credentialId, String(graceHours)]);
    await audit(db, { ...actor, action: 'credential.rotate', projectId, target: credentialId, details: { graceHours } });
  }
  return fresh;
}

export async function listCredentials(db, projectId) {
  return (await db.query(
    `SELECT id, key_prefix, label, environment, scopes, status, expires_at, created_at, revoked_at, last_used_at
     FROM mail_project_credentials WHERE project_id = $1 ORDER BY created_at DESC`, [projectId])).rows;
}

/** Returns { project, credential } or null. Never reveals which part of the key was wrong. */
export async function authenticateApiKey(db, cfg, raw) {
  const parsed = parseApiKey(raw);
  const dummy = hashApiSecret(cfg.apiKeyPepper, parsed?.secret ?? 'x'.repeat(43));
  if (!parsed) return null;
  const { rows } = await db.query(
    `SELECT c.*, p.status AS project_status, p.environment AS project_env
     FROM mail_project_credentials c JOIN mail_projects p ON p.id = c.project_id WHERE c.key_prefix = $1`, [parsed.prefix]);
  const c = rows[0];
  const ok = safeEqual(dummy, c ? c.key_hash : '0'.repeat(64));
  if (!c || !ok) return null;
  if (c.status !== 'active') return null;
  if (c.expires_at && new Date(c.expires_at) <= new Date()) return null;
  if (c.environment !== c.project_env) return null;
  if (!c.last_used_at || Date.now() - new Date(c.last_used_at).getTime() > 60_000) {
    await db.query('UPDATE mail_project_credentials SET last_used_at = now() WHERE id = $1', [c.id]);
  }
  const project = (await db.query('SELECT * FROM mail_projects WHERE id = $1', [c.project_id])).rows[0];
  return { project, credential: { id: c.id, scopes: c.scopes, prefix: c.key_prefix } };
}
