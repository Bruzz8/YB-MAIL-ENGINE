// Mailjet adapter - uses ONLY the official Mailjet Send API v3.1 (POST /v3.1/send) and the
// official REST resources (/v3/REST/...). Everything provider-specific stays in this file; the
// rest of the engine talks to the generic adapter interface (see providers/index.js).
//
// send() never throws for provider problems. It returns a classified result:
//   { ok: true,  providerMessageId, httpStatus }
//   { ok: false, kind: 'temporary' | 'permanent' | 'config' | 'ambiguous', errorClass, message, httpStatus }
// 'ambiguous' means the request MAY have reached Mailjet (timeout, reset, 5xx). Those are
// reconciled by looking the message up by CustomID before anything is ever sent again.
import { maskEmail } from '../core/logger.js';
import { parseJsonKeepIds } from '../core/json.js';

const SAFE_CONNECT_ERRORS = new Set(['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

const clean = (s) => maskEmail(String(s ?? '')).replace(/\s+/g, ' ').slice(0, 300);

export function createMailjetAdapter(cfg, { fetchImpl = globalThis.fetch } = {}) {
  const m = cfg.mailjet;
  const auth = () => `Basic ${Buffer.from(`${m.apiKey}:${m.secretKey}`).toString('base64')}`;

  async function call(path, { method = 'GET', body } = {}) {
    return fetchImpl(`${m.baseUrl}${path}`, {
      method,
      headers: { Authorization: auth(), 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'yb-mail-engine/0.1' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(m.timeoutMs),
    });
  }

  async function readJson(res) {
    try { return parseJsonKeepIds(await res.text()); } catch { return null; }
  }

  return {
    name: 'mailjet',
    isConfigured: () => Boolean(m.apiKey && m.secretKey && m.defaultFromEmail),

    async send(msg) {
      const message = {
        From: { Email: msg.from.email || m.defaultFromEmail, Name: msg.from.name || m.defaultFromName },
        To: [{ Email: msg.to.email, ...(msg.to.name ? { Name: msg.to.name } : {}) }],
        Subject: msg.subject,
        TextPart: msg.text,
        HTMLPart: msg.html,
        CustomID: msg.customId,                 // our message id: used for reconciliation
        TrackOpens: 'disabled',                  // no tracking pixels or rewritten links in transactional mail
        TrackClicks: 'disabled',
      };
      if (msg.replyTo) message.ReplyTo = { Email: msg.replyTo };
      if (msg.headers && Object.keys(msg.headers).length) message.Headers = msg.headers;

      let res;
      try {
        res = await call('/v3.1/send', { method: 'POST', body: { Messages: [message] } });
      } catch (e) {
        const code = e?.cause?.code || e?.code || e?.name;
        if (SAFE_CONNECT_ERRORS.has(code)) return { ok: false, kind: 'temporary', errorClass: 'network_connect', message: clean(`cannot reach provider (${code})`) };
        // Timeout / reset after the request may have been sent: we cannot know if Mailjet accepted it.
        return { ok: false, kind: 'ambiguous', errorClass: 'network_timeout', message: clean(`no response from provider (${code})`) };
      }
      const data = await readJson(res);
      const first = data?.Messages?.[0];

      if (res.ok && first?.Status === 'success') {
        const id = first.To?.[0]?.MessageID ?? first.To?.[0]?.MessageUUID;
        return { ok: true, providerMessageId: id != null ? String(id) : null, httpStatus: res.status };
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, kind: 'config', errorClass: 'provider_auth', message: 'Mailjet rejected the API credentials', httpStatus: res.status };
      }
      if (res.status === 429) return { ok: false, kind: 'temporary', errorClass: 'provider_rate_limited', message: 'Mailjet rate limit', httpStatus: 429 };
      if (res.status >= 500) return { ok: false, kind: 'ambiguous', errorClass: 'provider_unavailable', message: clean(`Mailjet server error ${res.status}`), httpStatus: res.status };

      // 4xx / per-message error: classify by what the error relates to.
      const err = first?.Errors?.[0] ?? null;
      const related = (err?.ErrorRelatedTo || []).map((x) => String(x).toLowerCase());
      const text = clean(err?.ErrorMessage || data?.ErrorMessage || `Mailjet responded ${res.status}`);
      if (related.some((r) => r.includes('from') || r.includes('sender'))) return { ok: false, kind: 'config', errorClass: 'sender_not_verified', message: text, httpStatus: res.status };
      if (related.some((r) => r.includes('to') || r.includes('recipient'))) return { ok: false, kind: 'permanent', errorClass: 'invalid_recipient', message: text, httpStatus: res.status };
      return { ok: false, kind: 'permanent', errorClass: 'provider_rejected', message: text, httpStatus: res.status };
    },

    /** Has Mailjet already accepted a message with this CustomID? Throws if the answer is unknown. */
    async lookupByCustomId(customId) {
      const res = await call(`/v3/REST/message?CustomID=${encodeURIComponent(customId)}&Limit=1`);
      if (res.status === 404) return { found: false };
      if (!res.ok) throw new Error(`lookup failed with HTTP ${res.status}`);
      const data = await readJson(res);
      const hit = data?.Data?.[0];
      return hit ? { found: true, providerMessageId: String(hit.ID) } : { found: false };
    },

    /** Authenticates and returns the sender identities Mailjet knows, with Mailjet's own status text. */
    async healthCheck() {
      try {
        const res = await call('/v3/REST/sender?Limit=100');
        if (res.status === 401 || res.status === 403) return { ok: false, status: 'auth_failed', detail: 'Mailjet rejected the API credentials' };
        if (!res.ok) return { ok: false, status: 'degraded', detail: `Mailjet responded ${res.status}` };
        const data = await readJson(res);
        const senders = (data?.Data || []).map((s) => ({ email: s.Email, status: s.Status }));
        return { ok: true, status: 'healthy', detail: 'Authenticated', senders };
      } catch (e) {
        return { ok: false, status: 'degraded', detail: clean(`cannot reach Mailjet (${e?.cause?.code || e?.name})`) };
      }
    },
  };
}
