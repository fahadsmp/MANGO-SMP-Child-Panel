'use strict';
// Real, cached Service Status Monitoring across all 10 store subsystems.
// Never invents fake player counts or online states: unknown/unconfigured providers report honestly.
const fs = require('fs');
const path = require('path');
const db = require('./db');
const S = require('./secure');
const D = require('./discord');
const MP = require('./mainpanel');
const MS = require('./mcstatus');
const { PUBLIC_DIR } = require('./paths');

const CACHE_TTL_MS = 20 * 1000;
let cachedSnapshot = null;
let cachedAt = 0;

function parseServiceControls() {
  try {
    const raw = S.getSetting('maint_service_controls', '{}');
    const obj = JSON.parse(raw || '{}');
    return obj && typeof obj === 'object' ? obj : {};
  } catch (_) {
    return {};
  }
}

function recordFailure(serviceKey, errorMsg) {
  try {
    db.run(
      'INSERT INTO maintenance_activity(event_type,mode,admin_email,description,delivery_status,detail_json,created_at) VALUES (?,?,?,?,?,?,?)',
      'monitoring.failure',
      S.getSetting('maint_mode', 'NORMAL'),
      'system',
      `Service check issue on ${serviceKey}: ${String(errorMsg).slice(0, 200)}`,
      'FAILED',
      JSON.stringify({ service: serviceKey, error: String(errorMsg).slice(0, 200) }),
      Date.now(),
    );
  } catch (_) {}
}

function maintPaused(controls, svcKey) {
  const mode = S.getSetting('maint_mode', 'NORMAL');
  if (['EMERGENCY', 'UPDATING', 'TESTING'].includes(mode)) return `Paused (${mode})`;
  if (mode === 'READ_ONLY' && ['checkout', 'payments', 'cart'].includes(svcKey)) return 'Paused (READ_ONLY)';
  if (mode === 'PARTIAL' && controls[svcKey] === false) return 'Paused (PARTIAL)';
  return null;
}

async function checkAllServices({ force = false } = {}) {
  const now = Date.now();
  if (!force && cachedSnapshot && now - cachedAt < CACHE_TTL_MS) {
    return cachedSnapshot;
  }

  const controls = parseServiceControls();
  const services = [];

  // 1. Website
  let siteStatus = 'ONLINE';
  let siteDetail = 'Static assets ready';
  try {
    const idx = path.join(PUBLIC_DIR, 'index.html');
    fs.accessSync(idx, fs.constants.R_OK);
  } catch (e) {
    siteStatus = 'OFFLINE';
    siteDetail = 'Public index.html missing or unreadable';
    recordFailure('website', siteDetail);
  }
  services.push({ key: 'website', name: 'Website', status: siteStatus, detail: siteDetail, checkedAt: now });

  // 2. Backend API
  const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  services.push({
    key: 'backend_api',
    name: 'Backend API',
    status: 'ONLINE',
    detail: `Uptime ${Math.floor(process.uptime())}s · RSS ${memMb} MB`,
    checkedAt: now,
  });

  // 3. Database
  let dbStatus = 'ONLINE';
  let dbDetail = '';
  const dbT0 = Date.now();
  try {
    db.get('SELECT 1 AS ok');
    const ver = db.get('SELECT MAX(version) AS v FROM schema_migrations');
    dbDetail = `${db.driver} · schema v${(ver && ver.v) || 0} (${Date.now() - dbT0}ms)`;
  } catch (e) {
    dbStatus = 'OFFLINE';
    dbDetail = String(e.message || 'Database unreachable').slice(0, 140);
    recordFailure('database', dbDetail);
  }
  services.push({ key: 'database', name: 'Database', status: dbStatus, detail: dbDetail, checkedAt: now });

  // 4. Authentication
  let authStatus = 'ONLINE';
  let authDetail = 'Minecraft challenge auth ready';
  if (dbStatus !== 'ONLINE') {
    authStatus = 'OFFLINE';
    authDetail = 'Database unavailable for sessions';
  } else if (maintPaused(controls, 'auth')) {
    authStatus = 'DEGRADED';
    authDetail = maintPaused(controls, 'auth');
  } else if (!D.configured()) {
    authStatus = 'DEGRADED';
    authDetail = 'Minecraft auth ready · Discord OAuth not configured';
  } else {
    authDetail = 'Minecraft auth + Discord OAuth configured';
  }
  services.push({ key: 'authentication', name: 'Authentication', status: authStatus, detail: authDetail, checkedAt: now });

  // 5. Shopping cart
  let cartStatus = 'ONLINE';
  let cartDetail = 'Cart ready';
  const cartPause = maintPaused(controls, 'cart');
  if (dbStatus !== 'ONLINE') {
    cartStatus = 'OFFLINE';
    cartDetail = 'Catalog unavailable';
  } else if (cartPause) {
    cartStatus = 'DEGRADED';
    cartDetail = cartPause;
  }
  services.push({ key: 'shopping_cart', name: 'Shopping cart', status: cartStatus, detail: cartDetail, checkedAt: now });

  // 6. Checkout
  let srvRow = null;
  try { srvRow = db.get('SELECT status, last_seen_at, last_poll_at FROM server WHERE id = 1'); } catch (_) {}
  const srvActive = !!(srvRow && srvRow.status === 'ACTIVE');
  const checkoutPause = maintPaused(controls, 'checkout');
  let coStatus = 'ONLINE';
  let coDetail = 'Ready to accept wallet checkouts';
  if (dbStatus !== 'ONLINE') {
    coStatus = 'OFFLINE';
    coDetail = 'Database unavailable';
  } else if (checkoutPause) {
    coStatus = 'OFFLINE';
    coDetail = checkoutPause;
  } else if (!srvActive) {
    coStatus = 'OFFLINE';
    coDetail = 'Plugin server not paired/connected';
  } else if (MP.panelBlocked()) {
    coStatus = 'OFFLINE';
    coDetail = `Main Panel ${MP.getState().state}`;
  }
  services.push({ key: 'checkout', name: 'Checkout', status: coStatus, detail: coDetail, checkedAt: now });

  // 7. Payment integration
  const mp = MP.getState();
  const payPause = maintPaused(controls, 'payments');
  let payStatus = 'UNKNOWN';
  let payDetail = 'Main Panel not contacted yet';
  if (payPause) {
    payStatus = 'OFFLINE';
    payDetail = payPause;
  } else if (mp.state === 'OK') {
    payStatus = 'ONLINE';
    payDetail = mp.lastOkAt ? `Main Panel OK (${Math.round((now - mp.lastOkAt) / 1000)}s ago)` : 'Main Panel OK';
  } else if (['SUSPENDED', 'REVOKED', 'AUTH_ERROR'].includes(mp.state)) {
    payStatus = 'OFFLINE';
    payDetail = `${mp.state}${mp.lastError ? ': ' + mp.lastError : ''}`;
  } else if (mp.state === 'OFFLINE' || mp.state === 'ERROR') {
    payStatus = 'DEGRADED';
    payDetail = mp.lastError || mp.state;
  }
  services.push({ key: 'payment_integration', name: 'Payment integration', status: payStatus, detail: payDetail, checkedAt: now });

  // 8. Inventory
  let invStatus = 'ONLINE';
  let invDetail = '0 active items';
  const invPause = maintPaused(controls, 'inventory');
  if (dbStatus !== 'ONLINE') {
    invStatus = 'OFFLINE';
    invDetail = 'Database unavailable';
  } else {
    try {
      const cnt = db.get('SELECT COUNT(*) AS n FROM products WHERE active = 1 AND deleted_at IS NULL');
      invDetail = `${(cnt && cnt.n) || 0} active store product(s)`;
      if (invPause) { invStatus = 'DEGRADED'; invDetail += ` · ${invPause}`; }
    } catch (e) {
      invStatus = 'OFFLINE';
      invDetail = 'Failed to query product inventory';
    }
  }
  services.push({ key: 'inventory', name: 'Inventory', status: invStatus, detail: invDetail, checkedAt: now });

  // 9. Order processing
  let opStatus = 'ONLINE';
  let opDetail = 'Idle';
  const opPause = maintPaused(controls, 'orders');
  if (dbStatus !== 'ONLINE') {
    opStatus = 'OFFLINE';
    opDetail = 'Database unavailable';
  } else if (!srvActive) {
    opStatus = 'OFFLINE';
    opDetail = 'Minecraft plugin disconnected';
  } else {
    try {
      const stats = db.get("SELECT SUM(CASE WHEN status IN ('QUEUED','FETCHED','RECEIVED') THEN 1 ELSE 0 END) AS q, SUM(CASE WHEN status='FAILED' THEN 1 ELSE 0 END) AS f FROM delivery_tasks");
      const q = (stats && stats.q) || 0;
      const f = (stats && stats.f) || 0;
      const recentContact = srvRow.last_seen_at && (now - srvRow.last_seen_at < 12 * 60 * 1000);
      opDetail = `${q} queued · ${f} failed · ${recentContact ? 'plugin active' : 'no recent plugin contact'}`;
      if (opPause || f > 0 || !recentContact) opStatus = 'DEGRADED';
    } catch (_) {
      opStatus = 'OFFLINE';
      opDetail = 'Delivery queue unavailable';
    }
  }
  services.push({ key: 'order_processing', name: 'Order processing', status: opStatus, detail: opDetail, checkedAt: now });

  // 10. Minecraft server
  let mcStatus = 'UNKNOWN';
  let mcDetail = 'Server IP not configured';
  try {
    const ms = await MS.getServerStatus({ force });
    if (!ms.configured) {
      mcStatus = 'UNKNOWN';
      mcDetail = 'Server host not configured in Store customization';
    } else {
      const javaUp = !!(ms.java && ms.java.online);
      const bedUp = !!(ms.bedrock && ms.bedrock.online);
      if (javaUp || bedUp) {
        mcStatus = 'ONLINE';
        const players = ms.totalPlayers || 0;
        mcDetail = `${players} online (${[javaUp ? 'Java' : null, bedUp ? 'Bedrock' : null].filter(Boolean).join(' + ')})`;
      } else {
        mcStatus = 'OFFLINE';
        const resolvedHost = (ms.java && ms.java.host) || (ms.bedrock && ms.bedrock.host) || S.getSetting('mc_host') || 'Minecraft server';
        mcDetail = `${resolvedHost} unreachable (verified live ping)`;
      }
    }
  } catch (e) {
    mcStatus = 'UNKNOWN';
    mcDetail = String((e && e.message) || 'Status check failed').slice(0, 120);
  }
  services.push({ key: 'minecraft_server', name: 'Minecraft server', status: mcStatus, detail: mcDetail, checkedAt: now });

  cachedSnapshot = {
    checkedAt: now,
    services,
    summary: {
      online: services.filter((s) => s.status === 'ONLINE').length,
      degraded: services.filter((s) => s.status === 'DEGRADED').length,
      offline: services.filter((s) => s.status === 'OFFLINE').length,
      unknown: services.filter((s) => s.status === 'UNKNOWN').length,
    },
  };
  cachedAt = now;
  return cachedSnapshot;
}

module.exports = { checkAllServices, parseServiceControls };
