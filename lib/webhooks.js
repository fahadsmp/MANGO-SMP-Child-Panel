'use strict';
// Discord Webhook routing, SSRF-safe validation, secret masking, retry/backoff/429 handling, and 90-day history.
const crypto = require('crypto');
const db = require('./db');
const S = require('./secure');
const MP = require('./mainpanel');
const { HttpError } = S;

const RETENTION_DAYS = 90;
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;

const CHANNELS = {
  maintenance: {
    key: 'maintenance',
    label: '#maintenance-logs',
    category: 'MAINTENANCE',
    envVar: 'DISCORD_MAINTENANCE_WEBHOOK_URL',
    settingKey: 'discord_webhook_maintenance',
    description: 'Maintenance enabled/disabled, scheduled notices, start/completion, and major progress milestones.',
  },
  store: {
    key: 'store',
    label: '#store-notifications',
    category: 'STORE',
    envVar: 'DISCORD_STORE_WEBHOOK_URL',
    settingKey: 'discord_webhook_store',
    description: 'New Notify Me subscribers and important store announcements.',
  },
  security: {
    key: 'security',
    label: '#security-alerts',
    category: 'SECURITY',
    envVar: 'DISCORD_SECURITY_WEBHOOK_URL',
    settingKey: 'discord_webhook_security',
    description: 'Emergency lockdowns, suspicious activity, and critical security alerts.',
  },
  system: {
    key: 'system',
    label: '#system-activity',
    category: 'SYSTEM',
    envVar: 'DISCORD_SYSTEM_WEBHOOK_URL',
    settingKey: 'discord_webhook_system',
    description: 'Important backend events, system health alerts, and critical operational errors.',
  },
};

const CHANNEL_KEYS = Object.keys(CHANNELS);
const DISCORD_HOSTS = new Set(['discord.com', 'ptb.discord.com', 'canary.discord.com', 'discordapp.com']);
const WEBHOOK_PATH_RE = /^\/api\/(?:v\d+\/)?webhooks\/(\d{15,25})\/([A-Za-z0-9._-]{20,120})\/?$/;

function ensureChannelRows() {
  const now = Date.now();
  for (const key of CHANNEL_KEYS) {
    db.run(
      'INSERT OR IGNORE INTO discord_notification_channels(channel_key,enabled,last_status,last_retry_count,last_error,updated_at) VALUES (?,1,\'IDLE\',0,\'\',?)',
      key, now,
    );
  }
}

function assertChannelKey(key) {
  const k = String(key || '').trim().toLowerCase();
  if (!CHANNELS[k]) throw new HttpError(400, 'invalid_channel', 'Unknown Discord notification channel.');
  return k;
}

/** Strict SSRF-safe validation: only HTTPS URLs on official Discord webhook hosts & exact webhook path format. */
function validateWebhookUrl(raw) {
  const s = S.cleanStr(raw, 400, { allowEmpty: false, name: 'Discord webhook URL' });
  let u;
  try { u = new URL(s); } catch (_) { throw new HttpError(400, 'invalid_webhook_url', 'Invalid Discord webhook URL format.'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) {
    throw new HttpError(400, 'invalid_webhook_url', 'Webhook URL must be a standard https:// Discord webhook URL.');
  }
  if (!DISCORD_HOSTS.has(u.hostname.toLowerCase())) {
    throw new HttpError(400, 'invalid_webhook_url', 'Webhook host must be an official Discord domain (discord.com / discordapp.com).');
  }
  if (!WEBHOOK_PATH_RE.test(u.pathname) || u.search || u.hash) {
    throw new HttpError(400, 'invalid_webhook_url', 'URL must match https://discord.com/api/webhooks/<id>/<token>.');
  }
  return `https://${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
}

function maskWebhookUrl(raw) {
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const m = u.pathname.match(WEBHOOK_PATH_RE);
    if (!m) return 'https://discord.com/api/webhooks/••••/••••';
    const idTail = m[1].slice(-4);
    const tokTail = m[2].slice(-4);
    return `https://${u.hostname}/api/webhooks/••••${idTail}/••••••••${tokTail}`;
  } catch (_) {
    return '••••';
  }
}

function sanitizeError(errOrMsg, rawUrl) {
  let msg = typeof errOrMsg === 'string' ? errOrMsg : (errOrMsg && errOrMsg.message) || 'Delivery failed';
  if (rawUrl) msg = msg.split(rawUrl).join('[redacted-webhook]');
  msg = msg.replace(/https?:\/\/[^\s]*webhooks\/[^\s]*/gi, '[redacted-webhook]');
  return String(msg).slice(0, 260);
}

/** Resolves effective webhook URL (admin encrypted setting or ENV) safely. Never expose return value to UI. */
function resolveWebhook(channelKey) {
  const meta = CHANNELS[assertChannelKey(channelKey)];
  const saved = S.getSetting(meta.settingKey);
  if (saved && saved.trim()) {
    try {
      const normalized = validateWebhookUrl(saved);
      return { configured: true, valid: true, source: 'saved', url: normalized, maskedUrl: maskWebhookUrl(normalized) };
    } catch (_) {
      return { configured: true, valid: false, source: 'saved', url: null, maskedUrl: 'Invalid saved URL' };
    }
  }
  const envVal = String(process.env[meta.envVar] || '').trim();
  if (envVal) {
    try {
      const normalized = validateWebhookUrl(envVal);
      return { configured: true, valid: true, source: 'env', url: normalized, maskedUrl: maskWebhookUrl(normalized) };
    } catch (_) {
      return { configured: true, valid: false, source: 'env', url: null, maskedUrl: `Invalid ${meta.envVar}` };
    }
  }
  return { configured: false, valid: false, source: 'none', url: null, maskedUrl: '' };
}

function toTransportUrl(validDiscordUrl) {
  const c = MP.getContract();
  if (c && c.override && c.discord && c.discord.webhookBase) {
    const u = new URL(validDiscordUrl);
    return String(c.discord.webhookBase).replace(/\/+$/, '') + u.pathname;
  }
  return validDiscordUrl;
}

function setChannelWebhook(channelKey, rawUrl, adminEmail, req) {
  const key = assertChannelKey(channelKey);
  ensureChannelRows();
  if (rawUrl === null || rawUrl === undefined || String(rawUrl).trim() === '') {
    S.setSetting(CHANNELS[key].settingKey, null);
    S.audit(adminEmail, 'discord_webhook.clear', { channel: key }, req);
    return getChannelView(key);
  }
  const clean = validateWebhookUrl(rawUrl);
  S.setSetting(CHANNELS[key].settingKey, clean);
  db.run('UPDATE discord_notification_channels SET last_error = \'\', updated_at = ? WHERE channel_key = ?', Date.now(), key);
  S.audit(adminEmail, 'discord_webhook.update', { channel: key, masked: maskWebhookUrl(clean) }, req);
  return getChannelView(key);
}

function setChannelEnabled(channelKey, enabled, adminEmail, req) {
  const key = assertChannelKey(channelKey);
  ensureChannelRows();
  const on = enabled ? 1 : 0;
  db.run('UPDATE discord_notification_channels SET enabled = ?, updated_at = ? WHERE channel_key = ?', on, Date.now(), key);
  S.audit(adminEmail, 'discord_webhook.toggle', { channel: key, enabled: !!on }, req);
  return getChannelView(key);
}

function getChannelView(channelKey) {
  ensureChannelRows();
  const key = assertChannelKey(channelKey);
  const meta = CHANNELS[key];
  const row = db.get('SELECT * FROM discord_notification_channels WHERE channel_key = ?', key);
  const resolved = resolveWebhook(key);
  return {
    key,
    name: meta.label,
    category: meta.category,
    envVar: meta.envVar,
    description: meta.description,
    enabled: !!row.enabled,
    configured: resolved.configured && resolved.valid,
    hasInvalidConfig: resolved.configured && !resolved.valid,
    source: resolved.source,
    maskedUrl: resolved.maskedUrl,
    deliveryStatus: row.last_status,
    retryCount: row.last_retry_count,
    lastError: row.last_error || '',
    lastSuccessAt: row.last_success_at || null,
    lastFailureAt: row.last_failure_at || null,
    updatedAt: row.updated_at,
  };
}

function getWebhookOverview() {
  ensureChannelRows();
  pruneExpiredHistory();
  const channels = CHANNEL_KEYS.map(getChannelView);
  const stats = db.get(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'DELIVERED' THEN 1 ELSE 0 END) AS delivered,
      SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status IN ('PENDING','RETRYING') THEN 1 ELSE 0 END) AS inFlight
    FROM discord_notifications
  `);
  const configuredCount = channels.filter((c) => c.configured).length;
  const enabledCount = channels.filter((c) => c.configured && c.enabled).length;
  return {
    connected: channels.some((c) => c.deliveryStatus === 'DELIVERED' && c.configured),
    configuredCount,
    enabledCount,
    totalChannels: channels.length,
    retentionDays: RETENTION_DAYS,
    stats: {
      total: stats.total || 0,
      delivered: stats.delivered || 0,
      failed: stats.failed || 0,
      inFlight: stats.inFlight || 0,
    },
    channels,
  };
}

function pruneExpiredHistory(now = Date.now()) {
  const res = db.run('DELETE FROM discord_notifications WHERE expires_at <= ?', now);
  return res.changes || 0;
}

function listHistory({ filter = 'all', limit = 100 } = {}) {
  pruneExpiredHistory();
  const lim = Math.min(Math.max(1, parseInt(limit, 10) || 100), 300);
  const f = String(filter || 'all').toLowerCase();
  const where = [];
  const params = [];
  if (f === 'successful' || f === 'delivered') {
    where.push('status = ?');
    params.push('DELIVERED');
  } else if (f === 'failed') {
    where.push('status = ?');
    params.push('FAILED');
  } else if (['maintenance', 'store', 'security', 'system'].includes(f)) {
    where.push('channel_key = ?');
    params.push(f);
  }
  const sql = `SELECT event_id, event_type, event_category, channel_key, title, description, status, retry_count, http_status, error_message, created_at, delivered_at, expires_at
    FROM discord_notifications ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY created_at DESC, id DESC LIMIT ?`;
  params.push(lim);
  return db.all(sql, ...params).map((r) => ({
    eventId: r.event_id,
    eventType: r.event_type,
    category: r.event_category,
    channel: r.channel_key,
    channelName: (CHANNELS[r.channel_key] && CHANNELS[r.channel_key].label) || r.channel_key,
    title: r.title,
    description: r.description,
    status: r.status,
    retryCount: r.retry_count,
    httpStatus: r.http_status,
    error: r.error_message || '',
    createdAt: r.created_at,
    deliveredAt: r.delivered_at || null,
    expiresAt: r.expires_at,
  }));
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseRetryAfterMs(res, jsonBody, fallbackMs) {
  const hdr = res.headers && res.headers.get && res.headers.get('retry-after');
  let ms = 0;
  if (hdr) {
    const secs = Number(hdr);
    if (Number.isFinite(secs) && secs >= 0) ms = Math.ceil(secs * 1000);
  } else if (jsonBody && Number.isFinite(Number(jsonBody.retry_after))) {
    const ra = Number(jsonBody.retry_after);
    ms = ra > 100 ? Math.ceil(ra) : Math.ceil(ra * 1000);
  }
  if (!ms || ms < 50) return fallbackMs;
  return Math.min(ms, 15000);
}

/**
 * Executes Discord webhook POST with exponential backoff + 429 rate-limit handling.
 * Never claims DELIVERED unless Discord returns HTTP 2xx. Never stores or logs secret URLs.
 */
async function deliverWebhookEvent(eventId, channelKey, payload, opts = {}) {
  const key = assertChannelKey(channelKey);
  ensureChannelRows();
  const resolved = resolveWebhook(key);
  if (!resolved.configured || !resolved.valid) {
    const errMsg = resolved.hasInvalidConfig
      ? `Invalid Discord webhook configured for ${CHANNELS[key].label}.`
      : `Webhook not configured (${CHANNELS[key].envVar}).`;
    const now = Date.now();
    db.run(
      'UPDATE discord_notifications SET status = \'FAILED\', error_message = ? WHERE event_id = ?',
      errMsg, eventId,
    );
    db.run(
      'UPDATE discord_notification_channels SET last_status = \'FAILED\', last_error = ?, last_failure_at = ?, updated_at = ? WHERE channel_key = ?',
      errMsg, now, now, key,
    );
    return { delivered: false, status: 'FAILED', retryCount: 0, error: errMsg, httpStatus: null };
  }

  const maxRetries = Number.isInteger(opts.maxRetries) ? opts.maxRetries : 3;
  const baseDelayMs = Number.isFinite(opts.baseDelayMs)
    ? opts.baseDelayMs
    : (Number(process.env.WEBHOOK_RETRY_BASE_MS) || 500);
  const timeoutMs = Number.isFinite(opts.timeoutMs)
    ? opts.timeoutMs
    : (Number(process.env.WEBHOOK_TIMEOUT_MS) || 8000);

  const targetUrl = toTransportUrl(resolved.url);
  const body = JSON.stringify(payload);
  let lastError = 'Delivery failed';
  let lastHttpStatus = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastHttpStatus = res.status;

      if (res.status >= 200 && res.status < 300) {
        const now = Date.now();
        db.run(
          'UPDATE discord_notifications SET status = \'DELIVERED\', retry_count = ?, http_status = ?, error_message = \'\', delivered_at = ? WHERE event_id = ?',
          attempt, res.status, now, eventId,
        );
        db.run(
          'UPDATE discord_notification_channels SET last_status = \'DELIVERED\', last_retry_count = ?, last_error = \'\', last_success_at = ?, updated_at = ? WHERE channel_key = ?',
          attempt, now, now, key,
        );
        return { delivered: true, status: 'DELIVERED', retryCount: attempt, httpStatus: res.status, error: '' };
      }

      const jsonErr = await res.json().catch(() => null);
      const safeDetail = jsonErr && jsonErr.message ? `: ${String(jsonErr.message).slice(0, 120)}` : '';
      lastError = sanitizeError(`Discord returned HTTP ${res.status}${safeDetail}`, targetUrl);

      const retryable = res.status === 429 || res.status === 408 || res.status >= 500;
      if (!retryable || attempt >= maxRetries) {
        break;
      }

      const backoff = baseDelayMs * Math.pow(2, attempt);
      const delayMs = res.status === 429 ? parseRetryAfterMs(res, jsonErr, backoff) : backoff;
      db.run(
        'UPDATE discord_notifications SET status = \'RETRYING\', retry_count = ?, http_status = ?, error_message = ? WHERE event_id = ?',
        attempt + 1, res.status, lastError, eventId,
      );
      db.run(
        'UPDATE discord_notification_channels SET last_status = \'RETRYING\', last_retry_count = ?, last_error = ?, updated_at = ? WHERE channel_key = ?',
        attempt + 1, lastError, Date.now(), key,
      );
      await wait(delayMs);
    } catch (e) {
      lastError = sanitizeError(e && e.name === 'TimeoutError' ? 'Request timed out waiting for Discord' : e, targetUrl);
      if (attempt >= maxRetries) break;
      const delayMs = baseDelayMs * Math.pow(2, attempt);
      db.run(
        'UPDATE discord_notifications SET status = \'RETRYING\', retry_count = ?, error_message = ? WHERE event_id = ?',
        attempt + 1, lastError, eventId,
      );
      db.run(
        'UPDATE discord_notification_channels SET last_status = \'RETRYING\', last_retry_count = ?, last_error = ?, updated_at = ? WHERE channel_key = ?',
        attempt + 1, lastError, Date.now(), key,
      );
      await wait(delayMs);
    }
  }

  const now = Date.now();
  const totalRetries = Math.min(maxRetries, Number((db.get('SELECT retry_count FROM discord_notifications WHERE event_id = ?', eventId) || {}).retry_count || 0));
  db.run(
    'UPDATE discord_notifications SET status = \'FAILED\', retry_count = ?, http_status = ?, error_message = ? WHERE event_id = ?',
    totalRetries, lastHttpStatus, lastError, eventId,
  );
  db.run(
    'UPDATE discord_notification_channels SET last_status = \'FAILED\', last_retry_count = ?, last_error = ?, last_failure_at = ?, updated_at = ? WHERE channel_key = ?',
    totalRetries, lastError, now, now, key,
  );
  return { delivered: false, status: 'FAILED', retryCount: totalRetries, httpStatus: lastHttpStatus, error: lastError };
}

function newEventId() {
  return 'EVT-' + crypto.randomBytes(6).toString('hex').toUpperCase();
}

module.exports = {
  CHANNELS,
  CHANNEL_KEYS,
  RETENTION_DAYS,
  RETENTION_MS,
  ensureChannelRows,
  assertChannelKey,
  validateWebhookUrl,
  maskWebhookUrl,
  sanitizeError,
  resolveWebhook,
  setChannelWebhook,
  setChannelEnabled,
  getChannelView,
  getWebhookOverview,
  pruneExpiredHistory,
  listHistory,
  deliverWebhookEvent,
  newEventId,
};
