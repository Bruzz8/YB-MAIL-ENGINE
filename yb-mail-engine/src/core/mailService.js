// The submission pipeline. Every authorised request is validated, rendered and recorded
// (message + encrypted queue payload) in ONE transaction before any provider is contacted.
//
//   authenticate -> validate -> idempotency -> template -> variables -> limits -> suppression
//   -> render -> encrypt -> record (queue)
import { audit } from './audit.js';
import { bump } from './usage.js';
import { hit } from './ratelimit.js';
import { sha256Hex, signUnsubscribe } from './crypto.js';
import { badRequest, conflict, forbidden, notFound, tooMany, unprocessable } from './errors.js';
import { assertIdempotencyKey, assertLocale, assertObject, cleanName, normalizeEmail } from './validation.js';
import { buildBuiltins, prepareVariables, renderVersion, sampleValues } from './templates.js';
import { resolveTemplate } from './templateService.js';

export const PRIORITY = { critical: 0, high: 1, normal: 2, low: 3 };

function canonical(obj) {
  if (Array.isArray(obj)) return `[${obj.map(canonical).join(',')}]`;
  if (obj && typeof obj === 'object') return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
  return JSON.stringify(obj);
}

/** Is this recipient suppressed for this message? Optional mail is blocked by more reasons than transactional. */
export async function isSuppressed(db, projectId, email, optional) {
  const { rows } = await db.query(
    `SELECT reason, scope FROM mail_suppressions
     WHERE email_lower = $1 AND scope_key IN ($2, '*') AND (scope = 'all' OR ($3 AND scope = 'optional')) LIMIT 1`,
    [email.toLowerCase(), projectId, Boolean(optional)]);
  return rows[0] || null;
}

async function loadEventType(db, code) {
  if (typeof code !== 'string') throw badRequest('invalid_event_type', 'event_type is required');
  const { rows } = await db.query('SELECT * FROM mail_event_types WHERE code = $1', [code]);
  if (!rows[0]) throw unprocessable('unknown_event_type', `Unknown event_type "${code}". Register it in the admin first.`);
  return rows[0];
}

async function pickSender(db, cfg, project, senderId) {
  if (senderId) {
    const s = (await db.query('SELECT * FROM mail_senders WHERE id = $1 AND project_id = $2', [senderId, project.id])).rows[0];
    if (s) return { email: s.email, name: s.name };
  }
  const d = (await db.query('SELECT * FROM mail_senders WHERE project_id = $1 AND is_default', [project.id])).rows[0];
  if (d) return { email: d.email, name: d.name };
  return { email: cfg.mailjet.defaultFromEmail || null, name: project.name }; // fallback to the company default sender
}

/** Replace blank greeting names with a neutral word so emails never read "Hello ,". */
function defaultGreetings(declared, values, recipientName, locale) {
  for (const d of declared) {
    if ((d.name === 'customer_name' || d.name === 'recipient_name') && !values[d.name]) {
      values[d.name] = recipientName || (locale.startsWith('sw') ? 'mteja' : 'there');
    }
  }
}

/**
 * Core enqueue used by the public API and by admin test sends.
 * `tpl` is a resolved template row (with version columns); `values` already validated.
 */
async function enqueue(db, cfg, cipher, a) {
  const { project, eventType, recipient, locale, tpl, values, idempotencyKey, requestHash, businessRef, priority, expiresIn, subjectPrefix = '', now = new Date() } = a;
  const optional = Boolean(eventType.optional);
  const unsubscribeUrl = optional ? `${cfg.publicBaseUrl}/u/${signUnsubscribe(cfg.unsubscribeSecret, project.id, recipient.email)}` : '';
  const builtins = buildBuiltins({ project, email: recipient.email, unsubscribeUrl, now });
  const rendered = renderVersion(tpl, { ...values, ...builtins });
  const subject = `${subjectPrefix}${rendered.subject}`.slice(0, 200);
  const sender = await pickSender(db, cfg, project, tpl.sender_id);
  const headers = {};
  if (optional) { headers['List-Unsubscribe'] = `<${unsubscribeUrl}>`; headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click'; }
  const payload = cipher.encrypt({
    from: sender, reply_to: tpl.tpl_reply_to || project.reply_to || null,
    to: { email: recipient.email, name: recipient.name }, subject, html: rendered.html, text: rendered.text, headers,
  });
  return db.tx(async (t) => {
    const msg = (await t.query(
      `INSERT INTO mail_messages (project_id,event_type,category,optional,template_id,template_slug,template_version,locale,recipient_email,recipient_name,
         subject,priority,status,idempotency_key,request_hash,business_ref)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'pending',$13,$14,$15) RETURNING id, created_at`,
      [project.id, eventType.code, eventType.category, optional, tpl.id, tpl.slug, tpl.active_version, locale, recipient.email, recipient.name,
        subject, priority, idempotencyKey, requestHash, businessRef])).rows[0];
    await t.query(
      `INSERT INTO mail_queue (message_id, project_id, state, priority, next_attempt_at, expires_at, payload_enc)
       VALUES ($1,$2,'pending',$3, now(), now() + ($4 || ' seconds')::interval, $5)`,
      [msg.id, project.id, priority, String(expiresIn), payload]);
    await bump(t, project.id, eventType.category, 'submitted', 1, now);
    await t.query('UPDATE mail_projects SET last_activity_at = now() WHERE id = $1', [project.id]);
    return { id: msg.id, project_id: project.id, status: 'pending', submitted_at: msg.created_at, accepted: true, duplicate: false };
  });
}

async function existingByKey(db, projectId, key) {
  return (await db.query('SELECT id, project_id, status, created_at, request_hash FROM mail_messages WHERE project_id = $1 AND idempotency_key = $2', [projectId, key])).rows[0];
}

const dupResponse = (row) => ({ id: row.id, project_id: row.project_id, status: row.status, submitted_at: row.created_at, accepted: row.status !== 'suppressed', duplicate: true });

export async function submitEmail(db, cfg, cipher, project, body, { now = new Date() } = {}) {
  assertObject(body);
  if (project.status !== 'active') throw forbidden(`Project is ${project.status}; sending is disabled`);
  if (body.project_id !== undefined && body.project_id !== project.slug && body.project_id !== project.id) throw forbidden('project_id does not match the credential used');
  const eventType = await loadEventType(db, body.event_type);
  assertObject(body.recipient, 'recipient');
  const recipient = { email: normalizeEmail(body.recipient.email, 'recipient.email'), name: cleanName(body.recipient.name) };
  const idempotencyKey = assertIdempotencyKey(body.idempotency_key);
  if (typeof body.template !== 'string' || !/^[a-z0-9-]{2,61}$/.test(body.template)) throw badRequest('invalid_template', 'template must be a template slug');
  const locale = assertLocale(body.locale || project.default_locale);
  const businessRef = body.business_ref == null ? null : String(body.business_ref).slice(0, 128);
  const prioName = body.priority ?? 'normal';
  if (!(prioName in PRIORITY)) throw badRequest('invalid_priority', 'priority must be critical, high, normal or low');
  let expiresIn = body.expires_in_seconds ?? cfg.worker.defaultExpirySeconds;
  if (!Number.isInteger(expiresIn) || expiresIn < 60 || expiresIn > 7 * 86400) throw badRequest('invalid_expiry', 'expires_in_seconds must be between 60 and 604800');

  const requestHash = sha256Hex(canonical({ e: body.event_type, r: recipient.email.toLowerCase(), t: body.template, l: locale, v: body.variables || {}, b: businessRef, p: prioName }));

  // Idempotency first: a safe retry must return the original result, never a second email.
  const prior = await existingByKey(db, project.id, idempotencyKey);
  if (prior) {
    if (prior.request_hash !== requestHash) throw conflict('idempotency_conflict', 'This idempotency_key was already used with a different request');
    return dupResponse(prior);
  }

  const rl = await hit(db, `proj:${project.id}:send`, project.rate_limit_per_minute, 60);
  if (!rl.allowed) throw tooMany('rate_limited', 'Project rate limit reached; retry later', rl.retryAfter);

  const tpl = await resolveTemplate(db, project, body.template, locale);
  if (!tpl) throw unprocessable('template_not_found', `No active template "${body.template}" for this project`);
  const declared = Array.isArray(tpl.variables) ? tpl.variables : [];
  const { values } = prepareVariables(declared, body.variables || {}, project.custom_variables);
  defaultGreetings(declared, values, recipient.name, locale);

  // Recipient and project quota protection (abuse + the zero-cost objective).
  const hourly = (await db.query(
    `SELECT count(*)::int AS n FROM mail_messages WHERE project_id = $1 AND lower(recipient_email) = $2 AND status <> 'suppressed' AND created_at > now() - interval '1 hour'`,
    [project.id, recipient.email.toLowerCase()])).rows[0].n;
  if (hourly >= project.recipient_hourly_limit) throw tooMany('recipient_limit', 'Too many emails to this recipient in the last hour', 3600);
  const u = (await db.query(
    `SELECT COALESCE(SUM(submitted) FILTER (WHERE day = $2::date),0)::int AS d, COALESCE(SUM(submitted),0)::int AS m
     FROM mail_usage_daily WHERE project_id = $1 AND day >= $3::date`,
    [project.id, now.toISOString().slice(0, 10), `${now.toISOString().slice(0, 7)}-01`])).rows[0];
  if (u.d >= project.daily_quota) throw tooMany('daily_quota_exceeded', 'Project daily email quota reached', 3600);
  if (u.m >= project.monthly_quota) throw tooMany('monthly_quota_exceeded', 'Project monthly email quota reached', 86400);

  const sup = await isSuppressed(db, project.id, recipient.email, eventType.optional);
  if (sup) {
    try {
      const msg = (await db.query(
        `INSERT INTO mail_messages (project_id,event_type,category,optional,template_id,template_slug,template_version,locale,recipient_email,recipient_name,
           subject,priority,status,idempotency_key,request_hash,business_ref,failure_category)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,$11,'suppressed',$12,$13,$14,$15) RETURNING id, created_at`,
        [project.id, eventType.code, eventType.category, eventType.optional, tpl.id, tpl.slug, tpl.active_version, locale, recipient.email, recipient.name,
          PRIORITY[prioName], idempotencyKey, requestHash, businessRef, `suppressed_${sup.reason}`])).rows[0];
      await bump(db, project.id, eventType.category, 'suppressed', 1, now);
      return { id: msg.id, project_id: project.id, status: 'suppressed', submitted_at: msg.created_at, accepted: false, duplicate: false, reason: sup.reason };
    } catch (e) {
      if (/unique|duplicate/i.test(e.message)) return dupResponse(await existingByKey(db, project.id, idempotencyKey));
      throw e;
    }
  }

  try {
    return await enqueue(db, cfg, cipher, { project, eventType, recipient, locale, tpl, values, idempotencyKey, requestHash, businessRef, priority: PRIORITY[prioName], expiresIn, now });
  } catch (e) {
    if (/unique|duplicate/i.test(e.message)) { // two identical requests raced: return the winner
      const winner = await existingByKey(db, project.id, idempotencyKey);
      if (winner) return dupResponse(winner);
    }
    throw e;
  }
}

export async function submitBulk(db, cfg, cipher, project, body) {
  assertObject(body);
  if (!Array.isArray(body.messages) || !body.messages.length) throw badRequest('invalid_bulk', 'messages must be a non-empty array');
  if (body.messages.length > cfg.limits.bulkMax) throw badRequest('bulk_too_large', `A bulk request may contain at most ${cfg.limits.bulkMax} messages`);
  const results = [];
  for (let i = 0; i < body.messages.length; i += 1) {
    try {
      results.push({ index: i, ok: true, ...(await submitEmail(db, cfg, cipher, project, body.messages[i])) });
    } catch (e) {
      if (!e.status) throw e;
      results.push({ index: i, ok: false, error: { code: e.code, message: e.message, details: e.details } });
    }
  }
  await audit(db, { actorType: 'project', actorId: project.id, action: 'email.bulk', projectId: project.id, details: { count: body.messages.length, ok: results.filter((r) => r.ok).length } });
  return { results };
}

/** Admin template test-send: sample data only, clearly labelled, through the normal queue. */
export async function submitTestSend(db, cfg, cipher, project, tplRow, versionRow, toEmail, actor) {
  const recipient = { email: normalizeEmail(toEmail, 'to'), name: null };
  const eventType = await loadEventType(db, 'internal_operational_notification');
  const declared = Array.isArray(versionRow.variables) ? versionRow.variables : [];
  const values = sampleValues(declared);
  const hourly = await hit(db, `testsend:${actor.actorId}`, 10, 3600);
  if (!hourly.allowed) throw tooMany('rate_limited', 'Test-send limit reached (10 per hour)', hourly.retryAfter);
  const key = `test-${tplRow.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tpl = { ...versionRow, id: tplRow.id, slug: tplRow.slug, active_version: versionRow.version, sender_id: versionRow.sender_id, tpl_reply_to: versionRow.reply_to };
  const res = await enqueue(db, cfg, cipher, {
    project, eventType, recipient, locale: tplRow.locale, tpl, values, idempotencyKey: key, requestHash: sha256Hex(key), businessRef: 'admin-test-send',
    priority: PRIORITY.low, expiresIn: 3600, subjectPrefix: '[TEST] ',
  });
  await audit(db, { ...actor, action: 'template.test_send', projectId: project.id, target: `${tplRow.slug}/${tplRow.locale}`, details: { version: versionRow.version } });
  return res;
}

/** Project-scoped view of one message: metadata and attempts only, never bodies, codes or tokens. */
export async function getMessage(db, projectId, id) {
  const m = (await db.query(
    `SELECT id, project_id, event_type, category, template_slug, template_version, locale, recipient_email, recipient_name, subject, priority, status, provider,
            provider_message_id, idempotency_key, business_ref, failure_category, last_error, created_at, accepted_at, delivered_at, updated_at
     FROM mail_messages WHERE id = $1 AND project_id = $2`, [id, projectId])).rows[0];
  if (!m) throw notFound('Message not found');
  const attempts = (await db.query(
    `SELECT attempt_no, provider, started_at, finished_at, outcome, error_class, error_message, http_status FROM mail_delivery_attempts WHERE message_id = $1 ORDER BY attempt_no, id`, [id])).rows;
  const q = (await db.query('SELECT state, attempts, next_attempt_at, expires_at FROM mail_queue WHERE message_id = $1', [id])).rows[0] || null;
  return { ...m, attempts, queue: q };
}
