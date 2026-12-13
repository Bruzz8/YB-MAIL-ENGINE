import { h, api, can, pill, num, ago, fmtDate, empty, skeleton, table, pager, field, action, formDialog, confirmDialog, toast, state } from './core.js';

export async function providersView() {
  const { providers } = await api('GET', '/providers');
  const bar = (used, limit) => { const v = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0; return h('div', { class: `bar ${v >= 100 ? 'bad' : v >= 80 ? 'warn' : ''}`, role: 'progressbar', 'aria-valuenow': v, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${v}%` })); };
  const reload = () => { location.hash = '#/providers'; window.dispatchEvent(new HashChangeEvent('hashchange')); };
  return h('div', null, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Providers'), h('p', { class: 'sub' }, 'Credentials live in server environment variables and are never shown or editable here. Allowances below must match your real plan.'))),
    providers.map((p) => h('div', { class: 'card' }, h('h2', null, p.name, ' ', pill(p.status)), !p.configured ? h('div', { class: 'alert warning' }, h('p', null, 'No credentials are configured on the server yet. Emails stay safely queued until MAILJET_API_KEY, MAILJET_SECRET_KEY and MAILJET_DEFAULT_FROM_EMAIL are set.')) : null,
      h('div', { class: 'field-row' }, h('div', null, h('label', null, `Today: ${num(p.used_today)} of ${num(p.daily_limit)}`), bar(p.used_today, p.daily_limit)), h('div', null, h('label', null, `This month: ${num(p.used_month)} of ${num(p.monthly_limit)}`), bar(p.used_month, p.monthly_limit))),
      h('dl', { class: 'kv', style: 'margin-top:12px' }, h('dt', null, 'Enabled'), h('dd', null, p.enabled ? 'Yes' : 'No'), h('dt', null, 'Priority'), h('dd', null, p.priority), h('dt', null, 'Environment'), h('dd', null, p.environment),
        h('dt', null, 'Last success'), h('dd', null, ago(p.last_success_at)), h('dt', null, 'Last failure'), h('dd', null, ago(p.last_failure_at)), h('dt', null, 'Last error'), h('dd', null, p.last_error || '—'), h('dt', null, 'Failures in a row'), h('dd', null, p.consecutive_failures)),
      can('providers.manage') ? h('div', { class: 'toolbar', style: 'margin-top:14px' },
        h('button', { onclick: action(async () => { const r = await api('POST', `/providers/${p.name}/check`); toast(r.ok ? `Connected. ${r.provider_senders.length} sender(s) known to the provider.` : r.detail, !r.ok); if (r.provider_senders?.length) toast(r.provider_senders.map((s) => `${s.email}: ${s.status}`).join(' · ')); reload(); }) }, 'Check connection'),
        h('button', { onclick: action(async () => { await api('PATCH', `/providers/${p.name}`, { paused: p.status !== 'paused' }); reload(); }, { done: p.status === 'paused' ? 'Resumed' : 'Paused' }) }, p.status === 'paused' ? 'Resume sending' : 'Pause sending'),
        h('button', { onclick: () => formDialog('Provider allowance', [{ name: 'daily_limit', label: 'Daily allowance', type: 'number', value: p.daily_limit }, { name: 'monthly_limit', label: 'Monthly allowance', type: 'number', value: p.monthly_limit, help: 'Set these to your plan\'s real limits. Sending stops when they are used up and resumes when allowance returns.' }],
          async (v) => { await api('PATCH', `/providers/${p.name}`, { daily_limit: Number(v.daily_limit), monthly_limit: Number(v.monthly_limit) }); toast('Saved'); reload(); }) }, 'Edit allowance')) : null)));
}

export async function adminsView() {
  const root = h('div'); const list = h('div', null, skeleton(3));
  const { projects } = await api('GET', '/projects');
  const ROLES = ['SUPER_ADMIN', 'EMAIL_ADMIN', 'PROJECT_ADMIN', 'SUPPORT_OPERATOR', 'AUDITOR'];
  const load = async () => {
    const { admins } = await api('GET', '/admins');
    list.replaceChildren(table([{ label: 'Name', key: 'name' }, { label: 'Email', key: 'email' }, { label: 'Role', render: (a) => a.role.replaceAll('_', ' ').toLowerCase() }, { label: 'Projects', render: (a) => (a.role === 'PROJECT_ADMIN' ? a.assigned_projects.map((id) => projects.find((p) => p.id === id)?.name || '?').join(', ') : 'All') },
      { label: 'Status', render: (a) => pill(a.status) }, { label: 'Last sign-in', render: (a) => ago(a.last_login_at) },
      { label: '', render: (a) => h('button', { class: 'small', onclick: () => formDialog(`Edit ${a.email}`, [{ name: 'role', label: 'Role', type: 'select', options: ROLES.map((r) => ({ value: r, label: r })).map((o) => ({ ...o, value: o.value })), value: a.role }, { name: 'status', label: 'Status', type: 'select', options: ['active', 'disabled'], value: a.status },
        { name: 'projects', label: 'Assigned projects (PROJECT_ADMIN)', help: `Comma-separated slugs: ${projects.map((p) => p.slug).join(', ')}`, value: a.assigned_projects.map((id) => projects.find((p) => p.id === id)?.slug).filter(Boolean).join(', ') }, { name: 'password', label: 'New password (optional)', type: 'password', help: 'At least 12 characters with upper-case, lower-case and a digit. Changing it signs the person out everywhere.' }],
      async (v) => { const body = { role: v.role, status: v.status, assigned_projects: v.projects.split(',').map((s) => projects.find((p) => p.slug === s.trim())?.id).filter(Boolean) }; if (v.password) body.password = v.password; await api('PATCH', `/admins/${a.id}`, body); toast('Updated'); load(); }) }, 'Edit') }], admins));
  };
  root.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Administrators'), h('p', { class: 'sub' }, 'Access to this console is provisioned here only. HOW TO? or YB-TECHKONNECT admins get no access automatically.')),
    h('button', { class: 'primary', onclick: () => formDialog('Add administrator', [{ name: 'name', label: 'Name', required: true }, { name: 'email', label: 'Email', type: 'email', required: true }, { name: 'role', label: 'Role', type: 'select', options: ROLES, value: 'EMAIL_ADMIN' },
      { name: 'projects', label: 'Assigned projects (PROJECT_ADMIN)', help: `Comma-separated slugs: ${projects.map((p) => p.slug).join(', ')}` }, { name: 'password', label: 'Temporary password', type: 'password', required: true, help: 'At least 12 characters with upper-case, lower-case and a digit. Share it through a secure channel.' }],
    async (v) => { await api('POST', '/admins', { name: v.name, email: v.email, role: v.role, password: v.password, assigned_projects: v.projects.split(',').map((s) => projects.find((p) => p.slug === s.trim())?.id).filter(Boolean) }); toast('Administrator added'); load(); }) }, 'Add administrator')),
  h('div', { class: 'card' }, h('h2', null, 'What each role can do'), h('dl', { class: 'kv' }, h('dt', null, 'SUPER ADMIN'), h('dd', null, 'Everything: projects, API keys, providers, administrators, settings.'), h('dt', null, 'EMAIL ADMIN'), h('dd', null, 'Templates, queue, usage, suppressions, provider health. No keys, providers or administrators.'),
    h('dt', null, 'PROJECT ADMIN'), h('dd', null, 'Only assigned projects: templates, email history, analytics, branding.'), h('dt', null, 'SUPPORT OPERATOR'), h('dd', null, 'Inspect delivery and the queue. Read-only, no provider or key access.'), h('dt', null, 'AUDITOR'), h('dd', null, 'Read-only everywhere including audit logs. Cannot send or change anything.'))), list);
  await load();
  return root;
}

export async function alertsView() {
  const root = h('div'); const list = h('div', null, skeleton(3)); let all = false;
  const load = async () => {
    const { alerts } = await api('GET', `/alerts${all ? '?all=1' : ''}`);
    list.replaceChildren(alerts.length ? h('div', null, alerts.map((a) => h('div', { class: `alert ${a.severity}` }, h('div', null, h('strong', null, a.kind.replaceAll('_', ' ')), h('p', null, a.message), h('p', { class: 'help', style: 'color:inherit;opacity:.8' }, `${fmtDate(a.at)}${a.acknowledged_at ? ` · acknowledged by ${a.acknowledged_by}` : ''}`)),
      !a.acknowledged_at && can('alerts.manage') ? h('button', { class: 'small', onclick: action(async () => { await api('POST', `/alerts/${a.id}/ack`); load(); }) }, 'Acknowledge') : null))) : empty('No open alerts', 'Alerts appear here for outages, quota warnings, queue backlogs, failed credentials and abnormal bounce rates. This page does not depend on email.'));
  };
  const toggle = h('label', { style: 'display:flex;gap:8px;align-items:center;margin:0' }, h('input', { type: 'checkbox', style: 'width:auto;min-height:0', onchange: (e) => { all = e.target.checked; load(); } }), 'Show acknowledged');
  root.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'System alerts'), h('p', { class: 'sub' }, 'Shown in this console, independent of email delivery.')), toggle), list);
  await load();
  return root;
}

export async function auditView() {
  const root = h('div'); const list = h('div', null, skeleton(4)); const f = { action: '', offset: 0 }; const limit = 50;
  const load = async () => {
    const qs = new URLSearchParams({ limit, offset: f.offset, ...(f.action ? { action: f.action } : {}) });
    const { entries } = await api('GET', `/audit?${qs}`);
    list.replaceChildren(table([{ label: 'When', render: (e) => fmtDate(e.at) }, { label: 'Who', render: (e) => `${e.actor_type}: ${e.actor_id || '—'}` }, { label: 'Action', key: 'action', mono: true }, { label: 'Target', key: 'target', clip: true }, { label: 'Details', render: (e) => (e.details && Object.keys(e.details).length ? JSON.stringify(e.details) : ''), clip: true }, { label: 'IP', key: 'ip' }], entries) || empty('No audit entries match'), pager(f.offset, limit, entries.length, (o) => { f.offset = o; load(); }));
  };
  const a = h('input', { type: 'search', placeholder: 'Filter by action prefix, e.g. template.', 'aria-label': 'Action prefix', onchange: () => { f.action = a.value.trim(); f.offset = 0; load(); } });
  root.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Audit logs'), h('p', { class: 'sub' }, 'Append-only. The database itself refuses edits and deletions. Secrets and message content are never recorded.'))), h('div', { class: 'filters' }, a), list);
  await load();
  return root;
}

export async function settingsView() {
  const { settings } = await api('GET', '/settings');
  const { event_types } = await api('GET', '/event-types');
  const inputs = {}; const labels = { reserve_percent: ['Reserve for critical email (%)', 'Share of the daily allowance held back for critical and high-priority email (verification codes, security).'], quota_warning_percent: ['Quota warning at (%)', 'Raise an alert when this share of the allowance is used.'], queue_backlog_alert: ['Queue backlog alert (emails)', 'Alert when this many emails have waited over 5 minutes.'], bounce_rate_alert_percent: ['Bounce-rate alert (%)', 'Alert when the 24-hour bounce rate reaches this.'] };
  const canEdit = can('settings.manage');
  return h('div', null, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Settings & security'))),
    h('div', { class: 'card' }, h('h2', null, 'Operations'), h('div', { class: 'field-row' }, Object.entries(labels).map(([k, [l, hlp]]) => field(l, (inputs[k] = h('input', { type: 'number', value: settings[k], disabled: !canEdit })), hlp))),
      canEdit ? h('div', { class: 'dialog-actions' }, h('button', { class: 'primary', onclick: action(async () => { await api('PUT', '/settings', Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, Number(el.value)]))); }, { done: 'Settings saved' }) }, 'Save settings')) : null),
    h('div', { class: 'card' }, h('h2', null, 'Security posture'), h('ul', null, ['Passwords are stored with scrypt; accounts lock after repeated failures.', 'Sessions use HttpOnly, SameSite=Strict cookies and a CSRF header on every change.', 'Project API keys and admin sessions are stored only as hashes.', 'Queued message content is AES-256-GCM encrypted and erased once sent.', 'Provider credentials come from server environment variables, never this UI.', 'Multi-factor sign-in is not built in yet; put this console behind your host\'s access control (for example Cloudflare Access) for MFA.'].map((t) => h('li', null, t)))),
    h('div', { class: 'card' }, h('h2', null, 'Email event types'), h('p', { class: 'sub' }, 'Optional types honour unsubscribe. All others (security, purchase, account) are never blocked by a marketing unsubscribe.'),
      can('eventtypes.manage') ? h('button', { onclick: () => formDialog('Register event type', [{ name: 'code', label: 'Code', required: true, help: 'lowercase_with_underscores' }, { name: 'category', label: 'Category', required: true }, { name: 'optional', label: 'Optional (marketing-style, honours unsubscribe)', type: 'checkbox' }], async (v) => { await api('POST', '/event-types', v); toast('Registered'); location.hash = '#/settings'; window.dispatchEvent(new HashChangeEvent('hashchange')); }) }, 'Register event type') : null,
      h('div', { style: 'margin-top:12px' }, table([{ label: 'Code', key: 'code', mono: true }, { label: 'Category', key: 'category' }, { label: 'Optional', render: (e) => (e.optional ? 'Yes' : 'No') }], event_types))));
}

export async function docsView() {
  const base = location.origin;
  const spec = await (await fetch('/api/v1/openapi.json')).json().catch(() => null);
  const curl = `curl -X POST ${base}/api/v1/emails/send \\
  -H "Authorization: Bearer $YB_MAIL_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "project_id": "how-to",
    "event_type": "purchase_recovery_code",
    "recipient": { "email": "customer@example.com", "name": "Customer" },
    "template": "purchase-recovery",
    "locale": "en",
    "variables": { "customer_name": "Customer", "verification_code": "123456", "verification_expiry": "10 minutes" },
    "idempotency_key": "recovery-<unique-event-id>"
  }'`;
  return h('div', null, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'API documentation'), h('p', { class: 'sub' }, 'Connected applications use only this API. They never see the email provider.')), h('a', { class: 'btn', href: '/api/v1/openapi.json' }, 'OpenAPI JSON')),
    h('div', { class: 'card' }, h('h2', null, 'Send an email'), h('pre', { class: 'code' }, curl), h('p', { class: 'help' }, 'Response 202 means "queued", not "delivered". Re-sending the same idempotency_key returns the original message and never sends twice.')),
    spec ? table([{ label: 'Method', render: (e) => h('span', { class: 'mono' }, e.method.toUpperCase()) }, { label: 'Path', render: (e) => h('span', { class: 'mono' }, e.path) }, { label: 'What it does', key: 'summary' }],
      Object.entries(spec.paths).flatMap(([path, ops]) => Object.entries(ops).map(([method, o]) => ({ method, path, summary: o.summary })))) : empty('OpenAPI spec not available'));
}
