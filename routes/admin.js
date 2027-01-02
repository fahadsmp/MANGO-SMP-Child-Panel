'use strict';
const express = require('express');
const db = require('../lib/db');
const S = require('../lib/secure');
const A = require('../lib/accounts');
const O = require('../lib/orders');
const W = require('../lib/wallet');
const MP = require('../lib/mainpanel');
const P = require('../lib/palette');
const MS = require('../lib/mcstatus');
const U = require('../lib/uploads');
const Coupons = require('../lib/coupons');
const GiftCards = require('../lib/giftcards');
const Maint = require('../lib/maintenance');
const W_HOOK = require('../lib/webhooks');
const N = require('../lib/notifications');
const Backup = require('../lib/backup');
const Glass = require('../lib/glass');
const { parsePaise, MoneyError } = require('../lib/money');
const C = require('./common');
const { HttpError, cleanStr, cleanUrl } = S;

const r = express.Router();
const bool = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);
const int = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const money = (v) => { try { return parsePaise(v); } catch (e) { if (e instanceof MoneyError) throw new HttpError(400, 'invalid_amount', e.message); throw e; } };

/* ---------- auth ---------- */
r.post('/login', C.csrfCustomer, C.ah(async (req, res) => {
  if (!C.configured()) throw new HttpError(503, 'not_configured', 'Finish setup first.');
  const ip = S.clientIp(req);
  const email = cleanStr((req.body || {}).email, 200).toLowerCase();
  S.rateGuard('admin-login-ip', ip, 20, 15 * 60 * 1000);
  S.rateGuard('admin-login-email', email || 'none', 8, 15 * 60 * 1000);
  const a = db.get('SELECT * FROM admin WHERE id = 1');
  const pw = typeof (req.body || {}).password === 'string' ? req.body.password.slice(0, 200) : '';
  const ok = a && email === a.email ? await S.verifyPassword(pw, a.password_hash) : (await S.verifyPassword(pw, 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAA'), false);
  if (!ok) {
    S.audit(email || '?', 'admin.login_failed', {}, req);
    const alertHit = S.rateHit('admin-fail-alert', ip, 4, 15 * 60 * 1000);
    if (!alertHit.ok) {
      N.dispatch('security.suspicious_activity', {
        title: 'Repeated Failed Admin Login Attempts',
        description: `Multiple failed administrator login attempts detected from IP ${ip}.`,
        dedupKey: `sec.admin_fail:${ip}`,
      }).catch(() => {});
    }
    throw new HttpError(401, 'invalid_credentials', 'Wrong email or password.');
  }
  S.rateReset('admin-login-email', email);
  const old = S.loadSession(req, 'admin'); if (old) db.run('DELETE FROM sessions WHERE id = ?', old.id);
  const s = S.createSession(req, res, 'admin', 1);
  S.audit(a.email, 'admin.login', {}, req);
  res.json({ ok: true, csrf: s.csrf, email: a.email });
}));
r.post('/logout', (req, res) => { S.destroySession(req, res, 'admin'); res.json({ ok: true }); });
r.get('/me', (req, res) => {
  if (!req.as || req.as.user_id !== 1) throw new HttpError(401, 'unauthorized', 'Admin login required.');
  res.json({ email: db.get('SELECT email FROM admin WHERE id = 1').email, csrf: req.as.csrf });
});

r.use(C.requireAdmin);
r.use((req, res, next) => {
  if (['POST', 'PUT', 'DELETE'].includes(req.method) && !req.path.startsWith('/backups')) {
    res.on('finish', () => { if (res.statusCode >= 200 && res.statusCode < 400) Backup.triggerAutoSave(req.path); });
  }
  next();
});

r.put('/account/password', C.ah(async (req, res) => {
  const b = req.body || {};
  S.rateGuard('admin-pw', req.admin.email, 5, 15 * 60 * 1000);
  if (!(await S.verifyPassword(String(b.current || ''), req.admin.password_hash))) throw new HttpError(403, 'wrong_password', 'Current password is incorrect.');
  S.checkPasswordStrength(b.next);
  db.run('UPDATE admin SET password_hash = ?, updated_at = ? WHERE id = 1', await S.hashPassword(b.next), Date.now());
  S.purgeUserSessions('admin', 1, req.as.id);
  S.audit(req.admin.email, 'admin.password_changed', {}, req);
  try {
    require('../lib/email').sendBackgroundEventEmail({
      toEmail: req.admin.email,
      category: 'ACCOUNT',
      eventType: 'admin.password_change',
      templateKey: 'password_change',
      data: { customerName: 'Administrator', customerEmail: req.admin.email },
      dedupKey: `admin.pwchg:${Math.floor(Date.now() / 5000)}`,
    });
  } catch (_) {}
  res.json({ ok: true });
}));

async function confirmPassword(req) {
  if (!(await S.verifyPassword(String((req.body || {}).password || ''), req.admin.password_hash))) throw new HttpError(403, 'wrong_password', 'Password is incorrect.');
}

/* ---------- dashboard ---------- */
r.get('/dashboard', (req, res) => {
  const one = (sql, ...p) => db.get(sql, ...p);
  const srv = db.get('SELECT * FROM server WHERE id = 1');
  const day = Date.now() - 864e5;
  res.json({
    stats: {
      customers: one('SELECT COUNT(*) n FROM customers').n,
      orders: one("SELECT COUNT(*) n FROM orders WHERE kind='PURCHASE'").n,
      revenuePaise: one("SELECT COALESCE(SUM(amount_paise),0) n FROM orders WHERE kind='PURCHASE'").n,
      revenue24hPaise: one("SELECT COALESCE(SUM(amount_paise),0) n FROM orders WHERE kind='PURCHASE' AND created_at > ?", day).n,
      walletHeldPaise: one('SELECT COALESCE(SUM(balance_paise),0) n FROM customers').n,
      depositsPaise: one("SELECT COALESCE(SUM(amount_paise),0) n FROM deposits WHERE credited = 1").n,
      pendingDeposits: one("SELECT COUNT(*) n FROM deposits WHERE status = 'PENDING'").n,
      products: one('SELECT COUNT(*) n FROM products WHERE deleted_at IS NULL').n,
      queued: one("SELECT COUNT(*) n FROM delivery_tasks WHERE status IN ('QUEUED','FETCHED','RECEIVED')").n,
      failedTasks: one("SELECT COUNT(*) n FROM delivery_tasks WHERE status = 'FAILED'").n,
    },
    plugin: srv ? { status: srv.status, lastSeenAt: srv.last_seen_at, lastPollAt: srv.last_poll_at, version: srv.plugin_version } : null,
    mainPanel: { ...MP.getState(), contractConfirmed: !!MP.getContract().confirmed },
    recentOrders: db.all('SELECT * FROM orders ORDER BY created_at DESC, id DESC LIMIT 8').map((o) => O.orderView(o, { admin: true })),
  });
});

/* ---------- settings ---------- */
const BG_POSITIONS = new Set(['center center', 'top center', 'bottom center', 'left center', 'right center', 'top left', 'top right', 'bottom left', 'bottom right']);
function backgroundView() {
  const g = (k, d = '') => S.getSetting(k, d);
  const type = ['animated', 'image', 'video'].includes(g('bg_type')) ? g('bg_type') : 'animated';
  const num = (k, def, min, max) => {
    const n = parseInt(g(k), 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  return {
    type,
    url: g('bg_url', ''),
    opacity: num('bg_opacity', 55, 0, 100),
    blur: num('bg_blur', 0, 0, 30),
    overlay: num('bg_overlay', 45, 0, 95),
    position: BG_POSITIONS.has(g('bg_position')) ? g('bg_position') : 'center center',
    loop: g('bg_loop', '1') !== '0',
  };
}
function cleanBackgroundUrl(raw) {
  const s = cleanStr(raw, 500);
  if (!s) return '';
  if (U.UPLOAD_URL_RE.test(s) || U.BUILTIN_IMG_RE.test(s)) return s;
  return cleanUrl(s, 'Background URL');
}
function settingsView() {
  const g = (k, d = '') => S.getSetting(k, d);
  const srv = db.get('SELECT * FROM server WHERE id = 1');
  return {
    store: {
      name: g('store_name'), icon: g('store_icon'), logo: g('store_logo'), favicon: g('store_favicon'),
      discordInvite: g('discord_invite'), mcHost: g('mc_host'), mcPort: g('mc_port'),
      bedrockHost: g('bedrock_host'), bedrockPort: g('bedrock_port', '19132'), serverEditions: g('server_editions', 'both'),
      leaderboardEnabled: g('leaderboard_enabled', '1') !== '0', showRevenueLeaderboard: g('show_revenue_leaderboard', '0') === '1',
      description: g('store_description'), website: g('website_url'), defaultColour: g('default_colour', 'mango'),
      background: backgroundView(),
      glassTheme: Glass.getGlassTheme(),
    },
    glassPresets: Glass.PRESETS,
    glassDefaults: Glass.DEFAULT_GLASS,
    discord: {
      clientId: g('discord_client_id'),
      hasClientSecret: !!g('discord_client_secret'),
      hasBotToken: !!g('discord_bot_token'),
      logChannel: g('discord_log_channel'),
      redirectUri: (g('public_url') || '') + '/auth/discord/callback',
      notifyDiscordOnUpdate: g('maint_notify_discord', '1') !== '0',
    },
    general: { publicUrl: g('public_url'), minDeposit: (S.getInt('min_deposit_paise', 1000) / 100).toFixed(2), maxDeposit: (S.getInt('max_deposit_paise', 5000000) / 100).toFixed(2), trustProxyHops: S.getInt('trust_proxy_hops', 1) },
    main: { url: g('main_url'), panelId: g('main_panel_id'), ...MP.getState(), contractConfirmed: !!MP.getContract().confirmed, serverInfoError: g('mp_server_info_error') || null },
    server: srv ? { status: srv.status, name: srv.name, pairedAt: srv.paired_at, lastSeenAt: srv.last_seen_at, lastPollAt: srv.last_poll_at, version: srv.plugin_version, id: srv.server_uid } : null,
    palette: Object.fromEntries(Object.entries(P.PALETTE).map(([k, v]) => [k, v.accent])),
  };
}
r.get('/settings', (req, res) => res.json(settingsView()));

r.post('/upload/background', express.raw({ type: () => true, limit: '31mb' }), (req, res) => {
  S.rateGuard('bg-upload', req.admin.email, 30, 15 * 60 * 1000);
  const out = U.saveBackgroundUpload(req.body, req.headers['content-type']);
  S.audit(req.admin.email, 'upload.background', { url: out.url, kind: out.kind, bytes: out.bytes }, req);
  res.json({ ok: true, ...out });
});

r.put('/settings/store', C.ah(async (req, res) => {
  const b = req.body || {};
  const host = cleanStr(b.mcHost, 100);
  if (host && !/^[A-Za-z0-9.\-]+$/.test(host)) throw new HttpError(400, 'invalid_host', 'Server IP/host may only contain letters, numbers, dots and dashes.');
  const port = cleanStr(String(b.mcPort ?? ''), 5);
  if (port && !(/^\d+$/.test(port) && +port >= 1 && +port <= 65535)) throw new HttpError(400, 'invalid_port', 'Port must be 1-65535.');
  const bedrockHost = cleanStr(b.bedrockHost, 100);
  if (bedrockHost && !/^[A-Za-z0-9.\-]+$/.test(bedrockHost)) throw new HttpError(400, 'invalid_host', 'Bedrock host may only contain letters, numbers, dots and dashes.');
  const bedrockPort = cleanStr(String(b.bedrockPort ?? ''), 5);
  if (bedrockPort && !(/^\d+$/.test(bedrockPort) && +bedrockPort >= 1 && +bedrockPort <= 65535)) throw new HttpError(400, 'invalid_port', 'Bedrock port must be 1-65535.');
  const editions = cleanStr(b.serverEditions, 20) || 'both';
  if (!['both', 'java', 'bedrock'].includes(editions)) throw new HttpError(400, 'invalid_input', 'Editions must be both, java, or bedrock.');
  const invite = cleanUrl(b.discordInvite, 'Discord invite');
  if (invite && !/^(discord\.gg|discord\.com|www\.discord\.com|discordapp\.com)$/.test(new URL(invite).hostname)) throw new HttpError(400, 'invalid_url', 'Discord invite must be a discord.gg or discord.com link.');
  const colour = cleanStr(b.defaultColour, 20) || 'mango';
  if (!P.valid(colour)) throw new HttpError(400, 'invalid_color', 'Unknown colour.');
  const v = {
    store_name: cleanStr(b.name, 60, { allowEmpty: false, name: 'Store name' }), store_icon: cleanUrl(b.icon, 'Icon URL'), store_logo: cleanUrl(b.logo, 'Logo URL'),
    store_favicon: cleanUrl(b.favicon, 'Favicon URL'), discord_invite: invite, mc_host: host, mc_port: port,
    bedrock_host: bedrockHost, bedrock_port: bedrockPort || '19132', server_editions: editions,
    leaderboard_enabled: b.leaderboardEnabled === undefined ? S.getSetting('leaderboard_enabled', '1') : (bool(b.leaderboardEnabled) ? '1' : '0'),
    show_revenue_leaderboard: b.showRevenueLeaderboard === undefined ? S.getSetting('show_revenue_leaderboard', '0') : (bool(b.showRevenueLeaderboard) ? '1' : '0'),
    store_description: cleanStr(b.description, 300),
    website_url: cleanUrl(b.website, 'Website URL'), default_colour: colour,
  };
  if (b.background !== undefined) {
    if (!b.background || typeof b.background !== 'object' || Array.isArray(b.background)) throw new HttpError(400, 'invalid_input', 'Invalid background settings.');
    const bg = b.background;
    const bgType = cleanStr(bg.type, 20) || 'animated';
    if (!['animated', 'image', 'video'].includes(bgType)) throw new HttpError(400, 'invalid_input', 'Background type must be animated, image, or video.');
    const bgUrl = cleanBackgroundUrl(bg.url);
    if ((bgType === 'image' || bgType === 'video') && !bgUrl) throw new HttpError(400, 'invalid_input', `Provide a ${bgType} URL or upload a ${bgType} file.`);
    const clamp = (raw, def, min, max, name) => {
      if (raw === undefined || raw === null || raw === '') return def;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, 'invalid_input', `${name} must be between ${min} and ${max}.`);
      return Math.round(n);
    };
    const pos = cleanStr(bg.position, 30) || 'center center';
    if (!BG_POSITIONS.has(pos)) throw new HttpError(400, 'invalid_input', 'Invalid background position.');
    v.bg_type = bgType;
    v.bg_url = bgUrl;
    v.bg_opacity = String(clamp(bg.opacity, 55, 0, 100, 'Opacity'));
    v.bg_blur = String(clamp(bg.blur, 0, 0, 30, 'Blur'));
    v.bg_overlay = String(clamp(bg.overlay, 45, 0, 95, 'Overlay darkness'));
    v.bg_position = pos;
    v.bg_loop = bg.loop === undefined ? '1' : (bool(bg.loop) ? '1' : '0');
  }
  if (b.glassTheme !== undefined) {
    Object.assign(v, Glass.toSettingPairs(Glass.validateGlassPayload(b.glassTheme)));
  }
  db.tx(() => Object.entries(v).forEach(([k, val]) => S.setSetting(k, val || (val === '' ? '' : null))));
  MS.clearCache();
  S.audit(req.admin.email, 'settings.store', Object.keys(v), req);
  MP.pushServerInfo().catch(() => {});
  res.json({ ok: true, background: backgroundView(), glassTheme: Glass.getGlassTheme() });
}));

r.put('/settings/glass-theme', (req, res) => {
  const glassTheme = Glass.saveGlassTheme(req.body || {}, req.admin.email, req);
  res.json({ ok: true, glassTheme });
});

r.post('/settings/glass-theme/reset', (req, res) => {
  const glassTheme = Glass.resetGlassTheme(req.admin.email, req);
  res.json({ ok: true, glassTheme });
});

r.put('/settings/discord', (req, res) => {
  const b = req.body || {};
  const id = b.clientId !== undefined ? cleanStr(b.clientId, 25) : undefined;
  const ch = b.logChannel !== undefined ? cleanStr(b.logChannel, 25) : undefined;
  if (id && !/^\d{5,25}$/.test(id)) throw new HttpError(400, 'invalid_input', 'Client ID must be numeric.');
  if (ch && !/^\d{5,25}$/.test(ch)) throw new HttpError(400, 'invalid_input', 'Channel ID must be numeric.');
  db.tx(() => {
    if (id !== undefined) S.setSetting('discord_client_id', id || null);
    if (ch !== undefined) S.setSetting('discord_log_channel', ch || null);
    if (typeof b.clientSecret === 'string' && b.clientSecret.trim()) S.setSetting('discord_client_secret', b.clientSecret.trim().slice(0, 200));
    if (typeof b.botToken === 'string' && b.botToken.trim()) S.setSetting('discord_bot_token', b.botToken.trim().slice(0, 300));
    if (b.clearClientSecret) S.setSetting('discord_client_secret', null);
    if (b.clearBotToken) S.setSetting('discord_bot_token', null);
    if (b.notifyDiscordOnUpdate !== undefined) S.setSetting('maint_notify_discord', b.notifyDiscordOnUpdate ? '1' : '0');
  });
  S.audit(req.admin.email, 'settings.discord', {
    updated: Object.keys(b).filter((k) => !/secret|token/i.test(k)),
  }, req);
  res.json({ ok: true, notifyDiscordOnUpdate: S.getSetting('maint_notify_discord', '1') !== '0' });
});

const EMAIL_ADDR_RE = /^[^\s@]{1,64}@[^\s@]{1,120}\.[^\s@]{2,24}$/;
function samplePreviewVars() {
  return {
    storeName: S.getSetting('store_name', 'MANGO SMP'),
    customerName: 'AlexPlayer',
    customerEmail: 'player@example.com',
    orderId: 'MK-A1B2C3D4',
    itemName: 'Mango Legend Rank',
    orderTotal: '₹499.00',
    paymentStatus: 'PAID',
    orderStatus: 'DELIVERED',
    securityEvent: 'Two-factor authentication enabled',
    title: S.getSetting('maint_title', 'Scheduled Store Maintenance'),
    message: S.getSetting('maint_announcement', 'Sample notification preview for Mango SMP Store.'),
    modeLabel: 'Updating Mode',
    progress: 50,
    stage: 'Store updates',
    whenTs: Date.now() + 3600000,
    etaTs: Date.now() + 7200000,
    verifyUrl: (S.getSetting('public_url', '') || 'https://store.mangomc.xyz') + '/account',
    resetUrl: (S.getSetting('public_url', '') || 'https://store.mangomc.xyz') + '/login',
    unsubscribeUrl: (S.getSetting('public_url', '') || 'https://store.mangomc.xyz') + '/api/maintenance/unsubscribe?token=preview',
  };
}
function buildEmailAdminView() {
  const Email = require('../lib/email');
  const Providers = require('../lib/emailProviders');
  const dash = Email.getDashboardStats();
  const maintView = Maint.getAdminView();
  const previewCtx = samplePreviewVars();
  const tplRows = Email.listTemplates();
  return {
    ...dash.settings,
    provider: 'Resend',
    providerId: dash.settings.provider,
    adapters: Providers.listAdapters(),
    stats: dash.stats,
    lastSuccessful: dash.lastSuccessful,
    lastFailure: dash.lastFailure,
    subscriberStats: maintView.subscriberStats,
    subscribers: maintView.subscribers,
    recentLogs: Email.listLogs({ limit: 12 }),
    templates: tplRows.map((t) => {
      const rendered = Email.buildTemplate(t.templateKey, previewCtx);
      return {
        key: t.templateKey,
        templateKey: t.templateKey,
        category: t.category,
        label: t.name,
        name: t.name,
        enabled: t.enabled,
        subject: t.subject,
        heading: t.heading,
        bodyTemplate: t.bodyTemplate,
        ctaLabel: t.ctaLabel,
        ctaUrl: t.ctaUrl,
        senderName: t.senderName,
        isCustomized: t.isCustomized,
        updatedBy: t.updatedBy,
        updatedAt: t.updatedAt,
        renderedSubject: rendered.subject,
        text: rendered.text,
      };
    }),
  };
}
r.get('/settings/email', (req, res) => res.json(buildEmailAdminView()));
r.get('/email/overview', (req, res) => res.json(buildEmailAdminView()));
r.put('/settings/email', (req, res) => {
  const Email = require('../lib/email');
  const Providers = require('../lib/emailProviders');
  const b = req.body || {};
  let fromEmail;
  if (b.fromEmail !== undefined) {
    fromEmail = cleanStr(b.fromEmail, 160);
    if (fromEmail && !EMAIL_ADDR_RE.test(fromEmail)) throw new HttpError(400, 'invalid_email', 'Sender email must be a valid email address.');
  }
  let replyTo;
  if (b.replyTo !== undefined) {
    replyTo = cleanStr(b.replyTo, 160);
    if (replyTo && !EMAIL_ADDR_RE.test(replyTo)) throw new HttpError(400, 'invalid_email', 'Reply-to address must be a valid email address.');
  }
  let adminAlertTo;
  if (b.adminAlertTo !== undefined) {
    adminAlertTo = cleanStr(b.adminAlertTo, 160);
    if (adminAlertTo && !EMAIL_ADDR_RE.test(adminAlertTo)) throw new HttpError(400, 'invalid_email', 'Admin alert email must be a valid email address.');
  }
  if (b.provider !== undefined && !Providers.getAdapter(b.provider)) {
    throw new HttpError(400, 'invalid_input', 'Unsupported email provider.');
  }
  if (typeof b.apiKey === 'string' && b.apiKey.trim() && b.apiKey.trim().length < 8) {
    throw new HttpError(400, 'invalid_input', 'Resend API key looks too short.');
  }
  let maxRetries;
  if (b.maxRetries !== undefined) {
    maxRetries = int(b.maxRetries, 4);
    if (maxRetries < 1 || maxRetries > 8) throw new HttpError(400, 'invalid_input', 'Max retries must be between 1 and 8.');
  }
  let rateLimitPerMin;
  if (b.rateLimitPerMin !== undefined) {
    rateLimitPerMin = int(b.rateLimitPerMin, 60);
    if (rateLimitPerMin < 5 || rateLimitPerMin > 500) throw new HttpError(400, 'invalid_input', 'Rate limit per minute must be between 5 and 500.');
  }

  db.tx(() => {
    if (b.enabled !== undefined) S.setSetting('email_enabled', bool(b.enabled) ? '1' : '0');
    if (b.provider !== undefined) S.setSetting('email_provider', String(b.provider).toLowerCase());
    if (fromEmail !== undefined) S.setSetting('email_from', fromEmail || null);
    if (b.fromName !== undefined) S.setSetting('email_from_name', cleanStr(b.fromName, 80) || null);
    if (replyTo !== undefined) S.setSetting('email_reply_to', replyTo || null);
    if (typeof b.apiKey === 'string' && b.apiKey.trim()) {
      S.setSetting('resend_api_key', b.apiKey.trim().slice(0, 240));
      S.setSetting('email_provider_last_check', null);
    }
    if (b.clearApiKey) {
      S.setSetting('resend_api_key', null);
      S.setSetting('email_provider_last_check', null);
    }
    if (b.notifySubscribersOnUpdate !== undefined) S.setSetting('maint_notify_email', bool(b.notifySubscribersOnUpdate) ? '1' : '0');
    if (maxRetries !== undefined) S.setSetting('email_queue_max_retries', String(maxRetries));
    if (rateLimitPerMin !== undefined) S.setSetting('email_rate_limit_per_min', String(rateLimitPerMin));
    if (b.adminAlertsEnabled !== undefined) S.setSetting('email_admin_alerts_enabled', bool(b.adminAlertsEnabled) ? '1' : '0');
    if (adminAlertTo !== undefined) S.setSetting('email_admin_alert_to', adminAlertTo || null);
    if (b.automation && typeof b.automation === 'object' && !Array.isArray(b.automation)) {
      const merged = Email.getEmailSettings().automation;
      Object.keys(Email.DEFAULT_AUTOMATION).forEach((k) => {
        if (b.automation[k] !== undefined) merged[k] = !!b.automation[k];
      });
      S.setSetting('email_automation_json', JSON.stringify(merged));
    }
  });
  S.audit(req.admin.email, 'settings.email', {
    updatedFields: Object.keys(b).filter((k) => !/apikey|secret|token/i.test(k)),
    clearedKey: !!b.clearApiKey,
  }, req);
  res.json({ ok: true, email: buildEmailAdminView() });
});

r.post('/email/provider/test', C.ah(async (req, res) => {
  S.rateGuard('email-prov-test', req.admin.email, 10, 5 * 60 * 1000);
  const Email = require('../lib/email');
  const out = await Email.verifyProviderConnection();
  S.audit(req.admin.email, 'email.provider_test', { connected: !!out.connected, domainStatus: out.domainStatus }, req);
  res.json({ ok: !!out.connected, ...out });
}));

r.get('/email/templates', (req, res) => {
  const Email = require('../lib/email');
  res.json({ templates: Email.listTemplates() });
});
r.put('/email/templates/:key', (req, res) => {
  const Email = require('../lib/email');
  const tpl = Email.saveTemplate(req.params.key, req.body || {}, req.admin.email, req);
  res.json({ ok: true, template: tpl });
});
r.post('/email/templates/:key/restore', (req, res) => {
  const Email = require('../lib/email');
  const tpl = Email.restoreTemplateDefault(req.params.key, req.admin.email, req);
  res.json({ ok: true, template: tpl });
});
r.post('/email/templates/:key/preview', (req, res) => {
  const Email = require('../lib/email');
  const tpl = Email.getTemplate(req.params.key);
  if (!tpl) throw new HttpError(404, 'not_found', 'Email template not found.');
  const b = req.body || {};
  const rendered = Email.buildTemplate(tpl.template_key, { ...samplePreviewVars(), ...(b.variables || {}) });
  res.json({ ok: true, ...rendered });
});

r.get('/email/logs', (req, res) => {
  const Email = require('../lib/email');
  const q = req.query || {};
  res.json({
    logs: Email.listLogs({ q: q.q, category: q.category, status: q.status, fromTs: q.fromTs, toTs: q.toTs, limit: q.limit }),
    overview: Email.getDashboardStats(),
  });
});
r.post('/email/logs/:id/retry', C.ah(async (req, res) => {
  S.rateGuard('email-retry', req.admin.email, 20, 5 * 60 * 1000);
  const Email = require('../lib/email');
  const result = await Email.retryLog(req.params.id, req.admin.email, req);
  res.json({ ok: !!(result && result.ok), result });
}));
r.post('/email/queue/process', C.ah(async (req, res) => {
  const Email = require('../lib/email');
  const out = await Email.processDueJobs(25);
  res.json({ ok: true, ...out });
}));

r.post('/settings/email/test', C.ah(async (req, res) => {
  S.rateGuard('email-test', req.admin.email, 6, 5 * 60 * 1000);
  const Email = require('../lib/email');
  const b = req.body || {};
  const toEmail = cleanStr(b.toEmail || req.admin.email, 160);
  if (!EMAIL_ADDR_RE.test(toEmail)) throw new HttpError(400, 'invalid_email', 'Enter a valid recipient email address.');
  const validKeys = new Set(Email.TEMPLATE_DEFS.map((t) => t.key));
  const templateType = validKeys.has(b.templateType) ? b.templateType : 'maintenance_announcement';
  const result = await Email.sendTemplatedEmail(toEmail, templateType, {
    ...samplePreviewVars(),
    title: 'Test Email from Mango SMP Admin',
    message: 'Your Resend transactional email pipeline is configured and working properly.',
    modeLabel: 'Email Test',
    progress: 100,
    stage: 'Verification',
  }, { category: 'TEST', eventType: 'admin.test_email', bypassChecks: true });
  S.audit(req.admin.email, 'settings.email_test', { ok: !!(result && result.ok), status: result && result.status, templateType }, req);
  res.json({ ok: !!(result && result.ok), result });
}));

r.put('/settings/general', (req, res) => {
  const b = req.body || {};
  const min = money(b.minDeposit); const max = money(b.maxDeposit);
  if (min < 100 || max < min) throw new HttpError(400, 'invalid_amount', 'Min deposit must be at least ₹1 and not above the max.');
  if (max > 10000000) throw new HttpError(400, 'invalid_amount', 'Max deposit cannot exceed ₹1,00,000 (Main Panel limit).');
  let pub = cleanStr(b.publicUrl, 300, { allowEmpty: false, name: 'Public URL' });
  try { const u = new URL(pub); if (!(u.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(u.hostname))) throw new Error('x'); pub = u.origin; } catch (_) { throw new HttpError(400, 'invalid_url', 'Public URL must be an https:// address.'); }
  const hops = int(b.trustProxyHops, 1); if (hops < 0 || hops > 5) throw new HttpError(400, 'invalid_input', 'Proxy hops must be 0-5.');
  db.tx(() => { S.setSetting('min_deposit_paise', min); S.setSetting('max_deposit_paise', max); S.setSetting('public_url', pub); S.setSetting('trust_proxy_hops', hops); });
  S.audit(req.admin.email, 'settings.general', {}, req);
  res.json({ ok: true });
});

/* ---------- Main Panel: payment config / status / secret rotation ---------- */
const mpFail = (e) => { if (e instanceof MP.MainPanelError) return new HttpError(e.status && e.status >= 400 ? e.status : 502, e.code, e.message + (e.detail ? ` (${e.detail})` : '')); return e; };

r.get('/payment', C.ah(async (req, res) => {
  try { res.json({ ok: true, status: await MP.getPaymentStatus() }); } catch (e) { res.json({ ok: false, error: mpFail(e).message, code: e.code }); }
}));
r.put('/payment', C.ah(async (req, res) => {
  const b = req.body || {};
  const upi = cleanStr(b.upiId, 100, { allowEmpty: false, name: 'UPI ID' });
  if (!/^[\w.\-]{2,100}@[A-Za-z0-9.\-]{2,60}$/.test(upi)) throw new HttpError(400, 'invalid_upi', 'UPI ID must look like name@bank.');
  const gmail = cleanStr(b.gmail, 120, { allowEmpty: false, name: 'Gmail address' }).toLowerCase();
  if (!/^[^@\s]+@gmail\.com$/.test(gmail)) throw new HttpError(400, 'invalid_gmail', 'Gmail must be a @gmail.com address (the inbox that receives FamPay payment emails).');
  const appPassword = String(b.appPassword || '').replace(/\s/g, '');
  if (appPassword.length !== 16) throw new HttpError(400, 'invalid_app_password', 'Gmail app password must be 16 characters (Google Account > Security > App passwords).');
  try { await MP.putPaymentConfig({ gmail, appPassword, upiId: upi }); } catch (e) { throw mpFail(e); }
  S.audit(req.admin.email, 'payment.config', { upi, gmail }, req);
  res.json({ ok: true });
}));
r.post('/main/refresh', C.ah(async (req, res) => {
  await MP.heartbeat(); const info = await MP.pushServerInfo();
  res.json({ ok: true, state: MP.getState(), serverInfo: info });
}));
r.post('/main/rotate-secret', C.ah(async (req, res) => {
  S.rateGuard('rotate', req.admin.email, 3, 60 * 60 * 1000);
  await confirmPassword(req);
  try { await MP.rotateSecret(); } catch (e) { throw mpFail(e); }
  S.audit(req.admin.email, 'main.rotate_secret', {}, req);
  res.json({ ok: true });
}));

/* ---------- Minecraft server (exactly one) ---------- */
r.get('/server', (req, res) => res.json({ server: settingsView().server }));
r.post('/server/pairing-code', (req, res) => res.json(A.createPairingCode(req.admin.email, req)));
r.post('/server/revoke', C.ah(async (req, res) => { await confirmPassword(req); A.revokeServer(req.admin.email, req); res.json({ ok: true }); }));

/* ---------- categories ---------- */
function parseCategory(b) {
  return { name: cleanStr(b.name, 60, { allowEmpty: false, name: 'Category name' }), description: cleanStr(b.description, 300), image: cleanUrl(b.image, 'Image URL'), sort: int(b.sort), active: bool(b.active ?? 1) };
}
r.get('/categories', (req, res) => {
  res.json({ categories: db.all('SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL) AS products FROM categories c WHERE c.deleted_at IS NULL ORDER BY c.sort, c.id').map((c) => ({ id: c.id, name: c.name, description: c.description, image: c.image_url, sort: c.sort, active: !!c.active, products: c.products })) });
});
r.post('/categories', (req, res) => {
  const c = parseCategory(req.body || {});
  const id = db.run('INSERT INTO categories(name,description,image_url,sort,active,created_at) VALUES (?,?,?,?,?,?)', c.name, c.description, c.image, c.sort, c.active, Date.now()).lastInsertRowid;
  S.audit(req.admin.email, 'category.create', { id }, req); res.json({ ok: true, id });
});
r.put('/categories/:id', (req, res) => {
  const c = parseCategory(req.body || {});
  const n = db.run('UPDATE categories SET name=?, description=?, image_url=?, sort=?, active=? WHERE id=? AND deleted_at IS NULL', c.name, c.description, c.image, c.sort, c.active, int(req.params.id)).changes;
  if (!n) throw new HttpError(404, 'not_found', 'Category not found.');
  S.audit(req.admin.email, 'category.update', { id: req.params.id }, req); res.json({ ok: true });
});
r.delete('/categories/:id', (req, res) => {
  const id = int(req.params.id);
  db.tx(() => {
    const n = db.run('UPDATE categories SET deleted_at = ?, active = 0 WHERE id = ? AND deleted_at IS NULL', Date.now(), id).changes;
    if (!n) throw new HttpError(404, 'not_found', 'Category not found.');
    db.run('UPDATE products SET category_id = NULL WHERE category_id = ?', id);   // products stay, orders untouched
  });
  S.audit(req.admin.email, 'category.delete', { id }, req); res.json({ ok: true });
});

/* ---------- products ---------- */
function parseProduct(b) {
  const isBundle = bool(b.isBundle);
  const price = money(b.price);
  if (price < 1) throw new HttpError(400, 'invalid_amount', 'Price must be above 0.');
  if (!Array.isArray(b.rewards) || !b.rewards.length || b.rewards.length > 20) throw new HttpError(400, 'invalid_rewards', 'Add 1-20 delivery commands/rewards.');
  const rewards = b.rewards.map((x, i) => ({ label: cleanStr(x.label, 80) || (isBundle ? `Reward ${i + 1}` : cleanStr(b.name, 80)), command: O.cleanCommand(x.command) }));
  const perks = (Array.isArray(b.perks) ? b.perks : []).slice(0, 12).map((p) => cleanStr(p, 100)).filter(Boolean);
  const colour = cleanStr(b.colour, 20);
  if (colour && !P.valid(colour)) throw new HttpError(400, 'invalid_color', 'Unknown colour.');
  let cat = null;
  if (b.categoryId !== null && b.categoryId !== undefined && b.categoryId !== '') {
    cat = int(b.categoryId, -1);
    if (!db.get('SELECT 1 FROM categories WHERE id = ? AND deleted_at IS NULL', cat)) throw new HttpError(400, 'invalid_category', 'Category does not exist.');
  }
  return {
    name: cleanStr(b.name, 80, { allowEmpty: false, name: 'Product name' }), tagline: cleanStr(b.tagline, 140), description: cleanStr(b.description, 1000), price, image: cleanUrl(b.image, 'Image URL'),
    perks: JSON.stringify(perks), badge: cleanStr(b.badge, 24), colour, featured: bool(b.featured), active: bool(b.active ?? 1), isBundle, sort: int(b.sort), cat, rewards,
  };
}
const productView = (p) => ({
  id: p.id, categoryId: p.category_id, name: p.name, tagline: p.tagline, description: p.description, pricePaise: p.price_paise, image: p.image_url, perks: JSON.parse(p.perks || '[]'),
  badge: p.badge, colour: p.colour, featured: !!p.featured, active: !!p.active, isBundle: !!p.is_bundle, sort: p.sort,
  rewards: db.all('SELECT id, label, command FROM product_rewards WHERE product_id = ? ORDER BY sort, id', p.id),
});
r.get('/products', (req, res) => res.json({ products: db.all('SELECT * FROM products WHERE deleted_at IS NULL ORDER BY sort, id').map(productView) }));
function saveRewards(pid, rewards) {
  db.run('DELETE FROM product_rewards WHERE product_id = ?', pid);
  rewards.forEach((x, i) => db.run('INSERT INTO product_rewards(product_id,label,command,sort) VALUES (?,?,?,?)', pid, x.label, x.command, i));
}
r.post('/products', (req, res) => {
  const p = parseProduct(req.body || {});
  const id = db.tx(() => {
    const pid = db.run('INSERT INTO products(category_id,name,tagline,description,price_paise,image_url,perks,badge,colour,featured,active,is_bundle,sort,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      p.cat, p.name, p.tagline, p.description, p.price, p.image, p.perks, p.badge, p.colour, p.featured, p.active, p.isBundle, p.sort, Date.now(), Date.now()).lastInsertRowid;
    saveRewards(pid, p.rewards); return pid;
  });
  S.audit(req.admin.email, 'product.create', { id, price: p.price }, req); res.json({ ok: true, id });
});
r.put('/products/:id', (req, res) => {
  const id = int(req.params.id); const p = parseProduct(req.body || {});
  db.tx(() => {
    const n = db.run('UPDATE products SET category_id=?,name=?,tagline=?,description=?,price_paise=?,image_url=?,perks=?,badge=?,colour=?,featured=?,active=?,is_bundle=?,sort=?,updated_at=? WHERE id=? AND deleted_at IS NULL',
      p.cat, p.name, p.tagline, p.description, p.price, p.image, p.perks, p.badge, p.colour, p.featured, p.active, p.isBundle, p.sort, Date.now(), id).changes;
    if (!n) throw new HttpError(404, 'not_found', 'Product not found.');
    saveRewards(id, p.rewards);   // existing orders keep their own snapshot
  });
  S.audit(req.admin.email, 'product.update', { id, price: p.price }, req); res.json({ ok: true });
});
r.delete('/products/:id', (req, res) => {
  const n = db.run('UPDATE products SET deleted_at = ?, active = 0 WHERE id = ? AND deleted_at IS NULL', Date.now(), int(req.params.id)).changes;
  if (!n) throw new HttpError(404, 'not_found', 'Product not found.');
  S.audit(req.admin.email, 'product.delete', { id: req.params.id }, req); res.json({ ok: true });
});

/* ---------- orders ---------- */
r.get('/orders', (req, res) => {
  const q = req.query;
  res.json(O.listAdminOrders({ q: q.q, status: q.status, kind: q.kind, sort: q.sort, dir: q.dir, limit: int(q.limit, 50), offset: int(q.offset, 0) }));
});
r.get('/orders/:id', (req, res) => {
  const o = db.get('SELECT * FROM orders WHERE public_id = ?', String(req.params.id).slice(0, 30));
  if (!o) throw new HttpError(404, 'not_found', 'Order not found.');
  res.json({ order: O.orderView(o, { admin: true, tasks: true }), snapshot: JSON.parse(o.snapshot || '{}') });
});
r.post('/orders/custom', (req, res) => {
  const b = req.body || {};
  const o = O.createAdminOrder({ kind: b.kind, mcUsername: b.minecraft, name: b.name, rewards: b.rewards, deliverAt: b.deliverAt, note: b.note }, req.admin.email, req);
  res.json({ ok: true, order: O.orderView(o, { admin: true }) });
});
r.post('/orders/:id/cancel', (req, res) => res.json({ ok: true, cancelled: O.cancelOrder(String(req.params.id).slice(0, 30), req.admin.email, req) }));
r.post('/orders/:id/refund', (req, res) => res.json({ ok: true, ...O.refundOrder(String(req.params.id).slice(0, 30), req.admin.email, req, (req.body || {}).note) }));
r.post('/tasks/:id/cancel', (req, res) => { O.cancelTask(int(req.params.id), req.admin.email, req); res.json({ ok: true }); });
r.post('/tasks/:id/requeue', (req, res) => { O.requeueTask(int(req.params.id), req.admin.email, req); res.json({ ok: true }); });

/* ---------- customers / wallet ---------- */
r.get('/customers', (req, res) => {
  const q = cleanStr(req.query.q, 40).replace(/[%_]/g, ''); const l = `%${q}%`;
  const rows = q ? db.all('SELECT * FROM customers WHERE discord_username LIKE ? OR mc_username LIKE ? OR discord_id LIKE ? ORDER BY id DESC LIMIT 100', l, l, l) : db.all('SELECT * FROM customers ORDER BY id DESC LIMIT 100');
  res.json({ customers: rows.map(A.customerView) });
});
r.get('/customers/:id', (req, res) => {
  const c = db.get('SELECT * FROM customers WHERE id = ?', int(req.params.id));
  if (!c) throw new HttpError(404, 'not_found', 'Customer not found.');
  res.json({ customer: A.customerView(c), orders: db.all('SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 50', c.id).map((o) => O.orderView(o, { admin: true })), transactions: W.listTransactions(c.id, 50) });
});
r.post('/customers/:id/adjust', (req, res) => {
  const b = req.body || {}; const c = db.get('SELECT id FROM customers WHERE id = ?', int(req.params.id));
  if (!c) throw new HttpError(404, 'not_found', 'Customer not found.');
  const neg = String(b.amount || '').trim().startsWith('-');
  const paise = money(String(b.amount || '').trim().replace(/^[-+]/, '')) * (neg ? -1 : 1);
  res.json({ ok: true, balancePaise: W.adjust(c.id, paise, b.note, req.admin.email, req) });
});

/* ---------- transactions & audit ---------- */
r.get('/transactions', (req, res) => {
  const lim = Math.min(int(req.query.limit, 100), 300);
  const deps = db.all('SELECT d.*, c.discord_username, c.mc_username FROM deposits d JOIN customers c ON c.id = d.customer_id ORDER BY d.created_at DESC LIMIT ?', lim).map((d) => ({ kind: 'deposit', at: d.created_at, customer: d.discord_username || d.mc_username, ...W.view(d) }));
  const led = db.all("SELECT t.*, c.discord_username, c.mc_username FROM wallet_transactions t JOIN customers c ON c.id = t.customer_id WHERE t.type != 'DEPOSIT' ORDER BY t.created_at DESC LIMIT ?", lim)
    .map((t) => ({ kind: 'ledger', at: t.created_at, customer: t.discord_username || t.mc_username, id: t.id, type: t.type, amountPaise: t.amount_paise, balanceAfterPaise: t.balance_after_paise, note: t.note }));
  res.json({ transactions: deps.concat(led).sort((a, b) => b.at - a.at).slice(0, lim) });
});
r.get('/audit', (req, res) => res.json({ entries: db.all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 200') }));

/* ---------- CMS: News, Vote Sites, Staff, Rules ---------- */
function parseNews(b) {
  return {
    title: cleanStr(b.title, 120, { allowEmpty: false, name: 'Title' }),
    category: cleanStr(b.category, 40) || 'Update',
    summary: cleanStr(b.summary, 300),
    body: cleanStr(b.body, 8000, { allowEmpty: false, name: 'Content' }),
    image: cleanUrl(b.image, 'Image URL'),
    pinned: bool(b.pinned),
    published: bool(b.published ?? 1),
    author: cleanStr(b.author, 50) || 'Staff',
  };
}
r.get('/news', (req, res) => res.json({ posts: db.all('SELECT * FROM news_posts ORDER BY pinned DESC, created_at DESC, id DESC').map((p) => ({ id: p.id, title: p.title, category: p.category, summary: p.summary, body: p.body, image: p.image_url, pinned: !!p.pinned, published: !!p.published, author: p.author, createdAt: p.created_at, updatedAt: p.updated_at })) }));
r.post('/news', (req, res) => {
  const n = parseNews(req.body || {}); const now = Date.now();
  const id = db.run('INSERT INTO news_posts(title,category,summary,body,image_url,pinned,published,author,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', n.title, n.category, n.summary, n.body, n.image, n.pinned, n.published, n.author, now, now).lastInsertRowid;
  S.audit(req.admin.email, 'news.create', { id }, req); res.json({ ok: true, id });
});
r.put('/news/:id', (req, res) => {
  const n = parseNews(req.body || {}); const id = int(req.params.id);
  const c = db.run('UPDATE news_posts SET title=?,category=?,summary=?,body=?,image_url=?,pinned=?,published=?,author=?,updated_at=? WHERE id=?', n.title, n.category, n.summary, n.body, n.image, n.pinned, n.published, n.author, Date.now(), id).changes;
  if (!c) throw new HttpError(404, 'not_found', 'Post not found.');
  S.audit(req.admin.email, 'news.update', { id }, req); res.json({ ok: true });
});
r.delete('/news/:id', (req, res) => {
  const id = int(req.params.id);
  if (!db.run('DELETE FROM news_posts WHERE id=?', id).changes) throw new HttpError(404, 'not_found', 'Post not found.');
  S.audit(req.admin.email, 'news.delete', { id }, req); res.json({ ok: true });
});

function parseVote(b) {
  const cooldown = int(b.cooldownHours, 24);
  if (cooldown < 1 || cooldown > 168) throw new HttpError(400, 'invalid_input', 'Cooldown hours must be 1-168.');
  return {
    name: cleanStr(b.name, 80, { allowEmpty: false, name: 'Site name' }),
    url: cleanUrl(b.url, 'Vote URL', { allowEmpty: false }),
    rewardText: cleanStr(b.rewardText, 140),
    cooldownHours: cooldown,
    sort: int(b.sort),
    active: bool(b.active ?? 1),
  };
}
r.get('/votes', (req, res) => res.json({ sites: db.all('SELECT * FROM vote_sites ORDER BY sort, id').map((v) => ({ id: v.id, name: v.name, url: v.url, rewardText: v.reward_text, cooldownHours: v.cooldown_hours, sort: v.sort, active: !!v.active })) }));
r.post('/votes', (req, res) => {
  const v = parseVote(req.body || {});
  const id = db.run('INSERT INTO vote_sites(name,url,reward_text,cooldown_hours,sort,active,created_at) VALUES (?,?,?,?,?,?,?)', v.name, v.url, v.rewardText, v.cooldownHours, v.sort, v.active, Date.now()).lastInsertRowid;
  S.audit(req.admin.email, 'vote.create', { id }, req); res.json({ ok: true, id });
});
r.put('/votes/:id', (req, res) => {
  const v = parseVote(req.body || {}); const id = int(req.params.id);
  if (!db.run('UPDATE vote_sites SET name=?,url=?,reward_text=?,cooldown_hours=?,sort=?,active=? WHERE id=?', v.name, v.url, v.rewardText, v.cooldownHours, v.sort, v.active, id).changes) throw new HttpError(404, 'not_found', 'Vote site not found.');
  S.audit(req.admin.email, 'vote.update', { id }, req); res.json({ ok: true });
});
r.delete('/votes/:id', (req, res) => {
  const id = int(req.params.id);
  if (!db.run('DELETE FROM vote_sites WHERE id=?', id).changes) throw new HttpError(404, 'not_found', 'Vote site not found.');
  S.audit(req.admin.email, 'vote.delete', { id }, req); res.json({ ok: true });
});

function parseStaff(b) {
  const mc = cleanStr(b.mcUsername, 16);
  if (mc && !S.isMcName(mc)) throw new HttpError(400, 'invalid_username', 'Minecraft username must be 3-16 letters, numbers or underscores.');
  const colour = cleanStr(b.colour, 20) || 'mango';
  if (!P.valid(colour)) throw new HttpError(400, 'invalid_color', 'Unknown colour.');
  const profileUrl = b.profileUrl ? cleanUrl(b.profileUrl, 'Profile URL') : '';
  return {
    name: cleanStr(b.name, 60, { allowEmpty: false, name: 'Display name' }),
    role: cleanStr(b.role, 50, { allowEmpty: false, name: 'Role' }),
    mcUsername: mc,
    discordTag: cleanStr(b.discordTag, 50),
    profileUrl,
    bio: cleanStr(b.bio, 300),
    colour,
    sort: int(b.sort),
    active: bool(b.active ?? 1),
  };
}
r.get('/staff', (req, res) => res.json({ staff: db.all('SELECT * FROM staff_members ORDER BY sort, id').map((s) => ({ id: s.id, name: s.name, role: s.role, mcUsername: s.mc_username, discordTag: s.discord_tag, profileUrl: s.profile_url || '', bio: s.bio, colour: s.colour, sort: s.sort, active: !!s.active })) }));
r.post('/staff', (req, res) => {
  const s = parseStaff(req.body || {});
  const id = db.run('INSERT INTO staff_members(name,role,mc_username,discord_tag,profile_url,bio,colour,sort,active,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', s.name, s.role, s.mcUsername, s.discordTag, s.profileUrl, s.bio, s.colour, s.sort, s.active, Date.now()).lastInsertRowid;
  S.audit(req.admin.email, 'staff.create', { id }, req); res.json({ ok: true, id });
});
r.put('/staff/:id', (req, res) => {
  const s = parseStaff(req.body || {}); const id = int(req.params.id);
  if (!db.run('UPDATE staff_members SET name=?,role=?,mc_username=?,discord_tag=?,profile_url=?,bio=?,colour=?,sort=?,active=? WHERE id=?', s.name, s.role, s.mcUsername, s.discordTag, s.profileUrl, s.bio, s.colour, s.sort, s.active, id).changes) throw new HttpError(404, 'not_found', 'Staff member not found.');
  S.audit(req.admin.email, 'staff.update', { id }, req); res.json({ ok: true });
});
r.delete('/staff/:id', (req, res) => {
  const id = int(req.params.id);
  if (!db.run('DELETE FROM staff_members WHERE id=?', id).changes) throw new HttpError(404, 'not_found', 'Staff member not found.');
  S.audit(req.admin.email, 'staff.delete', { id }, req); res.json({ ok: true });
});

function parseRule(b) {
  return {
    category: cleanStr(b.category, 50) || 'General',
    title: cleanStr(b.title, 120, { allowEmpty: false, name: 'Rule title' }),
    description: cleanStr(b.description, 600),
    punishment: cleanStr(b.punishment, 120),
    sort: int(b.sort),
    active: bool(b.active ?? 1),
  };
}
r.get('/rules', (req, res) => res.json({ rules: db.all('SELECT * FROM server_rules ORDER BY sort, id').map((x) => ({ id: x.id, category: x.category, title: x.title, description: x.description, punishment: x.punishment, sort: x.sort, active: !!x.active })) }));
r.post('/rules', (req, res) => {
  const x = parseRule(req.body || {});
  const id = db.run('INSERT INTO server_rules(category,title,description,punishment,sort,active,created_at) VALUES (?,?,?,?,?,?,?)', x.category, x.title, x.description, x.punishment, x.sort, x.active, Date.now()).lastInsertRowid;
  S.audit(req.admin.email, 'rule.create', { id }, req); res.json({ ok: true, id });
});
r.put('/rules/:id', (req, res) => {
  const x = parseRule(req.body || {}); const id = int(req.params.id);
  if (!db.run('UPDATE server_rules SET category=?,title=?,description=?,punishment=?,sort=?,active=? WHERE id=?', x.category, x.title, x.description, x.punishment, x.sort, x.active, id).changes) throw new HttpError(404, 'not_found', 'Rule not found.');
  S.audit(req.admin.email, 'rule.update', { id }, req); res.json({ ok: true });
});
r.delete('/rules/:id', (req, res) => {
  const id = int(req.params.id);
  if (!db.run('DELETE FROM server_rules WHERE id=?', id).changes) throw new HttpError(404, 'not_found', 'Rule not found.');
  S.audit(req.admin.email, 'rule.delete', { id }, req); res.json({ ok: true });
});

/* ---------- Coupons ---------- */
r.get('/coupons', (req, res) => res.json({ coupons: Coupons.listAdminCoupons() }));
r.get('/coupons/:id/usage', (req, res) => res.json(Coupons.getAdminCouponUsage(int(req.params.id))));
r.post('/coupons', (req, res) => res.json({ ok: true, coupon: Coupons.createCoupon(req.body || {}, money, req.admin.email, req) }));
r.put('/coupons/:id', (req, res) => res.json({ ok: true, coupon: Coupons.updateCoupon(int(req.params.id), req.body || {}, money, req.admin.email, req) }));
r.delete('/coupons/:id', (req, res) => { Coupons.deleteCoupon(int(req.params.id), req.admin.email, req); res.json({ ok: true }); });

/* ---------- Gift Cards ---------- */
r.get('/giftcards', (req, res) => res.json({ cards: GiftCards.listAdminCards(cleanStr(req.query.status, 20).toUpperCase()) }));
r.post('/giftcards', (req, res) => {
  const b = req.body || {};
  const cards = GiftCards.generateCards({
    amountPaise: money(b.amount),
    count: b.count === undefined ? 1 : b.count,
    expiresAt: b.expiresAt,
    note: b.note,
  }, req.admin.email, req);
  res.json({ ok: true, cards });
});
r.post('/giftcards/:id/status', (req, res) => {
  const card = GiftCards.setCardStatus(req.params.id, String((req.body || {}).status || '').toUpperCase(), req.admin.email, req);
  res.json({ ok: true, card });
});

/* ---------- Maintenance & Discord Webhooks ---------- */
const maintRole = C.requireRole('MAINTENANCE_ADMIN');
r.get('/maintenance', maintRole, (req, res) => res.json(Maint.getAdminView()));
r.get('/maintenance/services', maintRole, C.ah(async (req, res) => {
  const force = req.query.refresh === '1';
  if (force) S.rateGuard('maint-mon-refresh', req.admin.email, 12, 60 * 1000);
  res.json(await Maint.getServicesHealth({ force }));
}));
r.get('/maintenance/activity', maintRole, (req, res) => {
  res.json({ entries: Maint.listActivity({ q: req.query.q, type: req.query.type, limit: req.query.limit }) });
});
r.post('/maintenance/draft', maintRole, (req, res) => res.json(Maint.saveDraft(req.body || {}, req.admin.email, req)));
r.post('/maintenance/publish', maintRole, C.ah(async (req, res) => res.json(await Maint.publishMaintenance(req.body || {}, req.admin.email, req))));
r.post('/maintenance/enable', maintRole, C.ah(async (req, res) => res.json(await Maint.enableMaintenance(req.body || {}, req.admin.email, req))));
r.post('/maintenance/disable', maintRole, C.ah(async (req, res) => res.json(await Maint.disableMaintenance(req.admin.email, req))));
r.post('/maintenance/schedule', maintRole, C.ah(async (req, res) => res.json(await Maint.scheduleMaintenance(req.body || {}, req.admin.email, req))));
r.post('/maintenance/cancel', maintRole, C.ah(async (req, res) => res.json(await Maint.cancelScheduledMaintenance(req.admin.email, req))));
r.post('/maintenance/start', maintRole, C.ah(async (req, res) => res.json(await Maint.startMaintenance(req.body || {}, req.admin.email, req))));
r.post('/maintenance/complete', maintRole, C.ah(async (req, res) => res.json(await Maint.completeMaintenance(req.body || {}, req.admin.email, req))));
r.post('/maintenance/emergency', maintRole, C.ah(async (req, res) => res.json(await Maint.triggerEmergency(req.body || {}, req.admin.email, req))));
r.post('/maintenance/progress', maintRole, C.ah(async (req, res) => res.json(await Maint.updateProgress(req.body || {}, req.admin.email, req))));
r.post('/maintenance/announcement', maintRole, C.ah(async (req, res) => {
  S.rateGuard('maint-announce', req.admin.email, 20, 15 * 60 * 1000);
  res.json(await Maint.sendAnnouncement(req.body || {}, req.admin.email, req));
}));

r.get('/webhooks/history', maintRole, (req, res) => {
  res.json({
    history: W_HOOK.listHistory({ filter: req.query.filter, limit: req.query.limit }),
    overview: W_HOOK.getWebhookOverview(),
  });
});
r.put('/webhooks/:channel', maintRole, (req, res) => {
  S.rateGuard('webhook-cfg', req.admin.email, 30, 15 * 60 * 1000);
  const b = req.body || {};
  res.json({ ok: true, channel: W_HOOK.setChannelWebhook(req.params.channel, b.clear ? null : b.url, req.admin.email, req) });
});
r.put('/webhooks/:channel/toggle', maintRole, (req, res) => {
  S.rateGuard('webhook-cfg', req.admin.email, 30, 15 * 60 * 1000);
  res.json({ ok: true, channel: W_HOOK.setChannelEnabled(req.params.channel, !!(req.body || {}).enabled, req.admin.email, req) });
});
r.post('/webhooks/:channel/test', maintRole, C.ah(async (req, res) => {
  S.rateGuard('webhook-test', req.admin.email, 12, 5 * 60 * 1000);
  const result = await N.testChannel(req.params.channel, req.admin.email);
  res.json({ ok: result.ok, result, channel: W_HOOK.getChannelView(req.params.channel), overview: W_HOOK.getWebhookOverview() });
}));

/* ---------- Mango SMP Backup Manager (Settings -> Save Data) ---------- */
const superAdminOnly = (req, res, next) => {
  if (!req.admin) return next(new HttpError(401, 'unauthorized', 'Admin login required.'));
  const role = String(req.admin.role || 'SUPER_ADMIN').toUpperCase();
  if (role !== 'SUPER_ADMIN') {
    return next(new HttpError(403, 'forbidden', 'Super-administrator permission is required for Backup Manager operations.'));
  }
  return next();
};

r.get('/backups', superAdminOnly, (req, res) => {
  res.json(Backup.getOverview());
});

r.put('/backups/settings', superAdminOnly, (req, res) => {
  res.json({ ok: true, settings: Backup.updateBackupSettings(req.body || {}, req.admin.email, req) });
});

r.post('/backups/create', superAdminOnly, C.ah(async (req, res) => {
  S.rateGuard('backup-create', req.admin.email, 20, 15 * 60 * 1000);
  const b = req.body || {};
  const passphrase = typeof b.passphrase === 'string' && b.passphrase ? b.passphrase : (b.includeSecrets ? process.env.BACKUP_ENCRYPTION_PASSPHRASE || '' : '');
  const out = await Backup.createBackupSnapshot({
    kind: b.kind || 'MANUAL',
    name: cleanStr(b.name, 120),
    adminEmail: req.admin.email,
    passphrase,
    notes: cleanStr(b.notes, 200),
    req,
  });
  res.json({ ok: true, backup: out.backup, storageWarning: out.storageWarning, overview: Backup.getOverview() });
}));

r.post('/backups/export', superAdminOnly, C.ah(async (req, res) => {
  S.rateGuard('backup-export', req.admin.email, 20, 15 * 60 * 1000);
  const b = req.body || {};
  const passphrase = typeof b.passphrase === 'string' && b.passphrase ? b.passphrase : (b.includeSecrets ? process.env.BACKUP_ENCRYPTION_PASSPHRASE || '' : '');
  const out = await Backup.createBackupSnapshot({
    kind: 'MANUAL',
    name: cleanStr(b.name, 120) || `MangoSMP_Backup_${new Date().toISOString().slice(0, 10)}.zip`,
    adminEmail: req.admin.email,
    passphrase,
    notes: 'Exported ZIP download snapshot',
    req,
  });
  res.json({
    ok: true,
    backup: out.backup,
    downloadUrl: `/api/admin/backups/${encodeURIComponent(out.backup.id)}/download`,
    storageWarning: out.storageWarning,
  });
}));

r.get('/backups/:id/download', superAdminOnly, C.ah(async (req, res) => {
  S.rateGuard('backup-dl', req.admin.email, 30, 15 * 60 * 1000);
  const { row, buffer } = await Backup.getBackupZipBuffer(req.params.id);
  const dstr = new Date(row.created_at).toISOString().slice(0, 10);
  const safeName = `MangoSMP_Backup_${dstr}_${String(row.public_id).replace(/[^A-Za-z0-9_-]/g, '')}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.setHeader('X-Backup-Checksum-Sha256', row.checksum_sha256);
  S.audit(req.admin.email, 'backup.download', { publicId: row.public_id }, req);
  res.send(buffer);
}));

r.post('/backups/:id/verify', superAdminOnly, C.ah(async (req, res) => {
  S.rateGuard('backup-verify', req.admin.email, 30, 15 * 60 * 1000);
  res.json(await Backup.verifyStoredBackup(req.params.id, req.admin.email, req));
}));

r.delete('/backups/:id', superAdminOnly, C.ah(async (req, res) => {
  S.rateGuard('backup-del', req.admin.email, 30, 15 * 60 * 1000);
  res.json(await Backup.deleteBackup(req.params.id, req.admin.email, req));
}));

r.post('/backups/upload-preview', superAdminOnly, express.raw({ type: () => true, limit: '62mb' }), (req, res) => {
  S.rateGuard('backup-upload', req.admin.email, 20, 15 * 60 * 1000);
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    throw new HttpError(400, 'empty_upload', 'Uploaded backup ZIP is empty.');
  }
  const fname = String(req.headers['x-backup-filename'] || 'uploaded-backup.zip').slice(0, 120);
  const preview = Backup.inspectUploadedZip(req.body, fname, req.admin.email, req);
  res.json({ ok: true, preview });
});

r.post('/backups/restore', superAdminOnly, C.ah(async (req, res) => {
  S.rateGuard('backup-restore', req.admin.email, 10, 15 * 60 * 1000);
  const b = req.body || {};
  const result = await Backup.executeRestore({
    previewToken: b.previewToken,
    backupId: b.backupId,
    categories: b.categories,
    confirm: !!b.confirm,
    confirmSensitive: !!b.confirmSensitive,
    passphrase: typeof b.passphrase === 'string' ? b.passphrase : '',
    adminEmail: req.admin.email,
    req,
    _testSimulateFailure: !!b._testSimulateFailure,
  });
  res.json({ ...result, overview: Backup.getOverview() });
}));

module.exports = r;
