import { h, api, can, pill, num, ago, dur, fmtDate, empty, skeleton, table, pager, field, action, formDialog, confirmDialog, openDialog, toast } from './core.js';

const STATUSES = ['pending', 'processing', 'accepted', 'delivered', 'deferred', 'retrying', 'failed', 'suppressed', 'cancelled', 'expired', 'dead_lettered'];

async function projectOptions() {
  const { projects } = await api('GET', '/projects');
  return projects;
}

export async function activityView() {
  const root = h('div'); const list = h('div', null, skeleton(5));
  const projects = await projectOptions();
  const f = { q: '', status: '', project: '', category: '', offset: 0 }; const limit = 25;
  const load = async () => {
    list.replaceChildren(skeleton(5));
    const qs = new URLSearchParams({ limit, offset: f.offset, ...Object.fromEntries(Object.entries(f).filter(([k, v]) => v && k !== 'offset')) });
    const { messages } = await api('GET', `/messages?${qs}`);
    list.replaceChildren(table([
      { label: 'Time', render: (m) => ago(m.created_at) }, { label: 'Project', key: 'project' }, { label: 'Recipient', key: 'recipient_email', clip: true }, { label: 'Subject', key: 'subject', clip: true },
      { label: 'Category', key: 'category' }, { label: 'Status', render: (m) => pill(m.status) }, { label: 'Tries', key: 'attempts', num: true },
    ], messages, { rowClick: (m) => detail(m.id) }) || empty('No emails match', 'Try clearing filters. Emails appear here as soon as an application submits them.'), pager(f.offset, limit, messages.length, (o) => { f.offset = o; load(); }));
  };
  const detail = async (id) => {
    const m = await api('GET', `/messages/${id}`);
    openDialog('Email details', h('div', null, h('dl', { class: 'kv' },
      h('dt', null, 'Status'), h('dd', null, pill(m.status)), h('dt', null, 'Recipient'), h('dd', null, m.recipient_email), h('dt', null, 'Subject'), h('dd', null, m.subject || '—'), h('dt', null, 'Event'), h('dd', null, m.event_type),
      h('dt', null, 'Template'), h('dd', null, `${m.template_slug} v${m.template_version ?? '—'} (${m.locale})`), h('dt', null, 'Provider'), h('dd', null, m.provider ? `${m.provider} · id ${m.provider_message_id ?? '—'}` : '—'),
      h('dt', null, 'Business reference'), h('dd', null, m.business_ref || '—'), h('dt', null, 'Submitted'), h('dd', null, fmtDate(m.created_at)), h('dt', null, 'Accepted by provider'), h('dd', null, fmtDate(m.accepted_at)), h('dt', null, 'Confirmed delivered'), h('dd', null, fmtDate(m.delivered_at)),
      m.last_error ? [h('dt', null, 'Last problem'), h('dd', null, `${m.failure_category || ''} — ${m.last_error}`)] : null, m.queue ? [h('dt', null, 'Queue'), h('dd', null, `${m.queue.state}, ${m.queue.attempts} attempt(s), next ${fmtDate(m.queue.next_attempt_at)}`)] : null),
    h('p', { class: 'help' }, 'Message bodies, verification codes and tokens are never shown here.'), h('h3', null, 'Delivery attempts'),
    table([{ label: '#', key: 'attempt_no' }, { label: 'Started', render: (a) => fmtDate(a.started_at) }, { label: 'Outcome', render: (a) => (a.outcome ? pill(a.outcome === 'accepted' || a.outcome === 'reconciled' ? 'delivered' : a.outcome.includes('permanent') ? 'failed' : 'deferred', a.outcome.replaceAll('_', ' ')) : '—') }, { label: 'Detail', render: (a) => [a.error_class, a.error_message].filter(Boolean).join(': ') || '—' }], m.attempts) || h('p', { class: 'help' }, 'No attempts yet.')),
    { wide: true, actions: [h('button', { class: 'primary', onclick: (e) => e.target.closest('dialog').close() }, 'Close')] });
  };
  const q = h('input', { type: 'search', placeholder: 'Search recipient, subject or reference', 'aria-label': 'Search', onchange: () => { f.q = q.value; f.offset = 0; load(); } });
  const st = h('select', { 'aria-label': 'Status', onchange: () => { f.status = st.value; f.offset = 0; load(); } }, h('option', { value: '' }, 'Any status'), STATUSES.map((s) => h('option', { value: s }, s.replaceAll('_', ' '))));
  const pr = h('select', { 'aria-label': 'Project', onchange: () => { f.project = pr.value; f.offset = 0; load(); } }, h('option', { value: '' }, 'All projects'), projects.map((p) => h('option', { value: p.id }, p.name)));
  const cat = h('input', { placeholder: 'Category', 'aria-label': 'Category', onchange: () => { f.category = cat.value.trim(); f.offset = 0; load(); } });
  root.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Email activity'), h('p', { class: 'sub' }, '"Accepted" means the provider took the message. "Delivered" is confirmed only by provider delivery events.'))), h('div', { class: 'filters' }, q, st, pr, cat), list);
  await load();
  return root;
}

export async function queueView() {
  const root = h('div'); const list = h('div', null, skeleton(4)); let state = 'pending';
  const load = async () => {
    list.replaceChildren(skeleton(4));
    const { jobs } = await api('GET', `/queue?state=${state}&limit=50`);
    const refresh = () => load();
    list.replaceChildren(table([
      { label: 'Project', key: 'project' }, { label: 'Recipient', key: 'recipient_email', clip: true }, { label: 'Category', key: 'category' }, { label: 'State', render: (j) => pill(j.state === 'pending' && j.attempts > 0 ? 'retrying' : j.state) },
      { label: 'Age', render: (j) => dur(j.age_seconds) }, { label: 'Attempts', render: (j) => `${j.attempts}/${j.max_attempts}` }, { label: 'Next try', render: (j) => (j.state === 'pending' ? fmtDate(j.next_attempt_at) : '—') },
      { label: 'Why', render: (j) => (j.reconcile_required ? 'Checking with provider before any resend. ' : '') + (j.failure_category || ''), clip: true },
      { label: '', render: (j) => h('div', { class: 'toolbar' }, can('queue.manage') && j.state === 'pending' ? h('button', { class: 'small danger', onclick: async () => { if (await confirmDialog('Cancel this email?', 'It will not be sent.', { confirmLabel: 'Cancel email', danger: true })) { try { await api('POST', `/queue/${j.message_id}/cancel`); toast('Cancelled'); refresh(); } catch (e) { toast(e.message, true); } } } }, 'Cancel') : null,
        can('queue.manage') && j.state === 'dead' ? h('button', { class: 'small', onclick: action(async () => { await api('POST', `/queue/${j.message_id}/retry`); toast('Re-queued (suppression and quota rules still apply)'); refresh(); }) }, 'Retry') : null) },
    ], jobs, { rowClick: null }) || empty(state === 'dead' ? 'Dead-letter queue is empty' : 'Nothing here', 'Good: no emails are stuck in this state.'));
  };
  const tabs = h('div', { class: 'tabs', role: 'tablist' }, [['pending', 'Pending & retrying'], ['processing', 'Processing'], ['dead', 'Dead-lettered']].map(([k, l]) => h('button', { role: 'tab', 'aria-selected': k === state, onclick: (e) => { state = k; tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', b === e.currentTarget)); load(); } }, l)));
  root.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Delivery queue'), h('p', { class: 'sub' }, 'Unfinished emails. They survive restarts. A timed-out send is checked with the provider before it is ever resent.')), h('button', { onclick: () => load() }, 'Refresh')), tabs, list);
  await load();
  return root;
}

export async function suppressionsView() {
  const root = h('div'); const list = h('div', null, skeleton(4)); const projects = await projectOptions(); let q = '';
  const load = async () => {
    const { suppressions } = await api('GET', `/suppressions?limit=50${q ? `&q=${encodeURIComponent(q)}` : ''}`);
    list.replaceChildren(table([{ label: 'Address', key: 'email' }, { label: 'Project', render: (s) => s.project || 'Company-wide' }, { label: 'Blocks', render: (s) => (s.scope === 'all' ? 'All email' : 'Optional email only') },
      { label: 'Reason', render: (s) => pill(s.reason === 'complaint' || s.reason === 'hard_bounce' ? 'failed' : 'idle', s.reason.replaceAll('_', ' ')) }, { label: 'Added', render: (s) => ago(s.created_at) },
      { label: '', render: (s) => (can('suppressions.manage') ? h('button', { class: 'small danger', onclick: async () => { if (await confirmDialog('Remove suppression?', `${s.email} will be able to receive email again. Only do this if the address is now valid and the person agrees.`, { confirmLabel: 'Remove', danger: true })) { try { await api('DELETE', `/suppressions/${s.id}`); toast('Removed'); load(); } catch (e) { toast(e.message, true); } } } }, 'Remove') : '') }], suppressions)
      || empty('No suppressed addresses', 'Hard bounces, spam complaints and unsubscribes are added automatically.'));
  };
  const search = h('input', { type: 'search', placeholder: 'Search address', 'aria-label': 'Search', onchange: () => { q = search.value; load(); } });
  root.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Suppressions'), h('p', { class: 'sub' }, 'Unsubscribes only stop optional email. Security and purchase emails keep working.')),
    can('suppressions.manage') ? h('button', { class: 'primary', onclick: () => formDialog('Suppress an address', [{ name: 'email', label: 'Email', type: 'email', required: true }, { name: 'project_id', label: 'Project', type: 'select', options: projects.map((p) => ({ value: p.id, label: p.name })) },
      { name: 'scope', label: 'Block', type: 'select', options: [{ value: 'all', label: 'All email' }, { value: 'optional', label: 'Optional email only' }] }], async (v) => { await api('POST', '/suppressions', v); toast('Added'); load(); }) }, 'Add suppression') : null),
  h('div', { class: 'filters' }, search), list);
  await load();
  return root;
}
