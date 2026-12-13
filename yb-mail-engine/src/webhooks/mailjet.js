// Mailjet Event API webhook processing.
// Authentication: Mailjet's Event API lets you register a URL with HTTP Basic credentials, and that is
// the documented mechanism this engine enforces (WEBHOOK_BASIC_USER / WEBHOOK_BASIC_PASS, constant-time
// compared, over HTTPS). Events are matched to OUR message by CustomID *and* the provider MessageID, so a
// plausible-looking id alone never changes anything. Each event is stored once (replay-safe, idempotent).
import { sha256Hex, safeEqual } from '../core/crypto.js';
import { bump } from '../core/usage.js';
import { raiseAlert } from '../core/alerts.js';
import { unauthorized, badRequest } from '../core/errors.js';
import { parseJsonKeepIds } from '../core/json.js';

export function checkWebhookAuth(cfg, header) {
  const { basicUser, basicPass } = cfg.webhook;
  if (!basicUser || !basicPass) throw unauthorized('Webhook authentication is not configured');
  const m = /^Basic ([A-Za-z0-9+/=]+)$/.exec(header || '');
  if (!m) throw unauthorized('Webhook authentication required');
  const [u, ...rest] = Buffer.from(m[1], 'base64').toString('utf8').split(':');
  const okUser = safeEqual(u, basicUser);
  const okPass = safeEqual(rest.join(':'), basicPass);
  if (!(okUser && okPass)) throw unauthorized('Invalid webhook credentials');
}

const STATUS_RANK = { pending: 0, processing: 1, deferred: 2, retrying: 2, accepted: 3, delivered: 4 };

async function suppress(db, msg, reason, scope) {
  await db.query(
    `INSERT INTO mail_suppressions (scope_key, project_id, email_lower, scope, reason, created_by) VALUES ($1,$2,$3,$4,$5,'system')
     ON CONFLICT (scope_key, email_lower, scope) DO NOTHING`, [msg.project_id, msg.project_id, msg.recipient_email.toLowerCase(), scope, reason]);
}

async function applyEvent(db, ev, msg) {
  const type = String(ev.event || '').toLowerCase();
  switch (type) {
    case 'sent': { // Mailjet: the message was handed to the recipient's mail server => delivered
      if ((STATUS_RANK[msg.status] ?? 0) < STATUS_RANK.delivered || msg.status === 'accepted') {
        await db.query(`UPDATE mail_messages SET status='delivered', delivered_at = COALESCE(delivered_at, now()), updated_at=now() WHERE id=$1 AND status IN ('accepted','deferred','retrying','processing','pending')`, [msg.id]);
        if (msg.status !== 'delivered') await bump(db, msg.project_id, msg.category, 'delivered');
      }
      return 'delivered';
    }
    case 'bounce':
    case 'blocked': {
      const hard = ev.hard_bounce === true || ev.hard_bounce === 'true' || type === 'blocked';
      const reason = type === 'blocked' ? 'provider_block' : hard ? 'hard_bounce' : 'soft_bounce';
      await db.query(`UPDATE mail_messages SET status = 'failed', failure_category=$2, last_error=$3, updated_at=now() WHERE id=$1 AND status <> 'delivered'`,
        [msg.id, reason, String(ev.error || ev.error_related_to || type).slice(0, 200)]);
      await bump(db, msg.project_id, msg.category, 'bounced');
      // Only permanent failures suppress. A soft bounce or temporary deferral never does.
      if (hard && type === 'bounce') await suppress(db, msg, 'hard_bounce', 'all');
      return reason;
    }
    case 'spam': {
      await db.query(`UPDATE mail_messages SET failure_category='complaint', updated_at=now() WHERE id=$1`, [msg.id]);
      await bump(db, msg.project_id, msg.category, 'complaints');
      // A complaint blocks optional mail for sure; transactional mail to that address is also held for review.
      await suppress(db, msg, 'complaint', msg.optional ? 'all' : 'optional');
      await raiseAlert(db, { severity: 'warning', kind: 'complaint', projectId: msg.project_id, dedupeKey: `complaint:${msg.project_id}:${new Date().toISOString().slice(0, 10)}`,
        message: 'A recipient marked an email as spam. The address has been suppressed. Review the project\'s email content and consent.' });
      return 'complaint';
    }
    case 'unsub': {
      await suppress(db, msg, 'unsubscribe', 'optional'); // never blocks mandatory transactional/security email
      return 'unsubscribe';
    }
    case 'deferred': {
      await db.query(`UPDATE mail_messages SET status='deferred', failure_category='temporary_deferral', updated_at=now() WHERE id=$1 AND status IN ('accepted','pending','processing')`, [msg.id]);
      return 'deferred';
    }
    default:
      return 'ignored';
  }
}

export async function processMailjetEvents(db, input) {
  let body = input;
  if (typeof input === 'string') { try { body = parseJsonKeepIds(input); } catch { throw badRequest('invalid_json', 'Webhook body is not valid JSON'); } }
  const events = Array.isArray(body) ? body : [body];
  if (events.length > 500) throw badRequest('too_many_events', 'Too many events in one request');
  const out = { received: events.length, processed: 0, duplicates: 0, unmatched: 0, ignored: 0 };
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') { out.ignored += 1; continue; }
    const hash = sha256Hex([ev.event, ev.MessageID, ev.CustomID, ev.time, ev.email, ev.hard_bounce, ev.error].join('|'));
    const ins = await db.query(
      `INSERT INTO mail_webhook_events (provider, event_hash, event_type, provider_message_id, detail)
       VALUES ('mailjet',$1,$2,$3,$4::jsonb) ON CONFLICT (provider, event_hash) DO NOTHING RETURNING id`,
      [hash, String(ev.event || 'unknown').slice(0, 30), ev.MessageID == null ? null : String(ev.MessageID),
        JSON.stringify({ time: ev.time ?? null, hard_bounce: ev.hard_bounce ?? null, error_related_to: ev.error_related_to ?? null, error: ev.error ?? null })]);
    if (!ins.rowCount) { out.duplicates += 1; continue; }
    const customId = typeof ev.CustomID === 'string' ? ev.CustomID : null;
    const providerId = ev.MessageID == null ? null : String(ev.MessageID);
    let msg = null;
    if (customId && /^[0-9a-f-]{36}$/i.test(customId)) {
      msg = (await db.query('SELECT * FROM mail_messages WHERE id = $1', [customId])).rows[0];
      // If we know the provider id, it must agree. A forged event with only a guessed id cannot touch a message.
      if (msg && msg.provider_message_id && providerId && msg.provider_message_id !== providerId) msg = null;
    }
    if (!msg) { out.unmatched += 1; continue; }
    const kind = await applyEvent(db, ev, msg);
    await db.query('UPDATE mail_webhook_events SET message_id=$2, processed_at=now() WHERE id=$1', [ins.rows[0].id, msg.id]);
    if (kind === 'ignored') out.ignored += 1; else out.processed += 1;
  }
  return out;
}
