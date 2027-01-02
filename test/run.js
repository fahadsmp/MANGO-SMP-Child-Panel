'use strict';
/*
 * End-to-end tests: starts the real server against a MOCK Main Panel (independent HMAC verifier, replay detection,
 * payments) and a MOCK Discord. Run: `npm test`.
 * NOTE: when real Express is not installed (offline sandbox) the test-only shim in test/shim is used instead.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

let express; try { require.resolve('express'); } catch (_) {
  process.env.NODE_PATH = path.join(__dirname, 'shim', 'node_modules'); require('module').Module._initPaths();
  console.log('(using test-only express shim)');
}

let pass = 0; let fail = 0;
const ok = (c, name, extra) => { if (c) { pass++; console.log('  ✓', name); } else { fail++; console.log('  ✗ FAIL:', name, extra !== undefined ? JSON.stringify(extra) : ''); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ================= mock Main Panel ================= */
const MAIN = { panels: new Map(), nonces: new Set(), payments: new Map(), codes: new Set(['SETUP-1234']), serverInfo: null, hb: 0, force: {}, suspended: false, log: [], seq: 1, webhookDeliveries: [], webhookQueue: [], resendSent: [], resendSeq: 0, resendForceFail: false, resendQueue: [] };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function verify(req, body, urlPath) {
  // Mirrors the real Main Panel (mkweb-store-master/src/server.js panelAuth)
  const h = req.headers; const id = h['x-panel-id']; const p = MAIN.panels.get(id);
  if (!p) return 401;
  const ts = +h['x-timestamp'];
  if (!h['x-nonce'] || !h['x-signature'] || !(Math.abs(Date.now() / 1000 - ts) <= 60)) return 401;
  const msg = `${ts}.${h['x-nonce']}.${req.method}.${urlPath}.${sha(body)}`;
  const sig = crypto.createHmac('sha256', p.secret).update(msg).digest('hex');
  if (h['x-signature'] !== sig) return 401;
  if (MAIN.suspended) return 403;
  if (MAIN.nonces.has(id + h['x-nonce'])) return 401;      // replay
  MAIN.nonces.add(id + h['x-nonce']);
  return 200;
}
const amt = (n) => Math.round(n * 100) / 100;
const mainServer = http.createServer();
function discord(req, u, j, send) {
  if (u.pathname === '/discord/users/@me') {
    const t = req.headers.authorization || '';
    if (t === 'Bearer tok-good-A') return send(200, { id: '111111111111111111', username: 'alice', global_name: 'Alice', avatar: 'abc123' });
    if (t === 'Bearer tok-good-B') return send(200, { id: '222222222222222222', username: 'bob', global_name: 'Bob', avatar: null });
    return send(401, {});
  }
  if (u.pathname.startsWith('/discord/channels/')) { MAIN.discordLog = (MAIN.discordLog || 0) + 1; return send(200, { id: '1' }); }
  return send(404, {});
}

/* ================= HTTP client with cookie jar ================= */
class Client {
  constructor(base) { this.base = base; this.jar = {}; this.csrf = null; }
  async req(method, p, body, headers = {}) {
    const h = { ...headers };
    const ck = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); if (ck) h.cookie = ck;
    if (body !== undefined) h['content-type'] = 'application/json';
    const r = await fetch(this.base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    (r.headers.getSetCookie ? r.headers.getSetCookie() : []).forEach((c) => { const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i); const v = decodeURIComponent(kv.slice(i + 1)); if (/Max-Age=0/i.test(c) || v === '') delete this.jar[k]; else this.jar[k] = v; });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (_) { /* not json */ }
    return { status: r.status, json, text, headers: r.headers };
  }
  async session() { const r = await this.req('GET', '/api/session'); this.csrf = r.json.csrf; return r.json; }
  call(method, p, body, headers) { return this.req(method, p, body, { 'x-csrf-token': this.csrf || '', ...(headers || {}) }); }
  get(p) { return this.req('GET', p); }
  post(p, b, h) { return this.call('POST', p, b === undefined ? {} : b, h); }
  put(p, b) { return this.call('PUT', p, b); }
  del(p) { return this.call('DELETE', p); }
}

/* ================= bootstrap ================= */
(async () => {
  await new Promise((r) => mainServer.listen(0, '127.0.0.1', r));
  const mp = mainServer.address().port; const MAINURL = 'http://127.0.0.1:' + mp;
  mainServer.on('request', (req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks);
      const body = rawBody.toString('utf8'); const send = (st, o) => { res.statusCode = st; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o || {})); };
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/discord/oauth2/token') { const f = Object.fromEntries(new URLSearchParams(body)); return String(f.code).startsWith('good') ? send(200, { access_token: 'tok-' + f.code }) : send(400, { error: 'bad' }); }
      if (u.pathname.startsWith('/api/webhooks/')) {
        const j = body ? JSON.parse(body) : {};
        if (MAIN.webhookQueue.length) {
          const next = MAIN.webhookQueue.shift();
          if (next.retryAfter) res.setHeader('Retry-After', String(next.retryAfter));
          if (next.status >= 400) return send(next.status, next.body || { message: 'forced webhook error' });
        }
        MAIN.webhookDeliveries.push({ path: u.pathname, payload: j });
        res.statusCode = 204; return res.end();
      }
      if (u.pathname === '/resend/domains') {
        const auth = String(req.headers.authorization || '');
        if (MAIN.resendForceFail || !auth.startsWith('Bearer re_') || auth.includes('invalid')) {
          return send(401, { message: 'API key is invalid' });
        }
        return send(200, { data: [{ id: 'dom_1', name: 'mangosmp.bond', status: 'verified' }] });
      }
      if (u.pathname === '/resend/emails') {
        const j = body ? JSON.parse(body) : {};
        if (MAIN.resendQueue.length) {
          const next = MAIN.resendQueue.shift();
          if (next.retryAfter) res.setHeader('Retry-After', String(next.retryAfter));
          if (next.status >= 400) return send(next.status, next.body || { message: 'forced resend error' });
        }
        if (MAIN.resendForceFail) return send(500, { message: 'resend down' });
        MAIN.resendSent.push({ auth: req.headers.authorization, ...j });
        return send(200, { id: 're_test_' + (++MAIN.resendSeq) });
      }
      if (u.pathname.startsWith('/s3/')) {
        MAIN.s3Objects = MAIN.s3Objects || new Map();
        const k = u.pathname.slice(4);
        if (req.method === 'PUT') { MAIN.s3Objects.set(k, rawBody); res.statusCode = 200; return res.end(); }
        if (req.method === 'GET') {
          const b = MAIN.s3Objects.get(k);
          if (!b) { res.statusCode = 404; return res.end(); }
          res.statusCode = 200; return res.end(b);
        }
        if (req.method === 'DELETE') { MAIN.s3Objects.delete(k); res.statusCode = 204; return res.end(); }
      }
      return handleMain(req, res, body, u, send);
    });
  });
  function handleMain(req, res, body, u, send) {
    const j = body && req.headers['content-type'] && /json/.test(req.headers['content-type']) ? JSON.parse(body) : {};
    if (u.pathname === '/__mock/pay') { MAIN.payments.forEach((x) => { if (x.status === 'PENDING') x.status = 'SUCCESS'; }); return send(200, { ok: true }); }
    if (u.pathname === '/discord/authorize') { res.statusCode = 302; res.setHeader('Location', u.searchParams.get('redirect_uri') + '?code=good-A&state=' + encodeURIComponent(u.searchParams.get('state'))); return res.end(); }
    if (u.pathname.startsWith('/discord')) return discord(req, u, j, send);
    if (u.pathname === '/api/panel/redeem') {
      if (!MAIN.codes.has(j.code)) return send(410, { error: 'setup code invalid or already used' });
      MAIN.codes.delete(j.code); MAIN.panels.set('panel-test-1', { secret: 'secret-abcdef-0123456789-xyz' });
      return send(200, { panelId: 'panel-test-1', secret: 'secret-abcdef-0123456789-xyz', ownerEmail: 'Owner@Example.com' });
    }
    const st = verify(req, body, req.url); MAIN.log.push(req.method + ' ' + u.pathname + ' ' + st);
    if (st !== 200) return send(st, { error: st === 403 ? 'panel suspended' : 'bad auth' });
    if (u.pathname === '/api/panel/server-info') { MAIN.serverInfo = j; return send(200, { ok: true }); }
    if (u.pathname === '/api/panel/heartbeat') { MAIN.hb++; return send(200, { ok: true }); }
    if (u.pathname === '/api/panel/payment-status') { MAIN.hb++; return send(200, { gmailState: 'CONNECTED' }); }
    if (u.pathname === '/api/panel/payment-config') { MAIN.payCfg = j; return send(200, { ok: true }); }
    if (u.pathname === '/api/panel/rotate-secret') { const s = 'rotated-' + crypto.randomBytes(12).toString('hex'); MAIN.panels.get('panel-test-1').secret = s; return send(200, { secret: s }); }
    if (u.pathname === '/api/panel/payments') {
      if (MAIN.force.create) return send(MAIN.force.create, { error: 'forced' });
      const id = 'TX' + MAIN.seq++; const pay = amt(j.amount + 0.01);
      MAIN.payments.set(id, { id, status: 'PENDING', amount: pay, ref: j.reference });
      return send(200, { transactionId: id, status: 'PENDING', amount: pay, upiId: 'shop@upi', paymentLink: 'upi://pay?pa=shop@upi&am=' + pay, qrData: 'upi://pay?pa=shop@upi&am=' + pay, expiresAt: new Date(Date.now() + 600000).toISOString() });
    }
    const m = u.pathname.match(/^\/api\/panel\/payments\/([^/]+)\/start$/);
    if (m) { const p = MAIN.payments.get(m[1]); if (!p) return send(404); p.started = (p.started || 0) + 1; return send(200, { ok: true, expiresAt: new Date(Date.now() + 600000).toISOString() }); }
    if (u.pathname === '/cheque') { const p = MAIN.payments.get(u.searchParams.get('value')); if (!p) return send(404); p.checks = (p.checks || 0) + 1; return send(200, { transactionId: p.id, status: p.status, amount: p.reportAmount || p.amount, panelId: 'panel-test-1' }); }
    return send(404, {});
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-test-'));
  process.env.CHILD_PANEL_DATA = dataDir;
  process.env.WEBHOOK_RETRY_BASE_MS = '25';
  fs.writeFileSync(path.join(dataDir, 'contract.json'), JSON.stringify({
    override: true,
    confirmed: true,
    discord: { api: MAINURL + '/discord', authorize: MAINURL + '/discord/authorize', webhookBase: MAINURL },
    resendApi: MAINURL + '/resend',
  }));
  const { start } = require('../server');
  const db = require('../lib/db'); const S = require('../lib/secure'); const MP = require('../lib/mainpanel'); const O = require('../lib/orders');
  const srv = start(0); await sleep(100);
  const BASE = 'http://127.0.0.1:' + srv.address().port;

  const anon = new Client(BASE); const admin = new Client(BASE);
  const alice = new Client(BASE); const bob = new Client(BASE);

  /* ---------- 1. setup & Main Panel registration ---------- */
  section('Setup wizard / Main Panel registration');
  let r = await anon.get('/api/store'); ok(r.status === 503, 'API blocked before setup', r.status);
  r = await anon.get('/'); ok(r.status === 302 && r.headers.get('location') === '/setup', 'pages redirect to /setup before setup');
  await anon.session();
  r = await anon.post('/api/setup/redeem', { mainUrl: MAINURL, code: 'WRONG', password: 'a-long-password-1', passwordConfirm: 'a-long-password-1', publicUrl: BASE });
  ok(r.status === 400 && r.json.error.code === 'redeem_failed', 'invalid setup code rejected', r.json);
  r = await anon.post('/api/setup/redeem', { mainUrl: MAINURL, code: 'SETUP-1234', password: 'short', passwordConfirm: 'short', publicUrl: BASE });
  ok(r.status === 400 && r.json.error.code === 'weak_password', 'weak admin password rejected (code NOT consumed)');
  r = await anon.post('/api/setup/redeem', { mainUrl: 'https://10.0.0.5', code: 'SETUP-1234', password: 'a-long-password-1', passwordConfirm: 'a-long-password-1', publicUrl: BASE });
  ok(r.status === 400, 'private-IP Main Panel URL rejected (SSRF guard)');
  r = await anon.post('/api/setup/redeem', { mainUrl: MAINURL, code: 'SETUP-1234', password: 'a-long-password-1', passwordConfirm: 'a-long-password-1', publicUrl: BASE });
  ok(r.status === 200 && r.json.adminEmail === 'owner@example.com', 'setup code redeemed; owner email becomes admin', r.json);
  ok(!!S.getSetting('main_panel_id') && S.getSetting('main_secret') === 'secret-abcdef-0123456789-xyz', 'panelId + secret stored');
  ok(!/secret-abcdef/.test(db.get("SELECT value FROM settings WHERE key='main_secret'").value), 'secret encrypted at rest in SQLite');
  r = await anon.post('/api/setup/redeem', { mainUrl: MAINURL, code: 'SETUP-1234', password: 'a-long-password-1', passwordConfirm: 'a-long-password-1', publicUrl: BASE });
  ok(r.status === 409, 'setup cannot run twice', r.status);
  let thrown = null; try { await MP.redeemSetupCode(MAINURL, 'SETUP-1234', BASE); } catch (e) { thrown = e; }
  ok(thrown && /already used|invalid/.test(thrown.message), 'setup code reuse rejected by Main Panel');
  r = await anon.get('/setup'); ok(r.status === 302, '/setup redirects away once configured');

  /* ---------- 2. HMAC to Main Panel ---------- */
  section('Main Panel HMAC authentication');
  const mpState = async () => { await MP.heartbeat(); return MP.getState(); };
  ok((await mpState()).state === 'OK' && MAIN.log.some((l) => l.includes('payment-status 200')), 'valid signed request accepted');
  const hdr = MP.signHeaders('POST', '/api/panel/heartbeat', '{"a":1}');
  const raw = (h, b) => fetch(MAINURL + '/api/panel/heartbeat', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: b });
  ok((await raw(hdr, '{"a":1}')).status === 200, 'fresh nonce accepted');
  ok((await raw(hdr, '{"a":1}')).status === 401, 'replayed request rejected (401)');
  ok((await raw({ ...MP.signHeaders('POST', '/api/panel/heartbeat', '{"a":1}'), 'X-Signature': 'deadbeef' }, '{"a":1}')).status === 401, 'invalid signature rejected (401)');
  ok((await raw(MP.signHeaders('POST', '/api/panel/heartbeat', '{"a":1}'), '{"a":2}')).status === 401, 'tampered body rejected (401)');
  ok((await raw(MP.signHeaders('POST', '/api/panel/heartbeat', '', { now: Date.now() - 5 * 60e3 }), '')).status === 401, 'stale timestamp rejected (401)');
  S.setSetting('main_secret', 'wrong-secret-wrong-secret'); await MP.heartbeat();
  ok(MP.getState().state === 'AUTH_ERROR', '401 from Main Panel surfaced as AUTH_ERROR state');
  S.setSetting('main_secret', 'secret-abcdef-0123456789-xyz'); await MP.heartbeat();
  ok(MP.getState().state === 'OK', 'recovers once credentials valid again');

  /* ---------- 3. admin auth ---------- */
  section('Admin authentication');
  await admin.session();
  r = await admin.post('/api/admin/login', { email: 'owner@example.com', password: 'wrong-password-xx' }); ok(r.status === 401, 'wrong password rejected');
  r = await admin.post('/api/admin/login', { email: 'nobody@example.com', password: 'a-long-password-1' }); ok(r.status === 401, 'wrong email rejected');
  r = await admin.req('POST', '/api/admin/login', { email: 'owner@example.com', password: 'a-long-password-1' }); ok(r.status === 403, 'login without CSRF token rejected');
  r = await admin.req('POST', '/api/admin/login', { email: 'owner@example.com', password: 'a-long-password-1' }, { 'x-csrf-token': admin.csrf, origin: 'https://evil.example' }); ok(r.status === 403, 'cross-origin login rejected');
  r = await admin.post('/api/admin/login', { email: 'owner@example.com', password: 'a-long-password-1' });
  ok(r.status === 200, 'admin login ok', r.json); const adminCsrf = r.json.csrf;
  const A = { get: (p) => admin.req('GET', p), post: (p, b) => admin.req('POST', p, b === undefined ? {} : b, { 'x-csrf-token': adminCsrf }), put: (p, b) => admin.req('PUT', p, b, { 'x-csrf-token': adminCsrf }), del: (p) => admin.req('DELETE', p, undefined, { 'x-csrf-token': adminCsrf }) };
  ok((await A.get('/api/admin/dashboard')).status === 200, 'admin dashboard loads');
  ok((await admin.req('POST', '/api/admin/categories', { name: 'x' })).status === 403, 'admin mutation without CSRF rejected');
  ok((await new Client(BASE).get('/api/admin/dashboard')).status === 401, 'unauthenticated client cannot reach admin API');

  /* ---------- 4. store management ---------- */
  section('Store management');
  r = await A.put('/api/admin/settings/store', { name: 'Krishna SMP', icon: 'https://example.com/i.png', logo: 'https://example.com/l.png', favicon: 'https://example.com/f.png', discordInvite: 'https://discord.gg/abc', mcHost: 'play.example.com', mcPort: '25565', description: 'Best SMP', website: 'https://example.com', defaultColour: 'purple' });
  ok(r.status === 200, 'store settings saved', r.json);
  ok((await A.put('/api/admin/settings/store', { name: 'x', icon: 'javascript:alert(1)' })).status === 400, 'unsafe icon URL rejected');
  ok((await A.put('/api/admin/settings/store', { name: 'x', discordInvite: 'https://evil.com/x' })).status === 400, 'non-Discord invite rejected');
  await sleep(150);
  ok(MAIN.serverInfo && MAIN.serverInfo.name === 'Krishna SMP' && MAIN.serverInfo.host === 'play.example.com' && MAIN.serverInfo.port === 25565, 'server-info synced to Main Panel after change', MAIN.serverInfo);
  r = await anon.get('/api/store'); ok(r.json.store.name === 'Krishna SMP' && r.json.store.favicon === 'https://example.com/f.png' && r.json.store.defaultColour.accent === '#a855f7', 'storefront reflects settings');
  ok(!/secret/i.test(JSON.stringify(r.json)), 'no secrets in public store payload');
  r = await anon.get('/favicon.ico'); ok(r.status === 302 && r.headers.get('location') === 'https://example.com/f.png', 'favicon.ico redirects to configured favicon');

  r = await A.post('/api/admin/categories', { name: 'Ranks', description: 'Ranks', image: '' }); const catRanks = r.json.id; ok(r.status === 200 && catRanks, 'category created');
  r = await A.post('/api/admin/categories', { name: 'Keys' }); const catKeys = r.json.id;
  ok((await A.put('/api/admin/categories/' + catKeys, { name: 'Crate Keys', description: 'edit' })).status === 200, 'category edited');
  const prod = (o = {}) => ({ name: 'VIP', price: '50', categoryId: catRanks, rewards: [{ label: 'VIP rank', command: '/lp user %player% parent set vip' }, { label: 'Money', command: 'eco give %player% 1000' }], ...o });
  r = await A.post('/api/admin/products', prod({ name: 'VIP', price: '50.00' })); const pVip = r.json.id; ok(r.status === 200 && pVip, 'product with multiple commands created', r.json);
  ok((await A.post('/api/admin/products', prod({ price: '0' }))).status === 400, 'zero price rejected');
  ok((await A.post('/api/admin/products', prod({ price: '1.999' }))).status === 400, 'price with >2 decimals rejected');
  ok((await A.post('/api/admin/products', prod({ rewards: [{ label: 'x', command: 'give a\nop b' }] }))).status === 400, 'multi-line command rejected');
  ok((await A.post('/api/admin/products', prod({ categoryId: 9999 }))).status === 400, 'unknown category rejected');
  r = await A.post('/api/admin/products', prod({ name: 'VIP Bundle', price: '120', isBundle: true, rewards: [{ label: 'VIP Rank', command: 'lp user %player% parent set vip' }, { label: '64 Diamonds', command: 'give %player% diamond 64' }, { label: '32 Emeralds', command: 'give %player% emerald 32' }, { label: 'Special Kit', command: 'kit give special %player%' }] })); const pBundle = r.json.id; ok(!!pBundle, 'bundle created');
  r = await A.post('/api/admin/products', prod({ name: 'Cheap', price: '5', rewards: [{ label: 'Key', command: 'crate key give %player% common 1' }] })); const pCheap = r.json.id;
  ok((await A.put('/api/admin/products/' + pCheap, prod({ name: 'Cheap Key', price: '6', image: 'https://example.com/k.png', rewards: [{ label: 'Key', command: 'crate key give %player% common 1' }] }))).status === 200, 'product price/name/image edited');
  r = await anon.get('/api/store'); const shown = r.json.products.find((p) => p.id === pBundle);
  ok(r.json.products.length === 3 && shown.isBundle && shown.rewards.length === 4 && typeof shown.rewards[0] === 'string', 'storefront lists products; bundle rewards listed without commands');
  ok(!JSON.stringify(r.json).includes('lp user'), 'delivery commands never exposed publicly');

  /* ---------- 5. customer login: Minecraft + plugin pairing ---------- */
  section('Minecraft server pairing (exactly one)');
  r = await anon.post('/api/auth/minecraft/start', { username: 'Steve' }); ok(r.status === 409 && r.json.error.code === 'server_not_connected', 'cannot start MC login before a server is paired');
  r = await A.post('/api/admin/server/pairing-code'); const pairCode = r.json.code; ok(r.status === 200 && pairCode, 'pairing code issued');
  r = await fetch(BASE + '/api/plugin/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'NOPE' }) }); ok(r.status === 403, 'pairing with bad code rejected');
  r = await (await fetch(BASE + '/api/plugin/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: pairCode, name: 'Main', version: '1.0' }) })).json();
  const KEY = r.apiKey; const SID = r.serverId; ok(KEY && KEY.startsWith('mkc_') && SID, 'server paired, API key issued');
  r = await fetch(BASE + '/api/plugin/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: pairCode }) }); ok(r.status === 409, 'second pairing rejected while one server is connected');
  r = await A.post('/api/admin/server/pairing-code'); ok(r.status === 409, 'cannot even create a second pairing code');
  ok(!db.get('SELECT api_key_hash FROM server').api_key_hash.includes(KEY), 'API key stored only as hash');
  const P = (method, p, body, key = KEY) => fetch(BASE + '/api/plugin' + p, { method, headers: { 'content-type': 'application/json', ...(key ? { authorization: 'Bearer ' + key } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (x) => ({ status: x.status, json: await x.json().catch(() => null) }));

  section('Minecraft challenge login');
  await alice.session();
  ok((await alice.post('/api/auth/minecraft/start', { username: 'bad name!' })).status === 400, 'invalid username format rejected');
  r = await alice.post('/api/auth/minecraft/start', { username: 'Steve' }); const ch1 = r.json;
  ok(r.status === 200 && /^\/auth Steve \d{9}$/.test(ch1.command), 'challenge command "/auth Steve #########" issued', ch1);
  const tok1 = ch1.command.split(' ')[2];
  ok((await alice.get('/api/auth/minecraft/status?id=' + ch1.id)).json.status === 'PENDING', 'challenge starts PENDING');
  ok((await P('POST', '/auth', { token: tok1, username: 'Steve' }, 'mkc_wrong')).status === 401, 'plugin with invalid key cannot authenticate identity');
  ok((await P('POST', '/auth', { token: tok1, username: 'Steve' }, null)).status === 401, 'plugin without key cannot authenticate identity');
  ok((await P('POST', '/auth', { token: '000000000', username: 'Steve' })).status === 404, 'unknown token rejected');
  ok((await P('POST', '/auth', { token: tok1, username: 'Notch' })).status === 403, 'token used with a different username rejected');
  ok((await alice.get('/api/auth/minecraft/status?id=' + ch1.id)).json.status === 'PENDING', 'failed attempts do not complete challenge');
  ok((await alice.get('/api/me')).status === 401, 'not logged in before plugin confirms');
  r = await P('POST', '/auth', { token: tok1, username: 'Steve' }); ok(r.status === 200 && r.json.ok && !r.json.idempotent, 'plugin completes challenge');
  r = await P('POST', '/auth', { token: tok1, username: 'Steve' }); ok(r.status === 200 && r.json.ok && r.json.idempotent, 'retry after lost response returns original success (idempotent)');
  r = await alice.get('/api/auth/minecraft/status?id=' + ch1.id); ok(r.json.status === 'COMPLETED' && r.json.csrf, 'browser sees COMPLETED and gets a rotated session');
  alice.csrf = r.json.csrf;
  r = await alice.get('/api/me'); ok(r.status === 200 && r.json.customer.minecraft.username === 'Steve', 'session now authenticated as verified Minecraft identity');
  r = await alice.post('/api/auth/minecraft/start', { username: 'Alex' }); const ch2 = r.json; const tok2 = ch2.command.split(' ')[2];
  db.run('UPDATE auth_challenges SET expires_at = ? WHERE id = ?', Date.now() - 1000, ch2.id);
  ok((await P('POST', '/auth', { token: tok2, username: 'Alex' })).status === 410, 'expired challenge rejected');
  // a second browser may log in again with the same Minecraft identity
  const alice2 = new Client(BASE); await alice2.session(); r = await alice2.post('/api/auth/minecraft/start', { username: 'steve' }); const t3 = r.json.command.split(' ')[2];
  await P('POST', '/auth', { token: t3, username: 'Steve' }); r = await alice2.get('/api/auth/minecraft/status?id=' + r.json.id); alice2.csrf = r.json.csrf;
  ok((await alice2.get('/api/me')).json.customer.id === (await alice.get('/api/me')).json.customer.id, 'logging in again with same Minecraft identity restores the same account');

  /* ---------- 6. Discord OAuth ---------- */
  section('Discord OAuth');
  ok((await A.put('/api/admin/settings/discord', { clientId: '999999999999', clientSecret: 'dsecret-xyz', botToken: 'bot-token-123', logChannel: '555555555555' })).status === 200, 'Discord settings saved');
  const sv = await A.get('/api/admin/settings'); ok(!JSON.stringify(sv.json).includes('dsecret-xyz') && !JSON.stringify(sv.json).includes('bot-token-123') && sv.json.discord.hasClientSecret, 'Discord secrets never returned to the browser');
  await bob.session();
  r = await bob.get('/auth/discord'); const loc = new URL(r.headers.get('location'));
  ok(r.status === 302 && loc.searchParams.get('client_id') === '999999999999' && loc.searchParams.get('state') && loc.searchParams.get('scope') === 'identify', 'OAuth redirect has client_id, scope and state');
  ok((await bob.get('/auth/discord/callback?code=good-A&state=forged')).headers.get('location').includes('invalid_state'), 'forged OAuth state rejected');
  r = await bob.get('/auth/discord'); const st = new URL(r.headers.get('location')).searchParams.get('state');
  const other = new Client(BASE); await other.session();
  ok((await other.get('/auth/discord/callback?code=good-A&state=' + st)).headers.get('location').includes('invalid_state'), 'state is bound to the initiating session');
  r = await bob.get('/auth/discord'); const st2 = new URL(r.headers.get('location')).searchParams.get('state');
  r = await bob.get('/auth/discord/callback?code=good-B&state=' + st2); ok(r.headers.get('location') === '/account', 'Discord callback logs customer in');
  ok((await bob.get('/auth/discord/callback?code=good-B&state=' + st2)).headers.get('location').includes('invalid_state'), 'OAuth state is single-use');
  bob.csrf = (await bob.session()).csrf;
  r = await bob.get('/api/me'); ok(r.json.customer.discord.id === '222222222222222222' && r.json.customer.discord.username === 'bob', 'Discord user id + profile saved');
  // Bob links a Minecraft account; cannot claim Steve
  r = await bob.post('/api/auth/minecraft/start', { username: 'Steve' }); ok(r.status === 409 && r.json.error.code === 'minecraft_taken', 'cannot claim another customer\'s Minecraft identity');
  r = await bob.post('/api/auth/minecraft/start', { username: 'BobMC' }); const tb = r.json.command.split(' ')[2];
  await P('POST', '/auth', { token: tb, username: 'BobMC' }); await bob.get('/api/auth/minecraft/status?id=' + r.json.id);
  r = await bob.get('/api/me'); ok(r.json.customer.minecraft.username === 'BobMC' && r.json.customer.discord, 'Minecraft linked to the Discord customer');
  ok((await bob.del('/api/me/minecraft')).status === 200 && !(await bob.get('/api/me')).json.customer.minecraft, 'Minecraft identity can be disconnected');
  r = await bob.post('/api/auth/minecraft/start', { username: 'BobMC' }); const tb2 = r.json.command.split(' ')[2]; await P('POST', '/auth', { token: tb2, username: 'BobMC' }); await bob.get('/api/auth/minecraft/status?id=' + r.json.id);
  ok((await alice.del('/api/me/minecraft')).status === 409, 'Minecraft-only account cannot disconnect its only identity');
  r = await bob.get('/api/me'); const bobId = r.json.customer.id;

  /* ---------- 7. accent colour ---------- */
  section('Customer accent colour');
  ok((await bob.put('/api/me/accent', { color: '#ff00aa' })).status === 200 && (await bob.get('/api/me')).json.customer.accent === '#ff00aa', 'accent saved to profile');
  ok((await bob.put('/api/me/accent', { color: 'red; background:url(x)' })).status === 400, 'invalid accent rejected');
  ok((await alice.get('/api/me')).json.customer.accent === null && (await anon.get('/api/store')).json.store.defaultColour.accent === '#a855f7', 'accent is per-customer; owner default unchanged');
  ok((await bob.put('/api/me/accent', { color: null })).status === 200 && (await bob.get('/api/me')).json.customer.accent === null, 'restore default');

  /* ---------- 7b. two-factor ---------- */
  section('Customer 2FA');
  const T = require('../lib/twofactor');
  const step = () => Math.floor(Date.now() / 30000);
  r = await bob.post('/api/me/2fa/setup'); const secret = r.json.secret; ok(r.status === 200 && secret && r.json.uri.startsWith('otpauth://'), '2FA setup returns secret + URI');
  ok((await bob.post('/api/me/2fa/enable', { code: 'abc' })).status === 403, 'wrong code does not enable 2FA');
  r = await bob.post('/api/me/2fa/enable', { code: T.totp(secret, step()) }); const rec = r.json.recoveryCodes; ok(r.status === 200 && rec.length === 8, '2FA enabled with recovery codes');
  const login = async () => {
    const b = new Client(BASE); await b.session();
    const g = await b.get('/auth/discord'); const s = new URL(g.headers.get('location')).searchParams.get('state');
    const cb = await b.get('/auth/discord/callback?code=good-B&state=' + s); b.csrf = (await b.session()).csrf; b.to = cb.headers.get('location'); return b;
  };
  let b2 = await login(); ok(b2.to === '/login' && (await b2.get('/api/me')).status === 401, 'login stops at 2FA step');
  ok((await b2.post('/api/auth/2fa', { code: '000000x' })).status === 403, 'bad 2FA code rejected');
  r = await b2.post('/api/auth/2fa', { code: T.totp(secret, step() + 1) }); ok(r.status === 200 && (await b2.get('/api/me')).status === 200, 'TOTP code completes login');
  b2 = await login(); ok((await b2.post('/api/auth/2fa', { code: rec[0] })).status === 200, 'recovery code works');
  b2 = await login(); ok((await b2.post('/api/auth/2fa', { code: rec[0] })).status === 403, 'recovery code is single-use');
  ok((await bob.post('/api/me/2fa/disable', { code: rec[1] })).status === 200 && (await login()).to === '/account', '2FA can be disabled');

  /* ---------- 8. deposits ---------- */
  section('Wallet deposits');
  r = await alice.post('/api/me/deposits', { amount: '5' }); ok(r.status === 400, 'below-minimum deposit rejected');
  r = await alice.post('/api/me/deposits', { amount: '100.555' }); ok(r.status === 400, 'amount with 3 decimals rejected');
  r = await alice.post('/api/me/deposits', { amount: '100' }); const dep = r.json.deposit;
  ok(r.status === 200 && dep.status === 'PENDING' && dep.amountPaise === 10000 && dep.payAmountPaise === 10001 && dep.canStart, 'deposit created; Main Panel exact amount (₹100.01) stored', dep);
  r = await alice.post(`/api/me/deposits/${dep.id}/start`); ok(r.json.deposit.upiId === 'shop@upi' && r.json.deposit.startedAt && !r.json.deposit.canStart, 'payment started; QR/link available');
  await alice.post(`/api/me/deposits/${dep.id}/start`); await Promise.all([1, 2, 3].map(() => alice.post(`/api/me/deposits/${dep.id}/start`)));
  ok(MAIN.payments.get('TX1').started === 1, 'Main Panel "start" called exactly once despite repeats/simultaneous clicks', MAIN.payments.get('TX1').started);
  r = await alice.get(`/api/me/deposits/${dep.id}`); ok(r.json.deposit.paymentLink && r.json.deposit.status === 'PENDING', 'pending deposit reopens with payment info (no new payment created)');
  ok(MAIN.payments.size === 1, 'reopening did not create another Main Panel payment');
  r = await alice.get('/api/me/transactions'); ok(r.json.transactions.some((t) => t.id === dep.id && t.status === 'PENDING'), 'pending deposit visible in transaction history');
  r = await alice.post(`/api/me/deposits/${dep.id}/check`); ok(r.json.deposit.status === 'PENDING' && r.json.balancePaise === 0, 'check while pending: no credit');
  ok((await bob.get(`/api/me/deposits/${dep.id}`)).status === 404 && (await bob.post(`/api/me/deposits/${dep.id}/check`)).status === 404, 'another customer cannot read/check this deposit (IDOR)');
  MAIN.payments.get('TX1').reportAmount = 99.99; MAIN.payments.get('TX1').status = 'SUCCESS';
  r = await alice.post(`/api/me/deposits/${dep.id}/check`); ok(r.status === 409 && r.json.error.code === 'amount_mismatch', 'SUCCESS with wrong amount is NOT credited');
  ok((await alice.get('/api/me')).json.customer.balancePaise === 0, 'balance unchanged after amount mismatch');
  delete MAIN.payments.get('TX1').reportAmount;
  await Promise.all([1, 2, 3, 4, 5].map(() => alice.post(`/api/me/deposits/${dep.id}/check`)));
  for (let i = 0; i < 3; i++) await alice.post(`/api/me/deposits/${dep.id}/check`);
  r = await alice.get('/api/me'); ok(r.json.customer.balancePaise === 10000, 'wallet credited exactly once (₹100.00) after repeated + simultaneous checks', r.json.customer.balancePaise);
  ok(db.get("SELECT COUNT(*) n FROM wallet_transactions WHERE type='DEPOSIT'").n === 1, 'exactly one DEPOSIT ledger row');
  db.run("UPDATE deposits SET credited=0 WHERE public_id=?", dep.id); // simulate a racing double-credit attempt at the DB level
  const W = require('../lib/wallet'); let dbl = null; try { db.tx(() => { db.run("UPDATE deposits SET credited=1 WHERE public_id=?", dep.id); W.addLedger({ customerId: db.get('SELECT customer_id c FROM deposits WHERE public_id=?', dep.id).c, type: 'DEPOSIT', amount: 10000, refType: 'deposit', refId: dep.id }); }); } catch (e) { dbl = e; }
  ok(!!dbl && (await alice.get('/api/me')).json.customer.balancePaise === 10000, 'DB unique constraint blocks a duplicate credit even if app logic raced');
  await sleep(50); await sleep(100); ok(MAIN.discordLog >= 1, 'Discord deposit log sent');
  S.setSetting('discord_log_channel', '0'); // invalid -> logging silently skipped, wallet unaffected
  S.setSetting('discord_log_channel', '555555555555');
  // expired deposit
  r = await alice.post('/api/me/deposits', { amount: '20' }); const dep2 = r.json.deposit; await alice.post(`/api/me/deposits/${dep2.id}/start`);
  MAIN.payments.get('TX2').status = 'EXPIRED'; r = await alice.post(`/api/me/deposits/${dep2.id}/check`); ok(r.json.deposit.status === 'EXPIRED' && r.json.balancePaise === 10000, 'expired payment marked EXPIRED, no credit');
  // Main Panel error mapping
  MAIN.force.create = 409; r = await alice.post('/api/me/deposits', { amount: '20' }); ok(r.status === 409 && r.json.error.code === 'payment_not_configured', '409 payment not configured surfaced');
  MAIN.force.create = 503; r = await alice.post('/api/me/deposits', { amount: '20' }); ok(r.status === 503 && r.json.error.code === 'slots_exhausted', '503 amount slots exhausted surfaced');
  MAIN.force.create = 429; r = await alice.post('/api/me/deposits', { amount: '20' }); ok(r.status === 429, '429 rate limited surfaced');
  MAIN.force.create = 401; r = await alice.post('/api/me/deposits', { amount: '20' }); ok(r.status === 502 && MP.getState().state === 'AUTH_ERROR', '401 from Main Panel handled (not silently ignored)');
  MAIN.force = {}; await MP.heartbeat();
  ok((await alice.get('/api/me/transactions')).json.transactions.filter((t) => t.kind === 'deposit' && t.status === 'FAILED').length >= 3, 'failed deposit attempts recorded in history');

  /* ---------- 9. purchases ---------- */
  section('Purchases');
  const buy = (c, productId, extra = {}) => c.post('/api/store/purchase', { productId, quantity: 1, idempotencyKey: crypto.randomUUID(), ...extra });
  const balance = async (c) => (await c.get('/api/me')).json.customer.balancePaise;
  ok((await buy(anon, pVip)).status === 401, 'purchase requires login');
  r = await buy(bob, pCheap); ok(r.status === 402, 'insufficient balance rejected (bob has ₹0)', r.json);
  ok((await buy(alice, 99999)).status === 404, 'invalid product rejected');
  const key = crypto.randomUUID();
  r = await alice.post('/api/store/purchase', { productId: pVip, quantity: 1, idempotencyKey: key, price: 1, amountPaise: 1, command: 'op %player%' });
  ok(r.status === 200 && r.json.order.amountPaise === 5000 && r.json.balancePaise === 5000, 'purchase debits the REAL DB price (₹50), ignoring browser price', r.json);
  const ord1 = r.json.order.id;
  const dupes = await Promise.all([1, 2, 3, 4, 5].map(() => alice.post('/api/store/purchase', { productId: pVip, quantity: 1, idempotencyKey: key })));
  ok(dupes.every((d) => d.status === 200 && d.json.order.id === ord1) && (await balance(alice)) === 5000, 'duplicate/retried purchase (same key, 5 parallel) creates one order and one debit');
  ok(db.get("SELECT COUNT(*) n FROM wallet_transactions WHERE type='PURCHASE'").n === 1, 'exactly one PURCHASE ledger row');
  const t1 = db.all('SELECT label, command FROM delivery_tasks WHERE order_id = (SELECT id FROM orders WHERE public_id=?)', ord1);
  ok(t1.length === 2 && t1[0].command === 'lp user Steve parent set vip' && t1[1].command === 'eco give Steve 1000', 'delivery tasks created with %player% = verified username; customer command ignored', t1);
  r = await buy(alice, pBundle, { quantity: 10 }); ok(r.status === 402, 'quantity x price checked against balance (10×₹120)');
  ok((await buy(alice, pCheap, { quantity: 0 })).status === 400 && (await buy(alice, pCheap, { quantity: 11 })).status === 400, 'quantity bounds enforced');
  ok((await alice.post('/api/store/purchase', { productId: pCheap, quantity: 1 })).status === 400, 'idempotency key required');
  // need more balance for the bundle: admin credit
  r = await A.post(`/api/admin/customers/${(await alice.get('/api/me')).json.customer.id}/adjust`, { amount: '200', note: 'test credit' }); ok(r.json.balancePaise === 25000, 'admin wallet adjustment recorded', r.json);
  r = await buy(alice, pBundle); const bundleOrder = r.json.order; ok(r.status === 200 && bundleOrder.isBundle && bundleOrder.progress.total === 4 && (await balance(alice)) === 13000, 'bundle purchased: 4 independent reward tasks');
  // product edits/deletion must not change history
  await A.put('/api/admin/products/' + pVip, prod({ name: 'VIP v2', price: '99', rewards: [{ label: 'x', command: 'say changed %player%' }] }));
  r = await A.get('/api/admin/orders/' + ord1); ok(r.json.order.product === 'VIP' && r.json.order.amountPaise === 5000 && r.json.order.tasks[0].command === 'lp user Steve parent set vip', 'order keeps snapshot after the product was edited');
  await A.del('/api/admin/products/' + pCheap); ok((await anon.get('/api/store')).json.products.every((p) => p.id !== pCheap) && (await A.get('/api/admin/orders?q=Cheap')).json.total === 0 && (await A.get('/api/admin/orders/' + ord1)).status === 200, 'deleted product disappears from the store; historical orders remain');
  const catDel = (await A.post('/api/admin/categories', { name: 'Temp' })).json.id; await A.del('/api/admin/categories/' + catDel); ok((await A.get('/api/admin/categories')).json.categories.every((c) => c.id !== catDel), 'category deleted safely');
  ok((await bob.get('/api/me/orders/' + ord1)).status === 404, 'customer cannot open another customer\'s order (IDOR)');
  ok((await alice.get('/api/me/orders')).json.orders.length === 2 && !JSON.stringify((await alice.get('/api/me/orders/' + ord1)).json).includes('lp user'), 'customer sees own orders, never the commands');
  ok((await bob.get('/api/admin/orders')).status === 401, 'customer cannot reach admin routes');

  /* ---------- 10. delivery queue + plugin two-token flow ---------- */
  section('Delivery queue / plugin confirmation');
  ok((await P('GET', '/get', undefined, 'mkc_nope')).status === 401, '/get with invalid key rejected');
  r = await P('GET', '/get'); const ops = r.json.operations;
  ok(r.status === 200 && ops.length === 6 && ops.every((o) => o.confirmToken && o.successToken && o.confirmToken !== o.successToken), 'plugin fetches 6 operations with confirm + success tokens (2 + 4)', ops.length);
  ok(db.get("SELECT COUNT(*) n FROM delivery_tasks WHERE status='DELIVERED'").n === 0, 'fetching alone never marks anything delivered');
  const again = (await P('GET', '/get')).json.operations; ok(again.length === 6 && again[0].confirmToken === ops[0].confirmToken, 'lost /get response: re-fetch returns the same operations and tokens (no duplicates)');
  const o0 = ops[0];
  ok((await P('POST', '/confirm', { token: o0.successToken })).status === 409, 'success before received is rejected');
  ok((await P('POST', '/confirm', { token: 'x'.repeat(40) })).status === 404, 'invalid token never advances anything');
  ok((await P('POST', '/confirm', { token: o0.confirmToken }, 'mkc_bad')).status === 401, 'confirm requires valid server key');
  r = await P('POST', '/confirm', { token: o0.confirmToken }); ok(r.json.status === 'RECEIVED' && !r.json.idempotent, 'stage 2: RECEIVED');
  r = await P('POST', '/confirm', { token: o0.confirmToken }); ok(r.json.status === 'RECEIVED' && r.json.idempotent, 'repeated receive confirmation is idempotent');
  ok(!(await P('GET', '/get')).json.operations.some((o) => o.operationId === o0.operationId), 'received operations are no longer re-sent');
  ok(db.get('SELECT delivery_status s FROM orders WHERE public_id=?', ord1).s === 'PROCESSING', 'order shows PROCESSING while partly confirmed');
  r = await P('POST', '/confirm', { token: o0.successToken }); ok(r.json.status === 'DELIVERED', 'stage 3: DELIVERED');
  r = await P('POST', '/confirm', { token: o0.successToken }); ok(r.json.status === 'DELIVERED' && r.json.idempotent, 'repeated success confirmation is idempotent');
  r = await A.get('/api/admin/orders/' + ord1); ok(r.json.order.progress.delivered === 1 && r.json.order.progress.total === 2 && r.json.order.deliveryStatus === 'PROCESSING', 'order progress 1/2 and not DELIVERED yet');
  // tokens are bound to their own operation
  const oBundle = ops.filter((o) => o.orderId === bundleOrder.id);
  await P('POST', '/confirm', { token: oBundle[0].confirmToken }); const rr = await P('POST', '/confirm', { token: oBundle[1].successToken });
  ok(rr.status === 409, 'a success token cannot complete a different, unreceived operation');
  // complete order 1 fully
  const o1 = ops[1]; await P('POST', '/confirm', { token: o1.confirmToken }); await P('POST', '/confirm', { token: o1.successToken });
  ok(db.get('SELECT delivery_status s FROM orders WHERE public_id=?', ord1).s === 'DELIVERED', 'order DELIVERED only after every task succeeded');
  // bundle: individual statuses
  await P('POST', '/confirm', { token: oBundle[0].successToken });
  r = await A.get('/api/admin/orders/' + bundleOrder.id);
  const sts = r.json.order.tasks.map((t) => t.status); ok(sts[0] === 'DELIVERED' && sts[1] === 'PROCESSING' && sts[2] === 'PROCESSING' && r.json.order.deliveryStatus === 'PROCESSING' && r.json.order.progress.delivered === 1, 'bundle: each reward tracked separately; one success does not deliver the bundle', sts);
  r = await P('POST', '/confirm', { token: oBundle[2].confirmToken }); r = await P('POST', '/confirm', { token: oBundle[2].successToken, status: 'FAILED', reason: 'player banned' });
  ok(r.json.status === 'FAILED', 'plugin can report a failed reward');
  r = await A.get('/api/admin/orders/' + bundleOrder.id); ok(r.json.order.tasks[2].failReason === 'player banned', 'failure reason visible to admin');
  ok((await A.post('/api/admin/tasks/' + oBundle[2].operationId + '/requeue')).status === 200 && db.get('SELECT status s FROM delivery_tasks WHERE id=?', oBundle[2].operationId).s === 'QUEUED', 'admin can re-queue a failed reward');
  ok((await P('POST', '/confirm', { token: oBundle[2].successToken })).status === 404, 'old tokens are revoked after re-queue');

  section('Giveaways / manual orders');
  const bal0 = await balance(alice);
  r = await A.post('/api/admin/orders/custom', { kind: 'GIVEAWAY', minecraft: 'WinnerGuy', name: 'Event prize', rewards: [{ label: 'Diamonds', command: 'give %player% diamond 5' }, { label: 'Title', command: '/title %player% title "GG"' }], note: 'event' });
  ok(r.status === 200 && r.json.order.amountPaise === 0 && r.json.order.paymentStatus === 'NOT_APPLICABLE', 'giveaway created without charging anyone', r.json);
  ok((await A.post('/api/admin/orders/custom', { kind: 'MANUAL', minecraft: 'bad name', rewards: [{ command: 'x' }] })).status === 400, 'custom order validates username');
  ok(!JSON.stringify((await anon.get('/api/store')).json).includes('Event prize') && (await balance(alice)) === bal0, 'custom orders absent from public catalogue; no wallet change');
  const gOps = (await P('GET', '/get')).json.operations.filter((o) => o.player === 'WinnerGuy'); ok(gOps.length === 2 && gOps[0].command === 'give WinnerGuy diamond 5', 'giveaway tasks flow through the same queue');
  r = await A.post('/api/admin/orders/custom', { kind: 'CUSTOM', minecraft: 'Later', rewards: [{ label: 'x', command: 'say hi %player%' }], deliverAt: Date.now() + 3600e3 }); ok(r.json.order.deliveryStatus === 'SCHEDULED', 'future delivery shows SCHEDULED');
  ok(!(await P('GET', '/get')).json.operations.some((o) => o.player === 'Later'), 'scheduled task not handed to the plugin early');
  const ol = await A.get('/api/admin/orders?q=WinnerGuy'); ok(ol.json.total === 1 && ol.json.orders[0].kind === 'GIVEAWAY', 'admin order search/filter works');
  ok((await A.get('/api/admin/orders?status=DELIVERED&sort=amount&dir=asc')).json.orders.every((o) => o.deliveryStatus === 'DELIVERED'), 'status filter + sort');
  r = await A.get('/api/admin/transactions'); ok(r.json.transactions.some((t) => t.type === 'PURCHASE') && r.json.transactions.some((t) => t.kind === 'deposit') && r.json.transactions.some((t) => t.type === 'ADJUSTMENT'), 'transaction history separate from orders and complete');

  /* ---------- 11. rate limiting, revoke, suspension, rotation ---------- */
  section('Rate limiting / revoke / suspension / rotation');
  let last; for (let i = 0; i < 14; i++) last = await P('GET', '/get'); ok(last.status === 429, 'backend rate-limits /get polling regardless of plugin cooldown', last.status);
  let f; for (let i = 0; i < 12; i++) f = await P('POST', '/auth', { token: '123456789', username: 'Steve' }, 'mkc_guess' + i); ok(f.status === 429, 'repeated invalid credentials get throttled');
  ok((await A.post('/api/admin/server/revoke', { password: 'nope-nope-nope' })).status === 403, 'revoking requires the admin password');
  ok((await A.post('/api/admin/server/revoke', { password: 'a-long-password-1' })).status === 200, 'server disconnected/revoked');
  r = await fetch(BASE + '/api/plugin/get', { headers: { authorization: 'Bearer ' + KEY } }); ok(r.status === 401 || r.status === 429, 'revoked server can no longer authenticate');
  ok((await P('POST', '/auth', { token: '123456789', username: 'Steve' })).status !== 200, 'revoked server cannot authenticate identities');
  r = await alice.post('/api/store/purchase', { productId: pBundle, quantity: 1, idempotencyKey: crypto.randomUUID() }); ok(r.status === 503 && r.json.error.code === 'server_not_connected', 'purchases paused while no server is connected (no wallet debit)');
  r = await A.post('/api/admin/server/pairing-code'); ok(r.status === 200, 'new pairing code after revoke');
  r = await (await fetch(BASE + '/api/plugin/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: r.json.code }) })).json(); global.__KEY = r.apiKey; ok(r.apiKey && r.apiKey !== KEY, 're-pair issues a brand-new key');
  ok((await P('GET', '/get', undefined, r.apiKey)).status === 200 && [401, 429].includes((await P('GET', '/get')).status), 'only the new key works (old key refused/throttled)');

  r = await A.post('/api/admin/main/rotate-secret', { password: 'a-long-password-1' }); ok(r.status === 200 && S.getSetting('main_secret').startsWith('rotated-'), 'secret rotation via Main Panel API stored the new secret');
  await MP.heartbeat(); ok(MP.getState().state === 'OK', 'requests signed with the rotated secret are accepted');
  MAIN.suspended = true; await MP.heartbeat(); ok(MP.getState().state === 'SUSPENDED', '403 marks the panel SUSPENDED');
  r = await alice.post('/api/me/deposits', { amount: '50' }); ok(r.status === 503 && r.json.error.code === 'panel_suspended', 'deposits blocked while suspended');
  r = await alice.post('/api/store/purchase', { productId: pBundle, quantity: 1, idempotencyKey: crypto.randomUUID() }); ok(r.status === 503, 'purchases blocked while suspended');
  MAIN.suspended = false; MAIN.panels.get('panel-test-1').suspendedClear = true; await MP.heartbeat(); ok(MP.getState().state === 'OK', 'panel recovers after suspension is lifted');

  /* ---------- 11b. MANGO SMP upgrades (cart, CMS, Bedrock, status, section routes) ---------- */
  section('MANGO SMP upgrades (cart, CMS, Bedrock, status, routes)');
  r = await A.put('/api/admin/settings/store', {
    name: 'MANGO SMP', discordInvite: 'https://discord.gg/mango', mcHost: '127.0.0.1', mcPort: '25565',
    bedrockHost: '127.0.0.1', bedrockPort: '19132', serverEditions: 'both',
    leaderboardEnabled: true, showRevenueLeaderboard: false, description: 'Floating island survival', defaultColour: 'mango',
  });
  ok(r.status === 200, 'Bedrock + edition + mango palette settings saved', r.json);
  r = await anon.get('/api/store');
  ok(r.json.store.bedrockPort === 19132 && r.json.store.serverEditions === 'both' && r.json.store.defaultColour.accent === '#ff7a18', 'storefront returns Bedrock port, editions, and mango theme');
  ok((await A.put('/api/admin/settings/store', { name: 'MANGO SMP', bedrockPort: '99999' })).status === 400, 'invalid Bedrock port rejected');
  ok((await A.put('/api/admin/settings/store', { name: 'MANGO SMP', serverEditions: 'xbox' })).status === 400, 'invalid edition option rejected');

  // CMS CRUD: news, votes, staff, rules
  r = await A.post('/api/admin/news', { title: 'Sky Islands Season 2', category: 'Update', summary: 'New mango crates', body: 'Welcome to Season 2!', pinned: true, published: true, author: 'Admin' });
  const newsId = r.json.id; ok(r.status === 200 && newsId, 'admin created news post');
  r = await A.post('/api/admin/votes', { name: 'TopG', url: 'https://topg.org/minecraft', rewardText: '1x Vote Key', cooldownHours: 12, active: true });
  const voteId = r.json.id; ok(r.status === 200 && voteId, 'admin created vote site');
  ok((await A.post('/api/admin/votes', { name: 'Bad', url: 'javascript:alert(1)' })).status === 400, 'unsafe vote URL rejected');
  ok((await A.post('/api/admin/staff', { name: 'BadStaff', role: 'Owner', profileUrl: 'javascript:alert(1)' })).status === 400, 'unsafe staff profileUrl rejected');
  r = await A.post('/api/admin/staff', { name: 'MangoBoss', role: 'Owner', mcUsername: 'Steve', discordTag: 'mangoboss', profileUrl: 'https://namemc.com/profile/Steve', bio: 'Server founder', colour: 'red', active: true });
  ok(r.status === 200 && r.json.id, 'admin created staff member with profileUrl');
  const fahadRes = await A.post('/api/admin/staff', { name: 'Fahad', role: 'Moderator', mcUsername: 'Fahad', discordTag: 'fahad', bio: 'Community moderator', colour: 'orange', sort: 1, active: true });
  ok(fahadRes.status === 200 && fahadRes.json.id, 'admin created Fahad staff member');
  r = await A.post('/api/admin/rules', { category: 'General', title: 'No Griefing', description: 'Respect player claims.', punishment: '7d Ban', active: true });
  ok(r.status === 200 && r.json.id, 'admin created server rule');
  ok((await A.put('/api/admin/news/' + newsId, { title: 'Sky Islands Season 2.1', body: 'Updated patch notes', pinned: true, published: true })).status === 200, 'admin updated news post');

  r = await anon.get('/api/community');
  ok(r.status === 200 && r.json.news.length === 1 && r.json.news[0].title === 'Sky Islands Season 2.1' && r.json.voteSites.length === 1 && r.json.staff.length === 2 && r.json.staff[0].profileUrl === 'https://namemc.com/profile/Steve' && r.json.staff.find((s) => s.name === 'Fahad').role === 'Moderator' && r.json.rules.length === 1, 'public /api/community returns CMS entries with staff profileUrl and preserves Fahad Moderator role');
  ok(r.json.leaderboard.enabled && r.json.leaderboard.topSupporters.length >= 1 && r.json.leaderboard.topSupporters[0].totalPaise === undefined, 'leaderboard aggregates real orders and respects showRevenueLeaderboard=false');

  // Cart purchase (atomic)
  await A.post(`/api/admin/customers/${(await alice.get('/api/me')).json.customer.id}/adjust`, { amount: '500', note: 'cart test' });
  const balBeforeCart = (await alice.get('/api/me')).json.customer.balancePaise;
  const cartKey = crypto.randomUUID();
  r = await alice.post('/api/store/cart-purchase', { items: [{ productId: pVip, quantity: 1 }, { productId: pBundle, quantity: 1 }], idempotencyKey: cartKey });
  ok(r.status === 200 && r.json.orders.length === 2 && !r.json.duplicate && r.json.totalPaise === 9900 + 12000 && r.json.balancePaise === balBeforeCart - (9900 + 12000), 'atomic cart purchase creates 2 orders and debits exact total', r.json);
  const cartDupe = await alice.post('/api/store/cart-purchase', { items: [{ productId: pVip, quantity: 1 }, { productId: pBundle, quantity: 1 }], idempotencyKey: cartKey });
  ok(cartDupe.status === 200 && cartDupe.json.duplicate && cartDupe.json.orders.length === 2 && (await alice.get('/api/me')).json.customer.balancePaise === balBeforeCart - (9900 + 12000), 'retried cart purchase is idempotent');
  r = await alice.post('/api/store/cart-purchase', { items: [{ productId: pBundle, quantity: 10 }], idempotencyKey: crypto.randomUUID() });
  ok(r.status === 402 && (await alice.get('/api/me')).json.customer.balancePaise === balBeforeCart - (9900 + 12000), 'insufficient balance cart purchase fails atomically without debit');

  // Live server status endpoint (does not fabricate online status)
  r = await anon.get('/api/server-status');
  ok(r.status === 200 && r.json.configured === true && r.json.java && r.json.bedrock && r.json.java.online === false, 'server-status reports Java & Bedrock status honestly');

  // Clean section routes
  for (const pRoute of ['/store', '/ranks', '/crates', '/vote', '/leaderboard', '/news', '/rules', '/staff', '/discord']) {
    r = await anon.get(pRoute);
    ok(r.status === 200 && /sectionRoot/.test(r.text), 'section route ' + pRoute + ' serves index.html');
  }

  /* ---------- 11c. Global background customization & animation preferences ---------- */
  section('Global background customization & animation preferences');
  // Default state
  r = await anon.get('/api/store');
  ok(r.json.store.background && r.json.store.background.type === 'animated' && r.json.store.background.loop === true, 'default background is animated');
  ok((await alice.get('/api/me')).json.customer.animationEnabled === true, 'logged-in user animation defaults to ON');

  // Upload helper using admin cookie jar + CSRF
  const adminCk = Object.entries(admin.jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const up = async (buf, mime, hdrs = { cookie: adminCk, 'x-csrf-token': adminCsrf }) => {
    const res = await fetch(BASE + '/api/admin/upload/background', { method: 'POST', headers: { 'content-type': mime, ...hdrs }, body: buf });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  ok((await up(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]), 'image/png', {})).status === 401, 'unauthenticated background upload rejected');
  ok((await up(Buffer.from('<svg onload="alert(1)"></svg>'), 'image/svg+xml')).status === 400, 'SVG/script upload rejected');
  ok((await up(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]), 'video/mp4')).status === 400, 'MIME mismatch upload rejected');

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
  const upImg = await up(pngBytes, 'image/png');
  ok(upImg.status === 200 && upImg.json.kind === 'image' && /^\/uploads\/bg-.*\.png$/.test(upImg.json.url), 'valid PNG upload saved', upImg.json);
  ok((await fetch(BASE + upImg.json.url)).status === 200, 'uploaded image is served over GET /uploads/...');

  const mp4Bytes = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]);
  const upVid = await up(mp4Bytes, 'video/mp4');
  ok(upVid.status === 200 && upVid.json.kind === 'video' && /^\/uploads\/bg-.*\.mp4$/.test(upVid.json.url), 'valid MP4 upload saved', upVid.json);
  ok((await fetch(BASE + upVid.json.url)).status === 200, 'uploaded video is served over GET /uploads/...');

  // Background settings validation & persistence
  ok((await A.put('/api/admin/settings/store', { name: 'MANGO SMP', background: { type: 'image', url: 'javascript:alert(1)' } })).status === 400, 'unsafe background URL rejected');
  ok((await A.put('/api/admin/settings/store', { name: 'MANGO SMP', background: { type: 'image', url: upImg.json.url, opacity: 150 } })).status === 400, 'out-of-range opacity rejected');
  r = await A.put('/api/admin/settings/store', {
    name: 'MANGO SMP', discordInvite: 'https://discord.gg/mango', mcHost: '127.0.0.1', mcPort: '25565',
    bedrockHost: '127.0.0.1', bedrockPort: '19132', serverEditions: 'both', description: 'Floating island survival', defaultColour: 'mango',
    background: { type: 'video', url: upVid.json.url, opacity: 72, blur: 4, overlay: 50, position: 'top center', loop: false },
  });
  ok(r.status === 200 && r.json.background.type === 'video' && r.json.background.loop === false && r.json.background.blur === 4, 'video background settings saved', r.json);
  // Existing store update without background field preserves background settings
  await A.put('/api/admin/settings/store', { name: 'MANGO SMP', discordInvite: 'https://discord.gg/mango', mcHost: '127.0.0.1', mcPort: '25565', bedrockHost: '127.0.0.1', bedrockPort: '19132', serverEditions: 'both', description: 'Floating island survival', defaultColour: 'mango' });
  r = await anon.get('/api/store');
  ok(r.json.store.background.type === 'video' && r.json.store.background.url === upVid.json.url && r.json.store.background.opacity === 72, 'saving store settings without background preserves existing background');

  // Switch back to image background for UI preview readability (hero-islands) or test URL background
  r = await A.put('/api/admin/settings/store', {
    name: 'MANGO SMP', discordInvite: 'https://discord.gg/mango', mcHost: '127.0.0.1', mcPort: '25565',
    bedrockHost: '127.0.0.1', bedrockPort: '19132', serverEditions: 'both', description: 'Floating island survival', defaultColour: 'mango',
    background: { type: 'image', url: 'https://example.com/bg.jpg', opacity: 60, blur: 3, overlay: 40, position: 'center center', loop: true },
  });
  ok(r.status === 200 && (await anon.get('/api/store')).json.store.background.url === 'https://example.com/bg.jpg', 'external https image URL background persisted');

  // Guest cannot disable animation; logged-in user preference is isolated and persistent
  ok((await anon.put('/api/me/animation', { enabled: false })).status === 401, 'guest cannot disable background animation');
  ok((await bob.put('/api/me/animation', { enabled: false })).status === 200 && (await bob.get('/api/me')).json.customer.animationEnabled === false, 'logged-in user can disable animation for themselves');
  ok((await alice.get('/api/me')).json.customer.animationEnabled === true, 'disabling animation for one user does not affect another user');
  ok((await anon.get('/api/store')).json.store.background.type === 'image', 'user animation preference does not mutate global store background');

  /* ---------- 11d. Coupons & Gift Cards ---------- */
  section('Coupons & Gift Cards');
  // Invalid coupon rejected
  ok((await alice.post('/api/store/coupon/preview', { code: 'NOPE999', items: [{ productId: pBundle, quantity: 1 }] })).status === 404, 'invalid coupon preview returns 404');

  // Create percentage coupon with minPurchase, maxUses, perCustomerLimit
  r = await A.post('/api/admin/coupons', {
    code: 'MANGO20', discountType: 'PERCENT', discountValue: 20,
    minPurchase: '100', maxUses: 2, perCustomerLimit: 1, active: true, note: 'Launch promo',
  });
  ok(r.status === 200 && r.json.coupon.code === 'MANGO20' && r.json.coupon.minPurchasePaise === 10000, 'admin creates percentage coupon', r.json);
  const couponId = r.json.coupon.id;

  // Below minPurchase rejected
  r = await alice.post('/api/store/coupon/preview', { code: 'MANGO20', items: [{ productId: pVip, quantity: 1 }] });
  ok(r.status === 400 && r.json.error.code === 'min_purchase_not_met', 'coupon below minimum purchase rejected');

  // Valid preview on ₹120 bundle -> 20% = ₹24 off -> ₹96 final
  r = await alice.post('/api/store/coupon/preview', { code: 'mango20', items: [{ productId: pBundle, quantity: 1 }] });
  ok(r.status === 200 && r.json.subtotalPaise === 12000 && r.json.discountPaise === 2400 && r.json.finalPaise === 9600, 'server calculates percentage discount accurately', r.json);

  // Purchase with coupon + idempotent retry
  await A.post(`/api/admin/customers/${(await alice.get('/api/me')).json.customer.id}/adjust`, { amount: '500', note: 'coupon & giftcard tests' });
  const balBeforeCoupon = (await alice.get('/api/me')).json.customer.balancePaise;
  const coupBuyKey = crypto.randomUUID();
  r = await alice.post('/api/store/purchase', { productId: pBundle, quantity: 1, idempotencyKey: coupBuyKey, couponCode: 'MANGO20' });
  ok(r.status === 200 && r.json.order.subtotalPaise === 12000 && r.json.order.discountPaise === 2400 && r.json.order.amountPaise === 9600 && r.json.order.couponCode === 'MANGO20' && r.json.balancePaise === balBeforeCoupon - 9600, 'single purchase applies coupon discount and debits discounted amount', r.json);
  r = await alice.post('/api/store/purchase', { productId: pBundle, quantity: 1, idempotencyKey: coupBuyKey, couponCode: 'MANGO20' });
  ok(r.status === 200 && r.json.duplicate && (await alice.get('/api/me')).json.customer.balancePaise === balBeforeCoupon - 9600, 'retried coupon purchase is idempotent');

  // Per-customer limit enforced (alice capped at 1, bob can still use 1/2, then maxUses=2 exhausted)
  r = await alice.post('/api/store/purchase', { productId: pBundle, quantity: 1, idempotencyKey: crypto.randomUUID(), couponCode: 'MANGO20' });
  ok(r.status === 409 && r.json.error.code === 'coupon_customer_limit', 'per-customer coupon limit enforced');
  await A.post(`/api/admin/customers/${bobId}/adjust`, { amount: '500', note: 'bob coupon tests' });
  r = await bob.post('/api/store/purchase', { productId: pBundle, quantity: 1, idempotencyKey: crypto.randomUUID(), couponCode: 'MANGO20' });
  ok(r.status === 200 && r.json.order.discountPaise === 2400, 'another customer can still redeem within maxUses');
  r = await A.get(`/api/admin/coupons/${couponId}/usage`);
  ok(r.status === 200 && r.json.usages.length === 2 && r.json.usages[0].discountPaise === 2400, 'admin coupon usage history records both discounted orders');

  // Expired & inactive coupons rejected
  await A.post('/api/admin/coupons', { code: 'OLD10', discountType: 'PERCENT', discountValue: 10, expiresAt: Date.now() - 10000, active: true });
  ok((await alice.post('/api/store/coupon/preview', { code: 'OLD10', items: [{ productId: pBundle, quantity: 1 }] })).json.error.code === 'coupon_expired', 'expired coupon rejected');
  await A.post('/api/admin/coupons', { code: 'PAUSED10', discountType: 'PERCENT', discountValue: 10, active: false });
  ok((await alice.post('/api/store/coupon/preview', { code: 'PAUSED10', items: [{ productId: pBundle, quantity: 1 }] })).json.error.code === 'coupon_inactive', 'inactive coupon rejected');

  // Fixed discount on cart + proportional split + atomic maxUses=1
  const save50 = await A.post('/api/admin/coupons', { code: 'SAVE50', discountType: 'FIXED', discountValue: '50', maxUses: 1, perCustomerLimit: 5, active: true });
  ok(save50.status === 200 && save50.json.coupon.discountValue === 5000, 'admin creates fixed-amount coupon');
  const balBeforeSave50 = (await bob.get('/api/me')).json.customer.balancePaise;
  const [race1, race2] = await Promise.all([
    bob.post('/api/store/cart-purchase', { items: [{ productId: pVip, quantity: 1 }, { productId: pBundle, quantity: 1 }], idempotencyKey: crypto.randomUUID(), couponCode: 'SAVE50' }),
    bob.post('/api/store/cart-purchase', { items: [{ productId: pVip, quantity: 1 }, { productId: pBundle, quantity: 1 }], idempotencyKey: crypto.randomUUID(), couponCode: 'SAVE50' }),
  ]);
  const raceOk = [race1, race2].filter((x) => x.status === 200);
  const raceErr = [race1, race2].filter((x) => x.status === 409);
  ok(raceOk.length === 1 && raceErr.length === 1 && raceOk[0].json.discountPaise === 5000 && raceOk[0].json.totalPaise === 9900 + 12000 - 5000, 'concurrent cart coupon maxUses=1 allows exactly 1 redemption with exact ₹50 discount', { s1: race1.status, s2: race2.status });
  ok((await bob.get('/api/me')).json.customer.balancePaise === balBeforeSave50 - (9900 + 12000 - 5000), 'cart purchase debits discounted total once');
  const splitSum = raceOk[0].json.orders.reduce((a, o) => a + o.discountPaise, 0);
  ok(splitSum === 5000, 'cart item discount allocation sums cleanly without rounding drift');

  // Delete coupon
  const delC = await A.post('/api/admin/coupons', { code: 'DELME', discountType: 'PERCENT', discountValue: 5, active: true });
  ok((await A.del('/api/admin/coupons/' + delC.json.coupon.id)).status === 200, 'admin deletes coupon');
  ok((await alice.post('/api/store/coupon/preview', { code: 'DELME', items: [{ productId: pBundle, quantity: 1 }] })).status === 404, 'deleted coupon rejected');

  // Gift Cards: generate batch, never expose plaintext after creation, redeem, prevent double spend, deactivate/revoke/expire
  const gcBatch = await A.post('/api/admin/giftcards', { amount: '250', count: 3, note: 'Test batch' });
  ok(gcBatch.status === 200 && gcBatch.json.cards.length === 3 && gcBatch.json.cards.every((c) => /^MANGO-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(c.code)), 'admin generates batch of unique gift card codes');
  const adminCardsRes = await A.get('/api/admin/giftcards');
  ok(adminCardsRes.status === 200 && !JSON.stringify(adminCardsRes.json).includes(gcBatch.json.cards[0].code), 'admin gift card list never leaks plaintext codes');
  const dbGcRow = db.get('SELECT * FROM gift_cards WHERE public_id = ?', gcBatch.json.cards[0].id);
  ok(dbGcRow && dbGcRow.code_hash !== gcBatch.json.cards[0].code && dbGcRow.code_hash.length === 64, 'gift card code stored as SHA-256 hash in database');

  // Invalid & unauthenticated gift card redemption rejected
  ok((await anon.post('/api/me/giftcards/redeem', { code: gcBatch.json.cards[0].code })).status === 401, 'unauthenticated gift card redemption rejected');
  ok((await alice.post('/api/me/giftcards/redeem', { code: 'MANGO-0000-0000-0000' })).status === 404, 'invalid gift card code rejected');

  // Valid redemption + duplicate prevention
  const balBeforeGc = (await alice.get('/api/me')).json.customer.balancePaise;
  r = await alice.post('/api/me/giftcards/redeem', { code: gcBatch.json.cards[0].code.toLowerCase() });
  ok(r.status === 200 && r.json.balancePaise === balBeforeGc + 25000 && r.json.redemption.amountPaise === 25000, 'customer redeems gift card into wallet', r.json);
  ok((await alice.post('/api/me/giftcards/redeem', { code: gcBatch.json.cards[0].code })).status === 409, 'duplicate gift card redemption rejected');
  ok((await alice.get('/api/me/giftcards')).json.redemptions.length === 1, 'customer gift card redemption history updated');
  ok((await alice.get('/api/me/transactions')).json.transactions.some((t) => t.type === 'GIFT_CARD' && t.amountPaise === 25000), 'gift card credit recorded in wallet transaction ledger');

  // Concurrent double-spend protection across two customers
  const aliceBeforeRace = (await alice.get('/api/me')).json.customer.balancePaise;
  const bobBeforeRace = (await bob.get('/api/me')).json.customer.balancePaise;
  const [gcR1, gcR2] = await Promise.all([
    alice.post('/api/me/giftcards/redeem', { code: gcBatch.json.cards[1].code }),
    bob.post('/api/me/giftcards/redeem', { code: gcBatch.json.cards[1].code }),
  ]);
  ok([gcR1, gcR2].filter((x) => x.status === 200).length === 1 && [gcR1, gcR2].filter((x) => x.status === 409).length === 1, 'concurrent gift card redemption prevents double-spending', { r1: gcR1.status, r2: gcR2.status });
  const totalAddedRace = ((await alice.get('/api/me')).json.customer.balancePaise - aliceBeforeRace) + ((await bob.get('/api/me')).json.customer.balancePaise - bobBeforeRace);
  ok(totalAddedRace === 25000, 'exactly one wallet credited during concurrent gift card race', { totalAddedRace });

  // Deactivate, revoke, and expiry checks
  const c3 = gcBatch.json.cards[2];
  ok((await A.post(`/api/admin/giftcards/${c3.id}/status`, { status: 'INACTIVE' })).status === 200, 'admin deactivates unused gift card');
  ok((await alice.post('/api/me/giftcards/redeem', { code: c3.code })).json.error.code === 'gift_card_inactive', 'inactive gift card rejected');
  ok((await A.post(`/api/admin/giftcards/${c3.id}/status`, { status: 'REVOKED' })).status === 200, 'admin revokes unused gift card');
  ok((await alice.post('/api/me/giftcards/redeem', { code: c3.code })).json.error.code === 'gift_card_revoked', 'revoked gift card rejected');
  ok((await A.post(`/api/admin/giftcards/${c3.id}/status`, { status: 'ACTIVE' })).status === 409, 'revoked gift card cannot be reactivated');
  const gcExp = await A.post('/api/admin/giftcards', { amount: '100', count: 1, expiresAt: Date.now() - 10000 });
  ok((await alice.post('/api/me/giftcards/redeem', { code: gcExp.json.cards[0].code })).json.error.code === 'gift_card_expired', 'expired gift card rejected');

  /* ---------- 11e. Maintenance & Discord Webhook System ---------- */
  section('Maintenance & Discord Webhook System');
  const Notifications = require('../lib/notifications');
  const Webhooks = require('../lib/webhooks');

  // 1. Unauthorized users cannot access admin maintenance/webhook controls
  ok((await new Client(BASE).get('/api/admin/maintenance')).status === 401, 'unauthenticated admin maintenance endpoint rejected');
  ok((await alice.get('/api/admin/maintenance')).status === 401, 'customer cannot access admin maintenance endpoint');
  ok((await alice.post('/api/admin/webhooks/maintenance/test', {})).status === 401, 'customer cannot trigger webhook test');

  // 2. Missing webhook credentials handled safely (does not claim delivered)
  r = await A.post('/api/admin/webhooks/maintenance/test', {});
  ok(r.status === 200 && r.json.ok === false && r.json.channel.deliveryStatus === 'FAILED', 'missing webhook credential handled safely without claiming delivery', r.json);

  // 3. Invalid & SSRF webhook URLs rejected
  for (const badUrl of [
    'http://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz123456',
    'https://evil.example/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz123456',
    'http://169.254.169.254/latest/meta-data',
    'http://127.0.0.1:8080/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz123456',
    'https://discord.com/channels/123/456',
  ]) {
    ok((await A.put('/api/admin/webhooks/maintenance', { url: badUrl })).status === 400, 'SSRF/invalid webhook URL rejected: ' + badUrl.slice(0, 36));
  }

  // 4. Configure all 4 channels (mixed ENV + encrypted admin setting) and verify secrets are never exposed
  const whMaintUrl = 'https://discord.com/api/webhooks/111111111111111111/MaintSecretToken12345678901234567890';
  const whStoreUrl = 'https://discord.com/api/webhooks/222222222222222222/StoreSecretToken12345678901234567890';
  const whSecUrl = 'https://discord.com/api/webhooks/333333333333333333/SecuritySecretToken123456789012345678';
  const whSysUrl = 'https://discord.com/api/webhooks/444444444444444444/SystemSecretToken12345678901234567890';
  process.env.DISCORD_SYSTEM_WEBHOOK_URL = whSysUrl; // verify ENV-based channel resolution
  process.env.RESEND_API_KEY = 're_test_secret_key_never_leak';
  process.env.RESEND_FROM_EMAIL = 'noreply@mangomc.xyz';

  ok((await A.put('/api/admin/webhooks/maintenance', { url: whMaintUrl })).status === 200, 'admin sets maintenance webhook');
  ok((await A.put('/api/admin/webhooks/store', { url: whStoreUrl })).status === 200, 'admin sets store webhook');
  ok((await A.put('/api/admin/webhooks/security', { url: whSecUrl })).status === 200, 'admin sets security webhook');
  const mntView = await A.get('/api/admin/maintenance');
  const pubStore = await anon.get('/api/store');
  const serializedAll = JSON.stringify({ mnt: mntView.json, pub: pubStore.json, audit: (await A.get('/api/admin/audit')).json });
  for (const secret of [whMaintUrl, whStoreUrl, whSecUrl, whSysUrl, 'MaintSecretToken', 'SystemSecretToken', 're_test_secret_key']) {
    ok(!serializedAll.includes(secret), 'secret never leaked in admin/public API or audit: ' + secret.slice(0, 16));
  }
  ok(mntView.json.webhooks.channels.find((c) => c.key === 'system').source === 'env', 'ENV webhook recognized cleanly');
  ok(mntView.json.webhooks.channels.find((c) => c.key === 'maintenance').maskedUrl.includes('••••'), 'webhook URL masked for admin UI');

  // 5. All 4 channels deliver Test Discord Connection independently with MANGO SMP embed branding
  MAIN.webhookDeliveries.length = 0;
  for (const ch of ['maintenance', 'store', 'security', 'system']) {
    r = await A.post(`/api/admin/webhooks/${ch}/test`, {});
    ok(r.status === 200 && r.json.ok === true && r.json.channel.deliveryStatus === 'DELIVERED', `test connection delivers cleanly on ${ch}`);
  }
  ok(MAIN.webhookDeliveries.length === 4, 'all 4 independent webhook endpoints received real test requests');
  ok(MAIN.webhookDeliveries[0].payload.embeds[0].author.name === 'MANGO SMP | MANAGEMENT SYSTEM' && MAIN.webhookDeliveries[0].payload.embeds[0].footer.text === 'Mango SMP Store Automated Notification', 'embed uses MANGO SMP | MANAGEMENT SYSTEM branding and footer');

  // 6. Retry logic with exponential backoff + Discord 429 rate-limit handling
  MAIN.webhookQueue.push({ status: 500, body: { message: 'upstream' } }, { status: 429, retryAfter: '0.05', body: { message: 'rate limited', retry_after: 0.05 } });
  r = await A.post('/api/admin/webhooks/system/test', {});
  ok(r.status === 200 && r.json.ok === true && r.json.result.retryCount === 2, 'retry logic handles 500 + 429 Retry-After and succeeds', r.json);

  // Permanent 4xx fails safely without exposing secret URL
  MAIN.webhookQueue.push({ status: 404, body: { message: 'Unknown Webhook' } });
  r = await A.post('/api/admin/webhooks/system/test', {});
  ok(r.status === 200 && r.json.ok === false && r.json.result.status === 'FAILED' && !JSON.stringify(r.json).includes('SystemSecretToken'), 'permanent 404 webhook failure recorded safely without secret leak', r.json);

  // 7. Maintenance workflow + important progress threshold + duplicate prevention + purchase blocking
  MAIN.webhookDeliveries.length = 0;
  ok((await A.post('/api/admin/maintenance/schedule', { title: 'Island Upgrade', message: 'Maintenance at midnight', scheduledAt: Date.now() + 3600000 })).status === 200, 'admin schedules maintenance');
  ok((await anon.get('/api/maintenance')).json.maintenance.status === 'SCHEDULED', 'public endpoint reflects scheduled maintenance');

  ok((await A.post('/api/admin/maintenance/enable', { title: 'Island Upgrade', message: 'Store offline for maintenance', progressThreshold: 25 })).status === 200, 'admin enables maintenance');
  ok((await bob.post('/api/store/purchase', { productId: pBundle, quantity: 1, idempotencyKey: crypto.randomUUID() })).status === 503, 'purchases blocked while maintenance mode is active');
  ok((await alice.post('/api/me/deposits', { amount: '50' })).status === 503, 'deposits blocked while maintenance mode is active');

  // Small progress change (10% < 25% threshold) does NOT notify Discord
  r = await A.post('/api/admin/maintenance/progress', { progress: 10, phase: 'Checking assets', threshold: 25 });
  ok(r.status === 200 && r.json.notified === false, 'small progress update below threshold does not spam Discord');

  // Crossing threshold (30% >= 25%) notifies #maintenance-logs once; duplicate important milestone prevented
  r = await A.post('/api/admin/maintenance/progress', { progress: 30, phase: 'Database Backup', threshold: 25 });
  ok(r.status === 200 && r.json.notified === true && r.json.notification.ok === true, 'crossing progress threshold triggers important progress notification');
  const dupProg = await Notifications.dispatch('maintenance.progress_important', {
    title: 'Maintenance Progress — 30%',
    description: 'Duplicate milestone test',
    dedupKey: `maint.progress:${(await A.get('/api/admin/maintenance')).json.sessionId}:25:database backup`,
  });
  ok(dupProg.duplicate === true && dupProg.skipped === true, 'duplicate notification event prevented cleanly');

  // Emergency lockdown routes to BOTH #maintenance-logs and #security-alerts
  const beforeEmg = MAIN.webhookDeliveries.length;
  r = await A.post('/api/admin/maintenance/emergency', { title: 'Emergency Lockdown', message: 'Detected anomaly' });
  ok(r.status === 200 && MAIN.webhookDeliveries.slice(beforeEmg).some((d) => d.path.includes('111111111111111111')) && MAIN.webhookDeliveries.slice(beforeEmg).some((d) => d.path.includes('333333333333333333')), 'emergency lockdown notifies both #maintenance-logs and #security-alerts');

  // Complete & disable restores normal purchases
  ok((await A.post('/api/admin/maintenance/complete', { message: 'All done!' })).status === 200, 'maintenance completed at 100%');
  ok((await anon.get('/api/maintenance')).json.maintenance.enabled === false, 'store reopens after completion');

  // 8. Notify Me subscription + duplicate guard + masked email + independent Discord & Resend delivery
  ok((await anon.post('/api/maintenance/subscribe', { email: 'bad-email' })).status === 400, 'invalid Notify Me email rejected');
  const beforeSub = MAIN.webhookDeliveries.length;
  r = await anon.post('/api/maintenance/subscribe', { email: 'PlayerOne@Example.com', mcUsername: 'Steve' });
  ok(r.status === 200 && r.json.discordNotified === true && r.json.emailStatus === 'SENT', 'Notify Me triggers #store-notifications and Resend confirmation', r.json);
  ok(MAIN.resendSent.length === 1 && MAIN.resendSent[0].to[0] === 'PlayerOne@Example.com', 'Resend confirmation sent to subscriber');
  const subEmbedJson = JSON.stringify(MAIN.webhookDeliveries.slice(beforeSub));
  ok(!subEmbedJson.includes('PlayerOne@Example.com') && subEmbedJson.includes('Pl***@Example.com'), 'Discord Notify Me embed masks subscriber email cleanly');
  ok((await anon.post('/api/maintenance/subscribe', { email: 'playerone@example.com' })).status === 409, 'duplicate Notify Me subscription prevented');

  // Resend failure does not stop Discord delivery
  MAIN.resendForceFail = true;
  r = await anon.post('/api/maintenance/subscribe', { email: 'PlayerTwo@Example.com' });
  ok(r.status === 200 && r.json.discordNotified === true && ['FAILED', 'QUEUED'].includes(r.json.emailStatus), 'Discord Notify Me succeeds independently when Resend fails', r.json);
  db.run("UPDATE email_queue SET status='CANCELLED' WHERE status='RETRY_WAIT'");
  MAIN.resendForceFail = false;

  // Disable store channel prevents external delivery
  ok((await A.put('/api/admin/webhooks/store/toggle', { enabled: false })).status === 200, 'admin disables store notification category');
  const beforeDisabled = MAIN.webhookDeliveries.length;
  await A.post('/api/admin/maintenance/announcement', { target: 'store', title: 'Hidden Notice', message: 'Should be skipped' });
  ok(MAIN.webhookDeliveries.length === beforeDisabled, 'disabled channel category skips Discord delivery');
  await A.put('/api/admin/webhooks/store/toggle', { enabled: true });

  // 9. History filters & 90-day retention pruning
  for (const f of ['all', 'successful', 'failed', 'maintenance', 'store', 'security', 'system']) {
    const hRes = await A.get(`/api/admin/webhooks/history?filter=${f}`);
    ok(hRes.status === 200 && Array.isArray(hRes.json.history), `admin history filter '${f}' returns clean list`);
  }
  const expiredEvtId = 'EVT-EXPIRED-90D';
  db.run(
    `INSERT INTO discord_notifications(event_id,event_type,event_category,channel_key,title,description,status,retry_count,error_message,created_at,expires_at)
     VALUES (?,'system.health_alert','SYSTEM','system','Old Alert','91 days old','DELIVERED',0,'',?,?)`,
    expiredEvtId, Date.now() - 91 * 864e5, Date.now() - 1000,
  );
  ok(Webhooks.pruneExpiredHistory() >= 1 && !db.get('SELECT 1 FROM discord_notifications WHERE event_id = ?', expiredEvtId), 'expired notification records (>90 days) automatically pruned');

  /* ---------- 11f. Enterprise Maintenance Management System ---------- */
  section('Enterprise Maintenance Management System');
  const Maint = require('../lib/maintenance');
  delete process.env.RESEND_FROM_EMAIL; // verify default updates@mangosmp.bond sender
  await A.post('/api/admin/maintenance/disable', {});

  // 1. Draft vs Live publish + Cancel Schedule
  r = await A.post('/api/admin/maintenance/draft', {
    mode: 'UPDATING',
    title: 'Draft Title Should Stay Private',
    announcement: 'Draft announcement',
    reason: 'Database index rebuild',
    stageDescription: 'Validating backup snapshots',
    showCountdown: true,
    serviceControls: { checkout: true, cart: true, payments: true },
  });
  ok(r.status === 200 && r.json.maintenance.draft.title === 'Draft Title Should Stay Private', 'admin saves maintenance draft');
  ok((await anon.get('/api/maintenance')).json.maintenance.mode === 'NORMAL', 'saving draft does not mutate live maintenance mode');

  r = await A.post('/api/admin/maintenance/schedule', {
    title: 'Planned Maintenance Window',
    scheduledAt: Date.now() + 7200000,
    etaAt: Date.now() + 10800000,
    autoStart: true,
    scheduledTargetMode: 'UPDATING',
  });
  ok(r.status === 200 && r.json.maintenance.mode === 'SCHEDULED', 'SCHEDULED mode saved with ETA and autoStart');
  ok((await A.post('/api/admin/maintenance/cancel', {})).json.maintenance.mode === 'NORMAL', 'admin cancels scheduled maintenance back to NORMAL');

  // 2. READ_ONLY mode: store browseable, checkout & deposits blocked cleanly
  r = await A.post('/api/admin/maintenance/publish', {
    mode: 'READ_ONLY',
    title: 'Inventory Audit (Read-Only)',
    announcement: 'Browsing open, purchases temporarily paused.',
    reason: 'Ledger reconciliation',
    showCountdown: false,
  });
  ok(r.status === 200 && (await anon.get('/api/maintenance')).json.maintenance.mode === 'READ_ONLY', 'READ_ONLY mode published');
  ok((await anon.get('/api/store')).json.store.maintenance.blocksAll === false, 'READ_ONLY keeps storefront catalog readable');
  const roPurch = await bob.post('/api/store/purchase', { productId: pBundle, quantity: 1, idempotencyKey: crypto.randomUUID() });
  ok(roPurch.status === 503 && roPurch.json.error.code === 'maintenance_readonly', 'READ_ONLY blocks checkout cleanly', roPurch.json);
  const roDep = await alice.post('/api/me/deposits', { amount: '50' });
  ok(roDep.status === 503 && roDep.json.error.code === 'maintenance_readonly', 'READ_ONLY blocks deposits cleanly', roDep.json);

  // 3. PARTIAL mode: selective serviceControls block checkout while allowing deposits
  r = await A.post('/api/admin/maintenance/publish', {
    mode: 'PARTIAL',
    title: 'Checkout Maintenance',
    announcement: 'Checkout paused while wallet deposits remain online.',
    serviceControls: { checkout: false, cart: true, payments: true },
  });
  ok(r.status === 200 && (await anon.get('/api/maintenance')).json.maintenance.mode === 'PARTIAL', 'PARTIAL mode published');
  const partPurch = await bob.post('/api/store/purchase', { productId: pBundle, quantity: 1, idempotencyKey: crypto.randomUUID() });
  ok(partPurch.status === 503 && partPurch.json.error.code === 'maintenance_partial', 'PARTIAL blocks disabled checkout service', partPurch.json);
  const partDep = await bob.post('/api/me/deposits', { amount: '25' });
  ok(partDep.status === 200 || partDep.status === 201, 'PARTIAL allows enabled payments/deposit service', partDep.json);

  // 4. TESTING & COMPLETED modes + Admin Bypass verification
  r = await A.post('/api/admin/maintenance/publish', {
    mode: 'TESTING',
    title: 'QA Verification Pass',
    announcement: 'Admins testing new release.',
    etaAt: Date.now() + 1800000,
    showCountdown: true,
    supportUrl: 'https://discord.gg/mangosmp',
  });
  ok(r.status === 200 && (await new Client(BASE).get('/api/maintenance')).json.maintenance.blocksAll === true, 'TESTING mode blocks public visitors');
  ok((await new Client(BASE).get('/api/store')).json.store.maintenance.adminBypass === false, 'non-admin does not receive admin bypass');
  ok((await A.get('/api/store')).json.store.maintenance.adminBypass === true, 'authenticated admin receives authorized adminBypass during blocking maintenance');

  r = await A.post('/api/admin/maintenance/publish', { mode: 'COMPLETED', title: 'Upgrade Completed', progress: 100 });
  ok(r.status === 200 && (await anon.get('/api/maintenance')).json.maintenance.mode === 'COMPLETED' && (await anon.get('/api/store')).json.store.maintenance.blocksAll === false, 'COMPLETED mode reopens store with completion notice');
  await A.post('/api/admin/maintenance/disable', {});

  // 5. Notify Me both_updates + Discord username + EMAIL_FROM=updates@mangosmp.bond + Unsubscribe
  MAIN.resendSent.length = 0;
  r = await anon.post('/api/maintenance/subscribe', {
    email: 'PlayerThree@Example.com',
    mcUsername: 'MangoHero',
    discordUsername: 'mango_hero#1234',
  });
  ok(r.status === 200 && r.json.emailStatus === 'SENT', 'Notify Me accepts Discord username and sends confirmation', r.json);
  ok(MAIN.resendSent[0] && String(MAIN.resendSent[0].from || '').includes('updates@mangosmp.bond'), 'Resend sender defaults to updates@mangosmp.bond', MAIN.resendSent[0]);

  // Unsubscribe PlayerOne via POST and PlayerTwo via GET token before broadcast
  ok((await anon.post('/api/maintenance/unsubscribe', { email: 'PlayerOne@Example.com' })).status === 200, 'POST unsubscribe marks subscriber UNSUBSCRIBED');
  const p2Sub = db.get("SELECT unsubscribe_token FROM maintenance_subscribers WHERE lower(email) = 'playertwo@example.com'");
  const getUnsub = await anon.get(`/api/maintenance/unsubscribe?token=${encodeURIComponent(p2Sub.unsubscribe_token)}`);
  ok(getUnsub.status === 200 && /unsubscribed/i.test(getUnsub.text), 'GET unsubscribe link confirms unsubscription cleanly');

  // 6. Server-side scheduler (autoStart -> UPDATING, progress broadcast, autoComplete -> NORMAL)
  const baseNow = Date.now() + 1000000;
  await A.post('/api/admin/maintenance/schedule', {
    title: 'Automated Cluster Patch',
    announcement: 'Scheduled upgrade starting automatically.',
    scheduledAt: baseNow + 10000,
    etaAt: baseNow + 120000,
    autoStart: true,
    autoComplete: true,
    scheduledTargetMode: 'UPDATING',
  });
  MAIN.resendSent.length = 0;
  const tickStart = await Maint.runSchedulerTick(baseNow + 20000);
  ok(tickStart.action === 'auto_started' && Maint.currentMode() === 'UPDATING', 'scheduler auto-starts SCHEDULED maintenance into UPDATING', tickStart);
  ok(MAIN.resendSent.some((e) => e.to[0] === 'PlayerThree@Example.com' && /started/i.test(e.subject)), 'auto-start sends maintenance_started email to active subscribers');
  ok(!MAIN.resendSent.some((e) => /playerone|playertwo/i.test(e.to[0])), 'unsubscribed emails excluded from both_updates broadcasts');

  // Important progress update sends Resend progress_update email
  MAIN.resendSent.length = 0;
  r = await A.post('/api/admin/maintenance/progress', {
    progress: 50,
    phase: 'Backend updates',
    stageDescription: 'Applying database patches',
    threshold: 25,
  });
  ok(r.status === 200 && r.json.notified === true && MAIN.resendSent.some((e) => /50%/.test(e.subject)), 'important progress sends both_updates progress email');

  // Auto-complete back to NORMAL
  MAIN.resendSent.length = 0;
  const tickDone = await Maint.runSchedulerTick(baseNow + 130000);
  ok(tickDone.action === 'auto_completed' && Maint.currentMode() === 'NORMAL', 'scheduler auto-completes maintenance back to NORMAL when ETA passes', tickDone);
  ok(MAIN.resendSent.some((e) => /completed|online/i.test(e.subject)), 'auto-complete sends maintenance_completed email');

  // 7. Real 10-Service Status Monitoring & Activity Timeline & RBAC check
  const svcRes = await A.get('/api/admin/maintenance/services?refresh=1');
  ok(svcRes.status === 200 && Array.isArray(svcRes.json.services) && svcRes.json.services.length === 10, 'service monitor checks all 10 subsystems', svcRes.json);
  const mcSvc = svcRes.json.services.find((s) => s.key === 'minecraft_server');
  ok(mcSvc && mcSvc.status !== 'ONLINE', 'unreachable Minecraft server never reports fake ONLINE status', mcSvc);
  const dbSvc = svcRes.json.services.find((s) => s.key === 'database');
  ok(dbSvc && dbSvc.status === 'ONLINE', 'real SQLite database probe reports ONLINE', dbSvc);

  const actRes = await A.get('/api/admin/maintenance/activity?type=maintenance.&q=Auto');
  ok(actRes.status === 200 && Array.isArray(actRes.json.entries) && actRes.json.entries.length >= 2, 'searchable/filterable maintenance activity timeline returns events');

  // RBAC: lower role rejected with 403 on maintenance endpoints, SUPER_ADMIN succeeds
  db.run("UPDATE admin SET role = 'MODERATOR' WHERE id = 1");
  ok((await A.get('/api/admin/maintenance')).status === 403, 'non-MAINTENANCE_ADMIN role rejected with 403');
  db.run("UPDATE admin SET role = 'SUPER_ADMIN' WHERE id = 1");
  ok((await A.get('/api/admin/maintenance')).status === 200, 'SUPER_ADMIN role permitted');

  // 8. Relocated Discord & Email Admin endpoints preserve existing config & never leak secrets
  await A.put('/api/admin/settings/discord', { clientId: '123456789012345678', logChannel: '987654321098765432' });
  r = await A.put('/api/admin/settings/discord', { notifyDiscordOnUpdate: false });
  const setAfterDiscordToggle = await A.get('/api/admin/settings');
  ok(r.status === 200 && setAfterDiscordToggle.json.discord.notifyDiscordOnUpdate === false && setAfterDiscordToggle.json.discord.clientId === '123456789012345678' && setAfterDiscordToggle.json.discord.logChannel === '987654321098765432', 'partial Discord notification toggle preserves existing OAuth/channel config');
  await A.put('/api/admin/settings/discord', { notifyDiscordOnUpdate: true });

  r = await A.get('/api/admin/settings/email');
  ok(r.status === 200 && r.json.provider === 'Resend' && Array.isArray(r.json.templates) && r.json.templates.length >= 20 && !JSON.stringify(r.json).includes('re_test_secret_key'), 'GET /api/admin/settings/email returns 20+ templates without leaking Resend API key');
  ok((await A.put('/api/admin/settings/email', { fromEmail: 'not-an-email' })).status === 400, 'invalid sender email rejected');
  r = await A.put('/api/admin/settings/email', { fromEmail: 'alerts@mangosmp.bond', apiKey: 're_saved_ui_secret_123456', notifySubscribersOnUpdate: false });
  ok(r.status === 200 && r.json.email.fromEmail === 'alerts@mangosmp.bond' && r.json.email.notifySubscribersOnUpdate === false && r.json.email.apiKeySource === 'saved' && !JSON.stringify(r.json).includes('re_saved_ui_secret_123456'), 'PUT /api/admin/settings/email encrypts key override & saves sender safely');

  MAIN.resendSent.length = 0;
  r = await A.post('/api/admin/settings/email/test', { toEmail: 'owner@example.com', templateType: 'maintenance_announcement' });
  ok(r.status === 200 && r.json.ok === true && MAIN.resendSent.some((e) => String(e.from || '').includes('alerts@mangosmp.bond') && e.to[0] === 'owner@example.com'), 'POST /api/admin/settings/email/test sends templated email with saved sender');

  // Restore defaults & cleanup maint test env vars
  await A.put('/api/admin/settings/email', { fromEmail: '', clearApiKey: true, notifySubscribersOnUpdate: true });
  delete process.env.DISCORD_SYSTEM_WEBHOOK_URL;
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM_EMAIL;
  delete process.env.EMAIL_FROM;

  /* ---------- 11g. Mango SMP Backup Manager (Ultimate Edition) ---------- */
  section('Mango SMP Backup Manager');
  const Backup = require('../lib/backup');
  const Zip = require('../lib/zip');
  const adminCookie = () => Object.entries(admin.jar).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');
  const adminUploadZip = async (buf, fname = 'upload.zip') => {
    const res = await fetch(BASE + '/api/admin/backups/upload-preview', {
      method: 'POST',
      headers: { cookie: adminCookie(), 'x-csrf-token': adminCsrf, 'content-type': 'application/zip', 'x-backup-filename': fname },
      body: buf,
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (_) {}
    return { status: res.status, json, text };
  };

  // 1. Authorization & Super-Admin-Only enforcement + Default Settings
  ok((await new Client(BASE).get('/api/admin/backups')).status === 401, 'unauthenticated user cannot access Backup Manager');
  ok((await alice.get('/api/admin/backups')).status === 401, 'customer cannot access Backup Manager');
  db.run("UPDATE admin SET role = 'MAINTENANCE_ADMIN' WHERE id = 1");
  ok((await A.get('/api/admin/backups')).status === 403, 'non-SUPER_ADMIN cannot access Backup Manager');
  db.run("UPDATE admin SET role = 'SUPER_ADMIN' WHERE id = 1");

  const bkpInit = await A.get('/api/admin/backups');
  ok(bkpInit.status === 200 && bkpInit.json.systemName === 'Mango SMP Backup Manager', 'Backup Manager overview loads cleanly');
  ok(bkpInit.json.settings.autoSave === true && bkpInit.json.settings.autoBackup === true && bkpInit.json.settings.dailyBackup === true && bkpInit.json.settings.preDeploy === true && bkpInit.json.settings.verifyBackups === true && bkpInit.json.settings.retentionDays === 30, 'default auto-save/backup/daily/pre-deploy/verify ON and 30d retention');

  // TEST G: Missing external storage configuration shows clear warning, never fakes success
  ok(bkpInit.json.storage.external.configured === false && Array.isArray(bkpInit.json.storage.warnings) && bkpInit.json.storage.warnings.some((w) => /external object storage is not configured/i.test(w)), 'TEST G: missing external storage surfaces explicit warning');

  // Set distinct V3 state before snapshot
  await A.put('/api/admin/settings/store', {
    name: 'MANGO SMP Live V3',
    mcHost: 'play.mangosmp.xyz',
    mcPort: '25565',
    bedrockPort: '19132',
    serverEditions: 'both',
    defaultColour: 'mango',
    background: { type: 'animated', opacity: 72, blur: 0, overlay: 45, position: 'center center', loop: true },
  });

  // 2. SAVE EVERYTHING & DOWNLOAD BACKUP (excludes plaintext secrets)
  const preCustCount = db.get('SELECT COUNT(*) AS n FROM customers').n;
  const preOrdCount = db.get('SELECT COUNT(*) AS n FROM orders').n;
  const preBalSum = db.get('SELECT COALESCE(SUM(balance_paise),0) AS s FROM customers').s;

  const expRes = await A.post('/api/admin/backups/export', { notes: 'V3 Full Snapshot' });
  ok(expRes.status === 200 && expRes.json.backup.verificationStatus === 'VERIFIED' && expRes.json.downloadUrl, 'SAVE / EXPORT creates verified V3 snapshot');
  const v3BackupId = expRes.json.backup.id;

  const dlRaw = await fetch(BASE + expRes.json.downloadUrl, { headers: { cookie: adminCookie() } });
  const dlBuf = Buffer.from(await dlRaw.arrayBuffer());
  ok(dlRaw.status === 200 && /application\/zip/.test(dlRaw.headers.get('content-type') || ''), 'DOWNLOAD BACKUP returns valid application/zip stream');

  const parsedV3Zip = Zip.parseZip(dlBuf);
  ok(parsedV3Zip.has('manifest.json') && parsedV3Zip.has('metadata/version.json') && parsedV3Zip.has('metadata/compatibility.json') && parsedV3Zip.has('database/database-backup.json') && parsedV3Zip.has('settings/website.json') && parsedV3Zip.has('checksums/sha256.json'), 'backup ZIP follows documented directory layout');
  ok(!parsedV3Zip.has('security/encrypted-secrets.json'), 'encrypted secrets vault omitted by default');
  const v3RawText = [...parsedV3Zip.values()].map((b) => b.toString('utf8')).join('\n');
  ok(!v3RawText.includes('secret-abcdef-0123456789-xyz') && !v3RawText.includes('scrypt$'), 'no plaintext secrets or password hashes leaked inside ZIP');

  // Verify encrypted secret vault works with passphrase and blocks wrong passphrase
  const encSnap = await A.post('/api/admin/backups/create', { passphrase: 'BackupSecretVault99!' });
  const encZipBuf = (await Backup.getBackupZipBuffer(encSnap.json.backup.id)).buffer;
  const parsedEncZip = Zip.parseZip(encZipBuf);
  ok(parsedEncZip.has('security/encrypted-secrets.json') && !parsedEncZip.get('security/encrypted-secrets.json').toString('utf8').includes('secret-abcdef-0123456789-xyz'), 'secret vault encrypted with AES-256-GCM');
  const badVaultRest = await A.post('/api/admin/backups/restore', { backupId: encSnap.json.backup.id, categories: ['secrets'], confirm: true, confirmSensitive: true, passphrase: 'wrong-passphrase-xxx' });
  ok(badVaultRest.status === 403 && badVaultRest.json.error.code === 'wrong_passphrase', 'wrong passphrase rejected cleanly when restoring encrypted secrets');

  // TEST D: Invalid ZIP & path traversal / executable rejection
  ok((await adminUploadZip(Buffer.from('NOT-A-VALID-ZIP-ARCHIVE'), 'bad.zip')).status === 400, 'TEST D: invalid ZIP bytes rejected without touching live data');
  let traversalRejected = false;
  try { Zip.buildZip([{ name: '../evil.txt', data: 'bad' }]); } catch (_) { traversalRejected = true; }
  let scriptRejected = false;
  try { Zip.buildZip([{ name: 'uploads/shell.js', data: 'bad' }]); } catch (_) { scriptRejected = true; }
  ok(traversalRejected && scriptRejected, 'TEST D: path traversal and executable extensions blocked strictly');

  // TEST E: Corrupted backup rejected after integrity verification
  const tamperedEntries = [...parsedV3Zip.entries()].map(([name, data]) => (
    name === 'settings/website.json'
      ? { name, data: Buffer.from(data.toString('utf8').replace('MANGO SMP Live V3', 'CORRUPTED NAME!!'), 'utf8') }
      : { name, data }
  ));
  const tamperedZip = Zip.buildZip(tamperedEntries);
  const corruptRes = await adminUploadZip(tamperedZip, 'corrupt.zip');
  ok(corruptRes.status === 400 && /checksum_mismatch/i.test(corruptRes.json.error.code), 'TEST E: tampered backup rejected by SHA-256 checksum verification', corruptRes.json);

  // TEST J + TEST B + TEST H: Download V3 ZIP -> mutate name -> re-upload -> preview -> selective restore preserves customers & orders
  await A.put('/api/admin/settings/store', {
    name: 'TEMPORARY OVERWRITE NAME',
    mcHost: 'temp.example.com',
    serverEditions: 'both',
    defaultColour: 'blue',
    background: { type: 'animated', opacity: 72, blur: 0, overlay: 45, position: 'center center', loop: true },
  });
  const prevV3Res = await adminUploadZip(dlBuf, 'MangoSMP_V3.zip');
  ok(prevV3Res.status === 200 && prevV3Res.json.preview.verified === true && prevV3Res.json.preview.previewToken, 'TEST J: downloaded V3 backup verified and staged cleanly on re-upload');

  const restV3 = await A.post('/api/admin/backups/restore', {
    previewToken: prevV3Res.json.preview.previewToken,
    categories: ['website_settings', 'store_config'],
    confirm: true,
  });
  ok(restV3.status === 200 && restV3.json.ok === true && S.getSetting('store_name') === 'MANGO SMP Live V3', 'TEST B & J: V3 selective restore restores store settings accurately');
  ok(db.get('SELECT COUNT(*) AS n FROM customers').n === preCustCount && db.get('SELECT COUNT(*) AS n FROM orders').n === preOrdCount && db.get('SELECT COALESCE(SUM(balance_paise),0) AS s FROM customers').s === preBalSum, 'TEST H: existing customer accounts, orders, and wallet balances untouched');

  // TEST A + TEST C + TEST I: Upload V2 backup -> V3 remains V3, compatible V2 settings migrated, missing V3 settings preserved, V3 features survive
  const v2Settings = {
    store_name: 'Migrated From V2',
    theme_colour: 'gold',
    server_ip: 'v2.mangosmp.xyz',
    maint_enabled: '1',
    legacy_v2_widget: 'obsolete-value',
    // Intentionally omits V3-only keys: bg_opacity, server_editions, maint_phase, backup_daily_enabled
  };
  const v2Files = [
    { name: 'metadata/version.json', data: Buffer.from(JSON.stringify({ appVersion: '2.4.0', websiteMajor: 2, backupFormatVersion: 2, schemaVersion: 4 }), 'utf8') },
    { name: 'metadata/compatibility.json', data: Buffer.from(JSON.stringify({ minRestorableMajor: 1 }), 'utf8') },
    { name: 'settings/website.json', data: Buffer.from(JSON.stringify(v2Settings), 'utf8') },
    { name: 'database/database-backup.json', data: Buffer.from(JSON.stringify({ schemaVersion: 4, settings: v2Settings, tables: {} }), 'utf8') },
  ];
  const v2Checksums = {};
  for (const vf of v2Files) v2Checksums[vf.name] = { sha256: crypto.createHash('sha256').update(vf.data).digest('hex'), bytes: vf.data.length };
  const v2SnapHash = crypto.createHash('sha256').update(Object.keys(v2Checksums).sort().map((k) => `${k}:${v2Checksums[k].sha256}`).join('\n')).digest('hex');
  v2Files.push({ name: 'checksums/sha256.json', data: Buffer.from(JSON.stringify({ algorithm: 'sha256', snapshotHash: v2SnapHash, files: v2Checksums }), 'utf8') });
  v2Files.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify({ backupId: 'BKP-V2-LEGACY', websiteVersion: '2.4.0', backupFormatVersion: 2 }), 'utf8') });
  const v2ZipBuf = Zip.buildZip(v2Files);

  const prevV2Res = await adminUploadZip(v2ZipBuf, 'legacy-v2.zip');
  ok(prevV2Res.status === 200 && prevV2Res.json.preview.compatibility.willMigrateOlderData === true && prevV2Res.json.preview.settingsAnalysis.preservedLiveKeys.includes('bg_opacity'), 'TEST A & C: V2 preview detects version migration and V3 preserved keys', prevV2Res.json.preview);

  const restV2 = await A.post('/api/admin/backups/restore', {
    previewToken: prevV2Res.json.preview.previewToken,
    categories: ['website_settings', 'store_config'],
    confirm: true,
  });
  ok(restV2.status === 200 && restV2.json.versions.appVersion === '3.0.0' && restV2.json.versions.schemaVersion >= 8, 'TEST A: website stays V3.0.0 and schema is never downgraded');
  ok(S.getSetting('store_name') === 'Migrated From V2' && S.getSetting('default_colour') === 'gold' && S.getSetting('mc_host') === 'v2.mangosmp.xyz', 'TEST A: compatible V2 settings & aliases migrated cleanly');
  ok(S.getSetting('bg_opacity') === '72' && S.getSetting('server_editions') === 'both', 'TEST C: missing V3 settings (bg_opacity, server_editions) preserved after V2 restore');
  ok(S.getSetting('legacy_v2_widget') === null, 'unknown legacy keys do not pollute live settings');
  ok((await A.get('/api/admin/coupons')).status === 200 && (await A.get('/api/admin/maintenance')).status === 200, 'TEST I: V3 features (coupons, enterprise maintenance) remain fully operational after V2 restore');

  // Restore original live V3 settings from history snapshot ID cleanly
  ok((await A.post('/api/admin/backups/restore', { backupId: v3BackupId, categories: ['website_settings', 'store_config'], confirm: true })).status === 200, 'restore directly from stored history snapshot succeeds');

  // TEST F: Failed restore rolls back atomically to pre-restore state
  await A.put('/api/admin/settings/store', { name: 'Before Failed Restore', mcHost: 'play.mangosmp.xyz', serverEditions: 'both', defaultColour: 'mango' });
  const prevFailRes = await adminUploadZip(dlBuf, 'rollback-check.zip');
  process.env.MANGO_BACKUP_TEST_MODE = '1';
  const failRest = await A.post('/api/admin/backups/restore', {
    previewToken: prevFailRes.json.preview.previewToken,
    categories: ['website_settings'],
    confirm: true,
    _testSimulateFailure: true,
  });
  delete process.env.MANGO_BACKUP_TEST_MODE;
  ok(failRest.status === 500 && S.getSetting('store_name') === 'Before Failed Restore', 'TEST F: failed restore rolls back live database atomically', failRest.json);

  // Off-site S3 adapter verification + scheduler + last-backup delete protection
  process.env.BACKUP_S3_ENDPOINT = MAINURL + '/s3';
  process.env.BACKUP_S3_BUCKET = 'mango-backups';
  process.env.BACKUP_S3_ACCESS_KEY_ID = 'test-ak';
  process.env.BACKUP_S3_SECRET_ACCESS_KEY = 'test-sk';
  const s3Bkp = await A.post('/api/admin/backups/create', { notes: 'Offsite S3 Upload' });
  ok(s3Bkp.status === 200 && s3Bkp.json.backup.storageLocation === 'EXTERNAL_S3' && MAIN.s3Objects.size >= 1, 'off-site S3-compatible upload succeeds cleanly', s3Bkp.json.backup);

  const schedTick = await Backup.runBackupSchedulerTick(Date.now() + 25 * 3600 * 1000);
  ok(schedTick.ok === true && schedTick.backup.kind === 'AUTO_DAILY', 'daily backup scheduler runs and verifies snapshot automatically', schedTick);

  // Cleanup all but 1 verified backup -> last valid backup delete refused (409)
  const allBkps = Backup.listBackups(100);
  for (let i = 1; i < allBkps.length; i++) {
    await A.del('/api/admin/backups/' + encodeURIComponent(allBkps[i].id));
  }
  const lastDel = await A.del('/api/admin/backups/' + encodeURIComponent(allBkps[0].id));
  ok(lastDel.status === 409 && lastDel.json.error.code === 'last_valid_backup', 'protection prevents deleting the only remaining verified backup');

  delete process.env.BACKUP_S3_ENDPOINT;
  delete process.env.BACKUP_S3_BUCKET;
  delete process.env.BACKUP_S3_ACCESS_KEY_ID;
  delete process.env.BACKUP_S3_SECRET_ACCESS_KEY;

  /* ---------- 11h. Global iPhone Glass Theme ---------- */
  section('Global iPhone Glass Theme');
  const glPub0 = (await new Client(BASE).get('/api/store')).json.store.glassTheme;
  ok(glPub0 && glPub0.enabled === true && glPub0.preset === 'dark' && glPub0.blur === 22, 'default Liquid Glass theme enabled on public /api/store', glPub0);

  // Auth checks
  ok((await new Client(BASE).put('/api/admin/settings/glass-theme', { preset: 'light' })).status === 401, 'unauthenticated user cannot update glass theme');
  ok((await alice.put('/api/admin/settings/glass-theme', { preset: 'light' })).status === 401, 'customer cannot update glass theme');

  // Validation checks
  ok((await A.put('/api/admin/settings/glass-theme', { preset: 'neon-invalid' })).status === 400, 'invalid glass preset rejected');
  ok((await A.put('/api/admin/settings/glass-theme', { intensity: 150 })).status === 400, 'out-of-range glass intensity rejected');
  ok((await A.put('/api/admin/settings/glass-theme', { blur: 99 })).status === 400, 'out-of-range glass blur rejected');
  ok((await A.put('/api/admin/settings/glass-theme', { cornerRoundness: 2 })).status === 400, 'out-of-range corner roundness rejected');
  ok((await A.put('/api/admin/settings/glass-theme', { accentColor: 'not-a-color' })).status === 400, 'invalid glass hex color rejected');

  // Save custom Light Glass settings & verify /api/store reflects it globally without overwriting background
  const bgBeforeGlass = (await new Client(BASE).get('/api/store')).json.store.background;
  const glSave = await A.put('/api/admin/settings/glass-theme', {
    enabled: true,
    preset: 'light',
    intensity: 84,
    blur: 26,
    transparency: 52,
    borderIntensity: 70,
    reflectionIntensity: 80,
    shadowIntensity: 48,
    cornerRoundness: 24,
    highlightBrightness: 85,
    animationsEnabled: true,
    animationSpeed: 'slow',
    hoverEffects: true,
    floatingEffects: false,
    reflectionMovement: true,
    accentColor: '#ea580c',
    highlightColor: '#ffffff',
  });
  ok(glSave.status === 200 && glSave.json.glassTheme.preset === 'light' && glSave.json.glassTheme.blur === 26, 'Light Glass theme persisted via admin API', glSave.json);

  const glPub1 = (await new Client(BASE).get('/api/store')).json.store;
  ok(glPub1.glassTheme.preset === 'light' && glPub1.glassTheme.animationSpeed === 'slow' && glPub1.glassTheme.floatingEffects === false, 'public storefront reflects saved Glass Theme globally');
  ok(JSON.stringify(glPub1.background) === JSON.stringify(bgBeforeGlass), 'saving glass theme preserves existing Background settings');

  // Saving store settings without glassTheme preserves saved glassTheme
  await A.put('/api/admin/settings/store', { name: 'MANGO SMP Live V3', mcHost: 'play.mangosmp.xyz', serverEditions: 'both', defaultColour: 'mango' });
  const glPub2 = (await new Client(BASE).get('/api/store')).json.store.glassTheme;
  ok(glPub2.preset === 'light' && glPub2.blur === 26, 'saving general store settings preserves existing Glass Theme');

  // Reset to default restores dark Apple Liquid Glass defaults cleanly
  const glReset = await A.post('/api/admin/settings/glass-theme/reset', {});
  ok(glReset.status === 200 && glReset.json.glassTheme.preset === 'dark' && glReset.json.glassTheme.enabled === true && glReset.json.glassTheme.blur === 22, 'Reset to Default restores Liquid Glass defaults');

  /* ---------- 11i. Complete Advanced Email System ---------- */
  section('Complete Advanced Email System');
  const EmailSvc = require('../lib/email');
  process.env.RESEND_API_KEY = 're_email_sys_secret_key_999';
  process.env.EMAIL_FROM = 'updates@mangosmp.bond';
  await A.put('/api/admin/settings/email', {
    enabled: true,
    fromName: 'Mango SMP',
    fromEmail: 'updates@mangosmp.bond',
    clearApiKey: true,
    maxRetries: 4,
    rateLimitPerMin: 60,
    notifySubscribersOnUpdate: true,
  });

  // 1. Unauthorized access check & no secret leak
  ok((await alice.get('/api/admin/settings/email')).status === 401, 'customer cannot access admin email settings');
  ok((await alice.post('/api/admin/email/provider/test', {})).status === 401, 'customer cannot trigger provider test');
  ok((await alice.put('/api/admin/email/templates/welcome', { subject: 'hack' })).status === 401, 'customer cannot edit email templates');

  // 2. Real Resend /domains connection check (valid & invalid key)
  r = await A.post('/api/admin/email/provider/test', {});
  ok(r.status === 200 && r.json.connected === true && r.json.domainStatus === 'VERIFIED', 'Resend /domains connection test verifies mangosmp.bond domain', r.json);
  MAIN.resendForceFail = true;
  r = await A.post('/api/admin/email/provider/test', {});
  ok(r.status === 200 && r.json.connected === false && /invalid|401|fail/i.test(r.json.error || ''), 'Resend /domains failure accurately reports disconnected');
  MAIN.resendForceFail = false;

  // 3. Overview & 20 templates check
  const ovRes = await A.get('/api/admin/email/overview');
  ok(ovRes.status === 200 && ovRes.json.templates.length >= 20 && ovRes.json.lastCheck && ovRes.json.lastCheck.connected === false && !JSON.stringify(ovRes.json).includes('re_email_sys_secret_key_999'), 'email overview returns 20+ templates without exposing RESEND_API_KEY');
  await A.post('/api/admin/email/provider/test', {}); // restore verified lastCheck

  // 4. Template customization, XSS sanitization, live preview, restore default
  ok((await A.put('/api/admin/email/templates/unknown_key', { subject: 'x' })).status === 404, 'unknown template rejected with 404');
  r = await A.put('/api/admin/email/templates/welcome', {
    enabled: true,
    subject: 'Custom Welcome {{customer_name}}',
    heading: 'Ahoy {{customer_name}}',
    bodyTemplate: 'Hello {{customer_name}} <script>alert(1)</script> ready!',
    ctaLabel: 'Visit Store',
    ctaUrl: '{{site_url}}',
  });
  ok(r.status === 200 && r.json.template.isCustomized === true, 'custom email template saved');
  const pvRes = await A.post('/api/admin/email/templates/welcome/preview', { variables: { customerName: 'SteveTester' } });
  ok(pvRes.status === 200 && pvRes.json.subject.includes('SteveTester') && !pvRes.json.html.includes('<script>') && !pvRes.json.text.includes('<script>'), 'template preview interpolates variables & strips dangerous tags', pvRes.json.subject);
  r = await A.post('/api/admin/email/templates/welcome/restore', {});
  ok(r.status === 200 && r.json.template.isCustomized === false, 'template restored to default');

  // 5. Account email registration, verification, password reset & security notifications (no tokens leaked in logs)
  MAIN.resendSent.length = 0;
  const mailUser = new Client(BASE);
  await mailUser.session();
  ok((await mailUser.post('/api/auth/email/register', { email: 'bad-email', password: 'Password123!' })).status === 400, 'invalid email rejected on registration');
  r = await mailUser.post('/api/auth/email/register', { email: 'hero@example.com', password: 'StrongPassword123!', mcUsername: 'HeroPlayer' });
  if (r.json && r.json.csrf) mailUser.csrf = r.json.csrf;
  ok(r.status === 200 && r.json.customer && r.json.customer.email && r.json.customer.email.address === 'hero@example.com' && r.json.customer.email.verified === false, 'email & password account created', r.json);
  await sleep(100);
  const regMail = MAIN.resendSent.find((e) => e.to[0] === 'hero@example.com' && /Confirm your email/i.test(e.subject));
  ok(!!regMail, 'registration_confirmation email sent on signup');
  const verifyMatch = regMail && String(regMail.text || '').match(/token=([A-Za-z0-9_-]+)/);
  ok(!!verifyMatch, 'verification email contains single-use token');
  const vrRes = await mailUser.get('/api/auth/verify-email?token=' + encodeURIComponent(verifyMatch[1]));
  const vrMe = await mailUser.get('/api/me');
  ok(vrRes.status === 200 && /Email Verified/i.test(vrRes.text) && vrMe.json.customer.email.verified === true, 'verification token confirms email address', vrMe.json.customer);
  ok((await mailUser.get('/api/auth/verify-email?token=' + encodeURIComponent(verifyMatch[1]))).status === 400, 'verification token is single-use');
  await sleep(100);
  ok(MAIN.resendSent.some((e) => e.to[0] === 'hero@example.com' && /Welcome to/i.test(e.subject)), 'welcome email sent on registration');

  // Check secret/token redaction inside email_logs preview_text
  const regLogs = await A.get('/api/admin/email/logs?q=hero@example.com&category=ACCOUNT');
  ok(regLogs.status === 200 && regLogs.json.logs.every((l) => !String(l.previewText || '').includes(verifyMatch[1])), 'verification token is redacted from admin email_logs');

  // Forgot password + single-use reset + password_change email
  MAIN.resendSent.length = 0;
  const resetGuest = new Client(BASE);
  await resetGuest.session();
  r = await resetGuest.post('/api/auth/forgot-password', { email: 'hero@example.com' });
  ok(r.status === 200, 'forgot password returns safe ok response', r.json);
  await sleep(100);
  const rstMail = MAIN.resendSent.find((e) => e.to[0] === 'hero@example.com' && /Password reset/i.test(e.subject));
  const rstMatch = rstMail && String(rstMail.text || '').match(/resetToken=([A-Za-z0-9_-]+)/);
  ok(!!rstMatch, 'password_reset email contains resetToken');
  const rstLogs = await A.get('/api/admin/email/logs?q=hero@example.com&category=ACCOUNT');
  ok(!JSON.stringify(rstLogs.json).includes(rstMatch[1]), 'password reset token is redacted from admin email_logs');
  const doReset = await resetGuest.post('/api/auth/reset-password', { token: rstMatch[1], password: 'NewStrongPassword456!' });
  ok(doReset.status === 200 && doReset.json.ok === true, 'single-use password reset updates password', doReset.json);
  ok((await resetGuest.post('/api/auth/reset-password', { token: rstMatch[1], password: 'AnotherPassword789!' })).status === 400, 'password reset token cannot be reused');
  await sleep(100);
  ok(MAIN.resendSent.some((e) => e.to[0] === 'hero@example.com' && /password was changed/i.test(e.subject)), 'password_change confirmation email sent');

  // Login with new password & toggle email prefs
  const loginCheck = new Client(BASE);
  await loginCheck.session();
  ok((await loginCheck.post('/api/auth/email/login', { email: 'hero@example.com', password: 'StrongPassword123!' })).status === 401, 'old password rejected after reset');
  const loginOk = await loginCheck.post('/api/auth/email/login', { email: 'hero@example.com', password: 'NewStrongPassword456!' });
  if (loginOk.json && loginOk.json.csrf) loginCheck.csrf = loginOk.json.csrf;
  ok(loginOk.status === 200, 'new password authenticates cleanly');

  // Link email onto Alice so purchases, deposits, delivery & refund notifications run cleanly
  r = await alice.put('/api/me/email', { email: 'alice-store@example.com' });
  ok(r.status === 200 && r.json.customer.email && r.json.customer.email.address === 'alice-store@example.com', 'customer links email in profile');
  await sleep(100);
  const aliceVerifyLog = MAIN.resendSent.filter((e) => e.to[0] === 'alice-store@example.com').pop();
  const aVerTok = aliceVerifyLog && String(aliceVerifyLog.text || '').match(/token=([A-Za-z0-9_-]+)/);
  if (aVerTok) await alice.get('/api/auth/verify-email?token=' + encodeURIComponent(aVerTok[1]));

  // Account security email
  MAIN.resendSent.length = 0;
  const secMailRes = EmailSvc.sendBackgroundEventEmail({
    toEmail: 'alice-store@example.com',
    category: 'ACCOUNT',
    eventType: 'account.security_test',
    templateKey: 'account_security',
    data: { customerName: 'Steve', securityEvent: 'New Discord link verified' },
  });
  await sleep(100);
  ok(secMailRes && secMailRes.queued === true && MAIN.resendSent.some((e) => e.to[0] === 'alice-store@example.com' && /Security/i.test(e.subject)), 'account_security alert email sent cleanly');

  // 6. Store, verified Deposit (pending -> success & failed) + Purchase + Delivery + Refund emails
  MAIN.resendSent.length = 0;
  r = await loginCheck.post('/api/me/deposits', { amount: '50' }); const emDep = r.json.deposit;
  ok(r.status === 200 && emDep && emDep.id, 'pending deposit created for email workflow', r.json);
  await loginCheck.post(`/api/me/deposits/${emDep.id}/start`);
  await sleep(100);
  ok(MAIN.resendSent.some((e) => e.to[0] === 'hero@example.com' && /Payment pending/i.test(e.subject)), 'payment_pending email sent when deposit starts');
  MAIN.resendSent.length = 0;
  const emDepTx = db.get('SELECT main_transaction_id FROM deposits WHERE public_id = ?', emDep.id).main_transaction_id;
  MAIN.payments.get(emDepTx).status = 'SUCCESS';
  await loginCheck.post(`/api/me/deposits/${emDep.id}/check`);
  await sleep(100);
  ok(MAIN.resendSent.some((e) => e.to[0] === 'hero@example.com' && /Payment successful/i.test(e.subject)), 'payment_successful email sent only after verified backend credit');

  // Failed deposit triggers payment_failed
  r = await loginCheck.post('/api/me/deposits', { amount: '25' }); const emDepFail = r.json.deposit;
  await loginCheck.post(`/api/me/deposits/${emDepFail.id}/start`);
  const emDepFailTx = db.get('SELECT main_transaction_id FROM deposits WHERE public_id = ?', emDepFail.id).main_transaction_id;
  MAIN.payments.get(emDepFailTx).status = 'FAILED';
  MAIN.resendSent.length = 0;
  await loginCheck.post(`/api/me/deposits/${emDepFail.id}/check`);
  await sleep(100);
  ok(MAIN.resendSent.some((e) => e.to[0] === 'hero@example.com' && /Payment failed/i.test(e.subject)), 'payment_failed email sent on verified payment failure');

  // Link Minecraft account to loginCheck & purchase pVip -> delivery -> refund_notification
  const mcSt = await loginCheck.post('/api/auth/minecraft/start', { username: 'HeroPlayer' });
  await P('POST', '/auth', { token: mcSt.json.command.split(' ')[2], username: 'HeroPlayer' }, global.__KEY);
  const mcPoll = await loginCheck.get('/api/auth/minecraft/status?id=' + mcSt.json.id);
  if (mcPoll.json && mcPoll.json.csrf) loginCheck.csrf = mcPoll.json.csrf;
  const heroMe = await loginCheck.get('/api/me');
  await A.post(`/api/admin/customers/${heroMe.json.customer.id}/adjust`, { amount: '100', note: 'Email test funds' });

  MAIN.resendSent.length = 0;
  const buyMailOrder = await buy(loginCheck, pVip);
  ok(buyMailOrder.status === 200, 'purchase succeeded for email workflow test', buyMailOrder.json);
  await sleep(100);
  ok(
    MAIN.resendSent.some((e) => e.to[0] === 'hero@example.com' && /confirmed/i.test(e.subject)) &&
    MAIN.resendSent.some((e) => e.to[0] === 'hero@example.com' && /details & delivery receipt/i.test(e.subject)),
    'purchase_confirmation and order_details emails sent on order',
  );

  // Confirm all tasks via plugin (/get + /confirm) -> order_status_update email
  MAIN.resendSent.length = 0;
  const pulled = await P('GET', '/get', undefined, global.__KEY);
  const heroOps = ((pulled.json && pulled.json.operations) || []).filter((o) => o.orderId === buyMailOrder.json.order.id || o.player === 'HeroPlayer');
  for (const ho of heroOps) {
    await P('POST', '/confirm', { token: ho.confirmToken }, global.__KEY);
    await P('POST', '/confirm', { token: ho.successToken }, global.__KEY);
  }
  await sleep(100);
  ok(MAIN.resendSent.some((e) => e.to[0] === 'hero@example.com' && /is now DELIVERED/i.test(e.subject)), 'order_status_update email sent when order marked DELIVERED');

  // Refund order triggers atomic wallet refund + refund_notification
  MAIN.resendSent.length = 0;
  const refRes = await A.post('/api/admin/orders/' + buyMailOrder.json.order.id + '/refund', { note: 'Test full refund' });
  ok(refRes.status === 200 && refRes.json.ok === true && refRes.json.balancePaise === 15000, 'admin refund credits wallet atomically', refRes.json);
  await sleep(100);
  ok(MAIN.resendSent.some((e) => e.to[0] === 'hero@example.com' && /Refund processed/i.test(e.subject)), 'refund_notification email sent after admin refund');

  // 7. Duplicate prevention, Queue retry on 429, Restart recovery & Safe log retry
  const dedup1 = await EmailSvc.sendTemplatedEmail('alice-store@example.com', 'maintenance_announcement', { message: 'Dedup test' }, { category: 'MAINTENANCE', dedupKey: 'dedup-unit-key-1', bypassChecks: true });
  const dedup2 = await EmailSvc.sendTemplatedEmail('alice-store@example.com', 'maintenance_announcement', { message: 'Dedup test' }, { category: 'MAINTENANCE', dedupKey: 'dedup-unit-key-1', bypassChecks: true });
  ok(dedup1.ok === true && dedup2.duplicate === true, 'duplicate email with matching dedupKey prevented');

  // Simulate 429 rate-limit response -> RETRY_WAIT -> processDueJobs recovery
  MAIN.resendQueue.push({ status: 429, retryAfter: '1', body: { message: 'rate limited' } });
  const rateRes = await EmailSvc.sendTemplatedEmail('alice-store@example.com', 'maintenance_announcement', { message: 'Retry test' }, { category: 'MAINTENANCE', bypassChecks: true });
  ok(rateRes.ok === false && rateRes.retryScheduled === true && rateRes.status === 'QUEUED', '429 rate-limit schedules exponential backoff retry', rateRes);
  // Fast-forward next_run_at so processDueJobs runs immediately without sleeping 15s
  db.run('UPDATE email_queue SET next_run_at = ? WHERE log_id = (SELECT id FROM email_logs WHERE public_id = ?)', Date.now() - 1000, rateRes.logId);
  const procOut = await A.post('/api/admin/email/queue/process', {});
  const retriedLog = (await A.get('/api/admin/email/logs?q=' + encodeURIComponent(rateRes.logId))).json.logs[0];
  ok(procOut.status === 200 && procOut.json.processed >= 1 && retriedLog && retriedLog.status === 'SENT', 'queued retry succeeds on next attempt via /email/queue/process', retriedLog);

  // Server restart recovery (SENDING -> QUEUED)
  db.run("UPDATE email_queue SET status='SENDING', locked_at=1000 WHERE log_id = (SELECT id FROM email_logs WHERE public_id = ?)", retriedLog.id);
  const recCount = EmailSvc.recoverQueue();
  ok(recCount >= 1 && db.get("SELECT status FROM email_queue WHERE log_id = (SELECT id FROM email_logs WHERE public_id = ?)", retriedLog.id).status === 'QUEUED', 'recoverQueue restores interrupted SENDING jobs across server restarts');
  db.run("UPDATE email_queue SET status='COMPLETED' WHERE log_id = (SELECT id FROM email_logs WHERE public_id = ?)", retriedLog.id);

  // Permanent failure -> safe admin log retry (and block security token replay)
  MAIN.resendQueue.push({ status: 400, body: { message: 'bad recipient syntax' } });
  const failRes = await EmailSvc.sendTemplatedEmail('bounce-fail@example.com', 'maintenance_announcement', { message: 'Fail retry' }, { category: 'MAINTENANCE', bypassChecks: true });
  ok(failRes.ok === false && !failRes.retryScheduled, '400 permanent failure does not loop retries');
  const retryLogRes = await A.post('/api/admin/email/logs/' + encodeURIComponent(failRes.logId) + '/retry', {});
  ok(retryLogRes.status === 200 && retryLogRes.json.ok === true, 'admin manual retry recovers FAILED non-token email');

  // Resend webhook secret check & delivery status update (SENT -> DELIVERED)
  const targetMsgId = (await A.get('/api/admin/email/logs?q=' + encodeURIComponent(failRes.logId))).json.logs[0].providerMsgId;
  process.env.RESEND_WEBHOOK_SECRET = 'whsec_test_secret_123';
  ok((await anon.req('POST', '/api/webhooks/resend', { type: 'email.delivered', data: { email_id: targetMsgId } })).status === 401, 'Resend webhook rejects missing/invalid secret');
  const whRes = await anon.req('POST', '/api/webhooks/resend', { type: 'email.delivered', data: { email_id: targetMsgId } }, { 'x-webhook-secret': 'whsec_test_secret_123' });
  const afterWh = (await A.get('/api/admin/email/logs?q=' + encodeURIComponent(failRes.logId))).json.logs[0];
  ok(whRes.status === 200 && afterWh.status === 'DELIVERED' && afterWh.deliveredAt > 0, 'Resend webhook updates SENT email to DELIVERED', afterWh);

  // 8. Scheduled maintenance cancel sends maintenance_cancelled to subscriber
  MAIN.resendSent.length = 0;
  await Maint.scheduleMaintenance({
    title: 'Brief Cancel Test',
    announcement: 'Scheduled upgrade',
    scheduledAt: Date.now() + 3600000,
    etaAt: Date.now() + 7200000,
  }, 'owner@example.com');
  await A.post('/api/admin/maintenance/cancel', {});
  await sleep(100);
  ok(MAIN.resendSent.some((e) => /cancelled/i.test(e.subject)), 'maintenance_cancelled email dispatched when schedule cancelled');

  // Clean up test env vars
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
  delete process.env.RESEND_WEBHOOK_SECRET;

  /* ---------- 12. misc security ---------- */
  section('Misc security');
  r = await alice.req('POST', '/api/me/deposits', { amount: '20' }); ok(r.status === 403, 'customer mutation without CSRF rejected');
  r = await alice.req('PUT', '/api/me/accent', { color: '#fff000' }, { 'x-csrf-token': alice.csrf, origin: 'https://evil.example' }); ok(r.status === 403, 'cross-origin mutation rejected');
  r = await anon.get('/'); ok(/content-security-policy/i.test([...r.headers.keys()].join()) || r.headers.get('content-security-policy'), 'CSP header present');
  const ck = await fetch(BASE + '/api/session'); ok(/HttpOnly/i.test(ck.headers.get('set-cookie')) && /SameSite=Lax/i.test(ck.headers.get('set-cookie')), 'session cookie is HttpOnly + SameSite');
  ok((await admin.post('/api/admin/logout')).status === 200 && (await A.get('/api/admin/dashboard')).status === 401, 'admin logout invalidates session');
  r = await new Client(BASE).get('/api/admin/audit'); ok(r.status === 401, 'audit log is admin-only');
  ok(db.get('SELECT COUNT(*) n FROM audit_log').n > 10, 'audit records written');
  ok(db.get('SELECT COUNT(*) n FROM wallet_transactions').n === db.all('SELECT DISTINCT id FROM wallet_transactions').length, 'every wallet change has its own ledger row');
  const sum = db.get('SELECT COALESCE(SUM(amount_paise),0) s FROM wallet_transactions').s; const bals = db.get('SELECT COALESCE(SUM(balance_paise),0) s FROM customers').s;
  ok(sum === bals, 'ledger total equals the sum of all wallet balances (books balance)', { sum, bals });

  console.log(`\n${pass} passed, ${fail} failed`);
  if (process.env.UI_KEEP) {            // keep everything running so a browser UI test can drive the real server
    console.log('UI_READY ' + JSON.stringify({ base: BASE, key: global.__KEY, main: MAINURL }));
    await new Promise(() => {});
  }
  srv.close(); mainServer.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH', e); process.exit(2); });
