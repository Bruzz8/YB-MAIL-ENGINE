// Template management: create, version, activate, roll back, archive, compare, preview and
// resolve-for-sending. Templates always belong to exactly one project.
import { audit } from './audit.js';
import { badRequest, conflict, notFound, unprocessable } from './errors.js';
import { assertLocale, assertObject, assertUuid, normalizeEmail } from './validation.js';
import { validateTemplateContent, buildBuiltins, renderVersion, sampleValues } from './templates.js';

const STATUSES = ['draft', 'active', 'inactive', 'archived'];

function checkVersionInput(input, project) {
  assertObject(input);
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 120) throw badRequest('invalid_name', 'name is required (max 120 characters)');
  const variables = input.variables ?? [];
  if (!Array.isArray(variables) || variables.length > 40) throw badRequest('invalid_variables', 'variables must be an array (max 40)');
  const problems = validateTemplateContent({
    subject: input.subject, html: input.html_body, text: input.text_body, variables, customVariables: project.custom_variables,
  });
  if (problems.length) throw unprocessable('invalid_template', 'Template content is not valid', problems);
  return {
    name: input.name.trim(),
    subject: input.subject.trim(),
    preview_text: String(input.preview_text || '').slice(0, 200).replace(/[\r\n]+/g, ' '),
    html_body: input.html_body,
    text_body: input.text_body,
    variables: variables.map((v) => ({ name: v.name, required: Boolean(v.required) })),
    reply_to: input.reply_to ? normalizeEmail(input.reply_to, 'reply_to') : null,
    sender_id: input.sender_id ? assertUuid(input.sender_id, 'sender_id') : null,
  };
}

async function assertSenderBelongs(db, projectId, senderId) {
  if (!senderId) return;
  const r = await db.query('SELECT 1 FROM mail_senders WHERE id = $1 AND project_id = $2', [senderId, projectId]);
  if (!r.rowCount) throw badRequest('invalid_sender', 'sender_id does not belong to this project');
}

export async function createTemplate(db, project, input, actor) {
  assertObject(input);
  const slug = String(input.slug || '');
  if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(slug)) throw badRequest('invalid_slug', 'slug must be lowercase letters, digits and dashes');
  const locale = assertLocale(input.locale || project.default_locale);
  if (typeof input.category !== 'string' || !/^[a-z0-9_]{2,40}$/.test(input.category)) throw badRequest('invalid_category', 'category is required (letters, digits, underscore)');
  const v = checkVersionInput(input, project);
  await assertSenderBelongs(db, project.id, v.sender_id);
  return db.tx(async (t) => {
    let tpl;
    try {
      tpl = (await t.query(
        `INSERT INTO mail_templates (project_id, slug, locale, category, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [project.id, slug, locale, input.category, actor.actorId || null])).rows[0];
    } catch (e) {
      if (/unique|duplicate/i.test(e.message)) throw conflict('template_exists', 'A template with this slug and locale already exists');
      throw e;
    }
    await t.query(
      `INSERT INTO mail_template_versions (template_id,version,name,subject,preview_text,html_body,text_body,sender_id,reply_to,variables,author,note)
       VALUES ($1,1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)`,
      [tpl.id, v.name, v.subject, v.preview_text, v.html_body, v.text_body, v.sender_id, v.reply_to, JSON.stringify(v.variables), actor.actorId || null, String(input.note || 'Initial version').slice(0, 200)]);
    if (input.activate) await t.query(`UPDATE mail_templates SET status='active', active_version = 1, updated_at = now() WHERE id = $1`, [tpl.id]);
    await audit(t, { ...actor, action: 'template.create', projectId: project.id, target: `${slug}/${locale}`, details: { activated: Boolean(input.activate) } });
    return (await t.query('SELECT * FROM mail_templates WHERE id = $1', [tpl.id])).rows[0];
  });
}

async function loadTemplate(db, projectId, templateId) {
  const { rows } = await db.query('SELECT * FROM mail_templates WHERE id = $1 AND project_id = $2', [templateId, projectId]);
  if (!rows[0]) throw notFound('Template not found');
  return rows[0];
}

/** Saves a new (inactive) version. Nothing goes live until it is explicitly activated. */
export async function addVersion(db, project, templateId, input, actor) {
  const tpl = await loadTemplate(db, project.id, templateId);
  if (tpl.status === 'archived') throw conflict('template_archived', 'Restore the template before editing it');
  const v = checkVersionInput(input, project);
  await assertSenderBelongs(db, project.id, v.sender_id);
  return db.tx(async (t) => {
    const next = (await t.query('SELECT COALESCE(MAX(version),0)+1 AS n FROM mail_template_versions WHERE template_id = $1', [tpl.id])).rows[0].n;
    await t.query(
      `INSERT INTO mail_template_versions (template_id,version,name,subject,preview_text,html_body,text_body,sender_id,reply_to,variables,author,note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)`,
      [tpl.id, next, v.name, v.subject, v.preview_text, v.html_body, v.text_body, v.sender_id, v.reply_to, JSON.stringify(v.variables), actor.actorId || null, String(input.note || '').slice(0, 200)]);
    await t.query('UPDATE mail_templates SET updated_at = now() WHERE id = $1', [tpl.id]);
    await audit(t, { ...actor, action: 'template.version', projectId: project.id, target: `${tpl.slug}/${tpl.locale}`, details: { version: next } });
    return { template_id: tpl.id, version: next };
  });
}

export async function setActiveVersion(db, projectId, templateId, version, actor, action = 'template.activate') {
  const tpl = await loadTemplate(db, projectId, templateId);
  if (tpl.status === 'archived') throw conflict('template_archived', 'Restore the template first');
  const r = await db.query('SELECT 1 FROM mail_template_versions WHERE template_id = $1 AND version = $2', [tpl.id, version]);
  if (!r.rowCount) throw notFound('Version not found');
  await db.query(`UPDATE mail_templates SET status='active', active_version=$2, updated_at=now() WHERE id=$1`, [tpl.id, version]);
  await audit(db, { ...actor, action, projectId, target: `${tpl.slug}/${tpl.locale}`, details: { from: tpl.active_version, to: version } });
}

export const rollback = (db, projectId, templateId, version, actor) => setActiveVersion(db, projectId, templateId, version, actor, 'template.rollback');

export async function setTemplateStatus(db, projectId, templateId, status, actor) {
  if (!STATUSES.includes(status) || status === 'draft') throw badRequest('invalid_status', 'status must be active, inactive or archived');
  const tpl = await loadTemplate(db, projectId, templateId);
  if (status === 'active' && !tpl.active_version) throw conflict('no_active_version', 'Activate a specific version first');
  await db.query('UPDATE mail_templates SET status=$2, updated_at=now() WHERE id=$1', [tpl.id, status]);
  await audit(db, { ...actor, action: `template.${status === 'active' ? 'activate' : status === 'inactive' ? 'deactivate' : 'archive'}`, projectId, target: `${tpl.slug}/${tpl.locale}` });
}

/** Restoring an archived template brings it back as inactive; activate it again deliberately. */
export async function restoreTemplate(db, projectId, templateId, actor) {
  const tpl = await loadTemplate(db, projectId, templateId);
  if (tpl.status !== 'archived') throw conflict('not_archived', 'Template is not archived');
  await db.query(`UPDATE mail_templates SET status='inactive', updated_at=now() WHERE id=$1`, [tpl.id]);
  await audit(db, { ...actor, action: 'template.restore', projectId, target: `${tpl.slug}/${tpl.locale}` });
}

export async function duplicateTemplate(db, project, templateId, { slug, locale }, actor) {
  const tpl = await loadTemplate(db, project.id, templateId);
  const ver = (await db.query('SELECT * FROM mail_template_versions WHERE template_id = $1 AND version = COALESCE($2::int, (SELECT MAX(version) FROM mail_template_versions WHERE template_id = $1)) ', [tpl.id, tpl.active_version])).rows[0];
  return createTemplate(db, project, {
    slug: slug || `${tpl.slug}-copy`, locale: locale || tpl.locale, category: tpl.category, name: `${ver.name} (copy)`,
    subject: ver.subject, preview_text: ver.preview_text, html_body: ver.html_body, text_body: ver.text_body, variables: ver.variables,
    sender_id: ver.sender_id, reply_to: ver.reply_to, note: 'Duplicated',
  }, actor);
}

export async function listTemplates(db, { projectIds = null, projectId, category, locale, status, q, limit = 50, offset = 0 } = {}) {
  const where = []; const vals = [];
  const add = (cond, v) => { vals.push(v); where.push(cond.replace('?', `$${vals.length}`)); };
  if (projectIds) add('t.project_id = ANY(?::uuid[])', projectIds);
  if (projectId) add('t.project_id = ?', projectId);
  if (category) add('t.category = ?', category);
  if (locale) add('t.locale = ?', locale);
  if (status) add('t.status = ?', status);
  if (q) add(`(t.slug ILIKE ? OR v.name ILIKE ?)`.replace('?', `$${vals.length + 1}`).replace('?', `$${vals.length + 1}`), `%${String(q).replace(/[%_\\]/g, '\\$&')}%`);
  vals.push(limit, offset);
  const { rows } = await db.query(
    `SELECT t.*, p.slug AS project_slug, v.name, v.subject
     FROM mail_templates t JOIN mail_projects p ON p.id = t.project_id
     LEFT JOIN mail_template_versions v ON v.template_id = t.id AND v.version = COALESCE(t.active_version, (SELECT MAX(version) FROM mail_template_versions WHERE template_id = t.id))
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY p.slug, t.slug, t.locale LIMIT $${vals.length - 1} OFFSET $${vals.length}`, vals);
  return rows;
}

export async function getTemplate(db, projectId, templateId) {
  const tpl = await loadTemplate(db, projectId, templateId);
  const versions = (await db.query('SELECT * FROM mail_template_versions WHERE template_id = $1 ORDER BY version DESC', [tpl.id])).rows;
  const history = (await db.query(
    `SELECT at, actor_id, action, details FROM mail_audit_logs WHERE project_id = $1 AND target = $2 AND action LIKE 'template.%' ORDER BY at DESC LIMIT 50`,
    [projectId, `${tpl.slug}/${tpl.locale}`])).rows;
  return { ...tpl, versions, history };
}

export async function compareVersions(db, projectId, templateId, a, b) {
  const tpl = await loadTemplate(db, projectId, templateId);
  const rows = (await db.query('SELECT * FROM mail_template_versions WHERE template_id = $1 AND version = ANY($2::int[])', [tpl.id, [a, b]])).rows;
  const va = rows.find((r) => r.version === a); const vb = rows.find((r) => r.version === b);
  if (!va || !vb) throw notFound('Version not found');
  const fields = ['name', 'subject', 'preview_text', 'html_body', 'text_body', 'reply_to'];
  return { a: va, b: vb, changed: fields.filter((f) => va[f] !== vb[f]) };
}

/** Pick the best active template: requested locale, its base language, the project default, then English. */
export async function resolveTemplate(db, project, slug, locale) {
  const wanted = [...new Set([locale, locale.split('-')[0], project.default_locale, 'en'])];
  const { rows } = await db.query(
    `SELECT t.*, v.name, v.subject, v.preview_text, v.html_body, v.text_body, v.sender_id, v.reply_to AS tpl_reply_to, v.variables
     FROM mail_templates t JOIN mail_template_versions v ON v.template_id = t.id AND v.version = t.active_version
     WHERE t.project_id = $1 AND t.slug = $2 AND t.status = 'active' AND t.locale = ANY($3::text[])`,
    [project.id, slug, wanted]);
  rows.sort((x, y) => wanted.indexOf(x.locale) - wanted.indexOf(y.locale));
  return rows[0] || null;
}

export async function previewVersion(db, project, versionRow, providedVars) {
  const vars = Array.isArray(versionRow.variables) ? versionRow.variables : [];
  const values = { ...sampleValues(vars), ...(providedVars || {}) };
  const builtins = buildBuiltins({ project, email: 'preview@example.com', unsubscribeUrl: 'https://example.com/unsubscribe' });
  return { ...renderVersion(versionRow, { ...values, ...builtins }), sample: true };
}

export async function previewTemplateVersion(db, project, templateId, version) {
  const tpl = await loadTemplate(db, project.id, templateId);
  const v = (await db.query('SELECT * FROM mail_template_versions WHERE template_id = $1 AND version = COALESCE($2::int, $3::int)', [tpl.id, version ?? null, tpl.active_version])).rows[0]
    || (await db.query('SELECT * FROM mail_template_versions WHERE template_id = $1 ORDER BY version DESC LIMIT 1', [tpl.id])).rows[0];
  if (!v) throw notFound('Version not found');
  return previewVersion(db, project, v);
}

/** Preview unsaved content from the editor (validated the same way as a save). */
export async function previewDraft(db, project, input) {
  const v = checkVersionInput({ name: 'draft', ...input }, project);
  return previewVersion(db, project, { ...v, variables: v.variables });
}
