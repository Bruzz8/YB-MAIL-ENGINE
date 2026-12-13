// Example client: a drop-in replacement for a Resend call in a backend such as HOW TO?.
// NOT applied to any repository. Copy it in yourself after the engine is live.
// Env: YB_MAIL_URL (e.g. https://mail.example.com), YB_MAIL_API_KEY (project key, server-side only).
// Node 18+ (global fetch). The engine only sends mail: it never approves, verifies payments or grants access.

const BASE = (process.env.YB_MAIL_URL || '').replace(/\/+$/, '');
const KEY = process.env.YB_MAIL_API_KEY || '';

export async function sendMail({ eventType, template, to, name, variables, idempotencyKey, locale, priority = 'normal', businessRef }) {
  if (!BASE || !KEY) throw new Error('YB_MAIL_URL and YB_MAIL_API_KEY must be set');
  const res = await fetch(`${BASE}/api/v1/emails/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      event_type: eventType, template, locale,
      recipient: { email: to, name },
      variables, idempotency_key: idempotencyKey, priority, business_ref: businessRef,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 202 || res.status === 200) return body; // 200 = safe duplicate of an earlier request
  const err = new Error(body?.error?.message || `Mail engine returned ${res.status}`);
  err.status = res.status; err.code = body?.error?.code;
  throw err;
}

// Purchase recovery code. Derive the idempotency key from YOUR recovery-request id, so a retry
// after a timeout can never send a second code. Never log `code`.
export function sendRecoveryCode({ requestId, email, name, code, expiryText = '10 minutes', locale }) {
  return sendMail({
    eventType: 'purchase_recovery_code', template: 'purchase-recovery', to: email, name, locale,
    variables: { customer_name: name, verification_code: code, verification_expiry: expiryText },
    idempotencyKey: `recovery-${requestId}`, priority: 'critical', businessRef: String(requestId),
  });
}
