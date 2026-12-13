// Safe template engine.
//   * Only {{name}} placeholders exist: no loops, no conditionals, no expressions, no code.
//   * Every value is HTML-escaped in the HTML body. Only engine-built names ending in _html are raw.
//   * Template content is validated when saved (no scripts, handlers, javascript: URLs, forms...).
//   * Callers may only provide variables the template declared; required ones must be present.
import { unprocessable } from './errors.js';
import { assertHttpUrl } from './validation.js';

const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]{0,63})\s*\}\}/g;
const CONTROL_NO_NL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Variables supplied by the engine from project branding/config. Callers can never set these. */
export const BUILTIN_TEXT = ['project_name', 'company_name', 'email_address', 'support_email', 'website_url',
  'current_year', 'brand_primary_color', 'brand_logo_url', 'unsubscribe_url', 'support_block_text', 'unsubscribe_block_text'];
export const BUILTIN_HTML = ['support_block_html', 'logo_block_html', 'unsubscribe_block_html']; // trusted raw HTML built by the engine
export const BUILTINS = new Set([...BUILTIN_TEXT, ...BUILTIN_HTML]);

/** Approved, standard caller variables (the spec's list). Projects may add custom ones. */
export const STANDARD_VARIABLES = {
  customer_name: { type: 'string', max_length: 120 },
  recipient_name: { type: 'string', max_length: 120 },
  order_reference: { type: 'string', max_length: 64 },
  product_name: { type: 'string', max_length: 200 },
  purchase_amount: { type: 'string', max_length: 32 },
  currency: { type: 'string', max_length: 8 },
  purchase_date: { type: 'string', max_length: 40 },
  verification_code: { type: 'string', max_length: 16, sensitive: true },
  verification_expiry: { type: 'string', max_length: 64 },
  verification_link: { type: 'url', max_length: 2000, sensitive: true },
  access_url: { type: 'url', max_length: 2000, sensitive: true },
  reset_link: { type: 'url', max_length: 2000, sensitive: true },
  appointment_date: { type: 'string', max_length: 40 },
  appointment_time: { type: 'string', max_length: 40 },
  service_request_reference: { type: 'string', max_length: 64 },
  quotation_reference: { type: 'string', max_length: 64 },
  message: { type: 'string', max_length: 2000 },
  reason: { type: 'string', max_length: 1000 },
  status: { type: 'string', max_length: 100 },
  action_url: { type: 'url', max_length: 2000 },
};

const SENSITIVE_NAME = /(code|token|password|secret|otp|link|access_url)/;

export function escapeHtml(s) {
  return String(s).replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
}

export function extractPlaceholders(str) {
  const names = new Set();
  for (const m of String(str).matchAll(PLACEHOLDER)) names.add(m[1]);
  return [...names];
}

/** Resolve a variable's effective spec: the project's custom variable, or a standard one. */
export function variableSpec(name, customVariables = []) {
  const base = STANDARD_VARIABLES[name] ?? (customVariables.includes(name) ? { type: 'string', max_length: 500 } : null);
  if (!base) return null;
  return { ...base, sensitive: Boolean(base.sensitive) || SENSITIVE_NAME.test(name) };
}

/** Checks a template version before it is stored. Returns an array of human-readable problems. */
export function validateTemplateContent({ subject, html, text, variables = [], customVariables = [] }) {
  const problems = [];
  if (typeof subject !== 'string' || !subject.trim() || subject.length > 200) problems.push('subject is required (max 200 characters)');
  if (/[\r\n]/.test(subject || '')) problems.push('subject must be a single line');
  if (typeof html !== 'string' || !html.trim()) problems.push('html_body is required');
  if (typeof text !== 'string' || !text.trim()) problems.push('text_body is required (plain-text alternative)');
  if (html && html.length > 200_000) problems.push('html_body is too large (max 200 KB)');
  if (text && text.length > 100_000) problems.push('text_body is too large');
  if (problems.length) return problems;

  // Dangerous HTML is rejected outright, never "sanitised", so what you see is what gets sent.
  const banned = [
    [/<\s*script\b/i, '<script> is not allowed'],
    [/<\s*(iframe|object|embed|applet|form|input|button|textarea|select|base|link|svg|math)\b/i, 'iframe/object/embed/form/link/svg elements are not allowed'],
    [/<\s*meta[^>]*http-equiv/i, '<meta http-equiv> is not allowed'],
    [/@import/i, 'CSS @import is not allowed'],
    [/\son[a-z]+\s*=/i, 'inline event handlers (onclick=...) are not allowed'],
    [/javascript\s*:/i, 'javascript: URLs are not allowed'],
    [/vbscript\s*:/i, 'vbscript: URLs are not allowed'],
    [/data\s*:\s*text\/html/i, 'data:text/html URLs are not allowed'],
    [/\{\{\{|\}\}\}/, 'triple braces are not supported'],
    [/\{%|%\}|\$\{|<%/, 'template code syntax is not supported'],
    [/expression\s*\(/i, 'CSS expression() is not allowed'],
  ];
  for (const [re, msg] of banned) if (re.test(html)) problems.push(msg);
  if (/\{%|%\}|\$\{|<%|\{\{\{|\}\}\}/.test(text)) problems.push('text_body contains unsupported template syntax');

  for (const m of html.matchAll(/\b(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const v = (m[2] ?? m[3] ?? '').trim();
    if (!(/^(https?:\/\/|mailto:|tel:)/i.test(v) || /^\{\{\s*[a-z][a-z0-9_]*\s*\}\}$/.test(v))) problems.push(`unsafe or unsupported URL in ${m[1]}: only https, http, mailto, tel or a single {{placeholder}} are allowed`);
  }
  // Malformed braces that would leak into the output.
  const stripped = `${subject}\n${html}\n${text}`.replace(PLACEHOLDER, '');
  if (/\{\{|\}\}/.test(stripped)) problems.push('malformed {{placeholder}}: use lowercase names like {{customer_name}}');

  const declared = new Map();
  for (const v of variables) {
    if (!v || typeof v.name !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(v.name)) { problems.push('variables[] entries need a lowercase name'); continue; }
    if (BUILTINS.has(v.name)) { problems.push(`"${v.name}" is engine-provided and must not be declared`); continue; }
    if (v.name.endsWith('_html')) { problems.push(`"${v.name}": names ending in _html are reserved`); continue; }
    if (!variableSpec(v.name, customVariables)) { problems.push(`"${v.name}" is not an approved variable for this project (ask a SUPER_ADMIN to register it)`); continue; }
    declared.set(v.name, v);
  }
  const used = new Set([...extractPlaceholders(subject), ...extractPlaceholders(html), ...extractPlaceholders(text)]);
  for (const name of used) {
    if (BUILTINS.has(name)) continue;
    if (!declared.has(name)) problems.push(`placeholder {{${name}}} is used but not declared in variables`);
  }
  for (const name of extractPlaceholders(subject)) {
    if (name.endsWith('_html') || variableSpec(name, customVariables)?.sensitive) problems.push(`{{${name}}} must not appear in the subject (subjects are stored and shown in logs)`);
  }
  for (const name of extractPlaceholders(html)) {
    if (name.endsWith('_html') && !BUILTIN_HTML.includes(name)) problems.push(`{{${name}}} is not a known engine block`);
  }
  for (const name of extractPlaceholders(text)) {
    if (BUILTIN_HTML.includes(name)) problems.push(`{{${name}}} is HTML-only; use the _text variant in text_body`);
  }
  return problems;
}

function coerceValue(name, spec, raw) {
  if (raw == null) return null;
  if (spec.type === 'url') {
    if (typeof raw !== 'string') throw unprocessable('invalid_variable', `${name} must be a URL string`);
    return assertHttpUrl(raw, { https: true, field: name });
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) raw = String(raw);
  if (typeof raw !== 'string') throw unprocessable('invalid_variable', `${name} must be a string`);
  if (CONTROL_NO_NL.test(raw)) throw unprocessable('invalid_variable', `${name} contains control characters`);
  if (raw.length > spec.max_length) throw unprocessable('invalid_variable', `${name} is longer than ${spec.max_length} characters`);
  return raw;
}

/**
 * Validate caller variables against the template declaration and return clean values.
 * Throws 422 for unknown, missing-required or malformed variables.
 */
export function prepareVariables(declared, provided = {}, customVariables = []) {
  if (!provided || typeof provided !== 'object' || Array.isArray(provided)) throw unprocessable('invalid_variables', 'variables must be an object');
  const declMap = new Map(declared.map((d) => [d.name, d]));
  const errors = [];
  const clean = {};
  const sensitive = new Set();
  for (const key of Object.keys(provided)) {
    if (BUILTINS.has(key) || key.endsWith('_html')) { errors.push(`${key} is engine-controlled and cannot be set`); continue; }
    if (!declMap.has(key)) errors.push(`${key} is not used by this template`);
  }
  for (const d of declared) {
    const spec = variableSpec(d.name, customVariables);
    if (!spec) { errors.push(`${d.name} is not an approved variable`); continue; }
    const v = provided[d.name];
    if (v === undefined || v === null || v === '') {
      if (d.required) errors.push(`${d.name} is required`);
      clean[d.name] = '';
      continue;
    }
    try { clean[d.name] = coerceValue(d.name, spec, v); } catch (e) { errors.push(e.message); }
    if (spec.sensitive || d.sensitive) sensitive.add(d.name);
  }
  if (errors.length) throw unprocessable('invalid_variables', 'Template variables are invalid', errors);
  return { values: clean, sensitive };
}

function fill(str, values, { html }) {
  return String(str).replace(PLACEHOLDER, (_, name) => {
    const v = values[name];
    if (v === undefined || v === null) return '';
    if (name.endsWith('_html')) return html ? String(v) : '';
    return html ? escapeHtml(v) : String(v);
  });
}

/** Build the engine-provided variables from project branding. */
export function buildBuiltins({ project, email, unsubscribeUrl, now = new Date() }) {
  const b = project.branding || {};
  const supportEmail = b.support_email || project.reply_to || '';
  const logo = b.logo_url || '';
  const website = b.website_url || '';
  const color = b.primary_color || '#1A73E8';
  const supportHtml = supportEmail
    ? `<p style="margin:0 0 8px 0;font-size:13px;line-height:20px;color:#5f6368;">Need help? Contact us at <a href="mailto:${escapeHtml(supportEmail)}" style="color:${color};text-decoration:underline;">${escapeHtml(supportEmail)}</a>.</p>`
    : '';
  const logoHtml = logo
    ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(project.name)}" height="40" style="display:block;height:40px;border:0;outline:none;" />`
    : `<span style="font-size:22px;font-weight:700;color:#ffffff;letter-spacing:0.2px;">${escapeHtml(project.name)}</span>`;
  const unsubHtml = unsubscribeUrl
    ? `<p style="margin:8px 0 0 0;font-size:12px;line-height:18px;color:#80868b;">You are receiving this optional email from ${escapeHtml(project.name)}. <a href="${escapeHtml(unsubscribeUrl)}" style="color:#80868b;text-decoration:underline;">Unsubscribe</a>.</p>`
    : '';
  return {
    project_name: project.name,
    company_name: project.parent_org,
    email_address: email,
    support_email: supportEmail,
    website_url: website,
    current_year: String(now.getUTCFullYear()),
    brand_primary_color: color,
    brand_logo_url: logo,
    unsubscribe_url: unsubscribeUrl || '',
    support_block_text: supportEmail ? `Need help? Contact us at ${supportEmail}.` : '',
    unsubscribe_block_text: unsubscribeUrl ? `To stop receiving optional emails, unsubscribe: ${unsubscribeUrl}` : '',
    support_block_html: supportHtml,
    logo_block_html: logoHtml,
    unsubscribe_block_html: unsubHtml,
  };
}

export function renderVersion(version, values) {
  const subject = fill(version.subject, values, { html: false }).replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  const preview = escapeHtml(fill(version.preview_text || '', values, { html: false }));
  let html = fill(version.html_body, values, { html: true });
  if (preview) {
    // Hidden preheader text shown by inbox previews.
    html = html.replace(/<body([^>]*)>/i, `<body$1><div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;">${preview}</div>`);
  }
  const text = fill(version.text_body, values, { html: false });
  return { subject, html, text };
}

/** Sample values for previews and test sends only. Never used for real messages. */
export function sampleValues(declared) {
  const samples = { customer_name: 'Amina Wanjiru', recipient_name: 'Amina Wanjiru', order_reference: 'ORD-SAMPLE-1042', product_name: 'Sample Product', purchase_amount: '500', currency: 'KES',
    purchase_date: '2026-12-11', verification_code: '123456', verification_expiry: '10 minutes', appointment_date: '2026-12-15', appointment_time: '10:00',
    service_request_reference: 'SR-SAMPLE-77', quotation_reference: 'Q-SAMPLE-12', message: 'This is a sample message.', reason: 'Sample reason.', status: 'In progress' };
  const out = {};
  for (const d of declared) {
    const spec = variableSpec(d.name, [d.name]);
    out[d.name] = spec?.type === 'url' ? 'https://example.com/sample' : (samples[d.name] ?? `[${d.name}]`);
  }
  return out;
}
