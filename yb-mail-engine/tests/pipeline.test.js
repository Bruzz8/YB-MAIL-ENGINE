import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, sendBody, drain } from './helpers.js';

let t;
test.before(async () => { t = await setup(); });
test.after(async () => { await t.close(); });

test('authenticated project can submit; message is queued, then provider-accepted (not "delivered")', async () => {
  const body = sendBody();
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  assert.equal(r.status, 202);
  assert.equal(r.json.status, 'pending');
  assert.equal(r.json.duplicate, false);
  await drain(t);
  const got = await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo });
  assert.equal(got.status, 200);
  assert.equal(got.json.status, 'accepted'); // accepted by provider, NOT delivered
  assert.ok(got.json.provider_message_id);
  assert.equal(t.fm.state.sent.at(-1).CustomID, r.json.id);
  // Subject/HTML sent to the provider are real rendered content with the code and branding.
  const sent = t.fm.state.sent.at(-1);
  assert.match(sent.HTMLPart, /493817/);
  assert.match(sent.TextPart, /493817/);
  assert.match(sent.HTMLPart, /HOW TO\?/);
  assert.equal(sent.TrackClicks, 'disabled');
  // Payload is wiped from the queue once sent.
  const q = (await t.ctx.db.query('SELECT payload_enc, state FROM mail_queue WHERE message_id = $1', [r.json.id])).rows[0];
  assert.equal(q.payload_enc, null); assert.equal(q.state, 'done');
});

test('verification code is never stored in plaintext or exposed by APIs/logs', async () => {
  const body = sendBody({ variables: { customer_name: 'X', verification_code: '718293', verification_expiry: '10 minutes' } });
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  const dump = JSON.stringify((await t.ctx.db.query('SELECT * FROM mail_messages')).rows) + JSON.stringify((await t.ctx.db.query('SELECT * FROM mail_queue')).rows)
    + JSON.stringify((await t.ctx.db.query('SELECT * FROM mail_audit_logs')).rows);
  assert.ok(!dump.includes('718293'), 'code must not be in any database column (queue payload is encrypted)');
  const got = await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo });
  assert.ok(!got.text.includes('718293'));
  await drain(t);
});

test('idempotency: same key + same request returns the original and sends once', async () => {
  const body = sendBody({ recipient: { email: 'once@example.org' } });
  const a = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  const b = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  assert.equal(a.status, 202); assert.equal(b.status, 200);
  assert.equal(b.json.duplicate, true); assert.equal(a.json.id, b.json.id);
  const before = t.fm.state.sent.length;
  await drain(t);
  assert.equal(t.fm.state.sent.length - before, 1);
});

test('idempotency: same key with a different request is rejected', async () => {
  const body = sendBody({ recipient: { email: 'conflict@example.org' } });
  await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: { ...body, variables: { ...body.variables, verification_code: '000000' } } });
  assert.equal(r.status, 409); assert.equal(r.json.error.code, 'idempotency_conflict');
  await drain(t);
});

test('concurrent duplicate submissions create exactly one message', async () => {
  const body = sendBody({ recipient: { email: 'race@example.org' } });
  const rs = await Promise.all(Array.from({ length: 6 }, () => t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body })));
  assert.ok(rs.every((x) => [200, 202].includes(x.status)));
  assert.equal(new Set(rs.map((x) => x.json.id)).size, 1);
  const n = (await t.ctx.db.query(`SELECT count(*)::int AS n FROM mail_messages WHERE idempotency_key = $1`, [body.idempotency_key])).rows[0].n;
  assert.equal(n, 1);
  await drain(t);
});

test('temporary failure retries on the 1m/5m/15m/1h/6h schedule then dead-letters', async () => {
  const body = sendBody({ recipient: { email: 'retry@example.org' } });
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  t.fm.state.script.push('429', '429', '429', '429', '429', '429');
  const delays = [];
  for (let i = 0; i < 6; i += 1) {
    await t.ctx.db.query(`UPDATE mail_queue SET next_attempt_at = now() WHERE message_id = $1 AND state = 'pending'`, [r.json.id]);
    await t.worker.tick({ force: true });
    const q = (await t.ctx.db.query(`SELECT state, attempts, extract(epoch FROM (next_attempt_at - now()))::int AS secs FROM mail_queue WHERE message_id = $1`, [r.json.id])).rows[0];
    delays.push(q.state === 'pending' ? q.secs : q.state);
  }
  // Delay after attempts 1..5, then dead-letter on attempt 6.
  const approx = (a, b) => Math.abs(a - b) <= 3;
  assert.ok(approx(delays[0], 60) && approx(delays[1], 300) && approx(delays[2], 900) && approx(delays[3], 3600) && approx(delays[4], 21600), JSON.stringify(delays));
  assert.equal(delays[5], 'dead');
  const m = await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo });
  assert.equal(m.json.status, 'dead_lettered');
  assert.equal(m.json.attempts.length, 6);
});

test('permanent failure: invalid recipient fails immediately, suppresses the address, never retries', async () => {
  const body = sendBody({ recipient: { email: 'nobody@example.org' } });
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  t.fm.state.script.push('bad_recipient');
  await drain(t);
  const m = await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo });
  assert.equal(m.json.status, 'failed'); assert.equal(m.json.failure_category, 'invalid_recipient'); assert.equal(m.json.attempts.length, 1);
  // A later request to the same address is suppressed instead of sent.
  const again = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'nobody@example.org' } }) });
  assert.equal(again.json.status, 'suppressed'); assert.equal(again.json.accepted, false);
});

test('ambiguous timeout is reconciled with the provider: a message the provider already accepted is NOT sent twice', async () => {
  const body = sendBody({ recipient: { email: 'timeout@example.org' } });
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  t.fm.state.script.push('timeout_after_accept');
  const before = t.fm.state.sent.length;
  await drain(t);
  assert.equal(t.fm.state.sent.length - before, 1, 'provider received it exactly once');
  const m = await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo });
  assert.equal(m.json.status, 'accepted');
  assert.ok(m.json.provider_message_id);
  assert.ok(m.json.attempts.some((a) => a.outcome === 'ambiguous'));
  assert.ok(m.json.attempts.some((a) => a.outcome === 'reconciled'));
});

test('ambiguous timeout where provider did NOT accept: sent again only after confirmed absent', async () => {
  const body = sendBody({ recipient: { email: 'timeout2@example.org' } });
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  t.fm.state.script.push('timeout');
  const before = t.fm.state.sent.length;
  await drain(t);
  assert.equal(t.fm.state.sent.length - before, 1);
  const m = await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo });
  assert.equal(m.json.status, 'accepted');
});

test('if the provider cannot confirm an earlier attempt, the engine waits instead of risking a duplicate', async () => {
  const body = sendBody({ recipient: { email: 'unsure@example.org' } });
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  t.fm.state.script.push('500');
  t.fm.state.lookupFails = true;
  const before = t.fm.state.sent.length;
  await drain(t, { rounds: 3 });
  assert.equal(t.fm.state.sent.length - before, 0, 'must not send while the earlier attempt is unresolved');
  const q = (await t.ctx.db.query('SELECT state, reconcile_required FROM mail_queue WHERE message_id = $1', [r.json.id])).rows[0];
  assert.equal(q.state, 'pending'); assert.equal(q.reconcile_required, true);
  t.fm.state.lookupFails = false;
  await drain(t);
  assert.equal(t.fm.state.sent.length - before, 1);
});

test('crash recovery: a job whose worker died is reconciled, not blindly re-sent', async () => {
  const body = sendBody({ recipient: { email: 'crash@example.org' } });
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  // Simulate: provider accepted, then the worker process died before recording it.
  const job = (await t.ctx.db.query('SELECT * FROM mail_queue WHERE message_id = $1', [r.json.id])).rows[0];
  const payload = t.ctx.cipher.decrypt(job.payload_enc);
  t.fm.state.lookups.set(r.json.id, '777777'); t.fm.state.sent.push({ simulated: true });
  await t.ctx.db.query(`UPDATE mail_queue SET state='processing', locked_by='dead-worker', locked_until = now() - interval '1 minute', attempts = 1 WHERE id = $1`, [job.id]);
  assert.ok(payload.html);
  const before = t.fm.state.sent.length;
  await t.worker.tick({ force: true });
  await drain(t);
  assert.equal(t.fm.state.sent.length, before, 'no second send');
  const m = await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo });
  assert.equal(m.json.status, 'accepted'); assert.equal(m.json.provider_message_id, '777777');
});

test('pending emails survive a worker restart', async () => {
  const body = sendBody({ recipient: { email: 'restart@example.org' } });
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  const { Worker } = await import('../src/workers/worker.js');
  const w2 = new Worker(t.ctx); // a brand-new process would start exactly like this
  await w2.tick({ force: true });
  const m = await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo });
  assert.equal(m.json.status, 'accepted');
});

test('expired jobs are dropped, never sent late', async () => {
  const body = sendBody({ recipient: { email: 'late@example.org' }, expires_in_seconds: 60 });
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  await t.ctx.db.query(`UPDATE mail_queue SET expires_at = now() - interval '1 second' WHERE message_id = $1`, [r.json.id]);
  const before = t.fm.state.sent.length;
  await t.worker.tick({ force: true });
  assert.equal(t.fm.state.sent.length, before);
  const m = await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo });
  assert.equal(m.json.status, 'expired');
});

test('bad provider credentials hold messages (no retry burn) and raise a critical alert; sending resumes after fix', async () => {
  const body = sendBody({ recipient: { email: 'auth@example.org' } });
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body });
  t.fm.state.authBroken = true;
  await drain(t, { rounds: 2 });
  const q = (await t.ctx.db.query('SELECT state, attempts FROM mail_queue WHERE message_id = $1', [r.json.id])).rows[0];
  assert.equal(q.state, 'pending'); assert.equal(q.attempts, 0, 'config failures do not consume retries');
  const alert = (await t.ctx.db.query(`SELECT 1 FROM mail_alerts WHERE kind = 'provider_auth' AND acknowledged_at IS NULL`)).rowCount;
  assert.equal(alert, 1);
  const st = (await t.ctx.db.query(`SELECT status FROM mail_providers WHERE name='mailjet'`)).rows[0].status;
  assert.equal(st, 'auth_failed');
  // Operator fixes the key; the next probe is allowed immediately in the test.
  t.fm.state.authBroken = false;
  t.worker.lastProbe.clear();
  await drain(t);
  assert.equal((await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo })).json.status, 'accepted');
});

test('quota: provider daily allowance is respected; excess stays queued (not dropped); reserve is kept for critical mail', async () => {
  await t.ctx.db.query(`UPDATE mail_providers SET daily_limit = 5 WHERE name='mailjet'`);
  await t.ctx.db.query(`DELETE FROM mail_usage_daily`); // clean slate for the provider counters
  const ids = [];
  for (let i = 0; i < 8; i += 1) ids.push((await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: `q${i}@example.org` } }) })).json.id);
  const before = t.fm.state.sent.length;
  await drain(t, { pull: false, rounds: 20 });
  assert.equal(t.fm.state.sent.length - before, 4, 'normal mail may use only allowance minus the 20% reserve (5 - 1)');
  assert.equal((await t.ctx.db.query(`SELECT count(*)::int AS n FROM mail_queue WHERE state='pending'`)).rows[0].n, 4, 'the rest are retained, not dropped');
  // A critical message can still use the reserved headroom.
  const crit = (await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'crit@example.org' }, priority: 'critical' }) })).json.id;
  await drain(t, { pull: false, rounds: 20 });
  assert.equal(t.fm.state.sent.length - before, 5, 'total sent never exceeds the allowance');
  assert.equal((await t.api('GET', `/api/v1/emails/${crit}`, { key: t.keyHowTo })).json.status, 'accepted');
  assert.equal((await t.ctx.db.query(`SELECT count(*)::int AS n FROM mail_queue WHERE state='pending'`)).rows[0].n, 4);
  assert.equal((await t.ctx.db.query(`SELECT 1 FROM mail_alerts WHERE kind='quota_exhausted'`)).rowCount, 1, 'administrators are told');
  // Capacity returns (new day / higher plan): queued mail resumes automatically.
  await t.ctx.db.query(`UPDATE mail_providers SET daily_limit = 1000 WHERE name='mailjet'`);
  await drain(t);
  for (const id of ids) assert.equal((await t.api('GET', `/api/v1/emails/${id}`, { key: t.keyHowTo })).json.status, 'accepted');
});

test('recipient flood protection and project quotas are enforced', async () => {
  await t.ctx.db.query('UPDATE mail_projects SET recipient_hourly_limit = 3 WHERE id = $1', [t.howTo.id]);
  const to = 'flood@example.org'; const codes = [];
  for (let i = 0; i < 5; i += 1) codes.push((await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: to } }) })).status);
  assert.deepEqual(codes, [202, 202, 202, 429, 429]);
  await t.ctx.db.query('UPDATE mail_projects SET recipient_hourly_limit = 50, daily_quota = 1 WHERE id = $1', [t.howTo.id]);
  const dq = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'dq@example.org' } }) });
  assert.equal(dq.status, 429); assert.equal(dq.json.error.code, 'daily_quota_exceeded');
  await t.ctx.db.query('UPDATE mail_projects SET daily_quota = 1000 WHERE id = $1', [t.howTo.id]);
  await drain(t);
});

test('usage keeps submitted / attempts / accepted / delivered separate', async () => {
  const u = await t.api('GET', `/api/v1/projects/${t.howTo.id}/usage`, { key: t.keyHowTo });
  assert.equal(u.status, 200);
  const { submitted, accepted, delivered } = { submitted: u.json.usage.day_submitted, accepted: u.json.usage.day_accepted, delivered: u.json.usage.day_delivered };
  assert.ok(submitted >= accepted); assert.equal(delivered, 0, 'no delivery events have arrived, so delivered must be 0 even though many were accepted');
});
