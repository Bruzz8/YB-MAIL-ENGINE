import {
  randomBytes, createHash, createHmac, timingSafeEqual, scrypt as scryptCb,
  createCipheriv, createDecipheriv,
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256Hex = (s) => createHash('sha256').update(s).digest('hex');
export const hmacHex = (secret, data) => createHmac('sha256', secret).update(data).digest('hex');

export function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) {
    // Still do a comparison so timing does not reveal the length difference.
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}

// ---- Project API keys:  ybk.<12 hex prefix>.<43 char secret> -------------------------------
export function generateApiKey(pepper) {
  const prefix = randomBytes(6).toString('hex');
  const secret = randomToken(32);
  return { key: `ybk.${prefix}.${secret}`, prefix, hash: hmacHex(pepper, secret) };
}

export function parseApiKey(raw) {
  if (typeof raw !== 'string' || raw.length > 128) return null;
  const m = /^ybk\.([0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/.exec(raw);
  return m ? { prefix: m[1], secret: m[2] } : null;
}

export const hashApiSecret = (pepper, secret) => hmacHex(pepper, secret);

// ---- Admin passwords (scrypt) -------------------------------------------------------------------
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const dk = await scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${dk.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [alg, N, r, p, saltB64, hashB64] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const dk = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
    return timingSafeEqual(dk, expected);
  } catch {
    return false;
  }
}

export function passwordProblems(pw) {
  const problems = [];
  if (typeof pw !== 'string' || pw.length < 12) problems.push('at least 12 characters');
  if (typeof pw === 'string' && pw.length > 200) problems.push('at most 200 characters');
  if (typeof pw === 'string' && !(/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /\d/.test(pw))) problems.push('upper-case, lower-case and a digit');
  return problems;
}

// ---- Payload encryption (AES-256-GCM) -----------------------------------------------------------
// Format: v1.<iv>.<tag>.<ciphertext>  (all base64url). Rotating MAIL_ENCRYPTION_KEY requires the
// queue to be drained first (documented in BACKUP_RECOVERY.md) because old payloads are single-key.
export function makeCipher(keyB64) {
  const key = Buffer.from(keyB64, 'base64');
  if (key.length !== 32) throw new Error('encryption key must be 32 bytes');
  return {
    encrypt(obj) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
      return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
    },
    decrypt(str) {
      const [v, iv, tag, ct] = String(str).split('.');
      if (v !== 'v1') throw new Error('unknown payload version');
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      d.setAuthTag(Buffer.from(tag, 'base64url'));
      const pt = Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]);
      return JSON.parse(pt.toString('utf8'));
    },
  };
}

// ---- Unsubscribe links ----------------------------------------------------------------------------
export function signUnsubscribe(secret, projectId, email) {
  const payload = Buffer.from(JSON.stringify({ p: projectId, e: email.toLowerCase() })).toString('base64url');
  return `${payload}.${hmacHex(secret, payload).slice(0, 40)}`;
}

export function verifyUnsubscribe(secret, token) {
  const [payload, sig] = String(token).split('.');
  if (!payload || !sig || !safeEqual(sig, hmacHex(secret, payload).slice(0, 40))) return null;
  try {
    const { p, e } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof p === 'string' && typeof e === 'string' ? { projectId: p, email: e } : null;
  } catch {
    return null;
  }
}
