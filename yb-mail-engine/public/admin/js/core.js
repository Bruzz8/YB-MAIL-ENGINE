// Tiny UI toolkit. All text is inserted with textContent / DOM APIs, never innerHTML, so
// data from the API (recipient names, subjects, errors) can never run as markup or script.
export const state = { me: null };

// Never render "null"/"false" as text when a view passes optional pieces to append()/replaceChildren().
for (const name of ['append', 'replaceChildren', 'prepend']) {
  const orig = Element.prototype[name];
  Element.prototype[name] = function patched(...nodes) { return orig.apply(this, nodes.flat(Infinity).filter((n) => n != null && n !== false)); };
}

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export class ApiError extends Error { constructor(status, body) { super(body?.error?.message || `Request failed (${status})`); this.status = status; this.code = body?.error?.code; this.details = body?.error?.details; } }

export async function api(method, path, body) {
  const res = await fetch(`/admin/api${path}`, {
    method, credentials: 'same-origin',
    headers: { Accept: 'application/json', 'X-YB-Admin': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (res.status === 401 && path !== '/login') { state.me = null; location.hash = '#/login'; throw new ApiError(401, data); }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export const can = (perm) => { const p = state.me?.permissions || []; return p.includes('*') || p.includes(perm); };

export function toast(msg, isErr = false) {
  const t = h('div', { class: `toast${isErr ? ' err' : ''}`, role: isErr ? 'alert' : 'status' }, msg);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), isErr ? 7000 : 3500);
}

export function errMsg(e) {
  const d = Array.isArray(e.details) && e.details.length ? ` ${e.details.slice(0, 5).join('; ')}` : '';
  return `${e.message}${d}`;
}

/** Wraps an async click handler: disables the button, reports errors as toasts. */
export function action(fn, { done } = {}) {
  return async (ev) => {
    const btn = ev?.currentTarget; if (btn) btn.disabled = true;
    try { const r = await fn(ev); if (done) toast(done); return r; } catch (e) { toast(errMsg(e), true); } finally { if (btn) btn.disabled = false; }
  };
}

export function fmtDate(v) { if (!v) return '—'; const d = new Date(v); return Number.isNaN(d) ? '—' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); }
export function ago(v) {
  if (!v) return '—'; const s = Math.max(0, Math.round((Date.now() - new Date(v)) / 1000));
  if (s < 60) return `${s}s ago`; if (s < 3600) return `${Math.floor(s / 60)}m ago`; if (s < 86400) return `${Math.floor(s / 3600)}h ago`; return `${Math.floor(s / 86400)}d ago`;
}
export const dur = (s) => (s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`);
export const num = (n) => (n == null ? '—' : Number(n).toLocaleString());

const TONE = {
  delivered: 'ok', accepted: 'info', pending: 'idle', processing: 'info', retrying: 'warn', deferred: 'warn', failed: 'bad', suppressed: 'idle', cancelled: 'idle', expired: 'idle', dead_lettered: 'bad',
  healthy: 'ok', degraded: 'warn', auth_failed: 'bad', not_configured: 'warn', not_checked: 'idle', paused: 'idle', active: 'ok', inactive: 'idle', draft: 'idle', archived: 'idle',
  suspended: 'bad', disabled: 'bad', dead: 'bad', done: 'ok', critical: 'bad', warning: 'warn', info: 'info', verified: 'ok', unverified: 'warn',
};
export const pill = (s, label) => h('span', { class: `pill ${TONE[s] || 'idle'}` }, label || String(s).replaceAll('_', ' '));

export function empty(title, text) { return h('div', { class: 'empty' }, h('strong', null, title), text || ''); }
export function skeleton(n = 4) { return h('div', { 'aria-busy': 'true', 'aria-label': 'Loading' }, Array.from({ length: n }, () => h('div', { class: 'skeleton' }))); }

/** Responsive table: columns = [{ key|render, label, num?, clip?, mono? }] */
export function table(columns, rows, { rowClick } = {}) {
  if (!rows.length) return null;
  return h('div', { class: 'table-wrap' }, h('table', { class: 'stack' },
    h('thead', null, h('tr', null, columns.map((c) => h('th', { class: c.num ? 'num' : '', scope: 'col' }, c.label)))),
    h('tbody', null, rows.map((r) => h('tr', rowClick ? { tabindex: 0, style: 'cursor:pointer', onclick: () => rowClick(r), onkeydown: (e) => { if (e.key === 'Enter') rowClick(r); } } : null,
      columns.map((c) => h('td', { 'data-label': c.label, class: [c.num ? 'num' : '', c.clip ? 'clip' : '', c.mono ? 'mono' : ''].join(' ').trim(), title: c.clip && !c.render ? String(r[c.key] ?? '') : null },
        c.render ? c.render(r) : (r[c.key] ?? '—')))))),
  ));
}

export function pager(offset, limit, count, go) {
  return h('div', { class: 'pager' },
    h('button', { class: 'small', disabled: offset === 0, onclick: () => go(Math.max(0, offset - limit)) }, 'Previous'),
    h('span', null, `${count ? offset + 1 : 0}–${offset + count}`),
    h('button', { class: 'small', disabled: count < limit, onclick: () => go(offset + limit) }, 'Next'));
}

export function field(label, input, help) { return h('div', null, h('label', null, label), input, help ? h('p', { class: 'help' }, help) : null); }

export function openDialog(title, bodyNode, { wide = false, actions = [] } = {}) {
  const dlg = h('dialog', { class: wide ? 'wide' : '', 'aria-labelledby': 'dlg-title' }, h('h2', { id: 'dlg-title' }, title), bodyNode,
    actions.length ? h('div', { class: 'dialog-actions' }, actions) : null);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg); dlg.showModal();
  return dlg;
}

export function confirmDialog(title, message, { confirmLabel = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    let result = false;
    const dlg = openDialog(title, h('p', null, message), { actions: [
      h('button', { onclick: () => dlg.close() }, 'Cancel'),
      h('button', { class: `primary${danger ? ' danger solid' : ''}`, onclick: () => { result = true; dlg.close(); } }, confirmLabel)] });
    dlg.addEventListener('close', () => resolve(result));
  });
}

/** Simple form dialog. fields: [{name,label,type,value,help,options,required,rows}] */
export function formDialog(title, fields, onSubmit, { submitLabel = 'Save' } = {}) {
  const inputs = {};
  const body = h('form', { onsubmit: (e) => e.preventDefault() }, fields.map((f) => {
    let el;
    if (f.type === 'select') el = h('select', { name: f.name }, f.options.map((o) => h('option', { value: o.value ?? o, selected: (o.value ?? o) === f.value }, o.label ?? o)));
    else if (f.type === 'textarea') el = h('textarea', { name: f.name, rows: f.rows || 6, spellcheck: 'false' }, f.value ?? '');
    else if (f.type === 'checkbox') { el = h('input', { type: 'checkbox', name: f.name, checked: Boolean(f.value), style: 'width:auto;min-height:0' }); }
    else el = h('input', { name: f.name, type: f.type || 'text', value: f.value ?? '', required: f.required, autocomplete: f.type === 'password' ? 'new-password' : 'off', placeholder: f.placeholder });
    inputs[f.name] = el;
    return field(f.label, el, f.help);
  }));
  const err = h('p', { class: 'help', style: 'color:var(--bad)', role: 'alert' });
  const dlg = openDialog(title, h('div', null, body, err), { actions: [
    h('button', { onclick: () => dlg.close() }, 'Cancel'),
    h('button', { class: 'primary', onclick: async (e) => {
      const values = {};
      for (const f of fields) values[f.name] = f.type === 'checkbox' ? inputs[f.name].checked : inputs[f.name].value;
      e.currentTarget.disabled = true; err.textContent = '';
      try { await onSubmit(values); dlg.close(); } catch (ex) { err.textContent = errMsg(ex); e.currentTarget.disabled = false; }
    } }, submitLabel)] });
  return dlg;
}

/** One-time secret reveal (API keys). */
export function secretDialog(title, secret, note) {
  const dlg = openDialog(title, h('div', null, h('p', null, note), h('div', { class: 'secret' }, secret),
    h('p', { class: 'help' }, 'It is stored only as a hash on the server. If you lose it, create a new key.')), { actions: [
    h('button', { onclick: async () => { try { await navigator.clipboard.writeText(secret); toast('Copied'); } catch { toast('Select the key and copy it manually', true); } } }, 'Copy'),
    h('button', { class: 'primary', onclick: () => dlg.close() }, 'I saved it')] });
}

export function barChart(series, days, { height = 220 } = {}) {
  const W = 720; const H = height; const m = { l: 36, r: 8, t: 8, b: 26 };
  const max = Math.max(1, ...days.flatMap((d) => series.map((s) => Number(d[s.key]) || 0)));
  const iw = W - m.l - m.r; const ih = H - m.t - m.b; const gw = iw / Math.max(days.length, 1); const bw = Math.max(2, Math.min(18, (gw - 4) / series.length));
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'chart'); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Bar chart of ${series.map((s) => s.label).join(', ')} per day`);
  const add = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text != null) e.textContent = text; svg.append(e); return e; };
  for (let i = 0; i <= 4; i += 1) { const y = m.t + ih - (ih * i) / 4; add('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, stroke: 'currentColor', 'stroke-opacity': '.12' }); add('text', { x: m.l - 6, y: y + 4, 'text-anchor': 'end' }, Math.round((max * i) / 4)); }
  days.forEach((d, i) => {
    const x0 = m.l + i * gw + (gw - bw * series.length) / 2;
    series.forEach((s, j) => { const v = Number(d[s.key]) || 0; const bh = (v / max) * ih; const r = add('rect', { x: x0 + j * bw, y: m.t + ih - bh, width: bw - 1, height: bh, rx: 2, fill: s.color }); const t = document.createElementNS(NS, 'title'); t.textContent = `${d.day} · ${s.label}: ${v}`; r.append(t); });
    if (days.length <= 14 || i % Math.ceil(days.length / 10) === 0) add('text', { x: m.l + i * gw + gw / 2, y: H - 8, 'text-anchor': 'middle' }, String(d.day).slice(5));
  });
  return h('div', null, svg, h('div', { class: 'legend' }, series.map((s) => h('span', null, h('i', { style: `background:${s.color}` }), s.label))));
}
