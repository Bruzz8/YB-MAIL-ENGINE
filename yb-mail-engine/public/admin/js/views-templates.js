import { h, api, can, pill, ago, fmtDate, empty, skeleton, table, field, action, formDialog, confirmDialog, openDialog, toast, errMsg } from './core.js';

const parseVars = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => ({ name: x.replace(/\*$/, ''), required: x.endsWith('*') }));
const varsText = (vars) => (vars || []).map((v) => v.name + (v.required ? '*' : '')).join(', ');

const STARTER_HTML = `<!DOCTYPE html>
<html><body style="margin:0;background:#f1f3f4;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:8px">
<tr><td bgcolor="{{brand_primary_color}}" style="padding:20px 32px">{{logo_block_html}}</td></tr>
<tr><td style="padding:28px 32px;font-size:16px;line-height:24px;color:#202124">
<h1 style="font-size:22px;margin:0 0 16px">Hello {{customer_name}}</h1>
<p>Write your message here.</p>
</td></tr>
<tr><td style="padding:16px 32px 28px;border-top:1px solid #e8eaed;font-size:12px;color:#80868b">{{support_block_html}}&copy; {{current_year}} {{company_name}}</td></tr>
</table></td></tr></table></body></html>`;

export async function templatesView() {
  const root = h('div'); const list = h('div', null, skeleton(4));
  const { projects } = await api('GET', '/projects');
  const f = { project: '', status: '', locale: '', q: '' };
  const load = async () => {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    const { templates } = await api('GET', `/templates?${qs}&limit=100`);
    list.replaceChildren(table([{ label: 'Template', render: (t) => h('a', { href: `#/template/${t.project_id}/${t.id}` }, t.name || t.slug) }, { label: 'ID', key: 'slug', mono: true }, { label: 'Project', key: 'project_slug' }, { label: 'Language', key: 'locale' },
      { label: 'Category', key: 'category' }, { label: 'Status', render: (t) => pill(t.status) }, { label: 'Live version', render: (t) => (t.active_version ? `v${t.active_version}` : '—') }, { label: 'Updated', render: (t) => ago(t.updated_at) }], templates) || empty('No templates match'));
  };
  const create = () => {
    if (!projects.length) return toast('Register a project first', true);
    formDialog('New template', [
      { name: 'project', label: 'Project', type: 'select', options: projects.map((p) => ({ value: p.id, label: p.name })) }, { name: 'slug', label: 'Template ID', required: true, help: 'Lowercase letters, digits, dashes. Applications send this as "template".' },
      { name: 'locale', label: 'Language', value: 'en' }, { name: 'category', label: 'Category', value: 'registration', help: 'e.g. registration, security, customer_purchase' }, { name: 'name', label: 'Internal name', required: true },
      { name: 'subject', label: 'Subject', required: true, help: 'Do not put codes or links in the subject.' }, { name: 'variables', label: 'Variables', placeholder: 'customer_name, verification_code*', help: 'Comma-separated. Add * to make a variable required. Only approved names are accepted.' },
      { name: 'html', label: 'HTML body', type: 'textarea', value: STARTER_HTML, rows: 10 }, { name: 'text', label: 'Plain-text body (required)', type: 'textarea', value: 'Hello {{customer_name}},\n\nWrite your message here.\n\n{{support_block_text}}', rows: 6 }, { name: 'activate', label: 'Make live immediately', type: 'checkbox', value: false },
    ], async (v) => { const t = await api('POST', `/projects/${v.project}/templates`, { slug: v.slug, locale: v.locale, category: v.category, name: v.name, subject: v.subject, html_body: v.html, text_body: v.text, variables: parseVars(v.variables), activate: v.activate });
    toast('Template created'); location.hash = `#/template/${v.project}/${t.id}`; }, { submitLabel: 'Create template' });
  };
  const q = h('input', { type: 'search', placeholder: 'Search templates', 'aria-label': 'Search', onchange: () => { f.q = q.value; load(); } });
  const pr = h('select', { 'aria-label': 'Project', onchange: () => { f.project = pr.value; load(); } }, h('option', { value: '' }, 'All projects'), projects.map((p) => h('option', { value: p.id }, p.name)));
  const st = h('select', { 'aria-label': 'Status', onchange: () => { f.status = st.value; load(); } }, h('option', { value: '' }, 'Any status'), ['active', 'inactive', 'draft', 'archived'].map((s) => h('option', { value: s }, s)));
  const lc = h('input', { placeholder: 'Language (en, sw)', 'aria-label': 'Language', onchange: () => { f.locale = lc.value.trim(); load(); } });
  root.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Templates'), h('p', { class: 'sub' }, 'Every change creates a new version. Nothing goes live until you activate it, and you can roll back at any time.')), can('templates.write') ? h('button', { class: 'primary', onclick: create }, 'New template') : null), h('div', { class: 'filters' }, q, pr, st, lc), list);
  await load();
  return root;
}

export async function templateDetailView([projectId, tid]) {
  const root = h('div');
  const load = async () => {
    const t = await api('GET', `/projects/${projectId}/templates/${tid}`);
    const live = t.versions.find((v) => v.version === t.active_version); const latest = t.versions[0]; const cur = live || latest;
    const writable = can('templates.write');
    const preview = h('iframe', { class: 'preview', title: 'Email preview', sandbox: '', referrerpolicy: 'no-referrer' });
    const loadPreview = async (version) => { try { const p = await api('GET', `/projects/${projectId}/templates/${tid}/preview?version=${version}`); preview.srcdoc = p.html; subj.textContent = p.subject; txt.textContent = p.text; } catch (e) { toast(e.message, true); } };
    const subj = h('strong'); const txt = h('pre', { class: 'code' });
    const edit = () => formDialog(`New version of "${cur.name}"`, [{ name: 'name', label: 'Internal name', value: cur.name }, { name: 'subject', label: 'Subject', value: cur.subject }, { name: 'preview_text', label: 'Preview text', value: cur.preview_text, help: 'Shown next to the subject in inboxes.' },
      { name: 'variables', label: 'Variables', value: varsText(cur.variables) }, { name: 'html', label: 'HTML body', type: 'textarea', value: cur.html_body, rows: 14 }, { name: 'text', label: 'Plain-text body', type: 'textarea', value: cur.text_body, rows: 8 }, { name: 'note', label: 'What changed?' }],
    async (v) => { const r = await api('POST', `/projects/${projectId}/templates/${tid}/versions`, { name: v.name, subject: v.subject, preview_text: v.preview_text, html_body: v.html, text_body: v.text, variables: parseVars(v.variables), note: v.note }); toast(`Saved as version ${r.version} (not live yet)`); await load(); }, { submitLabel: 'Save new version' });
    const compare = async (a) => { const b = t.active_version || latest.version; if (a === b) return toast('Pick a different version', true); const r = await api('GET', `/projects/${projectId}/templates/${tid}/compare?a=${a}&b=${b}`);
      openDialog(`Version ${a} vs live version ${b}`, r.changed.length ? h('div', null, r.changed.map((k) => h('div', { class: 'card' }, h('h3', null, k.replaceAll('_', ' ')), h('p', { class: 'help' }, `v${a}`), h('pre', { class: 'code' }, String(r.a[k] ?? '')), h('p', { class: 'help' }, `v${b}`), h('pre', { class: 'code' }, String(r.b[k] ?? ''))))) : h('p', null, 'These versions are identical.'), { wide: true, actions: [h('button', { class: 'primary', onclick: (e) => e.target.closest('dialog').close() }, 'Close')] }); };
    const testSend = () => formDialog('Send a test email', [{ name: 'to', label: 'Send to', type: 'email', required: true, help: 'Uses sample data and a [TEST] subject. Limited to 10 per hour.' }], async (v) => { await api('POST', `/projects/${projectId}/templates/${tid}/test-send`, { to: v.to, version: cur.version }); toast('Test email queued'); }, { submitLabel: 'Send test' });
    root.replaceChildren(
      h('div', { class: 'page-head' }, h('div', null, h('h1', null, cur.name, ' ', pill(t.status)), h('p', { class: 'sub' }, `${t.slug} · ${t.locale} · ${t.category} · live: ${t.active_version ? `v${t.active_version}` : 'none'}`)),
        h('div', { class: 'toolbar' }, writable ? h('button', { class: 'primary', onclick: edit }, 'Edit (new version)') : null, can('templates.testsend') ? h('button', { onclick: testSend }, 'Send test') : null,
          writable && t.status !== 'archived' ? h('button', { onclick: action(async () => { await api('POST', `/projects/${projectId}/templates/${tid}/status`, { status: t.status === 'active' ? 'inactive' : 'active' }); await load(); }) }, t.status === 'active' ? 'Deactivate' : 'Activate') : null,
          writable ? h('button', { onclick: () => formDialog('Duplicate template', [{ name: 'slug', label: 'New template ID', value: `${t.slug}-copy` }, { name: 'locale', label: 'Language', value: t.locale, help: 'Use this to create a translation (e.g. sw).' }], async (v) => { const n = await api('POST', `/projects/${projectId}/templates/${tid}/duplicate`, v); toast('Duplicated'); location.hash = `#/template/${projectId}/${n.id}`; }) }, 'Duplicate') : null,
          writable ? (t.status === 'archived' ? h('button', { onclick: action(async () => { await api('POST', `/projects/${projectId}/templates/${tid}/restore`); await load(); }) }, 'Restore')
            : h('button', { class: 'danger', onclick: async () => { if (await confirmDialog('Archive this template?', 'Applications will no longer be able to send it. You can restore it later.', { confirmLabel: 'Archive', danger: true })) { try { await api('POST', `/projects/${projectId}/templates/${tid}/status`, { status: 'archived' }); await load(); } catch (e) { toast(e.message, true); } } } }, 'Archive')) : null)),
      h('div', { class: 'grid g2' },
        h('div', { class: 'card' }, h('h2', null, 'Preview ', h('small', { class: 'help' }, '(sample data)')), h('p', null, h('span', { class: 'help' }, 'Subject: '), subj), preview, h('h3', { style: 'margin-top:14px' }, 'Plain-text version'), txt),
        h('div', null, h('div', { class: 'card' }, h('h2', null, 'Versions'), table([{ label: 'Version', render: (v) => `v${v.version}${v.version === t.active_version ? ' (live)' : ''}` }, { label: 'When', render: (v) => fmtDate(v.created_at) }, { label: 'By', key: 'author' }, { label: 'Note', key: 'note', clip: true },
          { label: '', render: (v) => h('div', { class: 'toolbar' }, h('button', { class: 'small', onclick: () => loadPreview(v.version) }, 'Preview'), h('button', { class: 'small', onclick: () => compare(v.version) }, 'Compare'),
            writable && v.version !== t.active_version ? h('button', { class: 'small', onclick: action(async () => { await api('POST', `/projects/${projectId}/templates/${tid}/${v.version < (t.active_version || 0) ? 'rollback' : 'activate'}`, { version: v.version }); toast(`Version ${v.version} is now live`); await load(); }) }, v.version < (t.active_version || 0) ? 'Roll back' : 'Make live') : null) }], t.versions)),
        h('div', { class: 'card' }, h('h2', null, 'Modification history'), table([{ label: 'When', render: (e) => fmtDate(e.at) }, { label: 'Who', key: 'actor_id' }, { label: 'Action', key: 'action' }], t.history) || h('p', { class: 'help' }, 'No history yet.')))));
    await loadPreview(cur.version);
  };
  root.append(skeleton()); await load();
  return root;
}
