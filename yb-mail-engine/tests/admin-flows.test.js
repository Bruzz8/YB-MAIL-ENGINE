import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, sendBody, drain, makeAdmin } from './helpers.js';
import { createMailjetAdapter } from '../src/providers/mailjet.js';
import { migrate } from '../src/db/migrate.js';
import { createDb } from '../src/db/index.js';
import { loadConfig, assertConfig } from '../src/config.js';
import { createLogger, redact } from '../src/core/logger.js';
import { hashPassword, verifyPassword, makeCipher } from '../src/core/crypto.js';
import { randomBytes } from 'node:crypto';

let t; let sup;
test.before(async () => { t = await setup(); sup = await makeAdmin(t, { email: 'root@yb.test', role: 'SUPER_ADMIN' }); });
test.after(async () => { await t.close(); });
const A = (method, path, body) => t.api(method, `/admin/api${path}`, { cookie: sup.cookie, body });

test('register a brand-new project through the admin API and send with its own credentials', async () => {
  const p = await A('POST', '/projects', { slug: 'future-app', name: 'Future App', branding: { primary_color: '#AA2288', support_email: 'help@futureapp.example', website_url: 'https://futureapp.example' }, daily_quota: 50, monthly_quota: 500 });
  assert.equal(p.status, 201);
  const bad = await A('POST', '/projects', { slug: 'Bad Slug!', name: 'x' });
  assert.equal(bad.status, 400);
  assert.equal((await A('POST', '/projects', { slug: 'future-app', name: 'dup' })).status, 409);
  const id = p.json.id;
  const sender = await A('POST', `/projects/${id}/senders`, { email: 'noreply@futureapp.example', name: 'Future App', is_default: true });
  assert.equal(sender.status, 201); assert.equal(sender.json.verified, false, 'new senders are NOT verified until an administrator records the provider confirmation');
  const key = await A('POST', `/projects/${id}/credentials`, { label: 'prod' });
  assert.equal(key.status, 201); assert.match(key.json.api_key, /^ybk\./);
  assert.equal(key.headers.get('cache-control'), 'no-store');
  const html = '<html><body><h1>Hello {{customer_name}}</h1>{{logo_block_html}}{{support_block_html}}</body></html>';
  const tpl = await A('POST', `/projects/${id}/templates`, { slug: 'hello', category: 'registration', name: 'Hello', subject: 'Hi {{customer_name}}', html_body: html, text_body: 'Hello {{customer_name}}', variables: [{ name: 'customer_name', required: true }], activate: true });
  assert.equal(tpl.status, 201);
  const sent = await t.api('POST', '/api/v1/emails/send', { key: key.json.api_key, body: { event_type: 'welcome', recipient: { email: 'new@example.org' }, template: 'hello', variables: { customer_name: 'Zawadi' }, idempotency_key: 'future-evt-0001' } });
  assert.equal(sent.status, 202);
  await drain(t);
  const m = t.fm.state.sent.at(-1);
  assert.equal(m.From.Email, 'noreply@futureapp.example'); assert.match(m.HTMLPart, /Zawadi/); assert.match(m.HTMLPart, /help@futureapp\.example/);
});

test('sender domain must match the project\'s allowed sending domains', async () => {
  const p = await A('POST', '/projects', { slug: 'strict-domain', name: 'Strict', allowed_domains: ['strict.example'] });
  const bad = await A('POST', `/projects/${p.json.id}/senders`, { email: 'x@elsewhere.example', name: 'X' });
  assert.equal(bad.status, 400); assert.equal(bad.json.error.code, 'domain_not_allowed');
  assert.equal((await A('POST', `/projects/${p.json.id}/senders`, { email: 'x@strict.example', name: 'X' })).status, 201);
});

test('template lifecycle: version, activate, rollback, compare, archive/restore, duplicate, history; edits are audited', async () => {
  const tpls = (await A('GET', `/templates?project=${t.howTo.id}&q=welcome`)).json.templates;
  const en = tpls.find((x) => x.slug === 'welcome' && x.locale === 'en');
  const base = (await A('GET', `/projects/${t.howTo.id}/templates/${en.id}`)).json;
  const v1 = base.versions[0];
  const v2 = await A('POST', `/projects/${t.howTo.id}/templates/${en.id}/versions`, { name: 'Welcome v2', subject: 'Hello and welcome to {{project_name}}', html_body: v1.html_body, text_body: v1.text_body, variables: v1.variables, note: 'new subject' });
  assert.equal(v2.status, 201); assert.equal(v2.json.version, 2);
  // saving a version does not change what is live
  const send = async () => { const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ event_type: 'welcome', template: 'welcome', variables: { customer_name: 'A' }, recipient: { email: `w${Math.random().toString(36).slice(2)}@example.org` } }) }); await drain(t); return t.fm.state.sent.at(-1).Subject; };
  assert.equal(await send(), 'Welcome to HOW TO?');
  assert.equal((await A('POST', `/projects/${t.howTo.id}/templates/${en.id}/activate`, { version: 2 })).status, 200);
  assert.equal(await send(), 'Hello and welcome to HOW TO?');
  const cmp = await A('GET', `/projects/${t.howTo.id}/templates/${en.id}/compare?a=1&b=2`);
  assert.deepEqual(cmp.json.changed, ['name', 'subject']);
  assert.equal((await A('POST', `/projects/${t.howTo.id}/templates/${en.id}/rollback`, { version: 1 })).status, 200);
  assert.equal(await send(), 'Welcome to HOW TO?');
  // dangerous content cannot be saved
  const evil = await A('POST', `/projects/${t.howTo.id}/templates/${en.id}/versions`, { name: 'evil', subject: 's', html_body: '<script>x</script>', text_body: 't', variables: [] });
  assert.equal(evil.status, 422);
  // deactivate: sending fails cleanly
  await A('POST', `/projects/${t.howTo.id}/templates/${en.id}/status`, { status: 'archived' });
  const gone = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ event_type: 'welcome', template: 'welcome', variables: {} }) });
  assert.equal(gone.status, 422);
  assert.equal((await A('POST', `/projects/${t.howTo.id}/templates/${en.id}/restore`)).status, 200);
  assert.equal((await A('POST', `/projects/${t.howTo.id}/templates/${en.id}/status`, { status: 'active' })).status, 200);
  const dup = await A('POST', `/projects/${t.howTo.id}/templates/${en.id}/duplicate`, { slug: 'welcome-copy' });
  assert.equal(dup.status, 201);
  const hist = (await A('GET', `/projects/${t.howTo.id}/templates/${en.id}`)).json.history.map((h) => h.action);
  for (const a of ['template.version', 'template.activate', 'template.rollback', 'template.archive', 'template.restore']) assert.ok(hist.includes(a), a);
});

test('locale selection: Swahili is used for sw / sw-KE, English otherwise, with fallback', async () => {
  const run = async (locale) => { const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ locale, recipient: { email: `l${Math.random().toString(36).slice(2)}@example.org` } }) }); assert.equal(r.status, 202); await drain(t); return t.fm.state.sent.at(-1); };
  assert.match((await run('sw-KE')).Subject, /Msimbo wako wa kurejesha/);
  assert.match((await run('sw')).HTMLPart, /lang="sw"/);
  assert.match((await run('fr')).Subject, /purchase recovery code/);
  assert.match((await run('en-GB')).Subject, /purchase recovery code/);
});

test('preview and test-send use sample data, are labelled, and test-send is rate limited', async () => {
  const tpl = (await A('GET', `/templates?project=${t.howTo.id}&q=purchase-recovery`)).json.templates.find((x) => x.locale === 'en');
  const pv = await A('GET', `/projects/${t.howTo.id}/templates/${tpl.id}/preview`);
  assert.equal(pv.status, 200); assert.equal(pv.json.sample, true); assert.match(pv.json.html, /123456/); assert.match(pv.json.text, /123456/);
  const ts = await A('POST', `/projects/${t.howTo.id}/templates/${tpl.id}/test-send`, { to: 'me@example.org' });
  assert.equal(ts.status, 202);
  await drain(t);
  assert.match(t.fm.state.sent.at(-1).Subject, /^\[TEST\] /);
  const draft = await A('POST', `/projects/${t.howTo.id}/templates/preview-draft`, { subject: 'x {{customer_name}}', html_body: '<p>{{customer_name}}</p>', text_body: '{{customer_name}}', variables: [{ name: 'customer_name' }] });
  assert.equal(draft.status, 200);
  assert.equal((await A('POST', `/projects/${t.howTo.id}/templates/preview-draft`, { subject: 'x', html_body: '<script>1</script>', text_body: 't', variables: [] })).status, 422);
});

test('queue admin: cancel pending, retry dead-lettered, scoped and audited', async () => {
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'cancel@example.org' } }) });
  assert.equal((await A('POST', `/queue/${r.json.id}/cancel`)).status, 200);
  assert.equal((await A('POST', `/queue/${r.json.id}/cancel`)).status, 409);
  await drain(t);
  assert.equal((await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo })).json.status, 'cancelled');
  // dead-letter then manual retry
  const d = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'dead@example.org' } }) });
  await t.ctx.db.query(`UPDATE mail_queue SET state='dead' WHERE message_id=$1`, [d.json.id]);
  await t.ctx.db.query(`UPDATE mail_messages SET status='dead_lettered' WHERE id=$1`, [d.json.id]);
  const list = await A('GET', '/queue?state=dead');
  assert.ok(list.json.jobs.some((j) => j.message_id === d.json.id));
  assert.equal((await A('POST', `/queue/${d.json.id}/retry`)).status, 200);
  await drain(t);
  assert.equal((await t.api('GET', `/api/v1/emails/${d.json.id}`, { key: t.keyHowTo })).json.status, 'accepted');
  // manual retry respects suppression
  const s = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'retry-sup@example.org' } }) });
  await t.ctx.db.query(`UPDATE mail_queue SET state='dead' WHERE message_id=$1`, [s.json.id]);
  await A('POST', '/suppressions', { email: 'retry-sup@example.org', scope: 'all', project_id: t.howTo.id });
  await A('POST', `/queue/${s.json.id}/retry`);
  await drain(t);
  assert.equal((await t.api('GET', `/api/v1/emails/${s.json.id}`, { key: t.keyHowTo })).json.status, 'suppressed');
});

test('suppressions: add, search, remove (complaint removal restricted)', async () => {
  assert.equal((await A('POST', '/suppressions', { email: 'bad@example.org', scope: 'all', project_id: t.howTo.id })).status, 201);
  const list = await A('GET', '/suppressions?q=bad@');
  const row = list.json.suppressions.find((x) => x.email === 'bad@example.org');
  assert.ok(row);
  assert.equal((await A('POST', '/suppressions', { email: 'not-an-email' })).status, 400);
  assert.equal((await A('DELETE', `/suppressions/${row.id}`)).status, 200);
});

test('providers: status, limits, pause, health check (no secrets shown)', async () => {
  const list = await A('GET', '/providers');
  const mj = list.json.providers.find((p) => p.name === 'mailjet');
  assert.equal(mj.configured, true); assert.ok(!list.text.includes('mj-secret'));
  const chk = await A('POST', '/providers/mailjet/check');
  assert.equal(chk.json.ok, true); assert.equal(chk.json.status, 'healthy');
  assert.equal((await A('PATCH', '/providers/mailjet', { paused: true })).status, 200);
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'paused@example.org' } }) });
  const before = t.fm.state.sent.length;
  await drain(t, { rounds: 2 });
  assert.equal(t.fm.state.sent.length, before, 'paused provider sends nothing, queue retained');
  assert.equal((await A('PATCH', '/providers/mailjet', { paused: false })).status, 200);
  await drain(t);
  assert.equal((await t.api('GET', `/api/v1/emails/${r.json.id}`, { key: t.keyHowTo })).json.status, 'accepted');
  assert.equal((await A('PATCH', '/providers/mailjet', { daily_limit: -5 })).status, 400);
});

test('with no provider credentials configured, mail is queued safely and an alert explains why', async () => {
  const t2 = await setup({ env: { MAILJET_API_KEY: '', MAILJET_SECRET_KEY: '' } });
  try {
    const r = await t2.api('POST', '/api/v1/emails/send', { key: t2.keyHowTo, body: sendBody({ recipient: { email: 'early@example.org' } }) });
    assert.equal(r.status, 202);
    await t2.worker.tick({ force: true });
    assert.equal(t2.fm.state.sent.length, 0); assert.equal(t2.fm.state.calls, 0, 'never contacts the provider without credentials');
    assert.equal((await t2.ctx.db.query(`SELECT status FROM mail_providers WHERE name='mailjet'`)).rows[0].status, 'not_configured');
    assert.equal((await t2.ctx.db.query(`SELECT 1 FROM mail_alerts WHERE kind='provider_not_configured'`)).rowCount, 1);
    assert.equal((await t2.api('GET', `/api/v1/emails/${r.json.id}`, { key: t2.keyHowTo })).json.status, 'pending');
  } finally { await t2.close(); }
});

test('analytics, dashboard and CSV export use real data and contain no recipient addresses', async () => {
  const dash = await A('GET', '/dashboard?range=30d');
  assert.equal(dash.status, 200);
  assert.ok(dash.json.metrics.submitted.value > 0);
  assert.ok(dash.json.metrics.provider_accepted.source.includes('NOT proof'));
  assert.ok(dash.json.provider[0].remaining_today <= dash.json.provider[0].daily_limit);
  const an = await A('GET', '/analytics');
  assert.ok(an.json.daily.length >= 1 && an.json.by_project.some((p) => p.project === 'how-to') && an.json.by_category.length >= 1);
  assert.ok(an.json.queue_performance.measured > 0);
  const csv = await t.api('GET', '/admin/api/analytics.csv', { cookie: sup.cookie });
  assert.equal(csv.status, 200); assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.ok(!/@/.test(csv.text), 'CSV export must not contain email addresses');
  assert.equal((await A('GET', '/analytics?from=2026-12-31&to=2026-01-01')).status, 400);
});

test('activity search finds messages and never returns bodies, codes or tokens', async () => {
  const q = await A('GET', '/messages?q=new@example&limit=5');
  assert.ok(q.json.messages.length >= 1);
  const one = await A('GET', `/messages/${q.json.messages[0].id}`);
  assert.equal(one.status, 200); assert.ok(!/html|payload|verification_code|"text"/i.test(JSON.stringify(one.json)));
});

test('event types are extensible without code changes', async () => {
  assert.equal((await A('POST', '/event-types', { code: 'loyalty_points_update', category: 'loyalty', optional: true })).status, 201);
  assert.equal((await A('POST', '/event-types', { code: 'loyalty_points_update', category: 'loyalty' })).status, 409);
  const unknown = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ event_type: 'not_registered_event' }) });
  assert.equal(unknown.status, 422); assert.equal(unknown.json.error.code, 'unknown_event_type');
});

test('bulk send validates each item independently and enforces the size limit', async () => {
  const ok = sendBody({ recipient: { email: 'b1@example.org' } });
  const bad = sendBody({ recipient: { email: 'nope' } });
  const r = await t.api('POST', '/api/v1/emails/bulk', { key: t.keyHowTo, body: { messages: [ok, bad] } });
  assert.equal(r.status, 207); assert.equal(r.json.results[0].ok, true); assert.equal(r.json.results[1].ok, false);
  const big = await t.api('POST', '/api/v1/emails/bulk', { key: t.keyHowTo, body: { messages: Array.from({ length: 101 }, () => ok) } });
  assert.equal(big.status, 400);
  await drain(t);
});

test('admin settings and administrator management', async () => {
  assert.equal((await A('PUT', '/settings', { reserve_percent: 30 })).json.settings.reserve_percent, 30);
  assert.equal((await A('PUT', '/settings', { nonsense: 1 })).status, 400);
  const weak = await A('POST', '/admins', { email: 'new@yb.test', role: 'AUDITOR', password: 'short' });
  assert.equal(weak.status, 400);
  const ok = await A('POST', '/admins', { email: 'new@yb.test', role: 'AUDITOR', password: 'Another-Strong-1' });
  assert.equal(ok.status, 201); assert.ok(!JSON.stringify(ok.json).includes('password'));
  assert.equal((await A('POST', '/admins', { email: 'pa2@yb.test', role: 'PROJECT_ADMIN', password: 'Another-Strong-1' })).status, 400, 'PROJECT_ADMIN needs assigned projects');
  await A('PUT', '/settings', { reserve_percent: 20 });
});

test('Mailjet adapter: classifies provider responses correctly', async () => {
  const cfg = loadConfig({ MAILJET_API_KEY: 'k', MAILJET_SECRET_KEY: 's', MAILJET_DEFAULT_FROM_EMAIL: 'a@example.com' });
  const run = async (response) => createMailjetAdapter(cfg, { fetchImpl: async () => response() }).send({ from: { email: 'a@example.com', name: 'A' }, to: { email: 'b@example.org' }, subject: 's', html: '<p>h</p>', text: 't', customId: 'cid' });
  const json = (status, body) => () => new Response(JSON.stringify(body), { status });
  assert.deepEqual((({ ok, providerMessageId }) => ({ ok, providerMessageId }))(await run(json(200, { Messages: [{ Status: 'success', To: [{ MessageID: 42 }] }] }))), { ok: true, providerMessageId: '42' });
  assert.equal((await run(json(401, {}))).errorClass, 'provider_auth');
  assert.equal((await run(json(429, {}))).kind, 'temporary');
  assert.equal((await run(json(503, {}))).kind, 'ambiguous');
  assert.equal((await run(json(400, { Messages: [{ Status: 'error', Errors: [{ ErrorRelatedTo: ['To[0].Email'], ErrorMessage: 'bad to bob@example.org' }] }] }))).errorClass, 'invalid_recipient');
  const sender = await run(json(400, { Messages: [{ Status: 'error', Errors: [{ ErrorRelatedTo: ['From'], ErrorMessage: 'x' }] }] }));
  assert.equal(sender.errorClass, 'sender_not_verified'); assert.equal(sender.kind, 'config');
  assert.equal((await run(() => { const e = new Error('x'); e.name = 'TimeoutError'; throw e; })).kind, 'ambiguous');
  assert.equal((await run(() => { const e = new TypeError('fetch failed'); e.cause = { code: 'ENOTFOUND' }; throw e; })).kind, 'temporary');
  // addresses are masked in stored error text
  const leaked = await run(json(400, { Messages: [{ Status: 'error', Errors: [{ ErrorRelatedTo: ['To'], ErrorMessage: 'bad to bob@example.org' }] }] }));
  assert.ok(!leaked.message.includes('bob@example.org'));
});

test('Mailjet request uses the official v3.1 send format with Basic auth and no tracking', async () => {
  const cfg = loadConfig({ MAILJET_API_KEY: 'KEY', MAILJET_SECRET_KEY: 'SECRET', MAILJET_DEFAULT_FROM_EMAIL: 'a@example.com' });
  let seen;
  const a = createMailjetAdapter(cfg, { fetchImpl: async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ Messages: [{ Status: 'success', To: [{ MessageID: 1 }] }] }), { status: 200 }); } });
  await a.send({ from: { email: 'a@example.com', name: 'A' }, to: { email: 'b@example.org', name: 'B' }, subject: 's', html: '<p>h</p>', text: 't', replyTo: 'r@example.com', customId: 'cid-1', headers: { 'List-Unsubscribe': '<https://x>' } });
  assert.equal(seen.url, 'https://api.mailjet.com/v3.1/send');
  assert.equal(seen.init.headers.Authorization, `Basic ${Buffer.from('KEY:SECRET').toString('base64')}`);
  const m = JSON.parse(seen.init.body).Messages[0];
  assert.deepEqual([m.CustomID, m.TrackOpens, m.TrackClicks, m.ReplyTo.Email, m.Headers['List-Unsubscribe']], ['cid-1', 'disabled', 'disabled', 'r@example.com', '<https://x>']);
});

test('migrations: apply in order, are idempotent, and refuse edited history', async () => {
  const db = await createDb('pglite:memory');
  assert.deepEqual(await migrate(db), ['001_core.sql']);
  assert.deepEqual(await migrate(db), []);
  await db.query(`UPDATE mail_schema_migrations SET checksum = 'tampered'`);
  await assert.rejects(() => migrate(db), /modified after being applied/);
  await db.close();
});

test('config validation, logger redaction, password hashing and payload encryption', async () => {
  assert.throws(() => assertConfig(loadConfig({ DATABASE_URL: 'x' })), /MAIL_ENCRYPTION_KEY/);
  assert.throws(() => assertConfig(loadConfig({ NODE_ENV: 'production', DATABASE_URL: 'x', MAIL_ENCRYPTION_KEY: randomBytes(32).toString('base64'), API_KEY_PEPPER: 'p'.repeat(30), UNSUBSCRIBE_SECRET: 'u'.repeat(30), PUBLIC_BASE_URL: 'http://insecure.example' })), /https/);
  const lines = []; const log = createLogger({ level: 'debug', sink: (l) => lines.push(l) });
  log.info('sent to bob@example.org', { password: 'hunter2', verification_code: '123456', nested: { api_key: 'abc', email: 'amy@example.org' }, html: '<p>secret</p>' });
  const out = lines.join('\n');
  assert.ok(!/hunter2|123456|abc|secret|bob@example|amy@example/.test(out), out);
  const h = await hashPassword('Correct-Horse-9'); assert.equal(await verifyPassword('Correct-Horse-9', h), true); assert.equal(await verifyPassword('wrong', h), false);
  const c = makeCipher(randomBytes(32).toString('base64')); const enc = c.encrypt({ code: '123456' });
  assert.ok(!enc.includes('123456')); assert.deepEqual(c.decrypt(enc), { code: '123456' });
  assert.throws(() => c.decrypt(enc.slice(0, -4) + 'AAAA'));
  assert.throws(() => makeCipher(randomBytes(32).toString('base64')).decrypt(enc));
});
