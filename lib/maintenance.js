'use strict';
// Enterprise Maintenance Management Engine: 8 modes, drafts, scheduler, both_updates Resend broadcasts,
// threshold-gated Discord notifications, service-level controls, activity timeline, and Notify Me.
const crypto = require('crypto');
const db = require('./db');
const S = require('./secure');
const N = require('./notifications');
const W = require('./webhooks');
const Email = require('./email');
const Mon = require('./monitoring');
const { HttpError } = S;

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,120}\.[^\s@]{2,24}$/;

const MODES = {
  NORMAL: { key: 'NORMAL', label: 'Normal Mode', blocksAll: false, readOnly: false },
  SCHEDULED: { key: 'SCHEDULED', label: 'Scheduled Maintenance', blocksAll: false, readOnly: false },
  READ_ONLY: { key: 'READ_ONLY', label: 'Read-only Mode', blocksAll: false, readOnly: true },
  PARTIAL: { key: 'PARTIAL', label: 'Partial Maintenance', blocksAll: false, readOnly: false },
  EMERGENCY: { key: 'EMERGENCY', label: 'Emergency Maintenance', blocksAll: true, readOnly: false },
  UPDATING: { key: 'UPDATING', label: 'Updating Mode', blocksAll: true, readOnly: false },
  TESTING: { key: 'TESTING', label: 'Testing Mode', blocksAll: true, readOnly: false },
  COMPLETED: { key: 'COMPLETED', label: 'Completed Mode', blocksAll: false, readOnly: false },
};

const SERVICE_KEYS = ['checkout', 'payments', 'cart', 'inventory', 'orders', 'auth', 'minecraft_server'];

const DEFAULT_CONTROLS = {
  checkout: true,
  payments: true,
  cart: true,
  inventory: true,
  orders: true,
  auth: true,
  minecraft_server: true,
};

function currentMode() {
  const m = String(S.getSetting('maint_mode', '') || '').toUpperCase();
  if (MODES[m]) return m;
  if (S.getSetting('maint_emergency', '0') === '1') return 'EMERGENCY';
  if (S.getSetting('maint_enabled', '0') === '1') return 'UPDATING';
  const legacy = String(S.getSetting('maint_status', 'ONLINE') || '').toUpperCase();
  if (legacy === 'SCHEDULED') return 'SCHEDULED';
  if (legacy === 'COMPLETED') return 'COMPLETED';
  return 'NORMAL';
}

function parseServiceControls(rawInput) {
  let obj = rawInput;
  if (typeof obj === 'string') {
    try { obj = JSON.parse(obj); } catch (_) { obj = {}; }
  }
  if (!obj || typeof obj !== 'object') obj = {};
  const out = { ...DEFAULT_CONTROLS };
  for (const k of SERVICE_KEYS) {
    if (obj[k] !== undefined) out[k] = !(obj[k] === false || obj[k] === 0 || obj[k] === '0' || obj[k] === 'false');
  }
  return out;
}

function getServiceControls() {
  return parseServiceControls(S.getSetting('maint_service_controls', '{}'));
}

function isBlocked() {
  const m = currentMode();
  return MODES[m].blocksAll || S.getSetting('maint_enabled', '0') === '1' || S.getSetting('maint_emergency', '0') === '1';
}

function assertServiceAllowed(serviceKey) {
  const m = currentMode();
  if (MODES[m].blocksAll || S.getSetting('maint_emergency', '0') === '1') {
    throw new HttpError(503, 'maintenance_active', `Store is currently in ${MODES[m].label}. Please check back soon.`);
  }
  if (m === 'READ_ONLY' && ['checkout', 'payments', 'cart', 'orders'].includes(serviceKey)) {
    throw new HttpError(503, 'maintenance_readonly', 'Store is currently in Read-only Mode. Browsing is available, but purchases and deposits are paused.');
  }
  if (m === 'PARTIAL') {
    const ctl = getServiceControls();
    if (ctl[serviceKey] === false) {
      throw new HttpError(503, 'maintenance_partial', `The ${serviceKey.replace(/_/g, ' ')} service is temporarily undergoing maintenance.`);
    }
  }
}

function parseTimestamp(v, name) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, 'invalid_time', `Invalid ${name}.`);
  return Math.round(n);
}

function ensureSessionId() {
  let sid = S.getSetting('maint_session_id');
  if (!sid) {
    sid = 'MNT-' + crypto.randomBytes(4).toString('hex').toUpperCase();
    S.setSetting('maint_session_id', sid);
  }
  return sid;
}

function logActivity(eventType, mode, adminEmail, description, deliveryStatus = '', detail = {}) {
  try {
    db.run(
      'INSERT INTO maintenance_activity(event_type,mode,admin_email,description,delivery_status,detail_json,created_at) VALUES (?,?,?,?,?,?,?)',
      String(eventType).slice(0, 80),
      String(mode || currentMode()).slice(0, 32),
      String(adminEmail || 'system').slice(0, 120),
      String(description || '').slice(0, 400),
      String(deliveryStatus || '').slice(0, 40),
      JSON.stringify(detail || {}).slice(0, 2000),
      Date.now(),
    );
  } catch (e) {
    console.warn('[maintenance activity]', e.message);
  }
}

function listActivity({ q = '', type = '', limit = 100 } = {}) {
  const lim = Math.min(Math.max(1, parseInt(limit, 10) || 100), 300);
  const where = [];
  const params = [];
  if (type && type !== 'all') {
    where.push('event_type LIKE ?');
    params.push(type.replace(/[%_]/g, '') + '%');
  }
  if (q && q.trim()) {
    const like = `%${q.trim().slice(0, 80).replace(/[%_]/g, '')}%`;
    where.push('(description LIKE ? OR event_type LIKE ? OR admin_email LIKE ?)');
    params.push(like, like, like);
  }
  params.push(lim);
  return db.all(
    `SELECT id, event_type, mode, admin_email, description, delivery_status, detail_json, created_at
     FROM maintenance_activity ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    ...params,
  ).map((r) => ({
    id: r.id,
    eventType: r.event_type,
    mode: r.mode,
    admin: r.admin_email,
    description: r.description,
    deliveryStatus: r.delivery_status,
    createdAt: r.created_at,
  }));
}

function getDraft() {
  try {
    const raw = S.getSetting('maint_draft', '');
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function getPublicView(opts = {}) {
  const g = (k, d = '') => S.getSetting(k, d);
  const mode = currentMode();
  const modeInfo = MODES[mode] || MODES.NORMAL;
  const fullOverlay = modeInfo.blocksAll;
  const scheduledAt = S.getInt('maint_scheduled_at', 0) || null;
  const etaAt = S.getInt('maint_eta_at', 0) || null;
  const progress = Math.min(100, Math.max(0, S.getInt('maint_progress', 0)));
  const updatedAt = S.getInt('maint_updated_at', 0) || null;
  const countRow = db.get("SELECT COUNT(*) AS n FROM maintenance_subscribers WHERE status = 'ACTIVE'");

  return {
    mode,
    modeLabel: modeInfo.label,
    enabled: fullOverlay,
    blocksAll: fullOverlay,
    readOnly: mode === 'READ_ONLY',
    partial: mode === 'PARTIAL',
    emergency: mode === 'EMERGENCY',
    status: mode === 'NORMAL' ? 'ONLINE' : mode,
    title: g('maint_title', 'Scheduled Maintenance') || 'Scheduled Maintenance',
    announcement: g('maint_announcement', '') || g('maint_message', 'We are performing upgrades to keep Mango SMP fast and reliable. Purchases will resume shortly.'),
    message: g('maint_message', 'We are performing upgrades to keep Mango SMP fast and reliable. Purchases will resume shortly.'),
    reason: g('maint_reason', ''),
    scheduledAt,
    etaAt,
    showCountdown: g('maint_show_countdown', '1') !== '0',
    progress,
    phase: g('maint_phase', ''),
    stageDescription: g('maint_stage_desc', ''),
    serviceControls: getServiceControls(),
    supportUrl: g('maint_support_url', '') || g('discord_invite', ''),
    notifyMeEnabled: g('maint_notify_enabled', '1') !== '0',
    subscriberCount: countRow ? countRow.n : 0,
    updatedAt,
    adminBypass: !!opts.isAdmin,
  };
}

function getAdminView() {
  const pub = getPublicView({ isAdmin: true });
  const subscribers = db.all(
    'SELECT id, email, mc_username, discord_username, status, email_delivery_status, created_at, unsubscribed_at FROM maintenance_subscribers ORDER BY created_at DESC LIMIT 100',
  ).map((r) => ({
    id: r.id,
    maskedEmail: N.maskEmail(r.email),
    mcUsername: r.mc_username || '',
    hasDiscord: !!r.discord_username,
    status: r.status,
    emailDeliveryStatus: r.email_delivery_status,
    createdAt: r.created_at,
    unsubscribedAt: r.unsubscribed_at || null,
  }));

  const activeCount = db.get("SELECT COUNT(*) AS n FROM maintenance_subscribers WHERE status = 'ACTIVE'").n;
  const unsubCount = db.get("SELECT COUNT(*) AS n FROM maintenance_subscribers WHERE status = 'UNSUBSCRIBED'").n;

  return {
    ...pub,
    modes: Object.values(MODES),
    sessionId: S.getSetting('maint_session_id', ''),
    autoStart: S.getSetting('maint_auto_start', '1') !== '0',
    autoComplete: S.getSetting('maint_auto_complete', '0') === '1',
    scheduledTargetMode: S.getSetting('maint_scheduled_target_mode', 'UPDATING'),
    notifyDiscordOnUpdate: S.getSetting('maint_notify_discord', '1') !== '0',
    notifySubscribersOnUpdate: S.getSetting('maint_notify_email', '1') !== '0',
    emailNotificationMode: 'both_updates',
    progressThreshold: Math.min(50, Math.max(5, S.getInt('maint_progress_threshold', 25))),
    lastNotifiedProgress: Math.min(100, Math.max(0, S.getInt('maint_last_notified_progress', 0))),
    lastNotifiedPhase: S.getSetting('maint_last_notified_phase', ''),
    draft: getDraft(),
    subscribers,
    subscriberStats: { active: activeCount, unsubscribed: unsubCount, total: activeCount + unsubCount },
    resend: {
      configured: Email.getConfig().configured,
      fromEmail: Email.getConfig().from,
    },
    webhooks: W.getWebhookOverview(),
  };
}

function normalizeStatePayload(b = {}) {
  const out = {};
  if (b.mode !== undefined) {
    const m = String(b.mode || '').toUpperCase();
    if (!MODES[m]) throw new HttpError(400, 'invalid_mode', 'Invalid maintenance mode.');
    out.mode = m;
  }
  if (b.title !== undefined) out.title = S.cleanStr(b.title, 120) || 'Scheduled Maintenance';
  if (b.announcement !== undefined) out.announcement = S.cleanStr(b.announcement, 600);
  if (b.message !== undefined) out.message = S.cleanStr(b.message, 600);
  if (b.reason !== undefined) out.reason = S.cleanStr(b.reason, 600);
  if (b.phase !== undefined) out.phase = S.cleanStr(b.phase, 100);
  if (b.stage !== undefined) out.phase = S.cleanStr(b.stage, 100);
  if (b.stageDescription !== undefined) out.stageDescription = S.cleanStr(b.stageDescription, 300);
  if (b.scheduledAt !== undefined) out.scheduledAt = parseTimestamp(b.scheduledAt, 'scheduled start time');
  if (b.etaAt !== undefined) out.etaAt = parseTimestamp(b.etaAt, 'estimated completion time');
  if (b.showCountdown !== undefined) out.showCountdown = !!b.showCountdown;
  if (b.autoStart !== undefined) out.autoStart = !!b.autoStart;
  if (b.autoComplete !== undefined) out.autoComplete = !!b.autoComplete;
  if (b.notifyMeEnabled !== undefined) out.notifyMeEnabled = !!b.notifyMeEnabled;
  if (b.notifyDiscordOnUpdate !== undefined) out.notifyDiscordOnUpdate = !!b.notifyDiscordOnUpdate;
  if (b.notifySubscribersOnUpdate !== undefined) out.notifySubscribersOnUpdate = !!b.notifySubscribersOnUpdate;
  if (b.supportUrl !== undefined) out.supportUrl = S.cleanUrl(b.supportUrl, 'Support URL');
  if (b.serviceControls !== undefined) out.serviceControls = parseServiceControls(b.serviceControls);
  if (b.scheduledTargetMode !== undefined) {
    const tm = String(b.scheduledTargetMode || 'UPDATING').toUpperCase();
    if (!['UPDATING', 'READ_ONLY', 'PARTIAL', 'TESTING'].includes(tm)) {
      throw new HttpError(400, 'invalid_mode', 'Scheduled target mode must be UPDATING, READ_ONLY, PARTIAL, or TESTING.');
    }
    out.scheduledTargetMode = tm;
  }
  if (b.progressThreshold !== undefined) {
    const th = parseInt(b.progressThreshold, 10);
    if (!Number.isInteger(th) || th < 5 || th > 50) throw new HttpError(400, 'invalid_input', 'Progress threshold must be between 5% and 50%.');
    out.progressThreshold = th;
  }
  if (b.progress !== undefined) {
    const p = Number(b.progress);
    if (!Number.isFinite(p) || p < 0 || p > 100) throw new HttpError(400, 'invalid_input', 'Progress must be between 0 and 100.');
    out.progress = Math.round(p);
  }
  return out;
}

function applyNormalized(b) {
  const n = normalizeStatePayload(b);
  if (n.mode !== undefined) {
    S.setSetting('maint_mode', n.mode);
    S.setSetting('maint_enabled', MODES[n.mode].blocksAll ? '1' : '0');
    S.setSetting('maint_emergency', n.mode === 'EMERGENCY' ? '1' : '0');
    S.setSetting('maint_status', n.mode === 'NORMAL' ? 'ONLINE' : n.mode);
  }
  if (n.title !== undefined) S.setSetting('maint_title', n.title);
  if (n.announcement !== undefined) S.setSetting('maint_announcement', n.announcement);
  if (n.message !== undefined) S.setSetting('maint_message', n.message);
  if (n.reason !== undefined) S.setSetting('maint_reason', n.reason);
  if (n.phase !== undefined) S.setSetting('maint_phase', n.phase);
  if (n.stageDescription !== undefined) S.setSetting('maint_stage_desc', n.stageDescription);
  if (n.scheduledAt !== undefined) S.setSetting('maint_scheduled_at', n.scheduledAt ? String(n.scheduledAt) : null);
  if (n.etaAt !== undefined) S.setSetting('maint_eta_at', n.etaAt ? String(n.etaAt) : null);
  if (n.showCountdown !== undefined) S.setSetting('maint_show_countdown', n.showCountdown ? '1' : '0');
  if (n.autoStart !== undefined) S.setSetting('maint_auto_start', n.autoStart ? '1' : '0');
  if (n.autoComplete !== undefined) S.setSetting('maint_auto_complete', n.autoComplete ? '1' : '0');
  if (n.notifyMeEnabled !== undefined) S.setSetting('maint_notify_enabled', n.notifyMeEnabled ? '1' : '0');
  if (n.notifyDiscordOnUpdate !== undefined) S.setSetting('maint_notify_discord', n.notifyDiscordOnUpdate ? '1' : '0');
  if (n.notifySubscribersOnUpdate !== undefined) S.setSetting('maint_notify_email', n.notifySubscribersOnUpdate ? '1' : '0');
  if (n.supportUrl !== undefined) S.setSetting('maint_support_url', n.supportUrl);
  if (n.serviceControls !== undefined) S.setSetting('maint_service_controls', JSON.stringify(n.serviceControls));
  if (n.scheduledTargetMode !== undefined) S.setSetting('maint_scheduled_target_mode', n.scheduledTargetMode);
  if (n.progressThreshold !== undefined) S.setSetting('maint_progress_threshold', String(n.progressThreshold));
  if (n.progress !== undefined) S.setSetting('maint_progress', String(n.progress));
  S.setSetting('maint_updated_at', String(Date.now()));
  return n;
}

/** Sends both_updates Resend emails to active subscribers independently without blocking maintenance or Discord. */
async function broadcastSubscriberEmails(templateType, data = {}, req = null) {
  if (S.getSetting('maint_notify_email', '1') === '0') {
    return { skipped: true, reason: 'disabled_by_admin', sent: 0, failed: 0 };
  }
  const cfg = Email.getConfig();
  if (!cfg.configured) {
    return { skipped: true, reason: 'resend_not_configured', sent: 0, failed: 0 };
  }
  const subs = db.all("SELECT id, email, mc_username, unsubscribe_token FROM maintenance_subscribers WHERE status = 'ACTIVE' LIMIT 500");
  if (!subs.length) return { skipped: false, sent: 0, failed: 0, total: 0 };

  const storeName = S.getSetting('store_name', 'MANGO SMP');
  const baseOrigin = req ? S.baseUrl(req) : (S.getSetting('public_url') || '');

  const results = await Promise.allSettled(subs.map((sub) => {
    let tok = sub.unsubscribe_token;
    if (!tok) {
      tok = S.randomToken(20);
      db.run('UPDATE maintenance_subscribers SET unsubscribe_token = ? WHERE id = ?', tok, sub.id);
    }
    const unsubscribeUrl = baseOrigin ? `${baseOrigin}/api/maintenance/unsubscribe?token=${encodeURIComponent(tok)}` : '';
    return Email.sendTemplatedEmail(sub.email, templateType, {
      ...data,
      storeName,
      mcUsername: sub.mc_username || '',
      unsubscribeUrl,
    });
  }));

  let sent = 0;
  let failed = 0;
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value.ok) sent++;
    else failed++;
  }
  return { skipped: false, sent, failed, total: subs.length };
}

function saveDraft(b, adminEmail, req) {
  const n = normalizeStatePayload(b);
  S.setSetting('maint_draft', JSON.stringify({ ...n, savedAt: Date.now(), savedBy: adminEmail }));
  S.audit(adminEmail, 'maintenance.draft_saved', { mode: n.mode || currentMode() }, req);
  logActivity('maintenance.draft_saved', n.mode || currentMode(), adminEmail, `Saved maintenance draft (${n.mode || currentMode()}).`);
  return { maintenance: getAdminView() };
}

async function publishMaintenance(b, adminEmail, req, opts = {}) {
  const prevMode = currentMode();
  const payload = Object.keys(b || {}).length ? b : (getDraft() || {});
  const targetMode = String(payload.mode || (prevMode === 'NORMAL' ? 'UPDATING' : prevMode)).toUpperCase();
  const sid = ensureSessionId();
  db.tx(() => {
    applyNormalized({ ...payload, mode: targetMode });
    S.setSetting('maint_draft', null);
    S.setSetting('maint_session_id', sid);
    if (['NORMAL', 'COMPLETED'].includes(prevMode) || Number(payload.progress) === 0) {
      S.setSetting('maint_last_notified_progress', '0');
      S.setSetting('maint_last_notified_phase', '');
    }
  });

  const v = getPublicView({ isAdmin: true });
  S.audit(adminEmail, 'maintenance.publish', { mode: v.mode, prevMode, sessionId: sid }, req);
  logActivity('maintenance.published', v.mode, adminEmail, `Published maintenance mode: ${v.modeLabel} — ${v.title}`);

  const eventType = v.mode === 'EMERGENCY'
    ? 'maintenance.emergency'
    : v.mode === 'NORMAL'
      ? 'maintenance.disabled'
      : v.mode === 'COMPLETED'
        ? 'maintenance.completed'
        : v.mode === 'SCHEDULED'
          ? 'maintenance.scheduled'
          : 'maintenance.enabled';

  const notifPromise = S.getSetting('maint_notify_discord', '1') !== '0'
    ? N.dispatch(eventType, {
      title: `${v.modeLabel} — ${v.title}`,
      description: v.announcement || v.message || 'Maintenance settings updated.',
      dedupKey: `maint.pub:${sid}:${v.mode}:${Math.floor(Date.now() / 5000)}`,
    }, opts)
    : Promise.resolve({ skipped: true, reason: 'discord_toggle_off' });

  const emailTpl = v.mode === 'COMPLETED' || v.mode === 'NORMAL'
    ? 'maintenance_completed'
    : v.mode === 'SCHEDULED'
      ? 'maintenance_scheduled'
      : 'maintenance_started';

  const [notif, emailSummary] = await Promise.all([
    notifPromise,
    broadcastSubscriberEmails(emailTpl, { title: v.title, message: v.announcement || v.message, modeLabel: v.modeLabel, stage: v.phase, progress: v.progress, whenTs: v.scheduledAt, etaTs: v.etaAt }, req),
  ]);

  if (v.mode === 'EMERGENCY') {
    await N.dispatch('security.emergency_lockdown', {
      title: 'Emergency Store Lockdown Activated',
      description: v.reason || v.message || 'Emergency maintenance triggered.',
      dedupKey: `sec.lockdown:${sid}`,
    }, opts);
  }
  return { maintenance: getAdminView(), notification: notif, emailSummary };
}

async function enableMaintenance(b, adminEmail, req, opts = {}) {
  const sid = 'MNT-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const alreadyEnabled = isBlocked();
  const targetMode = String((b && b.mode) || 'UPDATING').toUpperCase();
  if (!MODES[targetMode] || targetMode === 'NORMAL') {
    throw new HttpError(400, 'invalid_mode', 'Choose an active maintenance mode (UPDATING, READ_ONLY, PARTIAL, TESTING, or EMERGENCY).');
  }
  db.tx(() => {
    applyNormalized({ ...b, mode: targetMode });
    S.setSetting('maint_session_id', sid);
    if (!alreadyEnabled && (b === undefined || b.progress === undefined)) {
      S.setSetting('maint_progress', '0');
      S.setSetting('maint_last_notified_progress', '0');
      S.setSetting('maint_last_notified_phase', '');
    }
  });
  S.audit(adminEmail, 'maintenance.enable', { mode: targetMode, sessionId: sid }, req);
  logActivity('maintenance.enabled', targetMode, adminEmail, `Enabled ${MODES[targetMode].label}: ${S.getSetting('maint_title')}`);

  const v = getPublicView({ isAdmin: true });
  const [notif, emailSummary] = await Promise.all([
    N.dispatch('maintenance.enabled', {
      title: `${v.modeLabel} Enabled — ${v.title}`,
      description: v.announcement || v.message || 'Maintenance mode has been enabled for Mango SMP Store.',
      dedupKey: `maint.enabled:${sid}`,
      fields: v.etaAt ? [{ name: 'Estimated End', value: new Date(v.etaAt).toUTCString(), inline: true }] : [],
    }, opts),
    broadcastSubscriberEmails('maintenance_started', {
      title: v.title, message: v.announcement || v.message, modeLabel: v.modeLabel, stage: v.phase, progress: v.progress, whenTs: Date.now(), etaTs: v.etaAt,
    }, req),
  ]);
  return { maintenance: getAdminView(), notification: notif, emailSummary };
}

async function disableMaintenance(adminEmail, req, opts = {}) {
  const sid = ensureSessionId();
  db.tx(() => {
    applyNormalized({ mode: 'NORMAL' });
  });
  S.audit(adminEmail, 'maintenance.disable', { sessionId: sid }, req);
  logActivity('maintenance.disabled', 'NORMAL', adminEmail, 'Maintenance disabled — store returned to Normal Mode.');

  const notif = await N.dispatch('maintenance.disabled', {
    title: 'Maintenance Mode Disabled',
    description: 'Maintenance mode has been turned off and the store is back online for players.',
    dedupKey: `maint.disabled:${sid}:${Math.floor(Date.now() / 60000)}`,
  }, opts);
  return { maintenance: getAdminView(), notification: notif };
}

async function scheduleMaintenance(b, adminEmail, req, opts = {}) {
  const scheduledAt = parseTimestamp(b.scheduledAt, 'scheduled start time');
  if (!scheduledAt) throw new HttpError(400, 'invalid_time', 'Scheduled start time is required.');
  const sid = 'MNT-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  db.tx(() => {
    applyNormalized({ ...b, mode: isBlocked() ? currentMode() : 'SCHEDULED', scheduledAt });
    S.setSetting('maint_session_id', sid);
  });
  S.audit(adminEmail, 'maintenance.schedule', { scheduledAt, sessionId: sid }, req);
  logActivity('maintenance.scheduled', currentMode(), adminEmail, `Scheduled maintenance for ${new Date(scheduledAt).toUTCString()}`);

  const v = getPublicView({ isAdmin: true });
  const [notif, emailSummary] = await Promise.all([
    N.dispatch('maintenance.scheduled', {
      title: `Scheduled Maintenance — ${v.title}`,
      description: v.announcement || v.message || 'Maintenance has been scheduled for Mango SMP Store.',
      dedupKey: `maint.scheduled:${sid}`,
      fields: [
        { name: 'Scheduled Start', value: new Date(scheduledAt).toUTCString(), inline: true },
        ...(v.etaAt ? [{ name: 'Estimated End', value: new Date(v.etaAt).toUTCString(), inline: true }] : []),
      ],
    }, opts),
    broadcastSubscriberEmails('maintenance_scheduled', {
      title: v.title, message: v.announcement || v.message, modeLabel: 'Scheduled Maintenance', whenTs: scheduledAt, etaTs: v.etaAt,
    }, req),
  ]);
  return { maintenance: getAdminView(), notification: notif, emailSummary };
}

async function cancelScheduledMaintenance(adminEmail, req, opts = {}) {
  const sid = ensureSessionId();
  db.tx(() => {
    S.setSetting('maint_scheduled_at', null);
    S.setSetting('maint_auto_start', '0');
    if (currentMode() === 'SCHEDULED') {
      applyNormalized({ mode: 'NORMAL' });
    }
  });
  S.audit(adminEmail, 'maintenance.cancel_scheduled', { sessionId: sid }, req);
  logActivity('maintenance.cancelled', 'NORMAL', adminEmail, 'Scheduled maintenance window cancelled.');
  const v = getPublicView({ isAdmin: true });
  const [notif, emailSummary] = await Promise.all([
    N.dispatch('maintenance.disabled', {
      title: 'Scheduled Maintenance Cancelled',
      description: 'The upcoming scheduled maintenance window has been cancelled. Store remains online.',
      dedupKey: `maint.cancelled:${sid}`,
    }, opts),
    broadcastSubscriberEmails('maintenance_cancelled', {
      title: v.title,
      message: 'The upcoming scheduled maintenance window has been cancelled and the store remains online.',
      modeLabel: 'Normal Mode',
    }, req),
  ]);
  return { maintenance: getAdminView(), notification: notif, emailSummary };
}

async function startMaintenance(b, adminEmail, req, opts = {}) {
  const sid = 'MNT-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const mode = String((b && b.mode) || S.getSetting('maint_scheduled_target_mode', 'UPDATING') || 'UPDATING').toUpperCase();
  const startMode = MODES[mode] && mode !== 'NORMAL' ? mode : 'UPDATING';
  db.tx(() => {
    applyNormalized({ ...b, mode: startMode, progress: 0 });
    S.setSetting('maint_session_id', sid);
    S.setSetting('maint_last_notified_progress', '0');
    S.setSetting('maint_last_notified_phase', '');
  });
  S.audit(adminEmail, 'maintenance.start', { mode: startMode, sessionId: sid }, req);
  logActivity('maintenance.started', startMode, adminEmail, `Started ${MODES[startMode].label}: ${S.getSetting('maint_title')}`);

  const v = getPublicView({ isAdmin: true });
  const [notif, emailSummary] = await Promise.all([
    N.dispatch('maintenance.started', {
      title: `Maintenance Started — ${v.title}`,
      description: v.announcement || v.message || 'Active maintenance work has begun on Mango SMP Store.',
      dedupKey: `maint.started:${sid}`,
      fields: v.phase ? [{ name: 'Initial Stage', value: v.phase, inline: true }] : [],
    }, opts),
    broadcastSubscriberEmails('maintenance_started', {
      title: v.title, message: v.announcement || v.message, modeLabel: v.modeLabel, stage: v.phase, progress: 0, whenTs: Date.now(), etaTs: v.etaAt,
    }, req),
  ]);
  return { maintenance: getAdminView(), notification: notif, emailSummary };
}

async function completeMaintenance(b, adminEmail, req, opts = {}) {
  const sid = ensureSessionId();
  const summary = S.cleanStr((b || {}).message || (b || {}).announcement, 500) || 'Maintenance work completed successfully. All store systems are operational.';
  const returnToNormal = !!(b && b.returnToNormal);
  const nextMode = returnToNormal ? 'NORMAL' : 'COMPLETED';
  db.tx(() => {
    applyNormalized({
      mode: nextMode,
      progress: 100,
      phase: S.cleanStr((b || {}).phase, 100) || 'Service restoration',
      stageDescription: summary,
      scheduledAt: null,
    });
    S.setSetting('maint_last_notified_progress', '100');
  });
  S.audit(adminEmail, 'maintenance.complete', { sessionId: sid, nextMode }, req);
  logActivity('maintenance.completed', nextMode, adminEmail, summary);

  const [notif, emailSummary] = await Promise.all([
    N.dispatch('maintenance.completed', {
      title: 'Maintenance Completed',
      description: summary,
      dedupKey: `maint.completed:${sid}`,
    }, opts),
    broadcastSubscriberEmails('maintenance_completed', {
      title: S.getSetting('maint_title', 'Maintenance Completed'), message: summary, modeLabel: 'Completed', stage: 'Service restoration', progress: 100,
    }, req),
  ]);
  return { maintenance: getAdminView(), notification: notif, emailSummary };
}

async function triggerEmergency(b, adminEmail, req, opts = {}) {
  const sid = 'EMG-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const title = S.cleanStr((b || {}).title, 120) || 'Emergency Maintenance & Lockdown';
  const reason = S.cleanStr((b || {}).reason || (b || {}).message, 500) || 'Emergency store lockdown triggered by administrator.';
  db.tx(() => {
    applyNormalized({ mode: 'EMERGENCY', title, message: reason, reason });
    S.setSetting('maint_session_id', sid);
  });
  S.audit(adminEmail, 'maintenance.emergency', { sessionId: sid, reason }, req);
  logActivity('maintenance.emergency', 'EMERGENCY', adminEmail, `Emergency lockdown: ${reason}`);

  const [maintNotif, secNotif, emailSummary] = await Promise.all([
    N.dispatch('maintenance.emergency', {
      title: `Emergency Maintenance — ${title}`,
      description: reason,
      dedupKey: `maint.emergency:${sid}`,
    }, opts),
    N.dispatch('security.emergency_lockdown', {
      title: 'Emergency Store Lockdown Activated',
      description: reason,
      dedupKey: `sec.lockdown:${sid}`,
      fields: [{ name: 'Session', value: sid, inline: true }],
    }, opts),
    broadcastSubscriberEmails('maintenance_started', {
      title, message: reason, modeLabel: 'Emergency Maintenance', progress: S.getInt('maint_progress', 0), whenTs: Date.now(),
    }, req),
  ]);
  return { maintenance: getAdminView(), notifications: { maintenance: maintNotif, security: secNotif }, emailSummary };
}

async function updateProgress(b, adminEmail, req, opts = {}) {
  const rawPct = Number((b || {}).progress);
  if (!Number.isFinite(rawPct) || rawPct < 0 || rawPct > 100) {
    throw new HttpError(400, 'invalid_input', 'Progress must be between 0 and 100.');
  }
  const pct = Math.round(rawPct);
  const phase = S.cleanStr((b || {}).phase || (b || {}).stage, 100);
  const stageDesc = S.cleanStr((b || {}).stageDescription, 300);
  const importantFlag = !!(b && b.important);

  let threshold = Math.min(50, Math.max(5, S.getInt('maint_progress_threshold', 25)));
  if (b && b.threshold !== undefined && b.threshold !== null && b.threshold !== '') {
    const t = parseInt(b.threshold, 10);
    if (!Number.isInteger(t) || t < 5 || t > 50) throw new HttpError(400, 'invalid_input', 'Threshold must be between 5% and 50%.');
    threshold = t;
    S.setSetting('maint_progress_threshold', String(threshold));
  }

  const sid = ensureSessionId();
  const prevNotified = S.getInt('maint_last_notified_progress', 0);
  const prevPhase = S.getSetting('maint_last_notified_phase', '');

  S.setSetting('maint_progress', String(pct));
  if (phase !== '' || (b && b.phase === '')) S.setSetting('maint_phase', phase);
  if (b && b.stageDescription !== undefined) S.setSetting('maint_stage_desc', stageDesc);
  S.setSetting('maint_updated_at', String(Date.now()));

  const delta = pct - prevNotified;
  const crossedThreshold = delta >= threshold;
  const reachedDone = pct === 100 && prevNotified < 100;
  const explicitNewMilestone = importantFlag && (pct !== prevNotified || (phase && phase !== prevPhase));
  const shouldNotify = crossedThreshold || reachedDone || explicitNewMilestone;

  let notif = { ok: false, skipped: true, reason: 'below_threshold' };
  let emailSummary = { skipped: true };

  if (shouldNotify) {
    const bucket = Math.floor(pct / threshold) * threshold;
    const dedupKey = `maint.progress:${sid}:${importantFlag ? pct : bucket}:${phase.toLowerCase().slice(0, 32)}`;
    S.setSetting('maint_last_notified_progress', String(pct));
    S.setSetting('maint_last_notified_phase', phase);
    const descText = phase ? `Important update: **${phase}** (${pct}% complete)${stageDesc ? ' — ' + stageDesc : ''}` : `Important maintenance milestone reached: **${pct}%** complete.`;

    [notif, emailSummary] = await Promise.all([
      N.dispatch('maintenance.progress_important', {
        title: `Maintenance Progress — ${pct}%`,
        description: descText,
        dedupKey,
        fields: [{ name: 'Threshold Rule', value: `${threshold}% increments`, inline: true }],
      }, opts),
      broadcastSubscriberEmails('progress_update', {
        title: `${pct}% — ${phase || 'Progress Update'}`,
        message: stageDesc || descText,
        modeLabel: MODES[currentMode()].label,
        stage: phase,
        progress: pct,
      }, req),
    ]);
  }

  S.audit(adminEmail, 'maintenance.progress', { progress: pct, phase, notified: !notif.skipped }, req);
  logActivity('maintenance.progress_updated', currentMode(), adminEmail, `Progress updated to ${pct}%${phase ? ' (' + phase + ')' : ''}`, notif.skipped ? 'BELOW_THRESHOLD' : (notif.ok ? 'DELIVERED' : 'FAILED'));
  return { maintenance: getAdminView(), notification: notif, emailSummary, notified: !notif.skipped };
}

async function sendAnnouncement(b, adminEmail, req, opts = {}) {
  const target = String((b || {}).target || 'maintenance').toLowerCase();
  if (!['maintenance', 'store'].includes(target)) {
    throw new HttpError(400, 'invalid_input', 'Announcement target must be maintenance or store.');
  }
  const title = S.cleanStr((b || {}).title, 140, { allowEmpty: false, name: 'Announcement title' });
  const message = S.cleanStr((b || {}).message, 1000, { allowEmpty: false, name: 'Announcement message' });
  const eventType = target === 'store' ? 'store.important_announcement' : 'maintenance.announcement';
  const dedupKey = `${eventType}:${S.sha256(title + '|' + message).slice(0, 20)}`;

  if (target === 'maintenance') {
    S.setSetting('maint_announcement', message);
    S.setSetting('maint_updated_at', String(Date.now()));
  }

  S.audit(adminEmail, eventType, { title }, req);
  logActivity('maintenance.announcement_updated', currentMode(), adminEmail, `Announcement (${target}): ${title}`);

  const [notif, emailSummary] = await Promise.all([
    N.dispatch(eventType, { title, description: message, dedupKey }, opts),
    target === 'maintenance'
      ? broadcastSubscriberEmails('maintenance_announcement', { title, message, modeLabel: MODES[currentMode()].label }, req)
      : Promise.resolve({ skipped: true }),
  ]);
  return { notification: notif, emailSummary };
}

/** Public Notify Me signup: email + optional discordUsername + optional mcUsername. */
async function subscribeNotifyMe(b, req, opts = {}) {
  if (S.getSetting('maint_notify_enabled', '1') === '0') {
    throw new HttpError(403, 'notify_disabled', 'Maintenance notifications sign-up is currently paused.');
  }
  const email = S.cleanStr((b || {}).email, 160, { allowEmpty: false, name: 'Email address' });
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'invalid_email', 'Please enter a valid email address.');
  const emailLc = email.toLowerCase();

  let mcUsername = '';
  if (b && b.mcUsername !== undefined && String(b.mcUsername).trim() !== '') {
    mcUsername = S.cleanStr(b.mcUsername, 16);
    if (!S.isMcName(mcUsername)) throw new HttpError(400, 'invalid_mc_username', 'Minecraft username must be 3-16 letters, numbers or underscores.');
  }
  const discordUsername = b && b.discordUsername !== undefined ? S.cleanStr(b.discordUsername, 40) : '';

  const now = Date.now();
  let subId;
  let unsubToken = S.randomToken(20);
  db.tx(() => {
    const existing = db.get('SELECT id, status, unsubscribe_token FROM maintenance_subscribers WHERE email_lc = ?', emailLc);
    if (existing && existing.status === 'ACTIVE') {
      throw new HttpError(409, 'duplicate_subscription', 'You are already subscribed to maintenance updates.');
    }
    if (existing) {
      unsubToken = existing.unsubscribe_token || unsubToken;
      db.run(
        "UPDATE maintenance_subscribers SET email = ?, mc_username = ?, discord_username = ?, status = 'ACTIVE', unsubscribe_token = ?, unsubscribed_at = NULL, created_at = ? WHERE id = ?",
        email, mcUsername, discordUsername, unsubToken, now, existing.id,
      );
      subId = existing.id;
    } else {
      subId = db.run(
        "INSERT INTO maintenance_subscribers(email,email_lc,mc_username,discord_username,status,email_delivery_status,unsubscribe_token,created_at) VALUES (?,?,?,?,'ACTIVE','PENDING',?,?)",
        email, emailLc, mcUsername, discordUsername, unsubToken, now,
      ).lastInsertRowid;
    }
  });

  const masked = N.maskEmail(email);
  const pub = getPublicView();
  const storeName = S.getSetting('store_name', 'MANGO SMP');
  const baseOrigin = req ? S.baseUrl(req) : (S.getSetting('public_url') || '');
  const unsubscribeUrl = baseOrigin ? `${baseOrigin}/api/maintenance/unsubscribe?token=${encodeURIComponent(unsubToken)}` : '';

  const [discordRes, emailRes] = await Promise.allSettled([
    N.dispatch('notify_me.subscribed', {
      title: 'New Maintenance Notify Me Subscriber',
      description: `A player subscribed to receive maintenance updates and reopening alerts (${masked}).`,
      dedupKey: `notify_me:${S.sha256(emailLc).slice(0, 24)}:${now}`,
      fields: [
        { name: 'Subscriber', value: masked, inline: true },
        { name: 'Email Mode', value: 'both_updates', inline: true },
        { name: 'Total Active Subscribers', value: String(pub.subscriberCount), inline: true },
      ],
    }, opts),
    Email.sendNotifyMeConfirmation({
      toEmail: email,
      mcUsername,
      storeName,
      maintenanceTitle: pub.title,
      scheduledFor: pub.etaAt || pub.scheduledAt,
      modeLabel: pub.modeLabel,
      unsubscribeUrl,
    }),
  ]);

  const emailStatus = emailRes.status === 'fulfilled' ? emailRes.value.status : 'FAILED';
  db.run('UPDATE maintenance_subscribers SET email_delivery_status = ? WHERE id = ?', emailStatus, subId);

  return {
    ok: true,
    maskedEmail: masked,
    subscriberCount: pub.subscriberCount,
    discordNotified: discordRes.status === 'fulfilled' && discordRes.value.ok,
    emailStatus,
    emailNotificationMode: 'both_updates',
  };
}

function unsubscribe({ token, email }) {
  const now = Date.now();
  if (token) {
    const cleanTok = S.cleanStr(token, 120);
    const r = db.run("UPDATE maintenance_subscribers SET status = 'UNSUBSCRIBED', unsubscribed_at = ? WHERE unsubscribe_token = ? AND status = 'ACTIVE'", now, cleanTok);
    if (!r.changes) throw new HttpError(404, 'not_found', 'Subscription not found or already unsubscribed.');
    return { ok: true, unsubscribed: true };
  }
  const cleanEmail = S.cleanStr(email, 160, { allowEmpty: false, name: 'Email address' }).toLowerCase();
  const r = db.run("UPDATE maintenance_subscribers SET status = 'UNSUBSCRIBED', unsubscribed_at = ? WHERE email_lc = ? AND status = 'ACTIVE'", now, cleanEmail);
  if (!r.changes) throw new HttpError(404, 'not_found', 'Active subscription not found for this email.');
  return { ok: true, unsubscribed: true };
}

/* ---------- Reliable Server-Side Maintenance Scheduler ---------- */
let schedulerLock = false;
async function runSchedulerTick(now = Date.now(), opts = {}) {
  if (schedulerLock) return { skipped: true, reason: 'locked' };
  schedulerLock = true;
  try {
    const mode = currentMode();
    const scheduledAt = S.getInt('maint_scheduled_at', 0);
    const etaAt = S.getInt('maint_eta_at', 0);
    const autoStart = S.getSetting('maint_auto_start', '1') !== '0';
    const autoComplete = S.getSetting('maint_auto_complete', '0') === '1';

    if (mode === 'SCHEDULED' && autoStart && scheduledAt > 0 && now >= scheduledAt) {
      const targetMode = S.getSetting('maint_scheduled_target_mode', 'UPDATING');
      const sid = ensureSessionId();
      const transitioned = db.tx(() => {
        if (currentMode() !== 'SCHEDULED') return false;
        applyNormalized({ mode: MODES[targetMode] && targetMode !== 'NORMAL' ? targetMode : 'UPDATING', progress: 0 });
        S.setSetting('maint_scheduled_at', null);
        S.setSetting('maint_last_notified_progress', '0');
        S.setSetting('maint_last_notified_phase', '');
        return true;
      });
      if (transitioned) {
        logActivity('maintenance.auto_started', currentMode(), 'scheduler', `Automatically started scheduled maintenance (${currentMode()}).`);
        const v = getPublicView({ isAdmin: true });
        await Promise.allSettled([
          N.dispatch('maintenance.started', {
            title: `Scheduled Maintenance Started — ${v.title}`,
            description: v.announcement || v.message || 'Scheduled maintenance has started automatically.',
            dedupKey: `maint.autostart:${sid}`,
          }, opts),
          broadcastSubscriberEmails('maintenance_started', {
            title: v.title, message: v.announcement || v.message, modeLabel: v.modeLabel, stage: v.phase, progress: 0, whenTs: now, etaTs: v.etaAt,
          }),
        ]);
        return { action: 'auto_started', mode: currentMode() };
      }
    }

    if (mode !== 'NORMAL' && mode !== 'SCHEDULED' && mode !== 'COMPLETED' && autoComplete && etaAt > 0 && now >= etaAt) {
      const sid = ensureSessionId();
      const transitioned = db.tx(() => {
        const m = currentMode();
        if (['NORMAL', 'SCHEDULED', 'COMPLETED'].includes(m)) return false;
        applyNormalized({ mode: 'NORMAL', progress: 100, etaAt: null, scheduledAt: null, phase: 'Service restoration' });
        S.setSetting('maint_last_notified_progress', '100');
        return true;
      });
      if (transitioned) {
        const msg = 'Scheduled maintenance window ended and auto-restore returned the store to Normal Mode.';
        logActivity('maintenance.auto_completed', 'NORMAL', 'scheduler', msg);
        await Promise.allSettled([
          N.dispatch('maintenance.completed', {
            title: 'Maintenance Auto-Completed',
            description: msg,
            dedupKey: `maint.autocomplete:${sid}`,
          }, opts),
          broadcastSubscriberEmails('maintenance_completed', {
            title: S.getSetting('maint_title', 'Maintenance Completed'), message: msg, modeLabel: 'Normal Mode', stage: 'Service restoration', progress: 100,
          }),
        ]);
        return { action: 'auto_completed', mode: 'NORMAL' };
      }
    }
    return { action: 'none', mode };
  } finally {
    schedulerLock = false;
  }
}

module.exports = {
  MODES,
  SERVICE_KEYS,
  currentMode,
  getServiceControls,
  isBlocked,
  assertServiceAllowed,
  getPublicView,
  getAdminView,
  listActivity,
  logActivity,
  saveDraft,
  publishMaintenance,
  enableMaintenance,
  disableMaintenance,
  scheduleMaintenance,
  cancelScheduledMaintenance,
  startMaintenance,
  completeMaintenance,
  triggerEmergency,
  updateProgress,
  sendAnnouncement,
  subscribeNotifyMe,
  unsubscribe,
  runSchedulerTick,
  getServicesHealth: Mon.checkAllServices,
};
