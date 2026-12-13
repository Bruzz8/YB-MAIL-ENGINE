import { h, api, can, pill, num, fmtDate, ago, empty, skeleton, table, field, action, formDialog, confirmDialog, secretDialog, toast, state } from './core.js';

const csv = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);

export async function projectsView() {
  const { projects } = await api('GET', '/projects');
  const create = () => formDialog('Register a project', [
    { name: 'name', label: 'Project name', required: true, placeholder: 'e.g. Future App' }, { name: 'slug', label: 'Slug', help: 'Lowercase letters, digits and dashes. Used as the project_id in API calls.', required: true },
    { name: 'description', label: 'Description' }, { name: 'allowed_domains', label: 'Allowed sending domains', help: 'Comma-separated, e.g. yourbrand.com. Leave empty to allow any until you set it.' },
    { name: 'reply_to', label: 'Reply-to address', type: 'email' }, { name: 'support_email', label: 'Support email (shown in emails)', type: 'email' },
    { name: 'website_url', label: 'Website URL', type: 'url' }, { name: 'primary_color', label: 'Brand colour', value: '#1A56DB', help: 'Hex, e.g. #1A56DB' }, { name: 'logo_url', label: 'Logo URL (https)', type: 'url' },
    { name: 'daily_quota', label: 'Daily quota (emails/day)', type: 'number', value: 100 }, { name: 'monthly_quota', label: 'Monthly quota', type: 'number', value: 2000 },
  ], async (v) => { const p = await api('POST', '/projects', { name: v.name, slug: v.slug, description: v.description, allowed_domains: csv(v.allowed_domains), reply_to: v.reply_to || undefined,
    branding: { support_email: v.support_email || undefined, website_url: v.website_url || undefined, primary_color: v.primary_color || undefined, logo_url: v.logo_url || undefined }, daily_quota: Number(v.daily_quota), monthly_quota: Number(v.monthly_quota) });
  toast('Project registered'); location.hash = `#/project/${p.id}`; }, { submitLabel: 'Register project' });
  return h('div', null, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Projects'), h('p', { class: 'sub' }, 'Each connected application is isolated: its own API keys, templates, sender, logs and quotas.')),
    can('projects.create') ? h('button', { class: 'primary', onclick: create }, 'Register project') : null),
  table([{ label: 'Project', render: (p) => h('a', { href: `#/project/${p.id}` }, p.name) }, { label: 'ID (slug)', key: 'slug', mono: true }, { label: 'Status', render: (p) => pill(p.status) }, { label: 'Environment', key: 'environment' },
    { label: 'Daily / monthly quota', render: (p) => `${num(p.daily_quota)} / ${num(p.monthly_quota)}` }, { label: 'Last activity', render: (p) => ago(p.last_activity_at) }], projects) || empty('No projects yet'));
}

export async function projectDetailView([id]) {
  const root = h('div'); let tab = 'overview';
  const body = h('div');
  const load = async () => {
    const p = await api('GET', `/projects/${id}`);
    const tabs = [['overview', 'Overview'], ['settings', 'Settings & branding'], ['senders', 'Sender identities'], ...(can('credentials.manage') ? [['keys', 'API keys']] : [])];
    const head = h('div', { class: 'page-head' }, h('div', null, h('h1', null, p.name, ' ', pill(p.status)), h('p', { class: 'sub' }, `${p.slug} · ${p.environment} · ${p.parent_org}`)), h('div', { class: 'toolbar' },
      h('a', { class: 'btn', href: `#/activity` }, 'Email activity'), h('a', { class: 'btn', href: '#/templates' }, 'Templates')));
    const tabbar = h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': k === tab, onclick: () => { tab = k; load(); } }, l)));
    let content;
    if (tab === 'overview') content = overview(p);
    else if (tab === 'settings') content = settings(p, load);
    else if (tab === 'senders') content = senders(p, load);
    else content = await keys(p);
    root.replaceChildren(head, tabbar, content);
  };
  const overview = (p) => { const u = p.usage; return h('div', null, h('div', { class: 'grid g4' }, [['Submitted today', u.day_submitted], ['Accepted today', u.day_accepted], ['Delivered today', u.day_delivered], ['Failed today', u.day_failed]].map(([l, v]) => h('div', { class: 'metric' }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, num(v))))),
    h('div', { class: 'card', style: 'margin-top:16px' }, h('h2', null, 'Configuration'), h('dl', { class: 'kv' }, h('dt', null, 'Daily quota'), h('dd', null, num(p.daily_quota)), h('dt', null, 'Monthly quota'), h('dd', null, num(p.monthly_quota)), h('dt', null, 'Rate limit'), h('dd', null, `${p.rate_limit_per_minute} requests/minute`),
      h('dt', null, 'Per-recipient limit'), h('dd', null, `${p.recipient_hourly_limit} emails/hour`), h('dt', null, 'Allowed domains'), h('dd', null, p.allowed_domains.join(', ') || 'Any (set this)'), h('dt', null, 'Reply-to'), h('dd', null, p.reply_to || '—'), h('dt', null, 'Default language'), h('dd', null, p.default_locale), h('dt', null, 'Admin contact'), h('dd', null, p.admin_contact || '—'), h('dt', null, 'Created'), h('dd', null, fmtDate(p.created_at))))); };
  const settings = (p, reload) => {
    const full = can('projects.update'); const b = p.branding || {};
    const ids = {}; const mk = (name, label, value, type = 'text', help) => { ids[name] = h('input', { type, value: value ?? '', disabled: false }); return field(label, ids[name], help); };
    const status = h('select', null, ['active', 'suspended', 'disabled'].map((s) => h('option', { value: s, selected: s === p.status }, s)));
    const save = action(async () => {
      const patch = { description: ids.description.value, reply_to: ids.reply_to.value || null, branding: { support_email: ids.support_email.value || undefined, website_url: ids.website_url.value || undefined, primary_color: ids.primary_color.value || undefined, logo_url: ids.logo_url.value || undefined } };
      if (full) Object.assign(patch, { status: status.value, allowed_domains: csv(ids.allowed_domains.value), name: ids.name.value, default_locale: ids.default_locale.value, admin_contact: ids.admin_contact.value || null, custom_variables: csv(ids.custom_variables.value),
        daily_quota: Number(ids.daily_quota.value), monthly_quota: Number(ids.monthly_quota.value), rate_limit_per_minute: Number(ids.rate.value), recipient_hourly_limit: Number(ids.recipient.value) });
      await api('PATCH', `/projects/${p.id}`, patch); await reload();
    }, { done: 'Project updated' });
    return h('div', { class: 'card' }, h('div', { class: 'field-row' },
      full ? mk('name', 'Name', p.name) : null, mk('description', 'Description', p.description), mk('reply_to', 'Reply-to address', p.reply_to, 'email'),
      mk('support_email', 'Support email (shown in emails)', b.support_email, 'email'), mk('website_url', 'Website URL', b.website_url, 'url'), mk('primary_color', 'Brand colour (hex)', b.primary_color || '#1A56DB'), mk('logo_url', 'Logo URL (https)', b.logo_url, 'url', 'Leave empty to show the project name as text.'),
      full ? [field('Status', status, 'Suspended or disabled projects cannot send.'), mk('allowed_domains', 'Allowed sending domains', p.allowed_domains.join(', '), 'text', 'Comma-separated.'), mk('default_locale', 'Default language', p.default_locale), mk('admin_contact', 'Administrative contact', p.admin_contact, 'email'),
        mk('custom_variables', 'Project-specific template variables', p.custom_variables.join(', '), 'text', 'Extra approved variable names (lowercase_with_underscores).'),
        mk('daily_quota', 'Daily quota', p.daily_quota, 'number'), mk('monthly_quota', 'Monthly quota', p.monthly_quota, 'number'), mk('rate', 'Rate limit (requests/minute)', p.rate_limit_per_minute, 'number'), mk('recipient', 'Max emails per recipient per hour', p.recipient_hourly_limit, 'number')] : null),
    !full ? h('p', { class: 'help' }, 'Your role can edit presentation settings only. Quotas, status and domains need a SUPER_ADMIN.') : null,
    h('div', { class: 'dialog-actions' }, h('button', { class: 'primary', onclick: save }, 'Save changes')));
  };
  const senders = (p, reload) => h('div', null, h('div', { class: 'card' }, h('p', null, 'A sender is the "From" identity. Mark it verified only after the email provider confirms the address or domain (SPF/DKIM). The engine never marks it for you.'),
    can('senders.manage') ? h('button', { class: 'primary', onclick: () => formDialog('Add sender identity', [{ name: 'email', label: 'From email', type: 'email', required: true }, { name: 'name', label: 'From name', value: p.name, required: true }, { name: 'is_default', label: 'Make default', type: 'checkbox', value: p.senders.length === 0 }],
      async (v) => { await api('POST', `/projects/${p.id}/senders`, v); toast('Sender added'); await reload(); }) }, 'Add sender') : null),
  table([{ label: 'From', render: (s) => `${s.name} <${s.email}>` }, { label: 'Default', render: (s) => (s.is_default ? 'Yes' : '') }, { label: 'Provider-confirmed', render: (s) => pill(s.verified ? 'verified' : 'unverified', s.verified ? 'verified' : 'not confirmed') },
    { label: '', render: (s) => (can('providers.manage') ? h('button', { class: 'small', onclick: action(async () => { await api('POST', `/projects/${p.id}/senders/${s.id}/verify`, { verified: !s.verified }); await reload(); }) }, s.verified ? 'Mark unverified' : 'Mark verified') : '') }], p.senders) || empty('No sender yet', 'Add one so emails use your own address. Until then the company default sender is used.'));
  const keys = async (p) => {
    const { credentials } = await api('GET', `/projects/${p.id}/credentials`);
    const reload = () => load();
    return h('div', null, h('div', { class: 'card' }, h('p', null, 'Each application gets its own keys. A key is shown once, stored only as a hash, and can be rotated or revoked at any time.'),
      h('button', { class: 'primary', onclick: () => formDialog('Create API key', [{ name: 'label', label: 'Label', placeholder: 'e.g. production backend' }, { name: 'scopes', label: 'Permissions', type: 'select', options: [{ value: 'send,read', label: 'Send + read (normal)' }, { value: 'read', label: 'Read only' }, { value: 'send', label: 'Send only' }] }],
        async (v) => { const c = await api('POST', `/projects/${p.id}/credentials`, { label: v.label, scopes: v.scopes.split(',') }); secretDialog('Your new API key', c.api_key, c.notice); await reload(); }) }, 'Create API key')),
    table([{ label: 'Prefix', render: (c) => h('span', { class: 'mono' }, `ybk.${c.key_prefix}…`) }, { label: 'Label', key: 'label' }, { label: 'Scopes', render: (c) => c.scopes.join(', ') }, { label: 'Status', render: (c) => pill(c.status) }, { label: 'Last used', render: (c) => ago(c.last_used_at) },
      { label: 'Expires', render: (c) => (c.expires_at ? fmtDate(c.expires_at) : '—') },
      { label: '', render: (c) => (c.status === 'active' ? h('div', { class: 'toolbar' },
        h('button', { class: 'small', onclick: async () => { if (await confirmDialog('Rotate this key?', 'A new key is issued. The old key keeps working for 24 hours so you can redeploy, then stops.', { confirmLabel: 'Rotate' })) { try { const n = await api('POST', `/projects/${p.id}/credentials/${c.id}/rotate`, { grace_hours: 24 }); secretDialog('Your new API key', n.api_key, n.notice); await reload(); } catch (e) { toast(e.message, true); } } } }, 'Rotate'),
        h('button', { class: 'small danger', onclick: async () => { if (await confirmDialog('Revoke this key?', 'Applications using it will immediately be unable to send. This cannot be undone.', { confirmLabel: 'Revoke', danger: true })) { try { await api('POST', `/projects/${p.id}/credentials/${c.id}/revoke`); toast('Key revoked'); await reload(); } catch (e) { toast(e.message, true); } } } }, 'Revoke')) : '') }], credentials) || empty('No API keys yet'));
  };
  root.append(skeleton()); await load();
  return root;
}
