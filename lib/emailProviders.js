'use strict';
// Modular Email Provider Adapter Layer (Resend primary + future provider extensible).
const MP = require('./mainpanel');

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,120}\.[^\s@]{2,24}$/;

function resolveResendBaseUrl() {
  const c = MP.getContract();
  if (c && c.override && c.resendApi) return String(c.resendApi).replace(/\/+$/, '');
  return 'https://api.resend.com';
}

function safeErrorText(raw) {
  return String(raw || 'Provider request failed')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/re_[A-Za-z0-9_-]{8,}/gi, '[redacted-key]')
    .slice(0, 220);
}

const ResendAdapter = {
  id: 'resend',
  name: 'Resend',

  validateConfig(cfg = {}) {
    const apiKey = String(cfg.apiKey || '').trim();
    const fromEmail = String(cfg.fromEmail || cfg.from || '').trim();
    const errors = [];
    if (!apiKey) errors.push('Missing RESEND_API_KEY.');
    else if (/\s/.test(apiKey) || apiKey.length < 8) errors.push('RESEND_API_KEY format looks invalid.');
    if (!fromEmail || !EMAIL_RE.test(fromEmail)) errors.push('Sender address (EMAIL_FROM) must be a valid email address.');
    const domain = fromEmail.includes('@') ? fromEmail.split('@')[1].toLowerCase() : '';
    return { valid: errors.length === 0, errors, domain, fromEmail };
  },

  async send(msg, cfg = {}) {
    const v = this.validateConfig(cfg);
    if (!v.valid) {
      return {
        ok: false,
        skipped: true,
        retryable: false,
        status: 'FAILED',
        httpStatus: null,
        error: v.errors[0] || 'Resend not configured.',
      };
    }

    const fromFormatted = cfg.fromName
      ? `${String(cfg.fromName).replace(/[<>\r\n"]/g, '').trim()} <${v.fromEmail}>`
      : v.fromEmail;

    const payload = {
      from: fromFormatted,
      to: [msg.to],
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
    };
    if (msg.replyTo && EMAIL_RE.test(msg.replyTo)) {
      payload.reply_to = msg.replyTo;
    }

    const base = resolveResendBaseUrl();
    try {
      const res = await fetch(`${base}/emails`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });

      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        return {
          ok: true,
          skipped: false,
          retryable: false,
          status: 'SENT',
          httpStatus: res.status,
          id: body && body.id ? String(body.id) : '',
        };
      }

      const retryAfterSec = parseInt(res.headers.get('retry-after') || '', 10);
      const retryable = res.status === 429 || res.status >= 500;
      const errMsg = body && body.message
        ? `Resend HTTP ${res.status}: ${safeErrorText(body.message)}`
        : `Resend HTTP ${res.status}`;
      return {
        ok: false,
        skipped: false,
        retryable,
        status: 'FAILED',
        httpStatus: res.status,
        retryAfterMs: Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : null,
        error: errMsg,
      };
    } catch (e) {
      return {
        ok: false,
        skipped: false,
        retryable: true,
        status: 'FAILED',
        httpStatus: null,
        error: safeErrorText((e && e.message) || 'Network request to Resend failed'),
      };
    }
  },

  async testConnection(cfg = {}) {
    const v = this.validateConfig(cfg);
    if (!v.valid) {
      return {
        connected: false,
        configured: false,
        domainStatus: 'NOT_CONFIGURED',
        senderDomain: v.domain || '',
        error: v.errors.join(' '),
        checkedAt: Date.now(),
      };
    }

    const base = resolveResendBaseUrl();
    try {
      const res = await fetch(`${base}/domains`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(8000),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          connected: false,
          configured: true,
          domainStatus: 'UNKNOWN',
          senderDomain: v.domain,
          httpStatus: res.status,
          error: body && body.message ? `Resend HTTP ${res.status}: ${safeErrorText(body.message)}` : `Resend HTTP ${res.status}`,
          checkedAt: Date.now(),
        };
      }
      const list = Array.isArray(body && body.data) ? body.data : [];
      const matched = list.find((d) => String((d && d.name) || '').toLowerCase() === v.domain);
      const rawDomainStatus = matched && matched.status ? String(matched.status).toUpperCase() : 'UNLISTED';
      return {
        connected: true,
        configured: true,
        domainStatus: rawDomainStatus,
        senderDomain: v.domain,
        totalDomains: list.length,
        httpStatus: res.status,
        error: matched ? '' : `Sender domain "${v.domain}" is not listed in your Resend domains yet.`,
        checkedAt: Date.now(),
      };
    } catch (e) {
      return {
        connected: false,
        configured: true,
        domainStatus: 'UNKNOWN',
        senderDomain: v.domain,
        httpStatus: null,
        error: safeErrorText((e && e.message) || 'Could not reach Resend API'),
        checkedAt: Date.now(),
      };
    }
  },
};

const ADAPTERS = {
  resend: ResendAdapter,
};

function getAdapter(id = 'resend') {
  return ADAPTERS[String(id || 'resend').toLowerCase()] || null;
}

function listAdapters() {
  return Object.values(ADAPTERS).map((a) => ({ id: a.id, name: a.name }));
}

module.exports = { EMAIL_RE, ResendAdapter, getAdapter, listAdapters, safeErrorText };
