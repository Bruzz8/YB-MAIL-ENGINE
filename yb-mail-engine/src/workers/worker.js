// Queue worker. Safe to run several copies: jobs are claimed atomically with
// FOR UPDATE SKIP LOCKED, so two workers can never take the same job.
//
// Delivery safety rules implemented here:
//  * Pending jobs live in Postgres, so a restart loses nothing.
//  * A crashed/timed-out attempt is NEVER blindly re-sent: the job is "reconcile_required" and the
//    provider is asked whether it already accepted our CustomID before any new send.
//  * If the provider cannot say, the job waits (and eventually expires) instead of risking a duplicate.
//  * Config problems (bad API key, unverified sender) hold messages instead of burning retries.
//  * The provider's free allowance is respected: no claims when the daily/monthly allowance is used up.
import { randomUUID } from 'node:crypto';
import { bump, providerUsage } from '../core/usage.js';
import { raiseAlert, resolveAlert } from '../core/alerts.js';
import { getSettings } from '../core/settings.js';
import { isSuppressed } from '../core/mailService.js';
import { purgeOldWindows } from '../core/ratelimit.js';
import { audit } from '../core/audit.js';

const RECONCILE_WAIT_SECONDS = 120;
const CONFIG_HOLD_SECONDS = 900;

export class Worker {
  constructor({ db, cfg, cipher, providers, logger }) {
    this.db = db; this.cfg = cfg; this.cipher = cipher; this.providers = providers; this.log = logger;
    this.id = `w-${randomUUID().slice(0, 8)}`;
    this.stopping = false;
    this.timer = null;
    this.inflight = new Set();
    this.lastMaintenance = 0;
    this.lastProbe = new Map();
    this.stats = { ticks: 0, processed: 0, lastTickAt: null, lastError: null };
  }

  // ---- lifecycle ------------------------------------------------------------------------------
  start() {
    const loop = async () => {
      if (this.stopping) return;
      try { await this.tick(); } catch (e) { this.stats.lastError = e.message; this.log.error('worker tick failed', { err: e }); }
      if (!this.stopping) this.timer = setTimeout(loop, this.cfg.worker.pollMs);
    };
    this.timer = setTimeout(loop, 250);
    this.log.info('worker started', { id: this.id });
  }

  /** Stop claiming new work, then wait (up to timeoutMs) for in-flight sends to finish. */
  async stop(timeoutMs = 20_000) {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    const deadline = Date.now() + timeoutMs;
    while (this.inflight.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    this.log.info('worker stopped', { id: this.id, abandoned: this.inflight.size });
  }

  status() {
    return { id: this.id, running: !this.stopping, inflight: this.inflight.size, ...this.stats };
  }

  // ---- one scheduling pass (also called directly by tests) -------------------------------------------
  async tick({ force = false } = {}) {
    this.stats.ticks += 1; this.stats.lastTickAt = new Date().toISOString();
    if (force || Date.now() - this.lastMaintenance > 30_000) { this.lastMaintenance = Date.now(); await this.maintenance(); }
    const provider = await this.activeProvider();
    if (!provider) return { claimed: 0 };
    const settings = await getSettings(this.db);
    const usage = await providerUsage(this.db);
    const dayCap = provider.row.daily_limit - usage.day_accepted - usage.inflight;
    const monthCap = provider.row.monthly_limit - usage.month_accepted - usage.inflight;
    const capacity = Math.min(dayCap, monthCap);
    if (capacity <= 0) {
      await raiseAlert(this.db, { severity: 'critical', kind: 'quota_exhausted', dedupeKey: `quota_exhausted:${new Date().toISOString().slice(0, 10)}`,
        message: `The ${provider.adapter.name} allowance is used up. Queued emails are being held (not dropped) and will resume when allowance returns.` });
      return { claimed: 0, reason: 'quota' };
    }
    const reserve = Math.floor((provider.row.daily_limit * settings.reserve_percent) / 100);
    const free = Math.min(this.cfg.worker.concurrency - this.inflight.size, capacity);
    if (free <= 0) return { claimed: 0 };
    // Priority 0-1 may use the reserved headroom; normal/low only use what is above the reserve.
    let jobs = await this.claim(free, 0, 1);
    const rest = Math.min(free - jobs.length, Math.max(0, capacity - reserve));
    if (rest > 0) jobs = jobs.concat(await this.claim(rest, 2, 3));
    await Promise.all(jobs.map((j) => this.track(this.process(j, provider))));
    this.stats.processed += jobs.length;
    return { claimed: jobs.length };
  }

  track(p) {
    this.inflight.add(p);
    return p.finally(() => this.inflight.delete(p));
  }

  async activeProvider() {
    const rows = (await this.db.query('SELECT * FROM mail_providers WHERE enabled ORDER BY priority, name')).rows;
    for (const row of rows) {
      const adapter = this.providers.get(row.name);
      if (!adapter) continue;
      if (!adapter.isConfigured()) {
        if (row.status !== 'not_configured') await this.db.query(`UPDATE mail_providers SET status='not_configured', updated_at=now() WHERE name=$1`, [row.name]);
        continue; // jobs stay safely queued until the credentials are configured
      }
      if (row.status === 'not_configured') { await this.db.query(`UPDATE mail_providers SET status='not_checked', updated_at=now() WHERE name=$1`, [row.name]); row.status = 'not_checked'; }
      if (row.status === 'paused') continue;
      if (row.status === 'auth_failed') {
        // Probe at most every 5 minutes so a fixed key is picked up without a restart.
        if (Date.now() - (this.lastProbe.get(row.name) || 0) < 300_000) continue;
        this.lastProbe.set(row.name, Date.now());
        const h = await adapter.healthCheck();
        await this.recordHealth(row.name, h);
        if (!h.ok) continue;
        row.status = 'healthy';
      }
      return { row, adapter };
    }
    return null;
  }

  async recordHealth(name, h) {
    await this.db.query(
      `UPDATE mail_providers SET status=$2, last_error=$3, updated_at=now(),
         last_success_at = CASE WHEN $4 THEN now() ELSE last_success_at END,
         last_failure_at = CASE WHEN $4 THEN last_failure_at ELSE now() END,
         consecutive_failures = CASE WHEN $4 THEN 0 ELSE consecutive_failures + 1 END
       WHERE name=$1`, [name, h.status, h.ok ? null : h.detail, Boolean(h.ok)]);
    if (h.ok) await resolveAlert(this.db, `provider_auth:${name}`);
  }

  // ---- claiming ---------------------------------------------------------------------------------------
  async claim(limit, minPriority, maxPriority) {
    if (limit <= 0) return [];
    const lock = this.cfg.worker.lockSeconds;
    const { rows } = await this.db.query(
      `UPDATE mail_queue q SET state='processing', locked_by=$1, locked_until = now() + ($2 || ' seconds')::interval,
              attempts = q.attempts + 1, updated_at = now()
       WHERE q.id IN (
         SELECT id FROM mail_queue
         WHERE state='pending' AND next_attempt_at <= now() AND expires_at > now() AND priority BETWEEN $3 AND $4
         ORDER BY priority, next_attempt_at LIMIT $5 FOR UPDATE SKIP LOCKED)
       RETURNING q.*`, [this.id, String(lock), minPriority, maxPriority, limit]);
    if (rows.length) await this.db.query(`UPDATE mail_messages SET status='processing', updated_at=now() WHERE id = ANY($1::uuid[])`, [rows.map((r) => r.message_id)]);
    return rows;
  }

  // ---- processing one job -----------------------------------------------------------------------------
  async process(job, provider) {
    const { db } = this;
    const { adapter } = provider;
    const msg = (await db.query('SELECT * FROM mail_messages WHERE id = $1', [job.message_id])).rows[0];
    try {
      if (!msg || msg.status === 'cancelled') return await this.finish(job, null);
      if (!job.payload_enc) return await this.fail(job, msg, 'permanent', 'payload_missing', 'Message payload is no longer available');

      const sup = await isSuppressed(db, msg.project_id, msg.recipient_email, msg.optional);
      if (sup) {
        await this.terminal(job, msg, 'suppressed', `suppressed_${sup.reason}`, null);
        return await bump(db, msg.project_id, msg.category, 'suppressed');
      }

      if (job.reconcile_required) {
        let found;
        try { found = await adapter.lookupByCustomId(msg.id); } catch (e) {
          // Provider cannot tell us. Do NOT send again; wait and ask later (the job will expire rather than risk a duplicate).
          await this.hold(job, msg, RECONCILE_WAIT_SECONDS * 2, 'reconcile_unavailable', 'Waiting to confirm earlier attempt with provider', { countAttempt: false, reconcile: true });
          return;
        }
        if (found.found) {
          await this.attemptRow(msg, job, adapter.name, 'reconciled', null, 'Provider had already accepted the earlier attempt', null, found.providerMessageId);
          return await this.accepted(job, msg, adapter.name, found.providerMessageId, false);
        }
        await db.query('UPDATE mail_queue SET reconcile_required = false WHERE id = $1', [job.id]);
      }

      const p = this.cipher.decrypt(job.payload_enc);
      await bump(db, msg.project_id, msg.category, 'attempts');
      const attemptId = await this.attemptStart(msg, job, adapter.name);
      const res = await adapter.send({ from: p.from, to: p.to, subject: p.subject, html: p.html, text: p.text, replyTo: p.reply_to, headers: p.headers, customId: msg.id });
      await this.attemptEnd(attemptId, res);

      if (res.ok) {
        await this.recordHealth(adapter.name, { ok: true, status: 'healthy' });
        return await this.accepted(job, msg, adapter.name, res.providerMessageId, true);
      }
      return await this.handleFailure(job, msg, adapter, res);
    } catch (e) {
      this.log.error('job processing crashed', { job: job.id, err: e });
      // Unknown state: safest is to reconcile before any further send.
      await this.hold(job, msg, RECONCILE_WAIT_SECONDS, 'internal_error', 'Internal error while processing; will reconcile', { countAttempt: true, reconcile: true });
    }
  }

  async handleFailure(job, msg, adapter, res) {
    const name = adapter.name;
    if (res.kind === 'config') {
      if (res.errorClass === 'provider_auth') {
        await this.recordHealth(name, { ok: false, status: 'auth_failed', detail: res.message });
        await raiseAlert(this.db, { severity: 'critical', kind: 'provider_auth', dedupeKey: `provider_auth:${name}`, message: `${name} rejected the API credentials. Sending is paused until valid credentials are configured.` });
      } else {
        await raiseAlert(this.db, { severity: 'warning', kind: 'sender_not_verified', projectId: msg.project_id, dedupeKey: `sender_not_verified:${msg.project_id}`, message: `${name} refused the sender address for a project. Verify the sender/domain with the provider.` });
      }
      return this.hold(job, msg, CONFIG_HOLD_SECONDS, res.errorClass, res.message, { countAttempt: false, reconcile: false });
    }
    if (res.kind === 'ambiguous') {
      await this.noteProviderFailure(name, res.message);
      return this.hold(job, msg, RECONCILE_WAIT_SECONDS, res.errorClass, res.message, { countAttempt: true, reconcile: true });
    }
    if (res.kind === 'temporary') {
      await this.noteProviderFailure(name, res.message);
      return this.retryOrDead(job, msg, res.errorClass, res.message);
    }
    // permanent
    if (res.errorClass === 'invalid_recipient') {
      await this.db.query(
        `INSERT INTO mail_suppressions (scope_key, project_id, email_lower, scope, reason, created_by) VALUES ($1,$2,$3,'all','invalid','system')
         ON CONFLICT (scope_key, email_lower, scope) DO NOTHING`, [msg.project_id, msg.project_id, msg.recipient_email.toLowerCase()]);
    }
    return this.fail(job, msg, 'permanent', res.errorClass, res.message);
  }

  retrySeconds(attempts) {
    const sched = this.cfg.worker.retryScheduleSeconds;
    const base = sched[Math.min(attempts - 1, sched.length - 1)];
    return this.cfg.worker.jitter ? Math.round(base * (0.9 + Math.random() * 0.2)) : base;
  }

  async retryOrDead(job, msg, errorClass, message) {
    const attempts = (await this.db.query('SELECT attempts, max_attempts FROM mail_queue WHERE id = $1', [job.id])).rows[0];
    if (attempts.attempts >= attempts.max_attempts) return this.deadLetter(job, msg, errorClass, message);
    const delay = this.retrySeconds(attempts.attempts);
    await this.db.query(
      `UPDATE mail_queue SET state='pending', locked_by=NULL, locked_until=NULL, next_attempt_at = now() + ($2 || ' seconds')::interval, updated_at=now() WHERE id=$1`, [job.id, String(delay)]);
    await this.db.query(`UPDATE mail_messages SET status='retrying', failure_category=$2, last_error=$3, updated_at=now() WHERE id=$1`, [msg.id, errorClass, message]);
  }

  /** Put the job back without a delivery verdict. */
  async hold(job, msg, seconds, errorClass, message, { countAttempt, reconcile }) {
    await this.db.query(
      `UPDATE mail_queue SET state='pending', locked_by=NULL, locked_until=NULL, next_attempt_at = now() + ($2 || ' seconds')::interval,
              attempts = GREATEST(0, attempts - $3::int), reconcile_required = $4, updated_at = now() WHERE id=$1`,
      [job.id, String(seconds), countAttempt ? 0 : 1, Boolean(reconcile)]);
    await this.db.query(`UPDATE mail_messages SET status='deferred', failure_category=$2, last_error=$3, updated_at=now() WHERE id=$1`, [msg.id, errorClass, message]);
  }

  async accepted(job, msg, provider, providerMessageId, viaSend) {
    await this.db.tx(async (t) => {
      await t.query(`UPDATE mail_messages SET status = CASE WHEN status='delivered' THEN status ELSE 'accepted' END, provider=$2, provider_message_id=$3,
                       accepted_at = now(), failure_category=NULL, last_error=NULL, updated_at=now() WHERE id=$1`, [msg.id, provider, providerMessageId]);
      await t.query(`UPDATE mail_queue SET state='done', payload_enc=NULL, locked_by=NULL, locked_until=NULL, reconcile_required=false, updated_at=now() WHERE id=$1`, [job.id]);
      await bump(t, msg.project_id, msg.category, 'accepted');
    });
    return viaSend;
  }

  async terminal(job, msg, status, failureCategory, error) {
    await this.db.query(`UPDATE mail_messages SET status=$2, failure_category=$3, last_error=$4, updated_at=now() WHERE id=$1`, [msg.id, status, failureCategory, error]);
    await this.finish(job, null);
  }

  async finish(job) {
    await this.db.query(`UPDATE mail_queue SET state='done', payload_enc=NULL, locked_by=NULL, locked_until=NULL, updated_at=now() WHERE id=$1`, [job.id]);
  }

  async fail(job, msg, kind, errorClass, message) {
    await this.terminal(job, msg, 'failed', errorClass, message);
    await bump(this.db, msg.project_id, msg.category, 'failed');
  }

  async deadLetter(job, msg, errorClass, message) {
    await this.db.query(`UPDATE mail_queue SET state='dead', locked_by=NULL, locked_until=NULL, updated_at=now() WHERE id=$1`, [job.id]);
    await this.db.query(`UPDATE mail_messages SET status='dead_lettered', failure_category=$2, last_error=$3, updated_at=now() WHERE id=$1`, [msg.id, errorClass, message]);
    await bump(this.db, msg.project_id, msg.category, 'failed');
    await raiseAlert(this.db, { severity: 'warning', kind: 'delivery_failure', projectId: msg.project_id, dedupeKey: `dead:${msg.project_id}:${new Date().toISOString().slice(0, 10)}`,
      message: 'One or more emails exhausted all retries and are in the dead-letter queue. Review the Delivery queue.' });
  }

  async noteProviderFailure(name, message) {
    const r = (await this.db.query(
      `UPDATE mail_providers SET consecutive_failures = consecutive_failures + 1, last_failure_at = now(), last_error=$2, updated_at=now()
       WHERE name=$1 RETURNING consecutive_failures`, [name, message])).rows[0];
    if (r && r.consecutive_failures >= 5) {
      await this.db.query(`UPDATE mail_providers SET status='degraded' WHERE name=$1 AND status IN ('healthy','not_checked')`, [name]);
      await raiseAlert(this.db, { severity: 'critical', kind: 'provider_outage', dedupeKey: `provider_outage:${name}`, message: `${name} has failed ${r.consecutive_failures} sends in a row. Emails are being retried.` });
    }
  }

  // ---- attempts log ---------------------------------------------------------------------------------------
  async attemptStart(msg, job, provider) {
    return (await this.db.query(`INSERT INTO mail_delivery_attempts (message_id, attempt_no, provider) VALUES ($1,$2,$3) RETURNING id`, [msg.id, job.attempts, provider])).rows[0].id;
  }

  async attemptEnd(id, res) {
    const outcome = res.ok ? 'accepted' : { temporary: 'temporary_failure', permanent: 'permanent_failure', config: 'config_failure', ambiguous: 'ambiguous' }[res.kind];
    await this.db.query(
      `UPDATE mail_delivery_attempts SET finished_at = now(), outcome=$2, error_class=$3, error_message=$4, http_status=$5, provider_message_id=$6 WHERE id=$1`,
      [id, outcome, res.errorClass ?? null, res.ok ? null : res.message, res.httpStatus ?? null, res.providerMessageId ?? null]);
  }

  async attemptRow(msg, job, provider, outcome, errorClass, message, httpStatus, providerMessageId) {
    await this.db.query(
      `INSERT INTO mail_delivery_attempts (message_id, attempt_no, provider, finished_at, outcome, error_class, error_message, http_status, provider_message_id)
       VALUES ($1,$2,$3,now(),$4,$5,$6,$7,$8)`, [msg.id, job.attempts, provider, outcome, errorClass, message, httpStatus, providerMessageId]);
  }

  // ---- maintenance ------------------------------------------------------------------------------------------
  async maintenance() {
    const { db, cfg } = this;
    // 1. Crash recovery: processing jobs whose lock expired may or may not have reached the provider.
    const orphaned = await db.query(
      `UPDATE mail_queue SET state='pending', locked_by=NULL, locked_until=NULL, reconcile_required=true,
              next_attempt_at = now() + ($1 || ' seconds')::interval, updated_at=now()
       WHERE state='processing' AND locked_until < now() RETURNING message_id`, [String(RECONCILE_WAIT_SECONDS)]);
    if (orphaned.rowCount) {
      await db.query(`UPDATE mail_messages SET status='deferred', failure_category='worker_crash', updated_at=now() WHERE id = ANY($1::uuid[])`, [orphaned.rows.map((r) => r.message_id)]);
      this.log.warn('recovered orphaned jobs', { count: orphaned.rowCount });
    }
    // 2. Expiry: a verification code that has outlived its usefulness is dropped, never sent late.
    const expired = await db.query(
      `UPDATE mail_queue SET state='done', payload_enc=NULL, updated_at=now() WHERE state='pending' AND expires_at <= now() RETURNING message_id`);
    if (expired.rowCount) await db.query(`UPDATE mail_messages SET status='expired', updated_at=now() WHERE id = ANY($1::uuid[])`, [expired.rows.map((r) => r.message_id)]);
    // 3. Retention: dead-letter payloads are kept for manual retry, then wiped.
    await db.query(`UPDATE mail_queue SET payload_enc = NULL WHERE state IN ('dead','cancelled') AND payload_enc IS NOT NULL AND updated_at < now() - ($1 || ' days')::interval`, [String(cfg.limits.deadLetterRetentionDays)]);
    await purgeOldWindows(db);
    await this.raiseOperationalAlerts();
  }

  async raiseOperationalAlerts() {
    const { db } = this;
    const settings = await getSettings(db);
    const backlog = (await db.query(`SELECT count(*)::int AS n FROM mail_queue WHERE state='pending' AND next_attempt_at <= now() - interval '5 minutes'`)).rows[0].n;
    if (backlog >= settings.queue_backlog_alert) await raiseAlert(db, { severity: 'warning', kind: 'queue_backlog', dedupeKey: 'queue_backlog', message: `${backlog} emails have been waiting for more than 5 minutes.` });
    else await resolveAlert(db, 'queue_backlog');

    const prov = (await db.query('SELECT * FROM mail_providers WHERE enabled ORDER BY priority LIMIT 1')).rows[0];
    if (prov) {
      const u = await providerUsage(db);
      const day = new Date().toISOString().slice(0, 10);
      const month = day.slice(0, 7);
      if (u.day_accepted >= (prov.daily_limit * settings.quota_warning_percent) / 100) await raiseAlert(db, { severity: 'warning', kind: 'quota_warning', dedupeKey: `quota_day_warn:${day}`, message: `Daily provider allowance is ${u.day_accepted} of ${prov.daily_limit} used.` });
      if (u.month_accepted >= (prov.monthly_limit * settings.quota_warning_percent) / 100) await raiseAlert(db, { severity: 'warning', kind: 'quota_warning', dedupeKey: `quota_month_warn:${month}`, message: `Monthly provider allowance is ${u.month_accepted} of ${prov.monthly_limit} used.` });
      const waiting = (await db.query(`SELECT count(*)::int AS n FROM mail_queue WHERE state='pending'`)).rows[0].n;
      if (prov.status === 'not_configured' && waiting > 0) await raiseAlert(db, { severity: 'warning', kind: 'provider_not_configured', dedupeKey: `provider_not_configured:${prov.name}`, message: `${prov.name} credentials are not configured. ${waiting} email(s) are queued and will send once configured.` });
      if (prov.status !== 'not_configured') await resolveAlert(db, `provider_not_configured:${prov.name}`);
    }
    // Abnormal bounce rate over the last 24h.
    const b = (await db.query(`SELECT count(*) FILTER (WHERE accepted_at IS NOT NULL)::int AS accepted, count(*) FILTER (WHERE failure_category = 'hard_bounce')::int AS bounced FROM mail_messages WHERE created_at > now() - interval '24 hours'`)).rows[0];
    if (b.accepted >= 20 && (b.bounced * 100) / b.accepted >= settings.bounce_rate_alert_percent) await raiseAlert(db, { severity: 'critical', kind: 'bounce_rate', dedupeKey: `bounce_rate:${new Date().toISOString().slice(0, 10)}`, message: `Bounce rate is ${Math.round((b.bounced * 100) / b.accepted)}% over the last 24 hours.` });
  }
}

/** Admin actions on queue jobs. Always scoped to a project (or null for company-wide admins). */
export async function cancelJob(db, messageId, scopeProjectIds, actor) {
  const r = await db.query(
    `UPDATE mail_queue SET state='cancelled', payload_enc=NULL, updated_at=now()
     WHERE message_id=$1 AND state='pending' AND ($2::uuid[] IS NULL OR project_id = ANY($2::uuid[])) RETURNING project_id`, [messageId, scopeProjectIds]);
  if (!r.rowCount) return false;
  await db.query(`UPDATE mail_messages SET status='cancelled', updated_at=now() WHERE id=$1`, [messageId]);
  await audit(db, { ...actor, action: 'queue.cancel', projectId: r.rows[0].project_id, target: messageId });
  return true;
}

export async function retryJob(db, messageId, scopeProjectIds, actor) {
  const job = (await db.query(
    `SELECT * FROM mail_queue WHERE message_id=$1 AND state IN ('dead') AND ($2::uuid[] IS NULL OR project_id = ANY($2::uuid[]))`, [messageId, scopeProjectIds])).rows[0];
  if (!job) return { ok: false, reason: 'not_retryable' };
  if (!job.payload_enc) return { ok: false, reason: 'payload_expired' };
  await db.query(`UPDATE mail_queue SET state='pending', attempts=0, next_attempt_at=now(), expires_at = now() + interval '1 hour', reconcile_required = true, updated_at=now() WHERE id=$1`, [job.id]);
  await db.query(`UPDATE mail_messages SET status='pending', updated_at=now() WHERE id=$1`, [messageId]);
  await audit(db, { ...actor, action: 'queue.retry', projectId: job.project_id, target: messageId });
  return { ok: true };
}
