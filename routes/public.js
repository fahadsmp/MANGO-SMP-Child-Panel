'use strict';
// Storefront data, customer login (Discord + Minecraft), customer dashboard APIs, purchases.
const express = require('express');
const db = require('../lib/db');
const S = require('../lib/secure');
const A = require('../lib/accounts');
const D = require('../lib/discord');
const W = require('../lib/wallet');
const O = require('../lib/orders');
const MP = require('../lib/mainpanel');
const P = require('../lib/palette');
const T = require('../lib/twofactor');
const MS = require('../lib/mcstatus');
const GiftCards = require('../lib/giftcards');
const Maint = require('../lib/maintenance');
const { parsePaise, MoneyError } = require('../lib/money');
const C = require('./common');
const Glass = require('../lib/glass');
const { HttpError } = S;

const api = express.Router();   // mounted at /api
const pages = express.Router(); // mounted at /  (Discord OAuth redirects)
const DEFAULT_MAIN = 'https://mkweb-panel.onrender.com';

/* ---------- session + storefront ---------- */
api.get('/session', (req, res) => {
  C.ensureGuest(req, res);
  res.json({
    csrf: req.cs.csrf,
    customer: req.customer ? A.customerView(req.customer) : null,
    twoFactorPending: !req.customer && !!T.pendingUser(req.cs),
    isAdmin: !!(req.as && req.as.user_id === 1),
  });
});

function backgroundInfo() {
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
    position: g('bg_position', 'center center') || 'center center',
    loop: g('bg_loop', '1') !== '0',
  };
}

function storeInfo(req = null) {
  const g = (k, d = '') => S.getSetting(k, d);
  const pal = P.resolve(g('default_colour', 'mango'));
  const srv = db.get('SELECT status FROM server WHERE id = 1');
  const mcHost = g('mc_host');
  const isAdmin = !!(req && req.as && req.as.user_id === 1);
  return {
    name: g('store_name', 'MANGO SMP'), icon: g('store_icon'), logo: g('store_logo'), favicon: g('store_favicon'),
    discordInvite: g('discord_invite'), mcHost, mcPort: parseInt(g('mc_port'), 10) || null,
    bedrockHost: g('bedrock_host') || mcHost, bedrockPort: parseInt(g('bedrock_port'), 10) || 19132,
    serverEditions: g('server_editions', 'both'), leaderboardEnabled: g('leaderboard_enabled', '1') !== '0',
    description: g('store_description'),
    website: g('website_url'), defaultColour: pal, background: backgroundInfo(), glassTheme: Glass.getGlassTheme(),
    maintenance: Maint.getPublicView({ isAdmin }),
    serverConnected: !!(srv && srv.status === 'ACTIVE'), paymentsBlocked: MP.panelBlocked(),
    discordLogin: D.configured(), mainUrl: g('main_url') || DEFAULT_MAIN, minDepositPaise: S.getInt('min_deposit_paise', 1000), maxDepositPaise: S.getInt('max_deposit_paise', 5000000),
  };
}

api.get('/store', (req, res) => {
  const cats = db.all('SELECT * FROM categories WHERE active = 1 AND deleted_at IS NULL ORDER BY sort, id');
  const okCat = new Set(cats.map((c) => c.id));
  const prods = db.all('SELECT * FROM products WHERE active = 1 AND deleted_at IS NULL ORDER BY sort, id').filter((p) => p.category_id === null || okCat.has(p.category_id));
  const rewards = db.all('SELECT product_id, label FROM product_rewards ORDER BY sort, id');
  res.json({
    store: storeInfo(req),
    categories: cats.map((c) => ({ id: c.id, name: c.name, description: c.description, image: c.image_url })),
    products: prods.map((p) => ({
      id: p.id, categoryId: p.category_id, name: p.name, tagline: p.tagline, description: p.description, pricePaise: p.price_paise, image: p.image_url,
      perks: JSON.parse(p.perks || '[]'), badge: p.badge, colour: p.colour ? P.resolve(p.colour) : null, featured: !!p.featured, isBundle: !!p.is_bundle,
      rewards: p.is_bundle ? rewards.filter((r) => r.product_id === p.id).map((r) => r.label) : [],
    })),
  });
});

api.get('/server-status', C.ah(async (req, res) => {
  S.rateGuard('srv-status', S.clientIp(req), 60, 60 * 1000);
  res.json(await MS.getServerStatus({ force: req.query.refresh === '1' }));
}));

api.get('/community', (req, res) => {
  const news = db.all('SELECT id, title, category, summary, body, image_url AS image, pinned, author, created_at AS createdAt, updated_at AS updatedAt FROM news_posts WHERE published = 1 ORDER BY pinned DESC, created_at DESC, id DESC LIMIT 40')
    .map((n) => ({ ...n, pinned: !!n.pinned }));
  const voteSites = db.all('SELECT id, name, url, reward_text AS rewardText, cooldown_hours AS cooldownHours FROM vote_sites WHERE active = 1 ORDER BY sort, id');
  const staff = db.all('SELECT id, name, role, mc_username AS mcUsername, discord_tag AS discordTag, bio, colour, profile_url AS profileUrl FROM staff_members WHERE active = 1 ORDER BY sort, id')
    .map((m) => ({ ...m, colour: P.resolve(m.colour || 'mango') }));
  const rules = db.all('SELECT id, category, title, description, punishment FROM server_rules WHERE active = 1 ORDER BY sort, id');

  const lbEnabled = S.getSetting('leaderboard_enabled', '1') !== '0';
  const showSpend = S.getSetting('show_revenue_leaderboard', '0') === '1';
  let topSupporters = [];
  let recentPurchases = [];
  if (lbEnabled) {
    topSupporters = db.all(`
      SELECT MIN(mc_username) AS mcUsername, COUNT(*) AS ordersCount, COALESCE(SUM(amount_paise), 0) AS totalPaise, MAX(created_at) AS lastOrderAt
      FROM orders
      WHERE kind = 'PURCHASE' AND mc_username != ''
      GROUP BY LOWER(mc_username)
      ORDER BY totalPaise DESC, ordersCount DESC, lastOrderAt DESC
      LIMIT 12
    `).map((r) => ({
      mcUsername: r.mcUsername,
      ordersCount: r.ordersCount,
      lastOrderAt: r.lastOrderAt,
      ...(showSpend ? { totalPaise: r.totalPaise } : {}),
    }));
    recentPurchases = db.all(`
      SELECT mc_username AS mcUsername, product_name AS product, quantity, created_at AS createdAt
      FROM orders
      WHERE kind = 'PURCHASE'
      ORDER BY created_at DESC, id DESC
      LIMIT 8
    `);
  }

  res.json({
    news,
    voteSites,
    staff,
    rules,
    leaderboard: { enabled: lbEnabled, showSpend, topSupporters, recentPurchases },
  });
});

/* ---------- Discord OAuth ---------- */
pages.get('/auth/discord', C.ah(async (req, res) => {
  if (!D.configured()) return res.redirect('/login?error=discord_not_configured');
  C.ensureGuest(req, res);
  S.rateGuard('oauth-start', S.clientIp(req), 30, 10 * 60 * 1000);
  const state = S.randomToken(24);
  db.run('INSERT INTO oauth_states(state,session_id,link,expires_at) VALUES (?,?,?,?)', state, req.cs.id, req.customer && req.query.link ? 1 : 0, Date.now() + 10 * 60 * 1000);
  res.redirect(D.buildAuthorizeUrl(req, state));
}));

pages.get('/auth/discord/callback', C.ah(async (req, res) => {
  const fail = (code) => res.redirect('/login?error=' + code);
  const { code, state, error } = req.query;
  if (error) return fail('discord_denied');
  if (typeof code !== 'string' || typeof state !== 'string' || !req.cs) return fail('invalid_state');
  const st = db.get('SELECT * FROM oauth_states WHERE state = ?', state);
  db.run('DELETE FROM oauth_states WHERE state = ?', state);            // single use
  if (!st || st.expires_at < Date.now() || !S.safeEq(st.session_id, req.cs.id)) return fail('invalid_state');
  try {
    const token = await D.exchangeCode(req, code);
    const profile = await D.fetchProfile(token);
    const cust = A.upsertDiscordCustomer(profile, st.link && req.customer ? req.customer.id : null);
    if (st.link && req.customer) {
      A.sendSecurityNotification(cust.id, `Discord account (@${profile.username}) linked to your profile`);
    }
    // linking Discord to the already logged-in account needs no second check
    const signedIn = req.customer && req.customer.id === cust.id;
    const need = signedIn ? false : T.signIn(req, res, cust.id).need;
    if (signedIn) S.rotateSession(req, res, 'customer', cust.id);
    db.run('UPDATE customers SET last_login = ? WHERE id = ?', Date.now(), cust.id);
    res.redirect(need ? '/login' : '/account');
  } catch (e) {
    console.warn('[discord oauth]', e.message);
    fail(e instanceof HttpError && e.code === 'discord_taken' ? 'discord_taken' : 'discord_failed');
  }
}));

/* ---------- Email registration, login, verification & password reset ---------- */
api.post('/auth/email/register', C.csrfCustomer, C.ah(async (req, res) => {
  S.rateGuard('email-reg-ip', S.clientIp(req), 10, 15 * 60 * 1000);
  const b = req.body || {};
  const cust = await A.registerEmailAccount({ email: b.email, password: b.password, req });
  const fresh = S.rotateSession(req, res, 'customer', cust.id);
  res.json({ ok: true, csrf: fresh.csrf, customer: A.customerView(cust) });
}));

api.post('/auth/email/login', C.csrfCustomer, C.ah(async (req, res) => {
  const ip = S.clientIp(req);
  S.rateGuard('email-login-ip', ip, 20, 15 * 60 * 1000);
  const b = req.body || {};
  const cust = await A.loginWithEmailPassword(b.email, b.password);
  const { session, need } = T.signIn(req, res, cust.id);
  res.json({ ok: true, csrf: session.csrf, twoFactorPending: !!need, customer: need ? null : A.customerView(cust) });
}));

api.get('/auth/verify-email', (req, res) => {
  try {
    A.verifyEmailToken(String(req.query.token || ''));
    res.status(200).type('html').send('<!doctype html><meta charset="utf-8"><title>Email Verified</title><body style="background:#06080D;color:#f3f5f8;font-family:sans-serif;display:grid;place-items:center;min-height:100vh"><div style="max-width:440px;padding:24px;border-radius:14px;background:#0e131b;border:1px solid rgba(255,167,38,.45)"><h2 style="color:#FFA726;margin-top:0">Email Verified ✓</h2><p>Your email address is verified and active on MANGO SMP Store.</p><a href="/account" style="color:#FFD700">Open My Account</a></div></body>');
  } catch (e) {
    res.status(e.status || 400).type('html').send('<!doctype html><meta charset="utf-8"><title>Verification Failed</title><body style="background:#06080D;color:#f3f5f8;font-family:sans-serif;display:grid;place-items:center;min-height:100vh"><div style="max-width:440px;padding:24px;border-radius:14px;background:#0e131b;border:1px solid rgba(239,68,68,.45)"><h2 style="color:#ef4444;margin-top:0">Link Invalid or Expired</h2><p>This email verification link is invalid or already used.</p><a href="/account" style="color:#FFD700">Request a New Link</a></div></body>');
  }
});

api.post('/auth/forgot-password', C.csrfCustomer, (req, res) => {
  S.rateGuard('pw-reset-ip', S.clientIp(req), 8, 15 * 60 * 1000);
  const b = req.body || {};
  res.json(A.requestPasswordReset(b.email, req));
});

api.post('/auth/reset-password', C.csrfCustomer, C.ah(async (req, res) => {
  S.rateGuard('pw-reset-use-ip', S.clientIp(req), 12, 15 * 60 * 1000);
  const b = req.body || {};
  await A.resetCustomerPassword(b.token, b.password, req);
  res.json({ ok: true });
}));

/* ---------- Minecraft challenge (browser side) ---------- */
api.post('/auth/minecraft/start', C.csrfCustomer, C.ah(async (req, res) => {
  if (!req.cs) throw new HttpError(403, 'no_session', 'Reload the page and try again.');
  S.rateGuard('mc-start-s', req.cs.id, 5, 10 * 60 * 1000);
  S.rateGuard('mc-start-ip', S.clientIp(req), 40, 10 * 60 * 1000);
  const username = S.cleanStr((req.body || {}).username, 32, { allowEmpty: false, name: 'Minecraft username' });
  res.json(A.startChallenge(req.cs, username, req.customer ? req.customer.id : null));
}));

api.get('/auth/minecraft/status', C.ah(async (req, res) => {
  if (!req.cs) throw new HttpError(403, 'no_session', 'Reload the page and try again.');
  S.rateGuard('mc-status', req.cs.id, 120, 60 * 1000);
  const ch = A.claimChallenge(req.cs, parseInt(req.query.id, 10));
  const out = { status: ch.status };
  if (ch.status === 'COMPLETED' && !ch.claimed) {
    db.run('UPDATE auth_challenges SET claimed = 1 WHERE id = ? AND claimed = 0', ch.id);
    if (!req.customer || req.customer.id !== ch.result_customer_id) {
      const { session, need } = T.signIn(req, res, ch.result_customer_id);
      out.csrf = session.csrf;
      if (need) out.twoFactor = true;
    }
    db.run('UPDATE customers SET last_login = ? WHERE id = ?', Date.now(), ch.result_customer_id);
  }
  if (ch.status === 'FAILED') out.reason = ch.fail_reason;
  res.json(out);
}));

api.post('/auth/2fa', C.csrfCustomer, (req, res) => {
  const id = T.pendingUser(req.cs);
  if (!id) throw new HttpError(401, '2fa_expired', 'This login expired. Please sign in again.');
  S.rateGuard('2fa-ip', S.clientIp(req), 30, 10 * 60 * 1000);
  T.consume(id, (req.body || {}).code);
  const fresh = S.rotateSession(req, res, 'customer', id);
  S.audit('customer:' + id, '2fa.login', {}, req);
  res.json({ ok: true, csrf: fresh.csrf });
});

api.post('/auth/logout', C.csrfCustomer, (req, res) => {
  S.destroySession(req, res, 'customer');
  res.json({ ok: true });
});

/* ---------- customer dashboard ---------- */
const me = express.Router();
me.use(C.csrfCustomer, C.requireCustomer);

me.get('/', (req, res) => res.json({ customer: A.customerView(req.customer) }));

me.put('/email', (req, res) => {
  S.rateGuard('cust-email-link', req.customer.id, 6, 15 * 60 * 1000);
  const updated = A.linkCustomerEmail(req.customer.id, (req.body || {}).email, req);
  res.json({ ok: true, customer: A.customerView(updated) });
});

me.put('/email-prefs', (req, res) => {
  const emailPrefs = A.setEmailPrefs(req.customer.id, req.body || {});
  S.audit('customer:' + req.customer.id, 'customer.email_prefs', emailPrefs, req);
  res.json({ ok: true, emailPrefs });
});

me.put('/password', C.ah(async (req, res) => {
  const b = req.body || {};
  await A.changeCustomerPassword(req.customer.id, b.current, b.next, req.cs.id, req);
  res.json({ ok: true });
}));

me.put('/accent', (req, res) => {
  const v = (req.body || {}).color;
  A.setAccent(req.customer.id, v === null || v === '' ? null : v);
  res.json({ ok: true });
});

me.put('/animation', (req, res) => {
  const enabled = (req.body || {}).enabled;
  A.setAnimation(req.customer.id, enabled);
  S.audit('customer:' + req.customer.id, 'customer.animation', { enabled }, req);
  res.json({ ok: true, animationEnabled: enabled });
});

me.delete('/minecraft', (req, res) => {
  A.unlinkMinecraft(req.customer.id);
  S.audit('customer:' + req.customer.id, 'minecraft.unlink', {}, req);
  A.sendSecurityNotification(req.customer.id, 'Minecraft account unlinked from your profile');
  res.json({ ok: true });
});

me.post('/2fa/setup', (req, res) => {
  S.rateGuard('2fa-setup', req.customer.id, 10, 10 * 60 * 1000);
  res.json(T.setup(req.customer));
});
me.post('/2fa/enable', (req, res) => {
  const recoveryCodes = T.enable(req.customer.id, (req.body || {}).code);
  S.purgeUserSessions('customer', req.customer.id, req.cs.id);
  S.audit('customer:' + req.customer.id, '2fa.enable', {}, req);
  A.sendSecurityNotification(req.customer.id, 'Two-factor authentication (2FA) was enabled on your account');
  res.json({ recoveryCodes });
});
me.post('/2fa/disable', (req, res) => {
  T.disable(req.customer.id, (req.body || {}).code);
  S.purgeUserSessions('customer', req.customer.id, req.cs.id);
  S.audit('customer:' + req.customer.id, '2fa.disable', {}, req);
  A.sendSecurityNotification(req.customer.id, 'Two-factor authentication (2FA) was disabled on your account');
  res.json({ ok: true });
});

me.get('/transactions', (req, res) => res.json({ transactions: W.listTransactions(req.customer.id) }));

me.post('/deposits', C.ah(async (req, res) => {
  Maint.assertServiceAllowed('payments');
  S.rateGuard('deposit', req.customer.id, 10, 10 * 60 * 1000);
  let paise;
  try { paise = parsePaise((req.body || {}).amount); } catch (e) { if (e instanceof MoneyError) throw new HttpError(400, 'invalid_amount', e.message); throw e; }
  res.json({ deposit: await W.createDeposit(req.customer, paise) });
}));
me.get('/deposits/:id', C.ah(async (req, res) => {
  const d = db.get('SELECT * FROM deposits WHERE public_id = ? AND customer_id = ?', String(req.params.id).slice(0, 40), req.customer.id);
  if (!d) throw new HttpError(404, 'not_found', 'Deposit not found.');
  res.json({ deposit: W.view(d) });
}));
me.post('/deposits/:id/start', C.ah(async (req, res) => {
  S.rateGuard('deposit-start', req.customer.id, 20, 10 * 60 * 1000);
  res.json({ deposit: await W.startDeposit(req.customer.id, req.params.id) });
}));
me.post('/deposits/:id/check', C.ah(async (req, res) => {
  S.rateGuard('deposit-check', req.customer.id, 30, 5 * 60 * 1000);
  const deposit = await W.checkDeposit(req.customer.id, req.params.id);
  const c = db.get('SELECT balance_paise FROM customers WHERE id = ?', req.customer.id);
  res.json({ deposit, balancePaise: c.balance_paise });
}));

me.get('/orders', (req, res) => {
  const rows = db.all('SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC, id DESC LIMIT 100', req.customer.id);
  res.json({ orders: rows.map((o) => O.orderView(o)) });
});
me.get('/orders/:id', (req, res) => {
  const o = db.get('SELECT * FROM orders WHERE public_id = ? AND customer_id = ?', String(req.params.id).slice(0, 30), req.customer.id);
  if (!o) throw new HttpError(404, 'not_found', 'Order not found.');
  res.json({ order: O.orderView(o, { tasks: true }) });
});

me.get('/giftcards', (req, res) => res.json({ redemptions: GiftCards.listCustomerRedemptions(req.customer.id) }));

me.post('/giftcards/redeem', (req, res) => {
  Maint.assertServiceAllowed('payments');
  S.rateGuard('giftcard-redeem', req.customer.id, 15, 10 * 60 * 1000);
  S.rateGuard('giftcard-redeem-ip', S.clientIp(req), 30, 10 * 60 * 1000);
  const out = GiftCards.redeemCard(req.customer.id, (req.body || {}).code, req);
  res.json({ ok: true, redemption: out, balancePaise: out.balancePaise });
});

api.use('/me', me);

api.get('/maintenance', (req, res) => res.json({ maintenance: Maint.getPublicView({ isAdmin: !!(req.as && req.as.user_id === 1) }) }));
api.post('/maintenance/subscribe', C.csrfCustomer, C.ah(async (req, res) => {
  const ip = S.clientIp(req);
  S.rateGuard('maint-sub-ip', ip, 10, 15 * 60 * 1000);
  if (req.cs) S.rateGuard('maint-sub-sess', req.cs.id, 6, 15 * 60 * 1000);
  res.json(await Maint.subscribeNotifyMe(req.body || {}, req));
}));
api.post('/maintenance/unsubscribe', C.csrfCustomer, (req, res) => {
  S.rateGuard('maint-unsub-ip', S.clientIp(req), 15, 15 * 60 * 1000);
  res.json(Maint.unsubscribe(req.body || {}));
});
api.get('/maintenance/unsubscribe', (req, res) => {
  try {
    Maint.unsubscribe({ token: String(req.query.token || '') });
    res.status(200).type('html').send('<!doctype html><meta charset="utf-8"><title>Unsubscribed</title><body style="background:#06080D;color:#f3f5f8;font-family:sans-serif;display:grid;place-items:center;min-height:100vh"><div style="max-width:420px;padding:24px;border-radius:14px;background:#0e131b;border:1px solid rgba(255,167,38,.4)"><h2 style="color:#FFA726;margin-top:0">Unsubscribed ✓</h2><p>You will no longer receive MANGO SMP maintenance update emails.</p><a href="/" style="color:#FFD700">Return to MANGO SMP Store</a></div></body>');
  } catch (e) {
    res.status(e.status || 400).type('html').send('<!doctype html><meta charset="utf-8"><title>Unsubscribe</title><body style="background:#06080D;color:#f3f5f8;font-family:sans-serif;display:grid;place-items:center;min-height:100vh"><div style="max-width:420px;padding:24px;border-radius:14px;background:#0e131b;border:1px solid rgba(239,68,68,.4)"><h2 style="color:#ef4444;margin-top:0">Could not unsubscribe</h2><p>This unsubscribe link is invalid or already used.</p><a href="/" style="color:#FFD700">Return to MANGO SMP Store</a></div></body>');
  }
});

api.post('/store/coupon/preview', C.csrfCustomer, (req, res) => {
  S.rateGuard('coupon-preview', S.clientIp(req), 40, 60 * 1000);
  const b = req.body || {};
  res.json(O.previewCouponForItems(b.code, req.customer ? req.customer.id : null, b.items));
});

api.post('/store/purchase', C.csrfCustomer, C.requireCustomer, C.ah(async (req, res) => {
  S.rateGuard('purchase', req.customer.id, 20, 60 * 1000);
  if (MP.panelBlocked()) throw new HttpError(503, 'panel_suspended', 'This store is temporarily unavailable.');
  const b = req.body || {};
  const out = O.purchase(req.customer.id, b.productId, b.quantity === undefined ? 1 : b.quantity, b.idempotencyKey, b.couponCode);
  const c = db.get('SELECT balance_paise FROM customers WHERE id = ?', req.customer.id);
  if (!out.duplicate) S.audit('customer:' + req.customer.id, 'purchase', { order: out.order.public_id, amount: out.order.amount_paise, coupon: out.order.coupon_code || undefined }, req);
  res.json({ order: O.orderView(out.order), duplicate: out.duplicate, balancePaise: c.balance_paise });
}));

api.post('/store/cart-purchase', C.csrfCustomer, C.requireCustomer, C.ah(async (req, res) => {
  S.rateGuard('purchase', req.customer.id, 20, 60 * 1000);
  if (MP.panelBlocked()) throw new HttpError(503, 'panel_suspended', 'This store is temporarily unavailable.');
  const b = req.body || {};
  const out = O.cartPurchase(req.customer.id, b.items, b.idempotencyKey, b.couponCode);
  const c = db.get('SELECT balance_paise FROM customers WHERE id = ?', req.customer.id);
  if (!out.duplicate) S.audit('customer:' + req.customer.id, 'cart_purchase', { orders: out.orders.map((o) => o.public_id), amount: out.totalPaise, coupon: out.couponCode || undefined }, req);
  res.json({ orders: out.orders.map((o) => O.orderView(o)), duplicate: out.duplicate, subtotalPaise: out.subtotalPaise, discountPaise: out.discountPaise, totalPaise: out.totalPaise, couponCode: out.couponCode, balancePaise: c.balance_paise });
}));

api.post('/webhooks/resend', (req, res) => {
  const secret = String(process.env.RESEND_WEBHOOK_SECRET || S.getSetting('email_webhook_secret', '') || '').trim();
  if (!secret) throw new HttpError(503, 'webhook_not_configured', 'Resend webhook secret is not configured.');
  const auth = String(req.headers['x-webhook-secret'] || req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!auth || !S.safeEq(auth, secret)) throw new HttpError(401, 'unauthorized', 'Invalid webhook secret.');
  res.json(require('../lib/email').handleProviderWebhook(req.body || {}));
});

module.exports = { api, pages, storeInfo };
