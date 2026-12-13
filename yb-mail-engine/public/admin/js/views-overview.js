import { h, api, can, pill, num, ago, dur, fmtDate, empty, skeleton, table, barChart, field, action, errMsg } from './core.js';

const projectSelect = async (value, onChange) => {
  const { projects } = await api('GET', '/projects');
  const sel = h('select', { 'aria-label': 'Project', onchange: () => onChange(sel.value) }, h('option', { value: '' }, 'All projects'), projects.map((p) => h('option', { value: p.id, selected: p.id === value }, p.name)));
  return { sel, projects };
};

export async function dashboardView() {
  const root = h('div');
  let range = '7d'; let project = '';
  const body = h('div', null, skeleton(6));
  const load = async () => {
    body.replaceChildren(skeleton(6));
    const qs = new URLSearchParams({ range, ...(project ? { project } : {}) });
    const [d, an] = await Promise.all([api('GET', `/dashboard?${qs}`), can('analytics.read') ? api('GET', `/analytics?${new URLSearchParams({ from: new Date(Date.now() - ({ today: 0, '7d': 6, '30d': 29, '90d': 89 }[range]) * 86400000).toISOString().slice(0, 10), ...(project ? { project } : {}) })}`) : null]);
    const m = d.metrics;
    const metric = (k, label, tone) => h('div', { class: 'metric', title: m[k].source }, h('div', { class: 'l' }, label), h('div', { class: 'v', style: tone ? `color:var(--${tone})` : '' }, num(m[k].value)), h('div', { class: 'why' }, m[k].source));
    const p = d.provider[0];
    const pct = (used, limit) => (limit ? Math.min(100, Math.round((used / limit) * 100)) : 0);
    const bar = (used, limit) => { const v = pct(used, limit); return h('div', { class: `bar ${v >= 100 ? 'bad' : v >= 80 ? 'warn' : ''}`, role: 'progressbar', 'aria-valuenow': v, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${v}%` })); };
    body.replaceChildren(
      d.alerts.length ? h('div', null, d.alerts.map((a) => h('div', { class: `alert ${a.severity}`, role: 'alert' }, h('p', null, h('strong', null, a.kind.replaceAll('_', ' ')), ' — ', a.message), h('a', { href: '#/alerts' }, 'View')))) : null,
      h('div', { class: 'grid g4' }, metric('submitted', 'Submitted'), metric('provider_accepted', 'Accepted by provider'), metric('delivered', 'Confirmed delivered', 'ok'), metric('failed', 'Failed', 'bad'),
        metric('deferred', 'Deferred / retrying', 'warn'), metric('bounced', 'Bounced'), metric('suppressed', 'Suppressed'), metric('expired', 'Expired')),
      h('div', { class: 'grid g2', style: 'margin-top:16px' },
        h('div', { class: 'card' }, h('h2', null, 'Delivery queue'), h('dl', { class: 'kv' },
          h('dt', null, 'Pending'), h('dd', null, num(d.queue.pending)), h('dt', null, 'Processing'), h('dd', null, num(d.queue.processing)),
          h('dt', null, 'Retrying'), h('dd', null, num(d.queue.retrying)), h('dt', null, 'Dead-lettered'), h('dd', null, num(d.queue.dead), ' ', d.queue.dead ? h('a', { href: '#/queue' }, 'review') : null),
          h('dt', null, 'Worker'), h('dd', null, d.worker ? [pill(d.worker.running ? 'healthy' : 'paused', d.worker.running ? 'running' : 'stopped'), ` last tick ${ago(d.worker.lastTickAt)}`] : 'Separate process (see System health)'))),
        p ? h('div', { class: 'card' }, h('h2', null, `Provider: ${p.name}`, ' ', pill(p.status)),
          h('p', { class: 'sub' }, 'Counts messages the provider accepted. This protects your free allowance.'),
          h('label', null, `Today: ${num(p.used_today)} of ${num(p.daily_limit)}`), bar(p.used_today, p.daily_limit),
          h('label', null, `This month: ${num(p.used_month)} of ${num(p.monthly_limit)}`), bar(p.used_month, p.monthly_limit),
          h('p', { class: 'help' }, `Remaining today ≈ ${num(p.remaining_today)} · this month ≈ ${num(p.remaining_month)} · last success ${ago(p.last_success_at)}`)) : null),
      an ? h('div', { class: 'card' }, h('h2', null, 'Daily volume'), an.daily.length ? barChart([{ key: 'submitted', label: 'Submitted', color: '#8aa4d6' }, { key: 'accepted', label: 'Accepted', color: '#1a56db' }, { key: 'delivered', label: 'Delivered', color: '#0a7d4b' }, { key: 'failed', label: 'Failed', color: '#b4231a' }], an.daily)
        : empty('No sending activity yet', 'Charts appear after the first emails are submitted.')) : null);
  };
  const { sel } = await projectSelect('', (v) => { project = v; load().catch(() => {}); });
  const rangeSel = h('select', { 'aria-label': 'Time range', onchange: () => { range = rangeSel.value; load().catch(() => {}); } }, [['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days']].map(([v, l]) => h('option', { value: v, selected: v === range }, l)));
  root.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Dashboard'), h('p', { class: 'sub' }, 'Live figures from the email database. Each card says exactly what it counts.')), h('div', { class: 'toolbar' }, sel, rangeSel)), body);
  await load();
  return root;
}

export async function analyticsView() {
  const root = h('div'); const body = h('div', null, skeleton(5));
  const today = new Date().toISOString().slice(0, 10); const start = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  const f = { from: start, to: today, project: '', category: '' };
  const load = async () => {
    body.replaceChildren(skeleton(5));
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    const a = await api('GET', `/analytics?${qs}`);
    const cols = [{ label: 'Submitted', key: 'submitted', num: true }, { label: 'Attempts', key: 'attempts', num: true }, { label: 'Accepted', key: 'accepted', num: true }, { label: 'Delivered', key: 'delivered', num: true }, { label: 'Failed', key: 'failed', num: true }, { label: 'Bounced', key: 'bounced', num: true }, { label: 'Complaints', key: 'complaints', num: true }, { label: 'Suppressed', key: 'suppressed', num: true }];
    const q = a.queue_performance;
    body.replaceChildren(
      h('div', { class: 'grid g4' }, [['Avg. time to provider acceptance', `${q.avg_seconds_to_accept}s`], ['Slowest', `${q.max_seconds_to_accept}s`], ['Messages that needed a retry', `${q.retry_rate_percent}%`], ['Measured messages', num(q.measured)]].map(([l, v]) => h('div', { class: 'metric' }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, v)))),
      h('div', { class: 'card', style: 'margin-top:16px' }, h('h2', null, 'Sending volume'), a.daily.length ? barChart([{ key: 'submitted', label: 'Submitted', color: '#8aa4d6' }, { key: 'accepted', label: 'Accepted', color: '#1a56db' }, { key: 'delivered', label: 'Delivered', color: '#0a7d4b' }], a.daily) : empty('No data for this range')),
      h('div', { class: 'card' }, h('h2', null, 'Failures, bounces and complaints'), a.daily.length ? barChart([{ key: 'failed', label: 'Failed', color: '#b4231a' }, { key: 'bounced', label: 'Bounced', color: '#d98324' }, { key: 'complaints', label: 'Complaints', color: '#7a3db8' }], a.daily, { height: 180 }) : empty('No data for this range')),
      h('h2', null, 'By project'), table([{ label: 'Project', key: 'project' }, ...cols], a.by_project) || empty('No data'),
      h('h2', { style: 'margin-top:18px' }, 'By category'), table([{ label: 'Category', key: 'category' }, ...cols], a.by_category) || empty('No data'),
      h('h2', { style: 'margin-top:18px' }, 'Provider performance'), table([{ label: 'Provider', key: 'provider' }, { label: 'Accepted', key: 'accepted', num: true }, { label: 'Delivered', key: 'delivered', num: true }, { label: 'Bounced', key: 'bounced', num: true }], a.provider_performance) || empty('No provider activity yet'));
  };
  const { sel } = await projectSelect('', (v) => { f.project = v; load().catch(() => {}); });
  const from = h('input', { type: 'date', value: f.from, 'aria-label': 'From', onchange: () => { f.from = from.value; load().catch(() => {}); } });
  const to = h('input', { type: 'date', value: f.to, 'aria-label': 'To', onchange: () => { f.to = to.value; load().catch(() => {}); } });
  const cat = h('input', { placeholder: 'Category (e.g. security)', 'aria-label': 'Category', onchange: () => { f.category = cat.value.trim(); load().catch(() => {}); } });
  root.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Analytics'), h('p', { class: 'sub' }, 'Aggregated from real usage counters. CSV export contains counts only, never recipient addresses.')),
    h('a', { class: 'btn', href: '#', onclick: (e) => { e.preventDefault(); const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)); location.href = `/admin/api/analytics.csv?${qs}`; } }, 'Export CSV')),
  h('div', { class: 'filters' }, from, to, sel, cat), body);
  await load();
  return root;
}

export async function usageView() {
  const { projects } = await api('GET', '/projects');
  const usages = await Promise.all(projects.map((p) => api('GET', `/projects/${p.id}/usage`)));
  const bar = (used, limit) => { const v = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0; return h('div', null, h('div', { class: `bar ${v >= 100 ? 'bad' : v >= 80 ? 'warn' : ''}`, role: 'progressbar', 'aria-valuenow': v, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${v}%` })), h('span', { class: 'help' }, `${num(used)} of ${num(limit)} (${v}%)`)); };
  const prov = can('providers.read') ? (await api('GET', '/providers')).providers[0] : null;
  return h('div', null, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Usage & quotas'), h('p', { class: 'sub' }, 'Submitted, accepted and delivered are counted separately. Only provider-accepted messages use up your free allowance.'))),
    prov ? h('div', { class: 'card' }, h('h2', null, `Provider allowance (${prov.name})`), h('div', { class: 'field-row' }, h('div', null, h('label', null, 'Today'), bar(prov.used_today, prov.daily_limit)), h('div', null, h('label', null, 'This month'), bar(prov.used_month, prov.monthly_limit))),
      h('p', { class: 'help' }, 'Limits are set by you in Providers to match your actual plan. The engine never upgrades a plan or spends money on its own.')) : null,
    projects.length ? h('div', { class: 'grid g2' }, projects.map((p, i) => { const u = usages[i]; return h('div', { class: 'card' }, h('h2', null, h('a', { href: `#/project/${p.id}` }, p.name), ' ', pill(p.status)),
      h('label', null, 'Submitted today vs daily quota'), bar(u.day_submitted, p.daily_quota), h('label', null, 'Submitted this month vs monthly quota'), bar(u.month_submitted, p.monthly_quota),
      h('dl', { class: 'kv', style: 'margin-top:12px' }, h('dt', null, 'Accepted (month)'), h('dd', null, num(u.month_accepted)), h('dt', null, 'Delivered (month)'), h('dd', null, num(u.month_delivered)), h('dt', null, 'Failed (month)'), h('dd', null, num(u.month_failed)), h('dt', null, 'Suppressed (month)'), h('dd', null, num(u.month_suppressed)))); })) : empty('No projects'));
}

export async function healthView() {
  const hh = await api('GET', '/health');
  return h('div', null, h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'System health'), h('p', { class: 'sub' }, `Version ${hh.version}`))),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('h2', null, 'API'), pill('healthy', hh.api)),
      h('div', { class: 'card' }, h('h2', null, 'Database'), pill(hh.database.status === 'ok' ? 'healthy' : 'bad', hh.database.status), h('p', { class: 'help' }, `Round-trip ${hh.database.latency_ms} ms`)),
      h('div', { class: 'card' }, h('h2', null, 'Queue'), h('p', null, hh.queue.oldest_due_seconds > 300 ? pill('warn', 'backlog') : pill('healthy', 'on time')), h('p', { class: 'help' }, `Oldest due job waiting: ${dur(hh.queue.oldest_due_seconds)}`)),
      h('div', { class: 'card' }, h('h2', null, 'Worker'), hh.worker.id ? [pill(hh.worker.running ? 'healthy' : 'paused', hh.worker.running ? 'running' : 'stopped'), h('p', { class: 'help' }, `Last tick ${ago(hh.worker.lastTickAt)} · in flight ${hh.worker.inflight} · processed ${num(hh.worker.processed)}`), hh.worker.lastError ? h('p', { class: 'help' }, `Last error: ${hh.worker.lastError}`) : null] : h('p', null, hh.worker.note)),
      h('div', { class: 'card' }, h('h2', null, 'Providers'), hh.providers.map((p) => h('p', null, p.name, ' ', pill(p.status))))));
}
