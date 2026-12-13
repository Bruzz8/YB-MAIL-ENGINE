// Structured JSON logger with automatic redaction of secrets, codes and email addresses.
const SENSITIVE_KEY = /(secret|password|passwd|token|api[_-]?key|authorization|cookie|code|pepper|hash|payload|html|body)/i;
const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

export function maskEmail(s) {
  return typeof s === 'string' ? s.replace(EMAIL, '$1***@$2') : s;
}

export function redact(value, depth = 0) {
  if (value == null) return value;
  if (typeof value === 'string') return maskEmail(value);
  if (typeof value !== 'object') return value;
  if (depth > 5) return '[depth]';
  if (value instanceof Error) return { name: value.name, message: maskEmail(value.message) };
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : redact(v, depth + 1);
  return out;
}

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger({ level = process.env.LOG_LEVEL || 'info', sink = (line) => process.stdout.write(line + '\n') } = {}) {
  const min = LEVELS[level] ?? 20;
  const emit = (lvl, msg, fields) => {
    if (LEVELS[lvl] < min) return;
    sink(JSON.stringify({ t: new Date().toISOString(), level: lvl, msg: maskEmail(String(msg)), ...(fields ? redact(fields) : {}) }));
  };
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
  };
}
