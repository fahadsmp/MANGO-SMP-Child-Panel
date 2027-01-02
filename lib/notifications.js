'use strict';
// Centralized Discord Notification Event Engine for Mango SMP Store.
const db = require('./db');
const S = require('./secure');
const W = require('./webhooks');

const COLORS = {
  SUCCESS: 0x22C55E,
  INFO: 0xFFA726,     // Mango Orange
  WARNING: 0xFFD700,  // Golden Yellow
  HIGH: 0xFF8C00,     // Deep Orange
  CRITICAL: 0xEF4444, // Critical Red
};

/** Exact event catalog mapped to Discord channels, severities, and titles. */
const EVENTS = {
  // 1. #maintenance-logs
  'maintenance.enabled': { channel: 'maintenance', category: 'MAINTENANCE', severity: 'WARNING', defaultTitle: 'Maintenance Mode Enabled' },
  'maintenance.disabled': { channel: 'maintenance', category: 'MAINTENANCE', severity: 'SUCCESS', defaultTitle: 'Maintenance Mode Disabled' },
  'maintenance.scheduled': { channel: 'maintenance', category: 'MAINTENANCE', severity: 'INFO', defaultTitle: 'Maintenance Scheduled' },
  'maintenance.started': { channel: 'maintenance', category: 'MAINTENANCE', severity: 'HIGH', defaultTitle: 'Maintenance Started' },
  'maintenance.progress_important': { channel: 'maintenance', category: 'MAINTENANCE', severity: 'INFO', defaultTitle: 'Important Maintenance Progress' },
  'maintenance.announcement': { channel: 'maintenance', category: 'MAINTENANCE', severity: 'INFO', defaultTitle: 'Maintenance Announcement' },
  'maintenance.completed': { channel: 'maintenance', category: 'MAINTENANCE', severity: 'SUCCESS', defaultTitle: 'Maintenance Completed' },
  'maintenance.emergency': { channel: 'maintenance', category: 'MAINTENANCE', severity: 'CRITICAL', defaultTitle: 'Emergency Maintenance Activated' },

  // 2. #store-notifications
  'notify_me.subscribed': { channel: 'store', category: 'STORE', severity: 'INFO', defaultTitle: 'New Notify Me Subscriber' },
  'store.important_announcement': { channel: 'store', category: 'STORE', severity: 'INFO', defaultTitle: 'Store Announcement' },

  // 3. #security-alerts
  'security.suspicious_activity': { channel: 'security', category: 'SECURITY', severity: 'CRITICAL', defaultTitle: 'Suspicious Activity Detected' },
  'security.emergency_lockdown': { channel: 'security', category: 'SECURITY', severity: 'CRITICAL', defaultTitle: 'Emergency Store Lockdown' },

  // 4. #system-activity
  'system.critical_error': { channel: 'system', category: 'SYSTEM', severity: 'CRITICAL', defaultTitle: 'Critical System Error' },
  'system.health_alert': { channel: 'system', category: 'SYSTEM', severity: 'WARNING', defaultTitle: 'System Health Alert' },
};

function maskEmail(email) {
  const s = String(email || '').trim();
  const at = s.indexOf('@');
  if (at <= 0) return 'subscriber';
  const local = s.slice(0, at);
  const dom = s.slice(at + 1);
  const vis = local.length <= 2 ? local.charAt(0) : local.slice(0, 2);
  return `${vis}***@${dom}`;
}

function getStatusSnapshot() {
  const g = (k, d = '') => S.getSetting(k, d);
  const mode = g('maint_mode', 'NORMAL') || 'NORMAL';
  const enabled = g('maint_enabled', '0') === '1';
  const emergency = g('maint_emergency', '0') === '1' || mode === 'EMERGENCY';
  const maintenanceStatus = emergency ? 'EMERGENCY' : (mode !== 'NORMAL' ? mode : (enabled ? 'UPDATING' : 'NORMAL'));
  const progress = Math.min(100, Math.max(0, parseInt(g('maint_progress', '0'), 10) || 0));
  const phase = g('maint_phase', '');
  const storeStatus = emergency
    ? 'LOCKDOWN'
    : mode === 'READ_ONLY'
      ? 'READ_ONLY'
      : mode === 'PARTIAL'
        ? 'PARTIAL_MAINTENANCE'
        : (enabled || ['UPDATING', 'TESTING'].includes(mode))
          ? 'MAINTENANCE'
          : 'ONLINE';
  return {
    maintenanceStatus,
    storeStatus,
    progressText: `${progress}%${phase ? ' — ' + phase : ''}`,
    progress,
    phase,
  };
}

function buildEmbed({ eventType, category, title, description, severity, eventId, snap, extraFields = [] }) {
  const fields = [
    { name: 'Category', value: category, inline: true },
    { name: 'Event', value: `\`${eventType}\``, inline: true },
    { name: 'Maintenance Status', value: snap.maintenanceStatus, inline: true },
    { name: 'Store Status', value: snap.storeStatus, inline: true },
  ];
  if (category === 'MAINTENANCE' || snap.maintenanceStatus !== 'ONLINE') {
    fields.push({ name: 'Progress', value: snap.progressText || '0%', inline: true });
  }
  for (const f of extraFields) {
    if (f && f.name && f.value !== undefined && f.value !== null && String(f.value).trim()) {
      fields.push({ name: String(f.name).slice(0, 64), value: String(f.value).slice(0, 300), inline: f.inline !== false });
    }
  }
  fields.push({ name: 'Event ID', value: `\`${eventId}\``, inline: true });

  return {
    username: 'Mango SMP Store',
    allowed_mentions: { parse: [] },
    embeds: [{
      author: { name: 'MANGO SMP | MANAGEMENT SYSTEM' },
      title: String(title).slice(0, 200),
      description: String(description).slice(0, 1500),
      color: COLORS[severity] || COLORS.INFO,
      fields,
      timestamp: new Date().toISOString(),
      footer: { text: 'Mango SMP Store Automated Notification' },
    }],
  };
}

/**
 * Central event dispatcher.
 * - Routes every event strictly by EVENTS registry.
 * - Prevents duplicates within dedupWindowMs via dedupKey.
 * - Respects per-channel enable/disable state cleanly.
 * - Stores 90-day history without webhook secrets.
 * - Never claims delivery until Discord confirms 2xx.
 */
async function dispatch(eventType, data = {}, opts = {}) {
  const spec = EVENTS[eventType];
  if (!spec && !opts.isTest) {
    throw new Error(`Unknown notification event type: ${eventType}`);
  }

  const channelKey = opts.isTest ? W.assertChannelKey(opts.channelKey) : spec.channel;
  const category = opts.isTest ? W.CHANNELS[channelKey].category : spec.category;
  const severity = opts.severity || (spec ? spec.severity : 'SUCCESS');
  const title = S.cleanStr(data.title || (spec ? spec.defaultTitle : 'Discord Connection Test'), 200);
  const description = S.cleanStr(data.description || 'Event triggered.', 1200);
  const now = Date.now();
  const dedupKey = data.dedupKey ? String(data.dedupKey).slice(0, 140) : null;
  const dedupWindowMs = Number.isFinite(opts.dedupWindowMs) ? opts.dedupWindowMs : 5 * 60 * 1000;

  W.ensureChannelRows();
  W.pruneExpiredHistory(now);

  let eventId;
  let shouldDeliver = false;
  let skippedReason = null;

  db.tx(() => {
    if (dedupKey) {
      const recent = db.get(
        'SELECT event_id FROM discord_notifications WHERE dedup_key = ? AND created_at > ? AND status != \'FAILED\' LIMIT 1',
        dedupKey, now - dedupWindowMs,
      );
      if (recent) {
        skippedReason = 'duplicate_prevented';
        eventId = recent.event_id;
        return;
      }
    }

    const chRow = db.get('SELECT enabled FROM discord_notification_channels WHERE channel_key = ?', channelKey);
    const channelEnabled = !!(chRow && chRow.enabled);
    eventId = W.newEventId();
    const expiresAt = now + W.RETENTION_MS;

    if (!channelEnabled && !opts.isTest) {
      skippedReason = 'channel_disabled';
      db.run(
        `INSERT INTO discord_notifications(event_id,event_type,event_category,channel_key,title,description,status,retry_count,error_message,dedup_key,created_at,expires_at)
         VALUES (?,?,?,?,?,?,'SKIPPED',0,'Channel notifications disabled by admin.',?,?,?)`,
        eventId, eventType, category, channelKey, title, description, dedupKey, now, expiresAt,
      );
      return;
    }

    shouldDeliver = true;
    db.run(
      `INSERT INTO discord_notifications(event_id,event_type,event_category,channel_key,title,description,status,retry_count,error_message,dedup_key,created_at,expires_at)
       VALUES (?,?,?,?,?,?,'PENDING',0,'',?,?,?)`,
      eventId, eventType, category, channelKey, title, description, dedupKey, now, expiresAt,
    );
    db.run('UPDATE discord_notification_channels SET last_status = \'PENDING\', updated_at = ? WHERE channel_key = ?', now, channelKey);
  });

  if (!shouldDeliver) {
    return {
      ok: false,
      skipped: true,
      duplicate: skippedReason === 'duplicate_prevented',
      reason: skippedReason,
      eventId,
      channel: channelKey,
    };
  }

  const snap = data.snapshot || getStatusSnapshot();
  const payload = buildEmbed({
    eventType,
    category,
    title,
    description,
    severity,
    eventId,
    snap,
    extraFields: data.fields || [],
  });

  const delivery = await W.deliverWebhookEvent(eventId, channelKey, payload, opts);
  return {
    ok: delivery.delivered,
    skipped: false,
    duplicate: false,
    eventId,
    channel: channelKey,
    status: delivery.status,
    retryCount: delivery.retryCount,
    httpStatus: delivery.httpStatus,
    error: delivery.error,
  };
}

/** Manual Admin test connection for a specific channel. */
async function testChannel(channelKey, adminEmail, opts = {}) {
  const key = W.assertChannelKey(channelKey);
  const meta = W.CHANNELS[key];
  return dispatch('system.test_connection', {
    title: `Connection Test — ${meta.label}`,
    description: `Manual Discord connection verification triggered from Admin Panel → Store Customisation → maintenance.`,
    fields: [
      { name: 'Target Channel', value: meta.label, inline: true },
      { name: 'Triggered By', value: String(adminEmail || 'Admin').replace(/(.{2}).*(@.*)/, '$1***$2'), inline: true },
    ],
  }, {
    ...opts,
    isTest: true,
    channelKey: key,
    severity: 'SUCCESS',
  });
}

module.exports = {
  EVENTS,
  COLORS,
  maskEmail,
  getStatusSnapshot,
  dispatch,
  testChannel,
};
