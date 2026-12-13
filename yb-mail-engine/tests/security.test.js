import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, sendBody, drain, makeAdmin } from './helpers.js';
import { renderVersion, validateTemplateContent, escapeHtml, prepareVariables } from '../src/core/templates.js';
import { createCredential, revokeCredential, rotateCredential } from '../src/core/projects.js';

let t;
test.before(async () => { t = await setup(); });
test.after(async () => { await t.close(); });
const basic = (u, p) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;

test('no key / malformed key / unknown key are all rejected identically', async () => {
  const none = await t.api('POST', '/api/v1/emails/send', { body: sendBody() });
  const bad = await t.api('POST', '/api/v1/emails/send', { key: 'ybk.aaaaaaaaaaaa.' + 'A'.repeat(43), body: sendBody() });
  const junk = await t.api('POST', '/api/v1/emails/send', { key: 'not-a-key', body: sendBody() });
  assert.deepEqual([none.status, bad.status, junk.status], [401, 401, 401]);
  assert.equal(bad.json.error.message, junk.json.error.message);
});

test('credentials are stored only as hashes; the full key is returned once', async () => {
  const rows = (await t.ctx.db.query('SELECT * FROM mail_project_credentials')).rows;
  const secret = t.keyHowTo.split('.')[2];
  assert.ok(!JSON.stringify(rows).includes(secret));
  const list = await createCredential(t.ctx.db, t.cfg, t.howTo.id, { label: 'x' }, { actorType: 'system' });
  assert.ok(list.api_key.startsWith('ybk.'));
});

test('revoked, expired and rotated credentials stop working', async () => {
  const c = await createCredential(t.ctx.db, t.cfg, t.howTo.id, { label: 'temp' }, { actorType: 'system' });
  assert.equal((await t.api('GET', `/api/v1/templates`, { key: c.api_key })).status, 200);
  await revokeCredential(t.ctx.db, t.howTo.id, c.id, { actorType: 'system' });
  assert.equal((await t.api('GET', `/api/v1/templates`, { key: c.api_key })).status, 401);
  const c2 = await createCredential(t.ctx.db, t.cfg, t.howTo.id, { label: 'exp' }, { actorType: 'system' });
  await t.ctx.db.query(`UPDATE mail_project_credentials SET expires_at = now() - interval '1 minute' WHERE id = $1`, [c2.id]);
  assert.equal((await t.api('GET', `/api/v1/templates`, { key: c2.api_key })).status, 401);
  const c3 = await createCredential(t.ctx.db, t.cfg, t.howTo.id, { label: 'old' }, { actorType: 'system' });
  const fresh = await rotateCredential(t.ctx.db, t.cfg, t.howTo.id, c3.id, { graceHours: 0 }, { actorType: 'system' });
  assert.equal((await t.api('GET', `/api/v1/templates`, { key: c3.api_key })).status, 401);
  assert.equal((await t.api('GET', `/api/v1/templates`, { key: fresh.api_key })).status, 200);
});

test('scopes are enforced (read-only key cannot send)', async () => {
  const c = await createCredential(t.ctx.db, t.cfg, t.howTo.id, { label: 'ro', scopes: ['read'] }, { actorType: 'system' });
  assert.equal((await t.api('POST', '/api/v1/emails/send', { key: c.api_key, body: sendBody() })).status, 403);
});

test('suspended project cannot send', async () => {
  await t.ctx.db.query(`UPDATE mail_projects SET status='suspended' WHERE id=$1`, [t.tk.id]);
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyTk, body: sendBody({ project_id: 'yb-techkonnect', event_type: 'welcome', template: 'welcome', variables: {} }) });
  assert.equal(r.status, 403);
  await t.ctx.db.query(`UPDATE mail_projects SET status='active' WHERE id=$1`, [t.tk.id]);
});

test('PROJECT ISOLATION: a project cannot read another project\'s messages, usage, templates, or send as it', async () => {
  const mine = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'private@example.org' } }) });
  assert.equal(mine.status, 202);
  // YB-TECHKONNECT tries to read it by id
  const peek = await t.api('GET', `/api/v1/emails/${mine.json.id}`, { key: t.keyTk });
  assert.equal(peek.status, 404);
  // ...to read HOW TO's usage
  assert.equal((await t.api('GET', `/api/v1/projects/${t.howTo.id}/usage`, { key: t.keyTk })).status, 403);
  // ...to send claiming to be HOW TO
  assert.equal((await t.api('POST', '/api/v1/emails/send', { key: t.keyTk, body: sendBody({ project_id: 'how-to' }) })).status, 403);
  // ...to use HOW TO's template slug that only exists in HOW TO
  const x = await t.api('POST', '/api/v1/emails/send', { key: t.keyTk, body: sendBody({ project_id: 'yb-techkonnect', template: 'purchase-recovery' }) });
  assert.equal(x.status, 422); assert.equal(x.json.error.code, 'template_not_found');
  // template listing is per-project
  const list = await t.api('GET', '/api/v1/templates', { key: t.keyTk });
  assert.ok(!list.json.templates.some((tpl) => tpl.slug === 'purchase-confirmation'));
  // same idempotency key in two projects does not collide or leak
  const key = 'shared-key-12345678';
  const a = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ idempotency_key: key, recipient: { email: 'iso@example.org' } }) });
  const b = await t.api('POST', '/api/v1/emails/send', { key: t.keyTk, body: sendBody({ project_id: 'yb-techkonnect', event_type: 'welcome', template: 'welcome', variables: {}, idempotency_key: key, recipient: { email: 'iso@example.org' } }) });
  assert.equal(a.status, 202); assert.equal(b.status, 202); assert.notEqual(a.json.id, b.json.id);
  await drain(t);
});

test('suppression of one project does not leak into or block another (project-scoped), company-wide does', async () => {
  await t.ctx.db.query(`INSERT INTO mail_suppressions (scope_key, project_id, email_lower, scope, reason) VALUES ($1,$2,'only-howto@example.org','all','manual')`, [t.howTo.id, t.howTo.id]);
  const h = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'only-howto@example.org' } }) });
  const k = await t.api('POST', '/api/v1/emails/send', { key: t.keyTk, body: sendBody({ project_id: 'yb-techkonnect', event_type: 'welcome', template: 'welcome', variables: {}, recipient: { email: 'only-howto@example.org' } }) });
  assert.equal(h.json.status, 'suppressed'); assert.equal(k.json.status, 'pending');
  await drain(t);
});

test('optional mail respects unsubscribe; mandatory mail does not', async () => {
  const to = 'optout@example.org';
  const opt = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ event_type: 'platform_announcement', template: 'platform-announcement', variables: { message: 'News!' }, recipient: { email: to } }) });
  assert.equal(opt.status, 202);
  await drain(t);
  const sent = t.fm.state.sent.at(-1);
  assert.match(sent.Headers['List-Unsubscribe'], /\/u\//);
  const link = /https?:\/\/[^\s"<>]+\/u\/[A-Za-z0-9_.-]+/.exec(sent.TextPart)[0];
  const path = new URL(link).pathname;
  assert.equal((await t.api('GET', path)).status, 200);
  assert.equal((await t.api('POST', path)).status, 200);
  assert.equal((await t.api('POST', path.slice(0, -3) + 'aaa')).status, 400, 'tampered token rejected');
  const again = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ event_type: 'platform_announcement', template: 'platform-announcement', variables: { message: 'More news' }, recipient: { email: to } }) });
  assert.equal(again.json.status, 'suppressed');
  const code = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: to } }) });
  assert.equal(code.json.status, 'pending', 'a verification code must still be deliverable after unsubscribing from marketing');
  await drain(t);
});

test('unknown / engine-controlled variables and missing required variables are rejected', async () => {
  const unknown = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ variables: { customer_name: 'A', verification_code: '123456', verification_expiry: '10 min', evil: 'x' } }) });
  assert.equal(unknown.status, 422);
  const engine = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ variables: { verification_code: '123456', verification_expiry: '10 min', support_block_html: '<script>1</script>' } }) });
  assert.equal(engine.status, 422);
  const missing = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ variables: { customer_name: 'A' } }) });
  assert.equal(missing.status, 422); assert.ok(missing.json.error.details.some((d) => /verification_code is required/.test(d)));
});

test('XSS / HTML injection through variables is escaped; CRLF header injection is blocked', async () => {
  const evil = '<img src=x onerror=alert(1)><script>alert(1)</script>';
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'xss@example.org', name: 'Eve<script>' }, variables: { customer_name: evil, verification_code: '123456', verification_expiry: '10 minutes' } }) });
  assert.equal(r.status, 202);
  await drain(t);
  const sent = t.fm.state.sent.at(-1);
  assert.ok(!/<script/i.test(sent.HTMLPart) && !/<img src=x/i.test(sent.HTMLPart));
  assert.match(sent.HTMLPart, /&lt;script&gt;/);
  const crlf = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'a@example.org\r\nBcc: victim@example.org' } }) });
  assert.equal(crlf.status, 400);
  const ctrl = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ variables: { customer_name: 'a\u0000b', verification_code: '123456', verification_expiry: 'x' } }) });
  assert.equal(ctrl.status, 422);
});

test('template injection: no code execution, no expression syntax, dangerous HTML rejected at save time', () => {
  const base = { subject: 'Hi', text: 'hi {{customer_name}}', variables: [{ name: 'customer_name' }] };
  for (const html of ['<script>alert(1)</script>{{customer_name}}', '<a href="javascript:alert(1)">{{customer_name}}</a>', '<p onclick="x()">{{customer_name}}</p>',
    '<iframe src="https://x"></iframe>{{customer_name}}', '<form action="https://x">{{customer_name}}</form>', '{{{customer_name}}}', '${7*7} {{customer_name}}', '<% 1 %> {{customer_name}}', '{% if x %}{{customer_name}}{% endif %}']) {
    assert.ok(validateTemplateContent({ ...base, html }).length > 0, `should reject: ${html}`);
  }
  assert.ok(validateTemplateContent({ ...base, html: '<p>{{customer_name}} {{__proto__}} {{constructor}}</p>' }).length > 0);
  // Safe rendering never evaluates anything.
  const out = renderVersion({ subject: '{{customer_name}}', html_body: '<p>{{customer_name}}</p>', text_body: '{{customer_name}}' }, { customer_name: '{{constructor.constructor("return 1")()}} ${7*7}' });
  assert.equal(out.subject, '{{constructor.constructor("return 1")()}} ${7*7}'); // inserted literally, not evaluated
  assert.ok(!out.html.includes('49'));
  assert.equal(escapeHtml(`<>"'&`), '&lt;&gt;&quot;&#39;&amp;');
  assert.throws(() => prepareVariables([{ name: 'customer_name' }], { customer_name: 'x'.repeat(500) }), (e) => e.status === 422 && e.details.some((d) => /longer than/.test(d)));
});

test('sensitive variables are not allowed in subjects', () => {
  const problems = validateTemplateContent({ subject: 'Your code {{verification_code}}', html: '<p>{{verification_code}}</p>', text: '{{verification_code}}', variables: [{ name: 'verification_code', required: true }] });
  assert.ok(problems.some((p) => /subject/.test(p)));
});

test('SQL injection attempts are inert (parameterised queries)', async () => {
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: "x@example.org" }, business_ref: "'; DROP TABLE mail_messages; --", idempotency_key: "k1'; DROP TABLE mail_queue;--" }) });
  assert.ok([202, 400].includes(r.status));
  assert.equal((await t.ctx.db.query('SELECT count(*)::int AS n FROM mail_messages')).rows[0].n > 0, true);
  const q = await t.api('GET', `/api/v1/emails/1'%20OR%20'1'='1`, { key: t.keyHowTo });
  assert.equal(q.status, 404);
  await drain(t);
});

test('oversized and malformed bodies are rejected safely', async () => {
  const big = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: { x: 'a'.repeat(300 * 1024) } });
  assert.equal(big.status, 413);
  const res = await fetch(`${t.base}/api/v1/emails/send`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t.keyHowTo}` }, body: '{bad json' });
  assert.equal(res.status, 400);
});

test('repeated bad API keys are rate limited', async () => {
  let last;
  for (let i = 0; i < 35; i += 1) last = await t.api('GET', '/api/v1/templates', { key: 'ybk.bbbbbbbbbbbb.' + 'B'.repeat(43) });
  assert.equal(last.status, 429);
});

test('errors never reveal secrets, stack traces or SQL', async () => {
  const r = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: { event_type: {} } });
  assert.ok(!/stack|at .*\.js|SELECT|INSERT|mj-secret|API_KEY_PEPPER/i.test(r.text));
});

test('WEBHOOK: requires correct Basic credentials; forged events cannot change anything', async () => {
  const sendR = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'hook@example.org' } }) });
  await drain(t);
  const msg = (await t.ctx.db.query('SELECT * FROM mail_messages WHERE id=$1', [sendR.json.id])).rows[0];
  const ev = { event: 'sent', time: 1765440000, MessageID: Number(msg.provider_message_id), email: 'hook@example.org', CustomID: msg.id };
  assert.equal((await t.api('POST', '/webhooks/mailjet', { body: ev })).status, 401);
  assert.equal((await t.api('POST', '/webhooks/mailjet', { body: ev, headers: { Authorization: basic('hook', 'wrong') } })).status, 401);
  // Right credentials but wrong provider MessageID for a real CustomID: ignored.
  const forged = await t.api('POST', '/webhooks/mailjet', { body: { ...ev, MessageID: 1, time: 1 }, headers: { Authorization: basic('hook', 'hook-pass-hook-pass') } });
  assert.equal(forged.json.unmatched, 1);
  assert.equal((await t.ctx.db.query('SELECT status FROM mail_messages WHERE id=$1', [msg.id])).rows[0].status, 'accepted');
  // Genuine event: delivered. Replaying it is a no-op.
  const good = await t.api('POST', '/webhooks/mailjet', { body: ev, headers: { Authorization: basic('hook', 'hook-pass-hook-pass') } });
  assert.equal(good.json.processed, 1);
  const replay = await t.api('POST', '/webhooks/mailjet', { body: ev, headers: { Authorization: basic('hook', 'hook-pass-hook-pass') } });
  assert.equal(replay.json.duplicates, 1);
  assert.equal((await t.ctx.db.query('SELECT status FROM mail_messages WHERE id=$1', [msg.id])).rows[0].status, 'delivered');
  const dayDelivered = (await t.ctx.db.query('SELECT COALESCE(SUM(delivered),0)::int AS n FROM mail_usage_daily WHERE project_id=$1', [t.howTo.id])).rows[0].n;
  assert.ok(dayDelivered >= 1);
});

test('WEBHOOK: hard bounce suppresses, soft bounce does not, complaint suppresses and alerts', async () => {
  const mk = async (email) => { const s = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email } }) }); await drain(t); return (await t.ctx.db.query('SELECT * FROM mail_messages WHERE id=$1', [s.json.id])).rows[0]; };
  const hook = (body) => t.api('POST', '/webhooks/mailjet', { body, headers: { Authorization: basic('hook', 'hook-pass-hook-pass') } });
  const hard = await mk('hard@example.org'); const soft = await mk('soft@example.org'); const spam = await mk('spam@example.org');
  await hook({ event: 'bounce', time: 1, MessageID: Number(hard.provider_message_id), CustomID: hard.id, email: 'hard@example.org', hard_bounce: true, error: 'user unknown' });
  await hook({ event: 'bounce', time: 2, MessageID: Number(soft.provider_message_id), CustomID: soft.id, email: 'soft@example.org', hard_bounce: false, error: 'mailbox full' });
  await hook({ event: 'spam', time: 3, MessageID: Number(spam.provider_message_id), CustomID: spam.id, email: 'spam@example.org' });
  const sup = (await t.ctx.db.query(`SELECT email_lower, reason FROM mail_suppressions`)).rows.map((x) => `${x.email_lower}:${x.reason}`);
  assert.ok(sup.includes('hard@example.org:hard_bounce')); assert.ok(sup.includes('spam@example.org:complaint'));
  assert.ok(!sup.some((s) => s.startsWith('soft@')), 'a soft bounce must never permanently suppress');
  assert.equal((await t.ctx.db.query(`SELECT 1 FROM mail_alerts WHERE kind='complaint'`)).rowCount, 1);
  const after = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'hard@example.org' } }) });
  assert.equal(after.json.status, 'suppressed');
});

test('ADMIN: login is generic on failure, locks after repeated failures, sessions are HttpOnly + SameSite=Strict', async () => {
  const good = await makeAdmin(t, { email: 'owner@yb.test', role: 'SUPER_ADMIN' });
  assert.equal(good.res.status, 200);
  const setCookie = good.res.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i); assert.match(setCookie, /SameSite=Strict/i);
  const wrong = await t.api('POST', '/admin/api/login', { body: { email: 'owner@yb.test', password: 'nope-nope-nope' } });
  const nouser = await t.api('POST', '/admin/api/login', { body: { email: 'ghost@yb.test', password: 'nope-nope-nope' } });
  assert.equal(wrong.status, 401); assert.equal(wrong.json.error.message, nouser.json.error.message);
  for (let i = 0; i < 5; i += 1) await t.api('POST', '/admin/api/login', { body: { email: 'owner@yb.test', password: 'bad-bad-bad-bad' } });
  const locked = await t.api('POST', '/admin/api/login', { body: { email: 'owner@yb.test', password: 'Sup3rSecret-Pass' } });
  assert.equal(locked.status, 429);
  await t.ctx.db.query(`UPDATE mail_admin_users SET locked_until = NULL, failed_logins = 0`);
  await t.ctx.db.query(`DELETE FROM mail_rate_limits`);
  assert.equal((await t.api('GET', '/admin/api/me')).status, 401);
});

test('ADMIN: CSRF header required for changes; project API keys are not admin credentials', async () => {
  await t.ctx.db.query(`DELETE FROM mail_rate_limits`);
  const a = await makeAdmin(t, { email: 'csrf@yb.test', role: 'SUPER_ADMIN' });
  const noHeader = await fetch(`${t.base}/admin/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: a.cookie }, body: JSON.stringify({ slug: 'csrf-x', name: 'X' }) });
  assert.equal(noHeader.status, 403);
  assert.equal((await t.api('GET', '/admin/api/projects', { key: t.keyHowTo })).status, 401);
});

test('ROLES: permissions and project scoping are enforced server-side', async () => {
  await t.ctx.db.query(`DELETE FROM mail_rate_limits`);
  const sup = await makeAdmin(t, { email: 'root@yb.test', role: 'SUPER_ADMIN' });
  const pa = await makeAdmin(t, { email: 'pa@yb.test', role: 'PROJECT_ADMIN', assigned: [t.howTo.id] });
  const aud = await makeAdmin(t, { email: 'aud@yb.test', role: 'AUDITOR' });
  const op = await makeAdmin(t, { email: 'op@yb.test', role: 'SUPPORT_OPERATOR' });
  const em = await makeAdmin(t, { email: 'em@yb.test', role: 'EMAIL_ADMIN' });
  // PROJECT_ADMIN sees only the assigned project
  const list = await t.api('GET', '/admin/api/projects', { cookie: pa.cookie });
  assert.deepEqual(list.json.projects.map((p) => p.slug), ['how-to']);
  assert.equal((await t.api('GET', `/admin/api/projects/${t.tk.id}`, { cookie: pa.cookie })).status, 403);
  const msgs = await t.api('GET', '/admin/api/messages?limit=100', { cookie: pa.cookie });
  assert.ok(msgs.json.messages.length > 0 && msgs.json.messages.every((m) => m.project === 'how-to'));
  assert.equal((await t.api('GET', `/admin/api/messages?project=${t.tk.id}`, { cookie: pa.cookie })).status, 403);
  const tkMsg = (await t.ctx.db.query('SELECT id FROM mail_messages WHERE project_id=$1 LIMIT 1', [t.tk.id])).rows[0];
  assert.equal((await t.api('GET', `/admin/api/messages/${tkMsg.id}`, { cookie: pa.cookie })).status, 403);
  assert.equal((await t.api('GET', `/admin/api/templates?project=${t.tk.id}`, { cookie: pa.cookie })).status, 403);
  // PROJECT_ADMIN cannot change quotas/status, create credentials, or manage admins
  assert.equal((await t.api('PATCH', `/admin/api/projects/${t.howTo.id}`, { cookie: pa.cookie, body: { daily_quota: 999999 } })).status, 400);
  assert.equal((await t.api('PATCH', `/admin/api/projects/${t.howTo.id}`, { cookie: pa.cookie, body: { status: 'disabled' } })).status, 400);
  assert.equal((await t.api('POST', `/admin/api/projects/${t.howTo.id}/credentials`, { cookie: pa.cookie, body: {} })).status, 403);
  assert.equal((await t.api('GET', '/admin/api/admins', { cookie: pa.cookie })).status, 403);
  assert.equal((await t.api('PATCH', `/admin/api/projects/${t.howTo.id}`, { cookie: pa.cookie, body: { description: 'ok' } })).status, 200);
  // AUDITOR: read-only
  assert.equal((await t.api('GET', '/admin/api/audit', { cookie: aud.cookie })).status, 200);
  assert.equal((await t.api('POST', `/admin/api/projects/${t.howTo.id}/templates`, { cookie: aud.cookie, body: {} })).status, 403);
  assert.equal((await t.api('POST', `/admin/api/queue/${tkMsg.id}/cancel`, { cookie: aud.cookie })).status, 403);
  // SUPPORT_OPERATOR cannot see audit, providers or credentials
  assert.equal((await t.api('GET', '/admin/api/audit', { cookie: op.cookie })).status, 403);
  assert.equal((await t.api('GET', '/admin/api/providers', { cookie: op.cookie })).status, 403);
  assert.equal((await t.api('GET', `/admin/api/projects/${t.howTo.id}/credentials`, { cookie: op.cookie })).status, 403);
  // EMAIL_ADMIN cannot manage credentials, providers or administrators
  assert.equal((await t.api('GET', `/admin/api/projects/${t.howTo.id}/credentials`, { cookie: em.cookie })).status, 403);
  assert.equal((await t.api('PATCH', '/admin/api/providers/mailjet', { cookie: em.cookie, body: { enabled: false } })).status, 403);
  assert.equal((await t.api('GET', '/admin/api/admins', { cookie: em.cookie })).status, 403);
  // SUPER_ADMIN can; credential listing never reveals secrets
  const creds = await t.api('GET', `/admin/api/projects/${t.howTo.id}/credentials`, { cookie: sup.cookie });
  assert.equal(creds.status, 200); assert.ok(!/key_hash|api_key|ybk\.[0-9a-f]{12}\.[A-Za-z0-9_-]{43}/.test(creds.text));
});

test('ADMIN: cannot remove the last SUPER_ADMIN or lock yourself out; admin logs record changes and cannot be edited', async () => {
  await t.ctx.db.query(`DELETE FROM mail_rate_limits`);
  const sup = await makeAdmin(t, { email: 'solo@yb.test', role: 'SUPER_ADMIN' });
  const me = (await t.ctx.db.query(`SELECT id FROM mail_admin_users WHERE email='solo@yb.test'`)).rows[0];
  const r = await t.api('PATCH', `/admin/api/admins/${me.id}`, { cookie: sup.cookie, body: { role: 'AUDITOR' } });
  assert.equal(r.status, 409);
  await assert.rejects(() => t.ctx.db.query(`UPDATE mail_audit_logs SET action = 'tampered'`), /append-only/);
  await assert.rejects(() => t.ctx.db.query(`DELETE FROM mail_audit_logs`), /append-only/);
  const audit = await t.api('GET', '/admin/api/audit?limit=100', { cookie: sup.cookie });
  assert.ok(audit.json.entries.some((e) => e.action === 'admin.login'));
  assert.ok(!JSON.stringify(audit.json).match(/\b\d{6}\b.*code|Sup3rSecret/));
});

test('secrets never appear in API responses or health output', async () => {
  const sup = await makeAdmin(t, { email: 'sec@yb.test', role: 'SUPER_ADMIN' });
  for (const path of ['/admin/api/providers', '/admin/api/health', '/admin/api/settings', '/admin/api/dashboard', '/api/v1/health']) {
    const res = await t.api('GET', path, { cookie: sup.cookie });
    assert.ok(!/mj-secret|mj-key|hook-pass|test-pepper|test-unsub/.test(res.text), path);
  }
});

test('large Mailjet MessageIDs keep their exact digits end to end (send response -> webhook match)', async () => {
  const BIG = '1152921512345678901';
  const origImpl = t.fm.impl;
  // Re-implement the provider so its raw JSON contains an unquoted integer beyond 2^53, exactly like the real API.
  const { createMailjetAdapter } = await import('../src/providers/mailjet.js');
  const raw = `{"Messages":[{"Status":"success","To":[{"Email":"big@example.org","MessageUUID":"u","MessageID":${BIG},"MessageHref":"x"}]}]}`;
  const adapter = createMailjetAdapter(t.cfg, { fetchImpl: async () => new Response(raw, { status: 200 }) });
  const res = await adapter.send({ from: { email: 'a@example.com', name: 'A' }, to: { email: 'big@example.org' }, subject: 's', html: 'h', text: 't', customId: 'c' });
  assert.equal(res.providerMessageId, BIG, 'send response id must not be rounded');
  // Webhook raw body with the same big id, matched against a stored message.
  const s = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'bigid@example.org' } }) });
  await t.ctx.db.query(`UPDATE mail_messages SET status='accepted', provider='mailjet', provider_message_id=$2 WHERE id=$1`, [s.json.id, BIG]);
  const rawEvent = `{"event":"sent","time":1765440000,"MessageID":${BIG},"email":"bigid@example.org","CustomID":"${s.json.id}","Message_GUID":"g"}`;
  const hook = await fetch(`${t.base}/webhooks/mailjet`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: basic('hook', 'hook-pass-hook-pass') }, body: rawEvent });
  assert.equal((await hook.json()).processed, 1);
  assert.equal((await t.ctx.db.query('SELECT status FROM mail_messages WHERE id=$1', [s.json.id])).rows[0].status, 'delivered');
  void origImpl;
});

test('webhook "blocked" events are recorded as provider blocks and do not permanently suppress', async () => {
  const s = await t.api('POST', '/api/v1/emails/send', { key: t.keyHowTo, body: sendBody({ recipient: { email: 'blocked@example.org' } }) });
  await drain(t);
  const m = (await t.ctx.db.query('SELECT * FROM mail_messages WHERE id=$1', [s.json.id])).rows[0];
  const raw = `{"event":"blocked","time":5,"MessageID":${m.provider_message_id},"email":"blocked@example.org","CustomID":"${m.id}","error_related_to":"Sender","error":"sender not validated"}`;
  await fetch(`${t.base}/webhooks/mailjet`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: basic('hook', 'hook-pass-hook-pass') }, body: raw });
  const after = (await t.ctx.db.query('SELECT status, failure_category FROM mail_messages WHERE id=$1', [m.id])).rows[0];
  assert.equal(after.failure_category, 'provider_block');
  assert.equal((await t.ctx.db.query(`SELECT 1 FROM mail_suppressions WHERE email_lower='blocked@example.org'`)).rowCount, 0);
});
