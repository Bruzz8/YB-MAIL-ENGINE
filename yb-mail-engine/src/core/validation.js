import { badRequest } from './errors.js';

const CONTROL = /[\u0000-\u001f\u007f]/;
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function normalizeEmail(raw, field = 'email') {
  if (typeof raw !== 'string') throw badRequest('invalid_email', `${field} must be a string`);
  const e = raw.trim();
  if (e.length > 254 || e.length < 6 || CONTROL.test(e) || /[<>,;\s"]/.test(e) || !EMAIL_RE.test(e)) {
    throw badRequest('invalid_email', `${field} is not a valid email address`);
  }
  const [local, domain] = e.split('@');
  if (local.length > 64) throw badRequest('invalid_email', `${field} is not a valid email address`);
  return `${local}@${domain.toLowerCase()}`;
}

export function cleanName(raw, max = 120) {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string') throw badRequest('invalid_name', 'name must be a string');
  const s = raw.replace(CONTROL, ' ').replace(/[<>"]/g, '').trim();
  return s ? s.slice(0, max) : null;
}

export function assertLocale(l) {
  if (typeof l !== 'string' || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(l)) throw badRequest('invalid_locale', 'locale must look like "en" or "sw-KE"');
  return l;
}

export function assertIdempotencyKey(k) {
  if (typeof k !== 'string' || !/^[A-Za-z0-9_.:@-]{8,128}$/.test(k)) {
    throw badRequest('invalid_idempotency_key', 'idempotency_key must be 8-128 characters: letters, digits and _ . : @ -');
  }
  return k;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function assertUuid(v, field = 'id') {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw badRequest('invalid_id', `${field} is not a valid id`);
  return v;
}

export function assertHttpUrl(v, { https = false, field = 'url' } = {}) {
  if (typeof v !== 'string' || v.length > 2000 || CONTROL.test(v)) throw badRequest('invalid_url', `${field} is not a valid URL`);
  let u;
  try { u = new URL(v); } catch { throw badRequest('invalid_url', `${field} is not a valid URL`); }
  if (!(u.protocol === 'https:' || (!https && u.protocol === 'http:'))) throw badRequest('invalid_url', `${field} must use ${https ? 'https' : 'http or https'}`);
  if (u.username || u.password) throw badRequest('invalid_url', `${field} must not contain credentials`);
  return u.toString();
}

export function assertHexColor(v, field = 'color') {
  if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) throw badRequest('invalid_color', `${field} must look like #1A73E8`);
  return v;
}

export function assertEnum(v, allowed, field) {
  if (!allowed.includes(v)) throw badRequest('invalid_value', `${field} must be one of: ${allowed.join(', ')}`);
  return v;
}

export function assertInt(v, { min = 0, max = 1e9, field = 'value' } = {}) {
  if (!Number.isInteger(v) || v < min || v > max) throw badRequest('invalid_number', `${field} must be an integer between ${min} and ${max}`);
  return v;
}

export function assertObject(v, field = 'body') {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest('invalid_body', `${field} must be a JSON object`);
  return v;
}

export function emailDomain(e) {
  return e.split('@')[1].toLowerCase();
}

export function clampPage(q) {
  const limit = Math.min(Math.max(Number.parseInt(q.limit ?? '25', 10) || 25, 1), 100);
  const offset = Math.max(Number.parseInt(q.offset ?? '0', 10) || 0, 0);
  return { limit, offset };
}
