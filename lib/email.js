'use strict';
// Complete Advanced Email System: Resend provider adapter, persistent SQLite queue & retries,
// 20 responsive Mango SMP HTML/text templates, automation rules, logs, secret redaction, and restart recovery.
const crypto = require('crypto');
const db = require('./db');
const S = require('./secure');
const Providers = require('./emailProviders');
const { HttpError } = S;

const DEFAULT_EMAIL_FROM = 'updates@mangosmp.bond';
const DEFAULT_FROM_NAME = 'Mango SMP';
const MAX_RETRY_CAP = 8;

const DEFAULT_AUTOMATION = {
  account_welcome: true,
  account_registration: true,
  account_security: true,
  account_password_reset: true,
  account_password_change: true,
  store_purchase: true,
  store_order_details: true,
  store_payment_success: true,
  store_payment_failed: true,
  store_payment_pending: true,
  store_order_status: true,
  store_refund: true,
  maint_confirmation: true,
  maint_scheduled: true,
  maint_started: true,
  maint_progress: true,
  maint_announcement: true,
  maint_completed: true,
  maint_cancelled: true,
};

const TEMPLATE_AUTOMATION_MAP = {
  welcome: 'account_welcome',
  registration_confirmation: 'account_registration',
  account_security: 'account_security',
  password_reset: 'account_password_reset',
  password_change: 'account_password_change',
  purchase_confirmation: 'store_purchase',
  order_details: 'store_order_details',
  payment_successful: 'store_payment_success',
  payment_failed: 'store_payment_failed',
  payment_pending: 'store_payment_pending',
  order_status_update: 'store_order_status',
  refund_notification: 'store_refund',
  subscription_confirmation: 'maint_confirmation',
  maintenance_scheduled: 'maint_scheduled',
  maintenance_started: 'maint_started',
  progress_update: 'maint_progress',
  maintenance_announcement: 'maint_announcement',
  maintenance_completed: 'maint_completed',
  maintenance_cancelled: 'maint_cancelled',
};

const DEFAULT_TEMPLATES = [
  {
    templateKey: 'welcome',
    category: 'ACCOUNT',
    name: 'Welcome Email',
    subject: 'Welcome to {{store_name}}, {{customer_name}}!',
    heading: 'Welcome to MANGO SMP',
    bodyTemplate: 'Hello {{customer_name}},\n\nYour email ({{customer_email}}) is now connected to your MANGO SMP store profile. You can view orders, manage wallet funds, and receive verified delivery alerts directly in your inbox.',
    ctaLabel: 'Open Storefront',
    ctaUrl: '{{site_url}}',
  },
  {
    templateKey: 'registration_confirmation',
    category: 'ACCOUNT',
    name: 'Registration & Email Verification',
    subject: '{{store_name}}: Confirm your email address',
    heading: 'Verify Your Email Address',
    bodyTemplate: 'Hello {{customer_name}},\n\nPlease confirm {{customer_email}} for your MANGO SMP account using the button below. This single-use verification link expires in {{expires_minutes}} minutes.',
    ctaLabel: 'Verify Email Address',
    ctaUrl: '{{verify_url}}',
  },
  {
    templateKey: 'account_security',
    category: 'ACCOUNT',
    name: 'Account Security Notification',
    subject: '{{store_name}}: Security activity on your account',
    heading: 'Account Security Notice',
    bodyTemplate: 'Hello {{customer_name}},\n\nWe recorded a security update on your MANGO SMP account:\nEvent: {{security_event}}\n\nIf you did not authorize this change, please review your security settings or contact support immediately.',
    ctaLabel: 'Review Security Settings',
    ctaUrl: '{{support_url}}',
  },
  {
    templateKey: 'password_reset',
    category: 'ACCOUNT',
    name: 'Password Reset',
    subject: '{{store_name}}: Password reset request',
    heading: 'Reset Your Password',
    bodyTemplate: 'Hello {{customer_name}},\n\nA password reset was requested for {{customer_email}}. Click the button below to choose a new password. This single-use link expires in {{expires_minutes}} minutes.\n\nIf you did not request this, you can safely ignore this message.',
    ctaLabel: 'Reset Password',
    ctaUrl: '{{reset_url}}',
  },
  {
    templateKey: 'password_change',
    category: 'ACCOUNT',
    name: 'Password Change Notification',
    subject: '{{store_name}}: Your password was changed',
    heading: 'Password Updated',
    bodyTemplate: 'Hello {{customer_name}},\n\nYour password for {{customer_email}} was successfully updated and all other active sessions have been signed out.\n\nIf this was not you, contact support immediately.',
    ctaLabel: 'Contact Support',
    ctaUrl: '{{support_url}}',
  },
  {
    templateKey: 'purchase_confirmation',
    category: 'STORE',
    name: 'Purchase Confirmation',
    subject: '{{store_name}}: Order #{{order_id}} confirmed ({{item_name}})',
    heading: 'Purchase Confirmed',
    bodyTemplate: 'Hello {{customer_name}},\n\nThank you for your purchase on MANGO SMP!\nOrder ID: {{order_id}}\nItem: {{item_name}}\nTotal Paid: {{order_total}}\nPayment Status: {{payment_status}}\nDelivery Status: {{order_status}}\n\nYour in-game rewards are queued for automatic server delivery.',
    ctaLabel: 'View Order History',
    ctaUrl: '{{site_url}}/account',
  },
  {
    templateKey: 'order_details',
    category: 'STORE',
    name: 'Order Details Summary',
    subject: '{{store_name}}: Order #{{order_id}} details & delivery receipt',
    heading: 'Order Receipt & Details',
    bodyTemplate: 'Hello {{customer_name}},\n\nHere are the full details for your order:\nOrder ID: {{order_id}}\nPackage: {{item_name}}\nTotal: {{order_total}}\nCurrent Delivery State: {{order_status}}',
    ctaLabel: 'Open Account Orders',
    ctaUrl: '{{site_url}}/account',
  },
  {
    templateKey: 'payment_successful',
    category: 'STORE',
    name: 'Payment Successful',
    subject: '{{store_name}}: Payment successful — {{order_total}} credited',
    heading: 'Payment Verified & Credited',
    bodyTemplate: 'Hello {{customer_name}},\n\nYour payment reference {{order_id}} has been verified by our payment provider.\nAmount Credited: {{order_total}}\nStatus: {{payment_status}}\n\nYour wallet balance is ready to spend in the store.',
    ctaLabel: 'Visit Store',
    ctaUrl: '{{site_url}}/store',
  },
  {
    templateKey: 'payment_failed',
    category: 'STORE',
    name: 'Payment Failed',
    subject: '{{store_name}}: Payment failed for {{order_id}}',
    heading: 'Payment Could Not Be Completed',
    bodyTemplate: 'Hello {{customer_name}},\n\nYour payment attempt ({{order_id}}) for {{order_total}} was reported as {{payment_status}}.\nDetails: {{failure_reason}}\n\nNo funds were charged to your wallet balance.',
    ctaLabel: 'Try Again in Wallet',
    ctaUrl: '{{site_url}}/account',
  },
  {
    templateKey: 'payment_pending',
    category: 'STORE',
    name: 'Payment Pending',
    subject: '{{store_name}}: Payment pending for {{order_id}}',
    heading: 'Awaiting Payment Confirmation',
    bodyTemplate: 'Hello {{customer_name}},\n\nYour deposit request ({{order_id}}) for {{order_total}} is currently {{payment_status}}.\nOnce verified by our payment system, your wallet will be credited automatically.',
    ctaLabel: 'Check Payment Status',
    ctaUrl: '{{site_url}}/account',
  },
  {
    templateKey: 'order_status_update',
    category: 'STORE',
    name: 'Order Status Update',
    subject: '{{store_name}}: Order #{{order_id}} is now {{order_status}}',
    heading: 'Order Delivery Update',
    bodyTemplate: 'Hello {{customer_name}},\n\nYour order #{{order_id}} ({{item_name}}) has updated to: {{order_status}}.\nJoin the Minecraft server anytime to enjoy your unlocked rewards.',
    ctaLabel: 'View Order',
    ctaUrl: '{{site_url}}/account',
  },
  {
    templateKey: 'refund_notification',
    category: 'STORE',
    name: 'Refund Notification',
    subject: '{{store_name}}: Refund processed for Order #{{order_id}}',
    heading: 'Wallet Refund Credited',
    bodyTemplate: 'Hello {{customer_name}},\n\nA verified refund of {{order_total}} for order #{{order_id}} has been credited back to your MANGO SMP wallet.\nStatus: {{payment_status}}',
    ctaLabel: 'View Wallet History',
    ctaUrl: '{{site_url}}/account',
  },
  {
    templateKey: 'subscription_confirmation',
    category: 'MAINTENANCE',
    name: 'Notify Me Subscription Confirmation',
    subject: '{{store_name}}: You\'re subscribed to maintenance updates',
    heading: 'Subscription Confirmed',
    bodyTemplate: 'Hello {{customer_name}},\n\nYou are subscribed to receive maintenance confirmations, important progress updates, and reopening alerts for {{store_name}} ({{maintenance_title}}).\nNotification Mode: both_updates',
    ctaLabel: 'Visit MANGO SMP',
    ctaUrl: '{{site_url}}',
  },
  {
    templateKey: 'maintenance_scheduled',
    category: 'MAINTENANCE',
    name: 'Maintenance Scheduled',
    subject: '{{store_name}}: Maintenance scheduled — {{maintenance_title}}',
    heading: 'Scheduled Maintenance Notice',
    bodyTemplate: 'Hello {{customer_name}},\n\nUpcoming store maintenance has been scheduled for {{store_name}}.\nMode: {{maintenance_mode}}\nStart: {{start_time}}\nEstimated Reopening: {{eta_time}}\n\n{{maintenance_message}}',
    ctaLabel: 'Check Store Status',
    ctaUrl: '{{site_url}}',
  },
  {
    templateKey: 'maintenance_started',
    category: 'MAINTENANCE',
    name: 'Maintenance Started',
    subject: '{{store_name}}: Maintenance started ({{maintenance_mode}})',
    heading: 'Maintenance Now Active',
    bodyTemplate: 'Hello {{customer_name}},\n\nMaintenance is now in progress on {{store_name}}.\nMode: {{maintenance_mode}}\nCurrent Stage: {{maintenance_stage}} ({{maintenance_progress}}%)\nEstimated Reopening: {{eta_time}}\n\n{{maintenance_message}}',
    ctaLabel: 'View Live Status',
    ctaUrl: '{{site_url}}',
  },
  {
    templateKey: 'progress_update',
    category: 'MAINTENANCE',
    name: 'Important Maintenance Progress',
    subject: '{{store_name}}: Maintenance progress {{maintenance_progress}}% — {{maintenance_title}}',
    heading: 'Important Maintenance Update',
    bodyTemplate: 'Hello {{customer_name}},\n\nMaintenance work has reached a new milestone.\nProgress: {{maintenance_progress}}%\nStage: {{maintenance_stage}}\n\n{{maintenance_message}}',
    ctaLabel: 'View Maintenance Progress',
    ctaUrl: '{{site_url}}',
  },
  {
    templateKey: 'maintenance_announcement',
    category: 'MAINTENANCE',
    name: 'Maintenance Announcement',
    subject: '{{store_name}}: {{maintenance_title}}',
    heading: 'Store Administration Announcement',
    bodyTemplate: 'Hello {{customer_name}},\n\nImportant announcement from the {{store_name}} team:\n\n{{maintenance_message}}',
    ctaLabel: 'Visit MANGO SMP',
    ctaUrl: '{{site_url}}',
  },
  {
    templateKey: 'maintenance_completed',
    category: 'MAINTENANCE',
    name: 'Maintenance Completed',
    subject: '{{store_name}}: Maintenance completed — store is back online!',
    heading: 'Store Back Online',
    bodyTemplate: 'Hello {{customer_name}},\n\nMaintenance on {{store_name}} is complete (100%) and all normal store services are back online!\n\n{{maintenance_message}}',
    ctaLabel: 'Open Storefront',
    ctaUrl: '{{site_url}}',
  },
  {
    templateKey: 'maintenance_cancelled',
    category: 'MAINTENANCE',
    name: 'Maintenance Cancelled / Schedule Update',
    subject: '{{store_name}}: Scheduled maintenance cancelled',
    heading: 'Maintenance Schedule Updated',
    bodyTemplate: 'Hello {{customer_name}},\n\nThe previously scheduled maintenance window ({{maintenance_title}}) has been cancelled and {{store_name}} remains online.\n\n{{maintenance_message}}',
    ctaLabel: 'Open Storefront',
    ctaUrl: '{{site_url}}',
  },
  {
    templateKey: 'admin_delivery_alert',
    category: 'ADMIN',
    name: 'Admin Email Delivery Alert',
    subject: '{{store_name}} Admin Alert: {{alert_title}}',
    heading: 'System Email Delivery Alert',
    bodyTemplate: 'Administrator Alert,\n\n{{alert_message}}\n\nInspect Admin Panel → Email → Email Logs for full delivery diagnostics.',
    ctaLabel: 'Open Email Dashboard',
    ctaUrl: '{{site_url}}/admin#email',
  },
];

const TEMPLATE_DEFS = DEFAULT_TEMPLATES.map((t) => ({ key: t.templateKey, label: t.name }));

/* ---------- settings & config ---------- */
function safeJsonParse(raw, fallback) {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : fallback;
  } catch (_) {
    return fallback;
  }
}

function getAutomationConfig() {
  const saved = safeJsonParse(S.getSetting('email_automation_json', '{}'), {});
  return { ...DEFAULT_AUTOMATION, ...saved };
}

function getConfig() {
  const apiKey = String(S.getSetting('resend_api_key') || process.env.RESEND_API_KEY || '').trim();
  const from = String(
    S.getSetting('email_from') ||
    process.env.EMAIL_FROM ||
    process.env.RESEND_FROM_EMAIL ||
    S.getSetting('resend_from_email') ||
    DEFAULT_EMAIL_FROM
  ).trim();
  const fromName = String(S.getSetting('email_from_name') || DEFAULT_FROM_NAME).trim() || DEFAULT_FROM_NAME;
  const replyTo = String(S.getSetting('email_reply_to') || '').trim();
  const provider = String(S.getSetting('email_provider') || 'resend').toLowerCase();
  return { apiKey, from, fromEmail: from, fromName, replyTo, provider, configured: !!(apiKey && from) };
}

function getEmailSettings() {
  const cfg = getConfig();
  const adminRow = db.get('SELECT email FROM admin WHERE id = 1');
  const maxRetriesRaw = parseInt(S.getSetting('email_queue_max_retries', '4'), 10);
  const rateRaw = parseInt(S.getSetting('email_rate_limit_per_min', '60'), 10);
  return {
    enabled: S.getSetting('email_enabled', '1') !== '0',
    provider: cfg.provider,
    fromEmail: cfg.from,
    fromName: cfg.fromName,
    replyTo: cfg.replyTo,
    configured: cfg.configured,
    hasApiKey: !!cfg.apiKey,
    apiKeySource: S.getSetting('resend_api_key') ? 'saved' : (process.env.RESEND_API_KEY ? 'env' : 'none'),
    maskedApiKey: cfg.apiKey ? ('••••••••' + (cfg.apiKey.length >= 12 ? cfg.apiKey.slice(-4) : '')) : '',
    fromSource: S.getSetting('email_from') ? 'saved' : ((process.env.EMAIL_FROM || process.env.RESEND_FROM_EMAIL) ? 'env' : 'default'),
    maxRetries: Number.isInteger(maxRetriesRaw) ? Math.min(MAX_RETRY_CAP, Math.max(1, maxRetriesRaw)) : 4,
    rateLimitPerMin: Number.isInteger(rateRaw) ? Math.min(500, Math.max(5, rateRaw)) : 60,
    adminAlertsEnabled: S.getSetting('email_admin_alerts_enabled', '0') === '1',
    adminAlertTo: S.getSetting('email_admin_alert_to', '') || (adminRow ? adminRow.email : ''),
    notifySubscribersOnUpdate: S.getSetting('maint_notify_email', '1') !== '0',
    emailNotificationMode: 'both_updates',
    automation: getAutomationConfig(),
    lastCheck: safeJsonParse(S.getSetting('email_provider_last_check', 'null'), null),
    lastSuccessAt: S.getInt('email_last_success_at', 0) || null,
    lastError: S.getSetting('email_last_error', ''),
  };
}

/* ---------- DB template sync & safe sanitization ---------- */
let templatesSeeded = false;
function ensureDefaultTemplates() {
  if (templatesSeeded) {
    // Verify at least DEFAULT_TEMPLATES count exists in case tests restored/wiped DB
    const n = db.get('SELECT COUNT(*) AS n FROM email_templates');
    if (n && n.n >= DEFAULT_TEMPLATES.length) return;
  }
  const now = Date.now();
  db.tx(() => {
    for (const t of DEFAULT_TEMPLATES) {
      db.run(
        `INSERT OR IGNORE INTO email_templates(template_key,category,name,enabled,subject,heading,body_template,cta_label,cta_url,sender_name,is_customized,updated_by,updated_at)
         VALUES (?,?,?,1,?,?,?,?,?,?,0,'system',?)`,
        t.templateKey, t.category, t.name, t.subject, t.heading, t.bodyTemplate, t.ctaLabel, t.ctaUrl, '', now,
      );
    }
  });
  templatesSeeded = true;
}

function getTemplate(key) {
  ensureDefaultTemplates();
  return db.get('SELECT * FROM email_templates WHERE template_key = ?', String(key || '').trim());
}

function templateView(r) {
  if (!r) return null;
  return {
    key: r.template_key,
    templateKey: r.template_key,
    category: r.category,
    name: r.name,
    enabled: !!r.enabled,
    subject: r.subject,
    heading: r.heading,
    bodyTemplate: r.body_template,
    ctaLabel: r.cta_label,
    ctaUrl: r.cta_url,
    senderName: r.sender_name,
    isCustomized: !!r.is_customized,
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
  };
}

function listTemplates() {
  ensureDefaultTemplates();
  return db.all('SELECT * FROM email_templates ORDER BY category, name').map(templateView);
}

function sanitizeTemplateText(raw, maxLen = 4000) {
  return String(raw || '')
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/?script[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=/gi, ' data-blocked=')
    .replace(/javascript:/gi, '')
    .trim()
    .slice(0, maxLen);
}

function saveTemplate(key, b = {}, adminEmail = 'admin', req = null) {
  ensureDefaultTemplates();
  const cur = db.get('SELECT * FROM email_templates WHERE template_key = ?', String(key || '').trim());
  if (!cur) throw new HttpError(404, 'not_found', 'Email template not found.');

  const enabled = b.enabled !== undefined ? (b.enabled ? 1 : 0) : cur.enabled;
  const subject = b.subject !== undefined ? S.cleanStr(sanitizeTemplateText(b.subject, 200), 200, { allowEmpty: false, name: 'Template subject' }) : cur.subject;
  const heading = b.heading !== undefined ? S.cleanStr(sanitizeTemplateText(b.heading, 160), 160, { allowEmpty: false, name: 'Template heading' }) : cur.heading;
  const bodyTemplate = b.bodyTemplate !== undefined ? S.cleanStr(sanitizeTemplateText(b.bodyTemplate, 4000), 4000, { allowEmpty: false, name: 'Template body' }) : cur.body_template;
  const ctaLabel = b.ctaLabel !== undefined ? S.cleanStr(sanitizeTemplateText(b.ctaLabel, 80), 80) : cur.cta_label;
  const ctaUrl = b.ctaUrl !== undefined ? S.cleanStr(sanitizeTemplateText(b.ctaUrl, 400), 400) : cur.cta_url;
  const senderName = b.senderName !== undefined ? S.cleanStr(sanitizeTemplateText(b.senderName, 80), 80) : cur.sender_name;

  if (ctaUrl && !/^(https?:\/\/|\/|\{\{[a-z0-9_]+\}\})/i.test(ctaUrl)) {
    throw new HttpError(400, 'invalid_url', 'Button URL must start with https://, /, or a safe {{variable}}.');
  }

  db.run(
    `UPDATE email_templates SET enabled=?, subject=?, heading=?, body_template=?, cta_label=?, cta_url=?, sender_name=?, is_customized=1, updated_by=?, updated_at=? WHERE template_key=?`,
    enabled, subject, heading, bodyTemplate, ctaLabel, ctaUrl, senderName, adminEmail, Date.now(), cur.template_key,
  );
  S.audit(adminEmail, 'email.template_update', { templateKey: cur.template_key, enabled: !!enabled }, req);
  return templateView(getTemplate(cur.template_key));
}

function restoreTemplateDefault(key, adminEmail = 'admin', req = null) {
  ensureDefaultTemplates();
  const def = DEFAULT_TEMPLATES.find((t) => t.templateKey === key);
  if (!def) throw new HttpError(404, 'not_found', 'Default template definition not found.');
  db.run(
    `UPDATE email_templates SET enabled=1, subject=?, heading=?, body_template=?, cta_label=?, cta_url=?, sender_name='', is_customized=0, updated_by=?, updated_at=? WHERE template_key=?`,
    def.subject, def.heading, def.bodyTemplate, def.ctaLabel, def.ctaUrl, adminEmail, Date.now(), def.templateKey,
  );
  S.audit(adminEmail, 'email.template_restore', { templateKey: def.templateKey }, req);
  return templateView(getTemplate(def.templateKey));
}

/* ---------- safe HTML/Text renderer ---------- */
function escHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildVars(data = {}) {
  const storeName = String(data.storeName || S.getSetting('store_name', 'MANGO SMP') || 'MANGO SMP').slice(0, 80);
  const siteUrl = String(data.siteUrl || S.getSetting('public_url', '') || S.getSetting('website_url', '') || 'https://store.mangomc.xyz').replace(/\/+$/, '').slice(0, 240);
  const supportUrl = String(data.supportUrl || S.getSetting('maint_support_url', '') || S.getSetting('discord_invite', '') || siteUrl).slice(0, 240);
  const progress = Number.isFinite(Number(data.progress)) ? Math.min(100, Math.max(0, Math.round(Number(data.progress)))) : 0;
  return {
    store_name: storeName,
    site_url: siteUrl,
    support_url: supportUrl,
    customer_name: String(data.customerName || data.mcUsername || data.customer_name || 'Mango SMP Player').slice(0, 80),
    customer_email: String(data.customerEmail || data.toEmail || data.customer_email || '').slice(0, 160),
    order_id: String(data.orderId || data.order_id || 'MK-PREVIEW').slice(0, 60),
    order_total: String(data.orderTotal || data.order_total || '₹0.00').slice(0, 40),
    item_name: String(data.itemName || data.item_name || 'Store Package').slice(0, 140),
    payment_status: String(data.paymentStatus || data.payment_status || 'PAID').slice(0, 40),
    order_status: String(data.orderStatus || data.order_status || 'PENDING').slice(0, 40),
    failure_reason: String(data.failureReason || data.failure_reason || 'Payment provider declined transaction.').slice(0, 220),
    maintenance_title: String(data.title || data.maintenance_title || 'Maintenance Update').slice(0, 140),
    maintenance_message: String(data.message || data.maintenance_message || '').slice(0, 1200),
    maintenance_mode: String(data.modeLabel || data.maintenance_mode || 'Maintenance').slice(0, 60),
    maintenance_stage: String(data.stage || data.maintenance_stage || 'Store updates').slice(0, 100),
    maintenance_progress: String(progress),
    start_time: data.whenTs ? new Date(data.whenTs).toUTCString() : (data.start_time || 'Immediate'),
    eta_time: data.etaTs ? new Date(data.etaTs).toUTCString() : (data.eta_time || 'To be announced'),
    security_event: String(data.securityEvent || data.security_event || 'Account security settings updated').slice(0, 200),
    verify_url: String(data.verifyUrl || data.verify_url || siteUrl + '/account').slice(0, 500),
    reset_url: String(data.resetUrl || data.reset_url || siteUrl + '/login').slice(0, 500),
    expires_minutes: String(data.expiresMinutes || data.expires_minutes || 15),
    unsubscribe_url: String(data.unsubscribeUrl || data.unsubscribe_url || '').slice(0, 500),
    alert_title: String(data.alertTitle || data.alert_title || 'Delivery Warning').slice(0, 140),
    alert_message: String(data.alertMessage || data.alert_message || '').slice(0, 800),
    year: String(new Date().getUTCFullYear()),
  };
}

function interpolate(str, vars, { htmlEscape = false } = {}) {
  return String(str || '').replace(/\{\{([a-z0-9_]+)\}\}/gi, (_, k) => {
    const key = String(k).toLowerCase();
    const val = Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : '';
    return htmlEscape ? escHtml(val) : String(val);
  });
}

function safeRenderedUrl(rawUrl, fallback) {
  const s = String(rawUrl || '').trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (/^\//.test(s) && fallback && /^https?:\/\//i.test(fallback)) return fallback + s;
  return /^https?:\/\//i.test(fallback || '') ? fallback : '';
}

function redactSecrets(text) {
  return String(text || '')
    .replace(/([?&][a-z0-9_]*(?:token|code|key|secret)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/re_[A-Za-z0-9_-]{8,}/gi, '[REDACTED_KEY]');
}

function buildTemplate(type, data = {}) {
  const tplRow = getTemplate(type);
  const vars = buildVars(data);

  const fallbackSubject = `${vars.store_name}: ${vars.maintenance_title}`;
  const rawSubj = tplRow ? tplRow.subject : fallbackSubject;
  const rawHead = tplRow ? tplRow.heading : vars.maintenance_title;
  const rawBody = tplRow ? tplRow.body_template : vars.maintenance_message;
  const rawCtaLabel = tplRow ? tplRow.cta_label : '';
  const rawCtaUrl = tplRow ? tplRow.cta_url : '';

  const subject = interpolate(rawSubj, vars, { htmlEscape: false }).replace(/[\r\n]+/g, ' ').slice(0, 200);
  const heading = interpolate(rawHead, vars, { htmlEscape: false });
  const plainBody = interpolate(rawBody, vars, { htmlEscape: false });
  const ctaLabel = interpolate(rawCtaLabel, vars, { htmlEscape: false });
  const resolvedCtaUrl = safeRenderedUrl(interpolate(rawCtaUrl, vars, { htmlEscape: false }), vars.site_url);

  const htmlParagraphs = plainBody
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 14px 0;line-height:1.65;color:#e5e9f0;">${escHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');

  const ctaHtml = ctaLabel && resolvedCtaUrl
    ? `<div style="margin:22px 0 10px 0;"><a href="${escHtml(resolvedCtaUrl)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background:linear-gradient(135deg,#FFA726,#FF8C00);color:#080a0f;font-weight:700;text-decoration:none;font-size:14px;">${escHtml(ctaLabel)}</a></div>`
    : '';

  const unsubHtml = vars.unsubscribe_url && /^https?:\/\//i.test(vars.unsubscribe_url)
    ? `<p style="margin:12px 0 0 0;font-size:12px;color:#9aa5b4;">Don't want maintenance emails? <a href="${escHtml(vars.unsubscribe_url)}" style="color:#FFA726;">Unsubscribe</a></p>`
    : '';

  const html = `<!doctype html>
<html lang="en">
<body style="margin:0;padding:24px;background:#04060a;font-family:Arial,Helvetica,sans-serif;color:#f3f5f8;">
  <div style="max-width:600px;margin:0 auto;background:#090d14;border:1px solid rgba(255,167,38,0.28);border-radius:16px;overflow:hidden;">
    <div style="padding:18px 24px;background:linear-gradient(135deg,rgba(255,167,38,0.16),rgba(10,13,20,0.96));border-bottom:1px solid rgba(255,255,255,0.08);">
      <div style="font-size:11px;letter-spacing:1.4px;color:#FFD700;font-weight:700;text-transform:uppercase;">${escHtml(vars.store_name)} · AUTOMATED NOTIFICATION</div>
      <h1 style="margin:8px 0 0 0;font-size:22px;line-height:1.25;color:#FFA726;">${escHtml(heading)}</h1>
    </div>
    <div style="padding:24px;">
      ${htmlParagraphs}
      ${ctaHtml}
    </div>
    <div style="padding:16px 24px;background:#06080d;border-top:1px solid rgba(255,255,255,0.07);font-size:12px;color:#8b95a5;">
      <div>${escHtml(vars.store_name)} Store &amp; Community · Support: <a href="${escHtml(vars.support_url)}" style="color:#FFD700;text-decoration:none;">${escHtml(vars.support_url)}</a></div>
      ${unsubHtml}
    </div>
  </div>
</body>
</html>`.trim();

  const textParts = [
    `${vars.store_name} — ${subject}`,
    '',
    plainBody,
    ctaLabel && resolvedCtaUrl ? `\n${ctaLabel}: ${resolvedCtaUrl}` : '',
    vars.unsubscribe_url ? `\nUnsubscribe: ${vars.unsubscribe_url}` : '',
  ].filter((x) => x !== undefined && x !== null && x !== '');

  return {
    templateKey: tplRow ? tplRow.template_key : type,
    category: tplRow ? tplRow.category : 'SYSTEM',
    enabled: tplRow ? !!tplRow.enabled : true,
    senderName: tplRow ? tplRow.sender_name : '',
    subject,
    heading,
    html,
    text: textParts.join('\n'),
  };
}

/* ---------- preference & rule checks ---------- */
function getCustomerEmailPrefs(customerRow) {
  const base = { marketing: true, orders: true, security: true, maintenance: true };
  if (!customerRow || !customerRow.email_prefs) return base;
  return { ...base, ...safeJsonParse(customerRow.email_prefs, {}) };
}

function shouldSendEmailEvent({ category, eventType, templateKey, customerId = null, bypassChecks = false }) {
  if (bypassChecks) return { allow: true };
  const settings = getEmailSettings();
  if (!settings.enabled) return { allow: false, reason: 'email_system_disabled' };

  const tpl = getTemplate(templateKey);
  if (tpl && !tpl.enabled) return { allow: false, reason: 'template_disabled' };

  const autoKey = TEMPLATE_AUTOMATION_MAP[templateKey] || TEMPLATE_AUTOMATION_MAP[eventType];
  if (autoKey && settings.automation[autoKey] === false) {
    return { allow: false, reason: `automation_disabled:${autoKey}` };
  }

  if (customerId) {
    const c = db.get('SELECT email_prefs FROM customers WHERE id = ?', customerId);
    if (c) {
      const prefs = getCustomerEmailPrefs(c);
      if (category === 'STORE' && prefs.orders === false) return { allow: false, reason: 'customer_pref_orders_off' };
      if (category === 'ACCOUNT' && templateKey !== 'password_reset' && templateKey !== 'registration_confirmation' && prefs.security === false) {
        return { allow: false, reason: 'customer_pref_security_off' };
      }
      if (category === 'MAINTENANCE' && prefs.maintenance === false) return { allow: false, reason: 'customer_pref_maintenance_off' };
    }
  }
  return { allow: true };
}

/* ---------- persistent queue, rate limit, retry & restart recovery ---------- */
let workerRunning = false;

function recoverQueue() {
  try {
    const now = Date.now();
    const stuck = db.all("SELECT log_id FROM email_queue WHERE status = 'SENDING'");
    if (!stuck.length) return 0;
    db.tx(() => {
      db.run("UPDATE email_queue SET status = 'QUEUED', locked_at = NULL, next_run_at = ?, updated_at = ? WHERE status = 'SENDING'", now, now);
      db.run("UPDATE email_logs SET status = 'QUEUED', updated_at = ? WHERE status = 'SENDING'", now);
    });
    return stuck.length;
  } catch (e) {
    console.warn('[email recover]', e.message);
    return 0;
  }
}

function sendAdminFailureAlert(logRow, errMsg) {
  try {
    const settings = getEmailSettings();
    if (!settings.adminAlertsEnabled || !settings.adminAlertTo || !Providers.EMAIL_RE.test(settings.adminAlertTo)) return;
    if (logRow.category === 'ADMIN' || logRow.template_key === 'admin_delivery_alert') return; // prevent recursion
    enqueueEmail({
      toEmail: settings.adminAlertTo,
      category: 'ADMIN',
      eventType: 'admin.delivery_failure_alert',
      templateKey: 'admin_delivery_alert',
      data: {
        alertTitle: `Failed ${logRow.category} Email (${logRow.template_key})`,
        alertMessage: `Delivery to ${logRow.recipient} failed after ${logRow.attempt_count} attempt(s): ${errMsg}`,
      },
      dedupKey: `admin.alert:${logRow.public_id}`,
      bypassChecks: true,
      background: true,
    });
  } catch (_) { /* never crash */ }
}

async function deliverJob(jobId) {
  const job = db.get('SELECT q.*, l.recipient, l.category, l.event_type, l.template_key, l.subject, l.public_id FROM email_queue q JOIN email_logs l ON l.id = q.log_id WHERE q.id = ?', jobId);
  if (!job || ['COMPLETED', 'FAILED', 'CANCELLED'].includes(job.status)) return null;

  const settings = getEmailSettings();
  const cfg = getConfig();
  const adapter = Providers.getAdapter(settings.provider);
  const now = Date.now();

  if (!adapter) {
    db.tx(() => {
      db.run("UPDATE email_queue SET status='FAILED', last_error='Unsupported email provider', updated_at=? WHERE id=?", now, job.id);
      db.run("UPDATE email_logs SET status='FAILED', failure_reason='Unsupported email provider', updated_at=? WHERE id=?", now, job.log_id);
    });
    return { ok: false, skipped: false, status: 'FAILED', error: 'Unsupported email provider' };
  }

  // Sliding-window rate limit check (60s)
  const sentLastMin = db.get("SELECT COUNT(*) AS n FROM email_logs WHERE sent_at > ?", now - 60000).n;
  if (sentLastMin >= settings.rateLimitPerMin) {
    const deferUntil = now + 15000;
    db.run("UPDATE email_queue SET status='RETRY_WAIT', next_run_at=?, last_error='Rate limit window reached; deferred', updated_at=? WHERE id=?", deferUntil, now, job.id);
    db.run("UPDATE email_logs SET status='QUEUED', next_retry_at=?, failure_reason='Deferred by rate limit', updated_at=? WHERE id=?", deferUntil, now, job.log_id);
    return { ok: false, skipped: true, status: 'QUEUED', deferred: true, error: 'Rate limit deferred' };
  }

  const claim = db.run("UPDATE email_queue SET status='SENDING', locked_at=?, attempt_count=attempt_count+1, updated_at=? WHERE id=? AND status IN ('QUEUED','RETRY_WAIT')", now, now, job.id);
  if (claim.changes !== 1) return null;
  db.run("UPDATE email_logs SET status='SENDING', attempt_count=attempt_count+1, updated_at=? WHERE id=?", now, job.log_id);

  const payload = safeJsonParse(job.payload_json, {});
  const sendCfg = { ...cfg, fromName: payload.senderName || cfg.fromName };
  const result = await adapter.send({
    to: job.recipient,
    replyTo: settings.replyTo,
    subject: payload.subject || job.subject,
    html: payload.html || '',
    text: payload.text || '',
  }, sendCfg);

  const doneAt = Date.now();
  const updatedAttempt = job.attempt_count + 1;

  if (result.ok) {
    db.tx(() => {
      db.run("UPDATE email_queue SET status='COMPLETED', locked_at=NULL, last_error='', updated_at=? WHERE id=?", doneAt, job.id);
      db.run(
        "UPDATE email_logs SET status='SENT', provider_msg_id=?, http_status=?, sent_at=?, failure_reason='', next_retry_at=NULL, updated_at=? WHERE id=?",
        result.id || '', result.httpStatus || 200, doneAt, doneAt, job.log_id,
      );
      S.setSetting('email_last_success_at', String(doneAt));
      S.setSetting('email_last_error', '');
    });
    return { ok: true, skipped: false, status: 'SENT', id: result.id || null, logId: job.public_id };
  }

  const safeErr = Providers.safeErrorText(result.error || 'Email delivery failed');
  const canRetry = !!(result.retryable && updatedAttempt < job.max_attempts);

  if (canRetry) {
    const backoffMs = result.retryAfterMs || Math.min(3600000, 15000 * Math.pow(2, updatedAttempt - 1));
    const nextRun = doneAt + backoffMs;
    db.tx(() => {
      db.run("UPDATE email_queue SET status='RETRY_WAIT', locked_at=NULL, next_run_at=?, last_error=?, updated_at=? WHERE id=?", nextRun, safeErr, doneAt, job.id);
      db.run("UPDATE email_logs SET status='QUEUED', http_status=?, failure_reason=?, next_retry_at=?, updated_at=? WHERE id=?", result.httpStatus || null, safeErr, nextRun, doneAt, job.log_id);
      S.setSetting('email_last_error', safeErr);
    });
    return { ok: false, skipped: false, retryScheduled: true, status: 'QUEUED', nextRetryAt: nextRun, error: safeErr, logId: job.public_id };
  }

  const finalStatus = result.skipped ? 'FAILED' : 'FAILED';
  db.tx(() => {
    db.run("UPDATE email_queue SET status='FAILED', locked_at=NULL, last_error=?, updated_at=? WHERE id=?", safeErr, doneAt, job.id);
    db.run("UPDATE email_logs SET status=?, http_status=?, failure_reason=?, next_retry_at=NULL, updated_at=? WHERE id=?", finalStatus, result.httpStatus || null, safeErr, doneAt, job.log_id);
    S.setSetting('email_last_error', safeErr);
  });

  const failedLog = db.get('SELECT * FROM email_logs WHERE id = ?', job.log_id);
  if (failedLog && !result.skipped) sendAdminFailureAlert(failedLog, safeErr);

  return {
    ok: false,
    skipped: !!result.skipped,
    status: result.skipped ? 'SKIPPED_NOT_CONFIGURED' : 'FAILED',
    error: safeErr,
    logId: job.public_id,
  };
}

async function processDueJobs(limit = 20) {
  if (workerRunning) return { processed: 0 };
  workerRunning = true;
  let processed = 0;
  try {
    const now = Date.now();
    const due = db.all(
      "SELECT id FROM email_queue WHERE status IN ('QUEUED','RETRY_WAIT') AND next_run_at <= ? ORDER BY next_run_at ASC, id ASC LIMIT ?",
      now, Math.min(50, Math.max(1, limit)),
    );
    for (const row of due) {
      await deliverJob(row.id);
      processed++;
    }
  } finally {
    workerRunning = false;
  }
  return { processed };
}

function enqueueEmail({
  toEmail,
  category = 'SYSTEM',
  eventType = 'email.send',
  templateKey = 'maintenance_announcement',
  data = {},
  dedupKey = null,
  customerId = null,
  orderPublicId = null,
  bypassChecks = false,
  background = false,
}) {
  const to = String(toEmail || '').trim();
  if (!Providers.EMAIL_RE.test(to)) {
    throw new HttpError(400, 'invalid_email', 'Invalid recipient email address.');
  }

  const check = shouldSendEmailEvent({ category, eventType, templateKey, customerId, bypassChecks });
  if (!check.allow) {
    return { queued: false, skipped: true, ok: false, status: 'SKIPPED', reason: check.reason };
  }

  if (dedupKey) {
    const cleanDedup = String(dedupKey).slice(0, 140);
    const existing = db.get(
      "SELECT public_id, status FROM email_logs WHERE dedup_key = ? AND status IN ('QUEUED','SENDING','SENT','DELIVERED') LIMIT 1",
      cleanDedup,
    );
    if (existing) {
      return { queued: false, duplicate: true, skipped: true, ok: true, status: existing.status, logId: existing.public_id };
    }
  }

  const rendered = buildTemplate(templateKey, { ...data, toEmail: to });
  const settings = getEmailSettings();
  const now = Date.now();
  const publicId = 'EML-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const safePreview = redactSecrets(rendered.text).slice(0, 2000);
  const resolvedCat = ['ACCOUNT', 'STORE', 'MAINTENANCE', 'ADMIN', 'SYSTEM', 'TEST'].includes(String(category).toUpperCase())
    ? String(category).toUpperCase()
    : rendered.category;

  const { logId, jobId } = db.tx(() => {
    const l = db.run(
      `INSERT INTO email_logs(public_id,recipient,category,event_type,template_key,subject,preview_text,provider,status,attempt_count,max_attempts,dedup_key,customer_id,order_public_id,queued_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'QUEUED', 0, ?, ?,?,?, ?,?,?)`,
      publicId, to, resolvedCat, String(eventType).slice(0, 80), rendered.templateKey,
      rendered.subject, safePreview, settings.provider, settings.maxRetries,
      dedupKey ? String(dedupKey).slice(0, 140) : null,
      customerId || null,
      orderPublicId || null,
      now, now, now,
    );
    const payload = JSON.stringify({
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      senderName: rendered.senderName || settings.fromName,
      sensitiveTokenEmail: !!(templateKey === 'password_reset' || templateKey === 'registration_confirmation'),
    });
    const q = db.run(
      `INSERT INTO email_queue(log_id,payload_json,status,attempt_count,max_attempts,next_run_at,created_at,updated_at)
       VALUES (?,?, 'QUEUED', 0, ?, ?, ?, ?)`,
      l.lastInsertRowid, payload, settings.maxRetries, now, now, now,
    );
    return { logId: l.lastInsertRowid, jobId: q.lastInsertRowid };
  });

  if (background) {
    setImmediate(() => {
      deliverJob(jobId).catch((e) => console.warn('[email background]', e.message));
    });
  }

  return { queued: true, duplicate: false, logId, jobId, publicId };
}

/* ---------- public / high-level send helpers ---------- */
async function sendTemplatedEmail(toEmail, templateType, data = {}, opts = {}) {
  const to = String(toEmail || '').trim();
  if (!Providers.EMAIL_RE.test(to)) {
    return { ok: false, skipped: true, status: 'FAILED', error: 'Invalid recipient email address.' };
  }
  const tpl = getTemplate(templateType);
  const category = opts.category || (tpl ? tpl.category : 'MAINTENANCE');
  const enq = enqueueEmail({
    toEmail: to,
    category,
    eventType: opts.eventType || templateType,
    templateKey: templateType,
    data,
    dedupKey: opts.dedupKey || null,
    customerId: opts.customerId || null,
    orderPublicId: opts.orderPublicId || null,
    bypassChecks: !!opts.bypassChecks,
    background: false,
  });
  if (!enq.queued) {
    return { ok: !!enq.ok, skipped: true, duplicate: !!enq.duplicate, status: enq.status || 'SKIPPED', error: enq.reason || 'Skipped' };
  }
  return await deliverJob(enq.jobId);
}

function sendBackgroundEventEmail(opts) {
  try {
    return enqueueEmail({ ...opts, background: true });
  } catch (e) {
    console.warn('[email trigger]', e.message);
    return { queued: false, error: e.message };
  }
}

async function sendNotifyMeConfirmation(opts) {
  return sendTemplatedEmail(opts.toEmail, 'subscription_confirmation', {
    ...opts,
    title: opts.maintenanceTitle || 'Maintenance Updates',
    whenTs: opts.scheduledFor || null,
  }, {
    category: 'MAINTENANCE',
    eventType: 'notify_me.subscribed',
    dedupKey: opts.dedupKey || null,
  });
}

/* ---------- provider test & webhook handler ---------- */
async function verifyProviderConnection() {
  const cfg = getConfig();
  const adapter = Providers.getAdapter(cfg.provider);
  if (!adapter) {
    return { connected: false, configured: false, domainStatus: 'UNKNOWN', error: 'Unsupported provider.' };
  }
  const res = await adapter.testConnection({ apiKey: cfg.apiKey, fromEmail: cfg.from });
  S.setSetting('email_provider_last_check', JSON.stringify(res));
  return res;
}

function handleProviderWebhook(body = {}) {
  const evtType = String(body.type || '').toLowerCase();
  const msgId = String((body.data && (body.data.email_id || body.data.id)) || body.email_id || '').trim();
  if (!msgId) return { matched: false };
  const log = db.get('SELECT * FROM email_logs WHERE provider_msg_id = ?', msgId);
  if (!log) return { matched: false };
  const now = Date.now();
  if (evtType === 'email.delivered') {
    db.run("UPDATE email_logs SET status = 'DELIVERED', delivered_at = ?, updated_at = ? WHERE id = ?", now, now, log.id);
    return { matched: true, status: 'DELIVERED', logId: log.public_id };
  }
  if (evtType === 'email.bounced' || evtType === 'email.complained') {
    const reason = Providers.safeErrorText((body.data && body.data.reason) || evtType);
    db.run("UPDATE email_logs SET status = 'BOUNCED', failure_reason = ?, updated_at = ? WHERE id = ?", reason, now, log.id);
    S.setSetting('email_last_error', reason);
    return { matched: true, status: 'BOUNCED', logId: log.public_id };
  }
  return { matched: true, status: log.status };
}

/* ---------- logs, stats & safe retry ---------- */
function getDashboardStats() {
  const settings = getEmailSettings();
  const row = db.get(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status IN ('SENT','DELIVERED') THEN 1 ELSE 0 END) AS deliveredCount,
      SUM(CASE WHEN status = 'DELIVERED' THEN 1 ELSE 0 END) AS confirmedDeliveredCount,
      SUM(CASE WHEN status IN ('FAILED','BOUNCED') THEN 1 ELSE 0 END) AS failedCount,
      SUM(CASE WHEN status IN ('QUEUED','SENDING') THEN 1 ELSE 0 END) AS pendingCount
    FROM email_logs
  `) || {};

  const lastOk = db.get("SELECT public_id, recipient, template_key, sent_at, delivered_at FROM email_logs WHERE status IN ('SENT','DELIVERED') ORDER BY COALESCE(delivered_at, sent_at) DESC LIMIT 1");
  const lastErr = db.get("SELECT public_id, recipient, template_key, failure_reason, updated_at FROM email_logs WHERE status IN ('FAILED','BOUNCED') ORDER BY updated_at DESC LIMIT 1");
  const subStats = {
    active: (db.get("SELECT COUNT(*) AS n FROM maintenance_subscribers WHERE status = 'ACTIVE'") || { n: 0 }).n,
    unsubscribed: (db.get("SELECT COUNT(*) AS n FROM maintenance_subscribers WHERE status = 'UNSUBSCRIBED'") || { n: 0 }).n,
  };
  const total = row.total || 0;
  const sentOk = row.deliveredCount || 0;
  const failed = row.failedCount || 0;
  const deliveryRate = total > 0 ? Math.round((sentOk / total) * 100) : null;

  return {
    settings,
    stats: {
      totalSent: total,
      delivered: sentOk,
      confirmedDelivered: row.confirmedDeliveredCount || 0,
      failed,
      pending: row.pendingCount || 0,
      deliveryRate,
    },
    subStats,
    lastSuccessful: lastOk ? {
      logId: lastOk.public_id,
      recipient: lastOk.recipient,
      templateKey: lastOk.template_key,
      at: lastOk.delivered_at || lastOk.sent_at,
    } : null,
    lastFailure: lastErr ? {
      logId: lastErr.public_id,
      recipient: lastErr.recipient,
      templateKey: lastErr.template_key,
      reason: lastErr.failure_reason,
      at: lastErr.updated_at,
    } : null,
  };
}

function listLogs({ q = '', category = 'ALL', status = 'ALL', fromTs = null, toTs = null, limit = 100 } = {}) {
  const where = [];
  const params = [];
  const cat = String(category || 'ALL').toUpperCase();
  const st = String(status || 'ALL').toUpperCase();
  if (cat !== 'ALL') { where.push('category = ?'); params.push(cat); }
  if (st !== 'ALL') { where.push('status = ?'); params.push(st); }
  if (fromTs && Number.isFinite(Number(fromTs))) { where.push('created_at >= ?'); params.push(Number(fromTs)); }
  if (toTs && Number.isFinite(Number(toTs))) { where.push('created_at <= ?'); params.push(Number(toTs)); }
  if (q && q.trim()) {
    const like = `%${q.trim().slice(0, 80).replace(/[%_]/g, '')}%`;
    where.push('(recipient LIKE ? OR subject LIKE ? OR public_id LIKE ? OR template_key LIKE ? OR order_public_id LIKE ?)');
    params.push(like, like, like, like, like);
  }
  const lim = Math.min(300, Math.max(1, parseInt(limit, 10) || 100));
  params.push(lim);
  return db.all(
    `SELECT * FROM email_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
    ...params,
  ).map((r) => ({
    id: r.public_id,
    recipient: r.recipient,
    category: r.category,
    eventType: r.event_type,
    templateKey: r.template_key,
    subject: r.subject,
    previewText: r.preview_text,
    provider: r.provider,
    providerMsgId: r.provider_msg_id || '',
    status: r.status,
    attemptCount: r.attempt_count,
    maxAttempts: r.max_attempts,
    failureReason: r.failure_reason || '',
    httpStatus: r.http_status,
    orderPublicId: r.order_public_id || '',
    queuedAt: r.queued_at,
    sentAt: r.sent_at,
    deliveredAt: r.delivered_at,
    nextRetryAt: r.next_retry_at,
    createdAt: r.created_at,
  }));
}

async function retryLog(publicId, adminEmail = 'admin', req = null) {
  const log = db.get('SELECT * FROM email_logs WHERE public_id = ?', String(publicId || '').slice(0, 32));
  if (!log) throw new HttpError(404, 'not_found', 'Email log entry not found.');
  if (!['FAILED', 'CANCELLED'].includes(log.status)) {
    throw new HttpError(409, 'invalid_state', `Only FAILED or CANCELLED emails can be retried (current: ${log.status}).`);
  }
  if (log.template_key === 'password_reset' || log.template_key === 'registration_confirmation') {
    throw new HttpError(409, 'security_token_email', 'Security token emails cannot be replayed from logs. Ask the user to request a fresh link.');
  }
  const job = db.get('SELECT * FROM email_queue WHERE log_id = ?', log.id);
  if (!job) throw new HttpError(404, 'queue_missing', 'Queued payload is no longer available for this log.');
  const now = Date.now();
  db.tx(() => {
    db.run("UPDATE email_queue SET status='QUEUED', attempt_count=0, next_run_at=?, last_error='', locked_at=NULL, updated_at=? WHERE id=?", now, now, job.id);
    db.run("UPDATE email_logs SET status='QUEUED', attempt_count=0, failure_reason='', next_retry_at=NULL, updated_at=? WHERE id=?", now, log.id);
  });
  S.audit(adminEmail, 'email.retry', { logId: log.public_id }, req);
  return await deliverJob(job.id);
}

module.exports = {
  DEFAULT_EMAIL_FROM,
  DEFAULT_AUTOMATION,
  DEFAULT_TEMPLATES,
  TEMPLATE_DEFS,
  getConfig,
  getEmailSettings,
  getCustomerEmailPrefs,
  ensureDefaultTemplates,
  listTemplates,
  getTemplate,
  saveTemplate,
  restoreTemplateDefault,
  buildTemplate,
  enqueueEmail,
  sendTemplatedEmail,
  sendBackgroundEventEmail,
  sendNotifyMeConfirmation,
  deliverJob,
  processDueJobs,
  recoverQueue,
  verifyProviderConnection,
  handleProviderWebhook,
  getDashboardStats,
  listLogs,
  retryLog,
  redactSecrets,
};
