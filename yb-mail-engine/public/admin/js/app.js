import { h, api, state, can, toast, errMsg, action, skeleton } from './core.js';
import { dashboardView, analyticsView, usageView, healthView } from './views-overview.js';
import { projectsView, projectDetailView } from './views-projects.js';
import { activityView, queueView, suppressionsView } from './views-mail.js';
import { templatesView, templateDetailView } from './views-templates.js';
import { providersView, adminsView, alertsView, auditView, settingsView, docsView } from './views-system.js';

const ROUTES = [
  { path: 'dashboard', label: 'Dashboard', perm: 'projects.read', view: dashboardView, icon: 'M3 12l9-8 9 8M5 10v10h14V10' },
  { path: 'projects', label: 'Projects', perm: 'projects.read', view: projectsView, icon: 'M4 5h16v4H4zM4 11h16v8H4z' },
  { path: 'activity', label: 'Email activity', perm: 'messages.read', view: activityView, icon: 'M3 6l9 7 9-7M3 6h18v12H3z' },
  { path: 'queue', label: 'Delivery queue', perm: 'queue.read', view: queueView, icon: 'M4 6h16M4 12h16M4 18h10' },
  { path: 'templates', label: 'Templates', perm: 'templates.read', view: templatesView, icon: 'M6 3h9l4 4v14H6zM14 3v5h5' },
  { path: 'analytics', label: 'Analytics', perm: 'analytics.read', view: analyticsView, icon: 'M5 20V10M12 20V4M19 20v-7' },
  { path: 'usage', label: 'Usage & quotas', perm: 'usage.read', view: usageView, icon: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2' },
  { sep: 'System' },
  { path: 'providers', label: 'Providers', perm: 'providers.read', view: providersView, icon: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l3 3M15 15l3 3M18 6l-3 3M9 15l-3 3' },
  { path: 'suppressions', label: 'Suppressions', perm: 'suppressions.read', view: suppressionsView, icon: 'M12 3a9 9 0 100 18 9 9 0 000-18zM5.6 5.6l12.8 12.8' },
  { path: 'alerts', label: 'System alerts', perm: 'alerts.read', view: alertsView, icon: 'M12 3l10 18H2zM12 10v5M12 18v.01', badge: true },
  { path: 'health', label: 'System health', perm: 'projects.read', view: healthView, icon: 'M3 12h4l2-6 4 12 2-6h6' },
  { path: 'admins', label: 'Administrators', perm: 'admins.manage', view: adminsView, icon: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0' },
  { path: 'audit', label: 'Audit logs', perm: 'audit.read', view: auditView, icon: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4' },
  { path: 'settings', label: 'Settings & security', perm: 'projects.read', view: settingsView, icon: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12l2-1-2-4-2 1-2-1V5H9v2L7 8 5 7l-2 4 2 1v2l-2 1 2 4 2-1 2 1v2h6v-2l2-1 2 1 2-4-2-1z' },
  { path: 'docs', label: 'API documentation', perm: 'projects.read', view: docsView, icon: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16' },
];

const svgIcon = (d) => { const NS = 'http://www.w3.org/2000/svg'; const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '20'); s.setAttribute('height', '20'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true'); const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.append(p); return s; };
const logo = () => { const NS = 'http://www.w3.org/2000/svg'; const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 32 32'); s.setAttribute('width', '34'); s.setAttribute('height', '34'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = '<rect width="32" height="32" rx="8" fill="#1a56db"/><path d="M7 11l9 7 9-7M7 11v10h18V11z" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>'; return s; };

const app = document.getElementById('app');

function loginView() {
  document.title = 'Sign in · YB Mail Engine';
  const email = h('input', { type: 'email', autocomplete: 'username', required: true, autofocus: true });
  const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const err = h('p', { class: 'help', role: 'alert', style: 'color:var(--bad)' });
  const submit = async (e) => {
    e.preventDefault(); err.textContent = '';
    const btn = e.submitter; btn.disabled = true;
    try { await api('POST', '/login', { email: email.value, password: pw.value }); await boot(); location.hash = '#/dashboard'; }
    catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  };
  app.replaceChildren(h('div', { class: 'login' }, h('form', { class: 'card', onsubmit: submit },
    h('div', { class: 'brand' }, logo(), h('div', null, 'YB Mail Engine', h('small', null, 'YB TECH COMPANY · Administration'))),
    h('label', { for: 'em' }, 'Email'), Object.assign(email, { id: 'em' }), h('label', { for: 'pw' }, 'Password'), Object.assign(pw, { id: 'pw' }), err,
    h('button', { class: 'primary', type: 'submit', style: 'width:100%;margin-top:14px;justify-content:center' }, 'Sign in'),
    h('p', { class: 'help' }, 'Authorised YB TECH COMPANY personnel only. Access is provisioned separately from HOW TO? and YB-TECHKONNECT.'))));
}

let alertCount = 0;
async function shell(route, params) {
  const nav = h('nav', { class: 'nav', 'aria-label': 'Main' }, ROUTES.filter((r) => r.sep || can(r.perm)).map((r) => (r.sep ? h('div', { class: 'nav-sep' }, r.sep)
    : h('a', { href: `#/${r.path}`, 'aria-current': route.path === r.path ? 'page' : null, onclick: () => side.classList.remove('open') }, svgIcon(r.icon), r.label, r.badge && alertCount ? h('span', { class: 'badge' }, alertCount) : null))));
  const side = h('aside', { class: 'side' }, h('div', { class: 'brand' }, logo(), h('div', null, 'YB Mail Engine', h('small', null, 'YB TECH COMPANY'))), nav,
    h('div', { style: 'margin-top:18px;padding:10px 12px;border-top:1px solid var(--line);font-size:13px' }, h('div', null, state.me.name), h('div', { class: 'help' }, state.me.role.replaceAll('_', ' ').toLowerCase()),
      h('button', { class: 'small', style: 'margin-top:8px', onclick: action(async () => { await api('POST', '/logout'); state.me = null; location.hash = '#/login'; }) }, 'Sign out')));
  const main = h('main', { id: 'main', class: 'main', tabindex: '-1' }, skeleton());
  const top = h('div', { class: 'topbar' }, h('button', { 'aria-label': 'Open menu', 'aria-expanded': 'false', onclick: (e) => { side.classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', side.classList.contains('open')); } }, '☰'), h('span', { class: 'title' }, route.label));
  app.replaceChildren(h('div', { class: 'shell' }, side, h('div', null, top, main)));
  document.title = `${route.label} · YB Mail Engine`;
  try { main.replaceChildren(await route.view(params, main)); } catch (e) { if (e.status !== 401) main.replaceChildren(h('div', { class: 'card' }, h('h2', null, 'Could not load this page'), h('p', null, errMsg(e)), h('button', { onclick: () => render() }, 'Try again'))); }
  main.focus({ preventScroll: true });
}

async function render() {
  const [, seg, ...rest] = (location.hash || '#/dashboard').split('/');
  if (!state.me) { try { await boot(true); } catch { /* not signed in */ } }
  if (!state.me || seg === 'login') return loginView();
  let route = ROUTES.find((r) => r.path === seg);
  const params = rest.map(decodeURIComponent);
  if (seg === 'project' && params[0]) route = { path: 'projects', label: 'Project', perm: 'projects.read', view: projectDetailView };
  if (seg === 'template' && params[0] && params[1]) route = { path: 'templates', label: 'Template', perm: 'templates.read', view: templateDetailView };
  if (!route || (route.perm && !can(route.perm))) { location.hash = '#/dashboard'; return null; }
  if (can('alerts.read')) { try { alertCount = (await api('GET', '/alerts')).alerts.length; } catch { /* ignore */ } }
  return shell(route, params);
}

async function boot(quiet = false) {
  const sess = await fetch('/admin/api/session', { credentials: 'same-origin' }).then((r) => r.json()).catch(() => ({ signedIn: false }));
  if (!sess.signedIn) { state.me = null; if (quiet) throw new Error('signed out'); }
  state.me = await api('GET', '/me');
}

window.addEventListener('hashchange', render);
render().catch(() => loginView());
