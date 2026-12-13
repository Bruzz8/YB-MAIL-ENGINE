import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { buildContext } from '../src/server.js';
import { createApp } from '../src/app.js';
import { Worker } from '../src/workers/worker.js';
import { seedAll } from '../src/core/seed.js';
import { createCredential, createSender, setSenderVerified } from '../src/core/projects.js';
import { hashPassword } from '../src/core/crypto.js';

export const silent = process.env.TEST_LOG ? { debug() {}, info() {}, warn() {}, error(m, f) { console.error('LOG', m, JSON.stringify(f)); } } : { debug() {}, info() {}, warn() {}, error() {} };
const actor = { actorType: 'system', actorId: 'test' };

/** A scriptable stand-in for Mailjet's HTTP API. */
export function fakeMailjet() {
  const state = { sent: [], script: [], lookups: new Map(), calls: 0 };
  const respond = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const impl = async (url, init = {}) => {
    state.calls += 1;
    const u = new URL(url);
    if (state.authBroken) return respond(401, { ErrorMessage: 'API key authentication/authorization failure' });
    if (u.pathname === '/v3.1/send') {
      const step = state.script.shift() || 'ok';
      const body = JSON.parse(init.body);
      const m = body.Messages[0];
      if (step === 'timeout') { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
      if (step === 'timeout_after_accept') { state.sent.push(m); state.lookups.set(m.CustomID, String(900000 + state.sent.length)); const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
      if (step === '401') return respond(401, { ErrorMessage: 'API key authentication/authorization failure' });
      if (step === '429') return respond(429, { ErrorMessage: 'rate limit' });
      if (step === '500') return respond(500, { ErrorMessage: 'boom' });
      if (step === 'bad_recipient') return respond(400, { Messages: [{ Status: 'error', Errors: [{ ErrorMessage: 'Invalid email', ErrorRelatedTo: ['To[0].Email'] }] }] });
      if (step === 'bad_sender') return respond(400, { Messages: [{ Status: 'error', Errors: [{ ErrorMessage: 'sender not allowed', ErrorRelatedTo: ['From'] }] }] });
      state.sent.push(m);
      const id = String(900000 + state.sent.length);
      state.lookups.set(m.CustomID, id);
      return respond(200, { Messages: [{ Status: 'success', CustomID: m.CustomID, To: [{ Email: m.To[0].Email, MessageID: Number(id), MessageUUID: `uuid-${id}` }] }] });
    }
    if (u.pathname === '/v3/REST/message') {
      if (state.lookupFails) return respond(503, {});
      const id = state.lookups.get(u.searchParams.get('CustomID'));
      return respond(200, { Count: id ? 1 : 0, Data: id ? [{ ID: Number(id) }] : [] });
    }
    if (u.pathname === '/v3/REST/sender') return respond(200, { Data: [{ Email: 'noreply@example.com', Status: 'Active' }] });
    return respond(404, {});
  };
  return { impl, state };
}

export async function setup({ env = {} } = {}) {
  const fm = fakeMailjet();
  const cfg = loadConfig({
    NODE_ENV: 'test', DATABASE_URL: 'pglite:memory',
    MAIL_ENCRYPTION_KEY: randomBytes(32).toString('base64'), API_KEY_PEPPER: 'test-pepper-test-pepper-test-pepper', UNSUBSCRIBE_SECRET: 'test-unsub-secret-test-unsub-secret',
    MAILJET_API_KEY: 'mj-key', MAILJET_SECRET_KEY: 'mj-secret', MAILJET_DEFAULT_FROM_EMAIL: 'noreply@example.com', MAILJET_DEFAULT_FROM_NAME: 'YB',
    WEBHOOK_BASIC_USER: 'hook', WEBHOOK_BASIC_PASS: 'hook-pass-hook-pass', RETRY_JITTER: 'false', RUN_EMBEDDED_WORKER: 'false', ...env,
  });
  const ctx = await buildContext(cfg, { logger: silent, fetchImpl: fm.impl });
  const projects = await seedAll(ctx.db, actor);
  const howTo = projects.find((p) => p.slug === 'how-to');
  const tk = projects.find((p) => p.slug === 'yb-techkonnect');
  for (const p of [howTo, tk]) {
    const s = await createSender(ctx.db, p.id, { email: 'noreply@example.com', name: p.name, is_default: true }, actor);
    await setSenderVerified(ctx.db, p.id, s.id, true, actor);
    await ctx.db.query('UPDATE mail_projects SET daily_quota = 1000, monthly_quota = 10000, recipient_hourly_limit = 50 WHERE id = $1', [p.id]);
  }
  const keyHowTo = await createCredential(ctx.db, cfg, howTo.id, { label: 'test' }, actor);
  const keyTk = await createCredential(ctx.db, cfg, tk.id, { label: 'test' }, actor);
  await ctx.db.query(`UPDATE mail_providers SET daily_limit = 1000, monthly_limit = 10000 WHERE name = 'mailjet'`);
  const app = createApp(ctx);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const worker = new Worker(ctx);
  const api = async (method, path, { key, body, headers = {}, cookie } = {}) => {
    const res = await fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(cookie ? { Cookie: cookie, 'X-YB-Admin': '1' } : {}), ...headers },
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  const close = async () => { await worker.stop(500); await new Promise((r) => server.close(r)); await ctx.db.close(); };
  return { ctx, cfg, fm, howTo, tk, keyHowTo: keyHowTo.api_key, keyTk: keyTk.api_key, credHowTo: keyHowTo, base, api, worker, close };
}

export async function makeAdmin(t, { email, role, password = 'Sup3rSecret-Pass', assigned = [] }) {
  await t.ctx.db.query('INSERT INTO mail_admin_users (email, name, password_hash, role, assigned_projects) VALUES ($1,$2,$3,$4,$5)', [email, email, await hashPassword(password), role, assigned]);
  const res = await t.api('POST', '/admin/api/login', { body: { email, password } });
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  return { cookie, res };
}

export const sendBody = (over = {}) => ({
  project_id: 'how-to', event_type: 'purchase_recovery_code', recipient: { email: 'buyer@example.org', name: 'Amina' }, template: 'purchase-recovery', locale: 'en',
  variables: { customer_name: 'Amina', verification_code: '493817', verification_expiry: '10 minutes' }, idempotency_key: `evt-${randomBytes(6).toString('hex')}`, ...over,
});

/** Run worker ticks until the queue has nothing due. Pulls retries forward so tests don't wait. */
export async function drain(t, { rounds = 10, pull = true } = {}) {
  for (let i = 0; i < rounds; i += 1) {
    if (pull) await t.ctx.db.query(`UPDATE mail_queue SET next_attempt_at = now() WHERE state = 'pending'`);
    const r = await t.worker.tick({ force: true });
    if (!r.claimed) break;
  }
}
