// Central configuration. Every secret comes from environment variables (see .env.example).
// Nothing here is ever sent to the frontend or returned by an API.
const int = (v, d) => (v === undefined || v === '' ? d : Number.parseInt(v, 10));
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));

export function loadConfig(env = process.env, overrides = {}) {
  const production = (env.NODE_ENV || 'development') === 'production';
  const cfg = {
    env: env.NODE_ENV || 'development',
    production,
    port: int(env.PORT, 8080),
    publicBaseUrl: (env.PUBLIC_BASE_URL || `http://localhost:${int(env.PORT, 8080)}`).replace(/\/$/, ''),
    databaseUrl: env.DATABASE_URL,
    encryptionKey: env.MAIL_ENCRYPTION_KEY,        // base64, 32 bytes. Encrypts queued message payloads.
    apiKeyPepper: env.API_KEY_PEPPER,              // HMAC pepper for project API key hashes.
    unsubscribeSecret: env.UNSUBSCRIBE_SECRET,     // HMAC secret for unsubscribe links.
    trustProxy: bool(env.TRUST_PROXY, production),
    cookieSecure: bool(env.COOKIE_SECURE, production),
    adminSessionHours: int(env.ADMIN_SESSION_HOURS, 8),
    mailjet: {
      apiKey: env.MAILJET_API_KEY,
      secretKey: env.MAILJET_SECRET_KEY,
      defaultFromEmail: env.MAILJET_DEFAULT_FROM_EMAIL,
      defaultFromName: env.MAILJET_DEFAULT_FROM_NAME || 'YB TECH COMPANY',
      baseUrl: env.MAILJET_BASE_URL || 'https://api.mailjet.com',
      timeoutMs: int(env.MAILJET_TIMEOUT_MS, 15000),
    },
    webhook: {
      basicUser: env.WEBHOOK_BASIC_USER,
      basicPass: env.WEBHOOK_BASIC_PASS,
    },
    worker: {
      embedded: bool(env.RUN_EMBEDDED_WORKER, true),
      concurrency: int(env.WORKER_CONCURRENCY, 3),
      pollMs: int(env.WORKER_POLL_MS, 2000),
      lockSeconds: int(env.WORKER_LOCK_SECONDS, 120),
      // Seconds between retries: 1 min, 5 min, 15 min, 1 h, 6 h  (then dead-letter).
      retryScheduleSeconds: (env.RETRY_SCHEDULE_SECONDS || '60,300,900,3600,21600').split(',').map((s) => Number(s.trim())),
      jitter: bool(env.RETRY_JITTER, true),
      defaultExpirySeconds: int(env.DEFAULT_MESSAGE_EXPIRY_SECONDS, 86400),
    },
    limits: {
      bodyBytes: int(env.MAX_BODY_BYTES, 256 * 1024),
      bulkMax: int(env.BULK_MAX, 100),
      adminLoginMaxFailures: int(env.ADMIN_LOGIN_MAX_FAILURES, 5),
      adminLockMinutes: int(env.ADMIN_LOCK_MINUTES, 15),
      deadLetterRetentionDays: int(env.DEAD_LETTER_RETENTION_DAYS, 7),
    },
    ...overrides,
  };
  return cfg;
}

/** Throws a readable error if required secrets are missing or weak. Called at startup. */
export function assertConfig(cfg) {
  const problems = [];
  if (!cfg.databaseUrl) problems.push('DATABASE_URL is required');
  const keyOk = (() => { try { return Buffer.from(cfg.encryptionKey || '', 'base64').length === 32; } catch { return false; } })();
  if (!keyOk) problems.push('MAIL_ENCRYPTION_KEY must be 32 random bytes, base64-encoded (generate: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))")');
  if (!cfg.apiKeyPepper || cfg.apiKeyPepper.length < 24) problems.push('API_KEY_PEPPER must be at least 24 characters');
  if (!cfg.unsubscribeSecret || cfg.unsubscribeSecret.length < 24) problems.push('UNSUBSCRIBE_SECRET must be at least 24 characters');
  if (cfg.production && !/^https:\/\//.test(cfg.publicBaseUrl)) problems.push('PUBLIC_BASE_URL must be https in production');
  if (problems.length) throw new Error('Invalid configuration:\n - ' + problems.join('\n - '));
}

export function mailjetConfigured(cfg) {
  const m = cfg.mailjet;
  return Boolean(m.apiKey && m.secretKey && m.defaultFromEmail);
}
