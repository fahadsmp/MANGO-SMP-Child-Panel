/* Shared browser helpers: DOM builder, API client, theming, shopping cart, responsive header/footer, Minecraft login widget. */
(function () {
  'use strict';
  var PARENT_FALLBACK = 'https://mkweb-panel.onrender.com';
  var CART_KEY = 'mango_smp_cart_v1';
  var MK = (window.MK = {
    csrf: null,
    adminCsrf: null,
    customer: null,
    store: null,
    catalog: null,
    serverStatus: null,
    activeSection: 'home',
    onNavigate: null,
  });

  /* ---------- DOM ---------- */
  MK.$ = function (id) { return document.getElementById(id); };
  MK.h = function (tag, attrs) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.keys(v).forEach(function (p) { n.style.setProperty(p, v[p]); });
      else if (k === 'value') n.value = v;
      else n.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) MK.add(n, arguments[i]);
    return n;
  };
  MK.add = function (n, c) {
    if (arguments.length > 2) {
      for (var i = 1; i < arguments.length; i++) MK.add(n, arguments[i]);
      return;
    }
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(function (x) { MK.add(n, x); });
    else n.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  };
  MK.clear = function (n) { while (n.firstChild) n.removeChild(n.firstChild); return n; };
  MK.safeHref = function (u, schemes) { return new RegExp('^(' + (schemes || 'https') + '):', 'i').test(String(u || '')) ? u : null; };
  MK.uuid = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var a = new Uint8Array(16); crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  };

  /* ---------- API ---------- */
  MK.api = function (method, path, body, opts) {
    opts = opts || {};
    var headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    var tok = opts.admin ? MK.adminCsrf : MK.csrf;
    if (method !== 'GET' && tok) headers['X-CSRF-Token'] = tok;
    return fetch(path, { method: method, headers: headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error((j.error && j.error.message) || 'Request failed (' + r.status + ')'); e.status = r.status; e.code = j.error && j.error.code; throw e; }
        return j;
      });
    });
  };
  MK.get = function (p, o) { return MK.api('GET', p, undefined, o); };
  MK.post = function (p, b, o) { return MK.api('POST', p, b === undefined ? {} : b, o); };
  MK.put = function (p, b, o) { return MK.api('PUT', p, b, o); };
  MK.del = function (p, o) { return MK.api('DELETE', p, undefined, o); };

  /* ---------- formatting ---------- */
  MK.money = function (p) { var n = Math.abs(p); return (p < 0 ? '-' : '') + '₹' + Math.floor(n / 100).toLocaleString('en-IN') + '.' + String(n % 100).padStart(2, '0'); };
  MK.date = function (ms) { return ms ? new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '-'; };
  MK.ago = function (ms) {
    if (!ms) return 'never'; var s = Math.floor((Date.now() - ms) / 1000);
    if (s < 60) return s + 's ago'; if (s < 3600) return Math.floor(s / 60) + 'm ago'; if (s < 86400) return Math.floor(s / 3600) + 'h ago'; return Math.floor(s / 86400) + 'd ago';
  };
  var GOOD = { DELIVERED: 1, SUCCESS: 1, PAID: 1, ACTIVE: 1, OK: 1, ONLINE: 1 };
  var BAD = { FAILED: 1, CANCELLED: 1, EXPIRED: 1, REVOKED: 1, SUSPENDED: 1, AUTH_ERROR: 1, OFFLINE: 1 };
  var WARN = { PENDING: 1, SCHEDULED: 1, CREATED: 1, NOT_APPLICABLE: 0 };
  MK.pill = function (s) {
    var k = String(s || '').toUpperCase(); var c = GOOD[k] ? 'good' : BAD[k] ? 'bad' : WARN[k] ? 'warn' : 'info';
    return MK.h('span', { class: 'pill ' + c, text: k.replace(/_/g, ' ') });
  };
  MK.toast = function (msg) {
    var t = MK.$('toast'); if (!t) { t = MK.h('div', { class: 'toast', id: 'toast', role: 'status' }); document.body.appendChild(t); }
    t.textContent = msg; t.classList.add('show'); clearTimeout(MK._tt); MK._tt = setTimeout(function () { t.classList.remove('show'); }, 3200);
  };
  MK.copy = function (text, label) {
    var done = function () { MK.toast((label || 'Copied') + ' ✓'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { MK.toast('Copy failed'); }); else MK.toast('Copy not supported');
  };
  MK.mcHead = function (name) {
    var n = /^[A-Za-z0-9_]{3,16}$/.test(name || '') ? name : 'Steve';
    return 'https://mc-heads.net/avatar/' + encodeURIComponent(n) + '/64';
  };
  MK.mcBust = function (name) {
    var n = /^[A-Za-z0-9_]{3,16}$/.test(name || '') ? name : 'Steve';
    return 'https://minotar.net/armor/bust/' + encodeURIComponent(n) + '/180.png';
  };
  MK.mcBustImg = function (name, alt, cls) {
    var n = /^[A-Za-z0-9_]{3,16}$/.test(name || '') ? name : 'Steve';
    var img = MK.h('img', {
      class: cls || 'staff-skin-img',
      alt: alt || n,
      loading: 'lazy',
      decoding: 'async',
      src: MK.mcBust(n),
    });
    var step = 0;
    img.addEventListener('error', function () {
      step += 1;
      if (step === 1) img.src = 'https://mc-heads.net/body/' + encodeURIComponent(n) + '/180';
      else if (step === 2) img.src = 'https://mc-heads.net/avatar/' + encodeURIComponent(n) + '/160';
      else if (step === 3) img.src = '/img/mango-emblem.jpg';
    });
    return img;
  };

  /* ---------- theme ---------- */
  MK.onColour = function (hex) {
    var h = String(hex || '').replace('#', ''); var n = parseInt(h, 16); if (!isFinite(n)) return '#0a0a0c';
    return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 150 ? '#0a0a0c' : '#ffffff';
  };
  MK.shift = function (hex) {
    var n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2, hh = 0, s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    if (d) { hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; hh *= 60; if (hh < 0) hh += 360; }
    hh = (hh + 30) % 360; var c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((hh / 60) % 2) - 1)), m = l - c / 2, t;
    t = hh < 60 ? [c, x, 0] : hh < 120 ? [x, c, 0] : hh < 180 ? [0, c, x] : hh < 240 ? [0, x, c] : hh < 300 ? [x, 0, c] : [c, 0, x];
    return '#' + t.map(function (v) { return Math.round((v + m) * 255).toString(16).padStart(2, '0'); }).join('');
  };
  MK.applyAccent = function (accent, accent2) {
    var r = document.documentElement.style; accent2 = accent2 || MK.shift(accent);
    r.setProperty('--accent', accent); r.setProperty('--accent2', accent2); r.setProperty('--on-accent', MK.onColour(accent));
    var m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute('content', accent);
  };
  MK.applyTheme = function () {
    var c = MK.customer && MK.customer.accent;
    if (c) MK.applyAccent(c);
    else if (MK.store) MK.applyAccent(MK.store.defaultColour.accent, MK.store.defaultColour.accent2);
  };
  MK.DEFAULT_GLASS = {
    enabled: true, preset: 'dark', intensity: 78, blur: 22, transparency: 62,
    borderIntensity: 58, reflectionIntensity: 68, shadowIntensity: 58, cornerRoundness: 22, highlightBrightness: 64,
    animationsEnabled: true, animationSpeed: 'normal', hoverEffects: true, floatingEffects: true, reflectionMovement: true,
    accentColor: '#ffa726', highlightColor: '#ffffff',
  };
  function hexRgb(hex, fb) {
    var m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return fb || '255,255,255';
    var n = parseInt(m[1], 16);
    return ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255);
  }
  MK.applyGlassTheme = function (cfg, opts) {
    opts = opts || {};
    var g = Object.assign({}, MK.DEFAULT_GLASS, cfg || {});
    var rootEl = document.documentElement;
    var st = rootEl.style;
    var on = g.enabled !== false;
    rootEl.classList.toggle('lg-enabled', on);
    if (!on) {
      rootEl.removeAttribute('data-glass-preset');
      rootEl.classList.remove('lg-anim-on', 'lg-hover-on', 'lg-float-on', 'lg-refl-on');
      MK.applyTheme();
      return;
    }
    var k = Math.max(0, Math.min(100, Number(g.intensity ?? 78))) / 100;
    var rawBlur = Math.max(0, Math.min(45, Number(g.blur ?? 22)));
    var blurPx = Math.round(rawBlur * (0.35 + 0.65 * k));
    var trans = Math.max(0, Math.min(100, Number(g.transparency ?? 62))) / 100;
    var alpha = Math.max(0.06, Math.min(0.76, (1 - trans) * (0.42 + 0.58 * k)));
    if (g.preset === 'clear') alpha = Math.max(0.05, Math.min(0.32, alpha * 0.55));
    else if (g.preset === 'frosted') alpha = Math.max(0.24, Math.min(0.72, alpha * 1.15));

    var isLight = g.preset === 'light';
    var tintRgb = isLight ? '246,249,255' : (g.preset === 'frosted' ? '26,34,52' : '18,25,38');
    var solidRgb = isLight ? '244,247,255' : '15,21,32';
    var inputRgb = isLight ? '255,255,255' : '10,15,23';
    var solidAlpha = Math.max(0.62, Math.min(0.92, alpha + 0.28)).toFixed(3);
    var inputAlpha = (isLight ? Math.max(0.55, alpha + 0.16) : Math.max(0.34, alpha + 0.08)).toFixed(3);

    var rad = Math.max(4, Math.min(36, Math.round(Number(g.cornerRoundness ?? 22))));
    var borderAlpha = ((Math.max(0, Math.min(100, Number(g.borderIntensity ?? 58))) / 100) * (isLight ? 0.58 : 0.42)).toFixed(3);
    var specAlpha = ((Math.max(0, Math.min(100, Number(g.highlightBrightness ?? 64))) / 100) * (isLight ? 0.72 : 0.46)).toFixed(3);
    var reflAlpha = ((Math.max(0, Math.min(100, Number(g.reflectionIntensity ?? 68))) / 100) * (isLight ? 0.36 : 0.24)).toFixed(3);
    var sh = Math.max(0, Math.min(100, Number(g.shadowIntensity ?? 58))) / 100;
    var hlRgb = hexRgb(g.highlightColor, '255,255,255');
    var speed = g.animationSpeed === 'slow' ? '0.52s' : (g.animationSpeed === 'fast' ? '0.16s' : '0.30s');

    st.setProperty('--lg-blur', blurPx + 'px');
    st.setProperty('--lg-blur-mob', Math.min(blurPx, 15) + 'px');
    st.setProperty('--lg-saturate', Math.round(130 + k * 65) + '%');
    st.setProperty('--lg-radius', rad + 'px');
    st.setProperty('--lg-radius-sm', Math.max(6, Math.round(rad * 0.6)) + 'px');
    st.setProperty('--lg-hl-rgb', hlRgb);
    st.setProperty('--lg-surface', 'rgba(' + tintRgb + ',' + alpha.toFixed(3) + ')');
    st.setProperty('--lg-surface-2', 'rgba(' + tintRgb + ',' + Math.min(0.84, alpha + 0.09).toFixed(3) + ')');
    st.setProperty('--lg-surface-solid', 'rgba(' + solidRgb + ',' + solidAlpha + ')');
    st.setProperty('--lg-input-bg', 'rgba(' + inputRgb + ',' + inputAlpha + ')');
    st.setProperty('--lg-border', 'rgba(' + (isLight ? '255,255,255' : hlRgb) + ',' + borderAlpha + ')');
    st.setProperty('--lg-spec', specAlpha);
    st.setProperty('--lg-refl', reflAlpha);
    st.setProperty('--lg-shadow', '0 ' + Math.round(10 + sh * 22) + 'px ' + Math.round(24 + sh * 44) + 'px rgba(0,0,0,' + (0.14 + sh * 0.42).toFixed(3) + ')');
    st.setProperty('--lg-shadow-hover', '0 ' + Math.round(14 + sh * 26) + 'px ' + Math.round(32 + sh * 52) + 'px rgba(0,0,0,' + (0.20 + sh * 0.46).toFixed(3) + ')');
    st.setProperty('--lg-speed', speed);

    rootEl.setAttribute('data-glass-preset', g.preset || 'dark');
    rootEl.classList.toggle('lg-anim-on', !!g.animationsEnabled);
    rootEl.classList.toggle('lg-hover-on', !!g.animationsEnabled && !!g.hoverEffects);
    rootEl.classList.toggle('lg-float-on', !!g.animationsEnabled && !!g.floatingEffects);
    rootEl.classList.toggle('lg-refl-on', !!g.animationsEnabled && !!g.reflectionMovement);

    if (opts.preview || !(MK.customer && MK.customer.accent)) {
      if (g.accentColor && /^#[0-9a-f]{6}$/i.test(g.accentColor)) MK.applyAccent(g.accentColor);
    }
  };
  MK.setFavicon = function (url) {
    var l = document.querySelector('link[rel="icon"]'); if (!l) { l = document.createElement('link'); l.rel = 'icon'; document.head.appendChild(l); }
    l.href = url || '/img/favicon.svg';
  };

  /* ---------- shopping cart (localStorage) ---------- */
  function readCart() {
    try {
      var raw = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw.filter(function (x) { return x && Number.isInteger(x.productId) && Number.isInteger(x.quantity) && x.quantity > 0; }).slice(0, 20);
    } catch (_) { return []; }
  }
  function writeCart(list) {
    try { localStorage.setItem(CART_KEY, JSON.stringify(list)); } catch (_) {}
    syncCartBadge();
  }
  function syncCartBadge() {
    var count = MK.cart.count();
    document.querySelectorAll('.cart-count, .cart-inline-count').forEach(function (el) { el.textContent = String(count); });
  }
  MK.cart = {
    items: readCart,
    count: function () { return readCart().reduce(function (a, b) { return a + b.quantity; }, 0); },
    add: function (product, qty) {
      qty = Math.max(1, Math.min(10, parseInt(qty || 1, 10) || 1));
      var list = readCart();
      var found = list.find(function (x) { return x.productId === product.id; });
      if (found) found.quantity = Math.min(10, found.quantity + qty);
      else if (list.length >= 20) { MK.toast('Cart is full (max 20 items)'); return false; }
      else list.push({ productId: product.id, quantity: qty });
      writeCart(list);
      MK.toast('Added ' + product.name + ' to cart ✓');
      return true;
    },
    setQty: function (productId, qty) {
      var list = readCart();
      if (qty <= 0) list = list.filter(function (x) { return x.productId !== productId; });
      else list = list.map(function (x) { return x.productId === productId ? { productId: productId, quantity: Math.min(10, qty) } : x; });
      writeCart(list);
    },
    remove: function (productId) { writeCart(readCart().filter(function (x) { return x.productId !== productId; })); },
    clear: function () { writeCart([]); },
  };

  MK.couponBox = function (getItemsFn, onUpdate) {
    var h = MK.h;
    var applied = null;
    var busy = false;
    var inp = h('input', { type: 'text', placeholder: 'Enter coupon code', maxlength: 40, autocomplete: 'off', 'aria-label': 'Coupon code' });
    inp.addEventListener('input', function () { inp.value = inp.value.toUpperCase(); });
    var applyBtn = h('button', { class: 'btn ghost sm', type: 'button', text: 'Apply' });
    var removeBtn = h('button', { class: 'btn ghost sm', type: 'button', text: 'Remove', style: { display: 'none' } });
    var feedback = h('div');

    function syncButtons() {
      if (applied) {
        inp.value = applied.code;
        inp.readOnly = true;
        applyBtn.style.display = 'none';
        removeBtn.style.display = '';
      } else {
        inp.readOnly = false;
        applyBtn.style.display = '';
        removeBtn.style.display = 'none';
      }
    }

    function runPreview(codeStr, silentEmpty) {
      var code = String(codeStr || '').trim().toUpperCase();
      if (!code) {
        if (!silentEmpty) MK.clear(feedback).appendChild(h('div', { class: 'alert bad', text: 'Enter a coupon code.' }));
        return Promise.resolve(null);
      }
      var items = getItemsFn() || [];
      if (!items.length) return Promise.resolve(null);
      if (busy) return Promise.resolve(applied);
      busy = true;
      applyBtn.disabled = true;
      applyBtn.textContent = 'Checking…';
      return MK.post('/api/store/coupon/preview', { code: code, items: items }).then(function (res) {
        busy = false;
        applyBtn.disabled = false;
        applyBtn.textContent = 'Apply';
        applied = res;
        syncButtons();
        var tag = res.discountType === 'PERCENT' ? res.discountValue + '% off' : MK.money(res.discountPaise) + ' off';
        MK.clear(feedback).appendChild(h('div', { class: 'alert good', text: 'Coupon ' + res.code + ' applied (' + tag + ', saving ' + MK.money(res.discountPaise) + ')' }));
        if (onUpdate) onUpdate(applied);
        return applied;
      }).catch(function (e) {
        busy = false;
        applyBtn.disabled = false;
        applyBtn.textContent = 'Apply';
        applied = null;
        syncButtons();
        MK.clear(feedback).appendChild(h('div', { class: 'alert bad', text: e.message || 'Invalid coupon code' }));
        if (onUpdate) onUpdate(null);
        return null;
      });
    }

    applyBtn.addEventListener('click', function () { runPreview(inp.value, false); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); runPreview(inp.value, false); } });
    removeBtn.addEventListener('click', function () {
      applied = null;
      inp.value = '';
      MK.clear(feedback);
      syncButtons();
      if (onUpdate) onUpdate(null);
    });

    var el = h('div', { class: 'coupon-box' },
      h('div', { class: 'coupon-row' }, inp, applyBtn, removeBtn),
      feedback
    );

    return {
      el: el,
      code: function () { return applied ? applied.code : ''; },
      preview: function () { return applied; },
      refresh: function () { if (applied) return runPreview(applied.code, true); return Promise.resolve(null); },
      clear: function () {
        applied = null;
        inp.value = '';
        MK.clear(feedback);
        syncButtons();
      },
    };
  };

  MK.openCart = function () {
    var h = MK.h;
    var body = h('div', { class: 'stack' });
    var msg = h('div');
    var key = MK.uuid();
    var busy = false;
    var modal;
    var curValid = [];
    var subtotalPaise = 0;

    var couponBox = MK.couponBox(function () {
      return curValid.map(function (v) { return { productId: v.product.id, quantity: v.quantity }; });
    }, function () {
      renderTotalsAndActions();
    });

    var subtotalWrap = h('div', { class: 'checkout-row', style: { display: 'none' } });
    var discountWrap = h('div', { class: 'checkout-row', style: { display: 'none' } });
    var totalWrap = h('div', { class: 'checkout-total' });
    var actions = h('div', { class: 'cart-actions' });

    function renderTotalsAndActions() {
      var prev = couponBox.preview();
      var discountPaise = prev && prev.subtotalPaise === subtotalPaise ? prev.discountPaise : 0;
      var finalPaise = Math.max(0, subtotalPaise - discountPaise);

      MK.clear(subtotalWrap);
      MK.clear(discountWrap);
      if (discountPaise > 0) {
        subtotalWrap.style.display = '';
        subtotalWrap.appendChild(h('span', { class: 'label', text: 'Subtotal' }));
        subtotalWrap.appendChild(h('span', { text: MK.money(subtotalPaise) }));
        discountWrap.style.display = '';
        discountWrap.appendChild(h('span', { class: 'label', text: 'Coupon (' + prev.code + ')' }));
        discountWrap.appendChild(h('span', { class: 'pos', text: '−' + MK.money(discountPaise) }));
      } else {
        subtotalWrap.style.display = 'none';
        discountWrap.style.display = 'none';
      }

      MK.clear(totalWrap);
      totalWrap.appendChild(h('span', { class: 'label', text: discountPaise > 0 ? 'Final Total' : 'Cart Total' }));
      totalWrap.appendChild(h('b', { text: MK.money(finalPaise) }));
      totalWrap.appendChild(h('span', { text: 'INR' }));

      MK.clear(actions);
      var s = MK.store;
      var c = MK.customer;
      if (!c) {
        actions.appendChild(h('a', { class: 'btn', href: '/login', text: 'Sign in to checkout' }));
      } else if (!c.minecraft) {
        actions.appendChild(h('p', { class: 'checkout-note', text: 'Verify your Minecraft username first so rewards deliver to the right player.' }));
        actions.appendChild(h('a', { class: 'btn', href: '/account#profile', text: 'Verify Minecraft account' }));
      } else if (!s.serverConnected) {
        actions.appendChild(h('button', { class: 'btn', type: 'button', disabled: true, text: 'Checkout paused — server plugin offline' }));
      } else if (s.paymentsBlocked) {
        actions.appendChild(h('button', { class: 'btn', type: 'button', disabled: true, text: 'Store temporarily paused' }));
      } else if (c.balancePaise < finalPaise) {
        actions.appendChild(h('p', { class: 'checkout-note', text: 'Wallet balance: ' + MK.money(c.balancePaise) + ' · Need ' + MK.money(finalPaise - c.balancePaise) + ' more.' }));
        actions.appendChild(h('a', { class: 'btn', href: '/account#wallet', text: 'Add funds to wallet' }));
      } else {
        actions.appendChild(h('p', { class: 'checkout-note', text: 'Delivering to verified Minecraft account: ' + c.minecraft.username }));
        var buyBtn = h('button', { class: 'btn', type: 'button', text: 'Checkout with Wallet · ' + MK.money(finalPaise) });
        buyBtn.addEventListener('click', function () {
          if (busy) return;
          busy = true; buyBtn.disabled = true; buyBtn.textContent = 'Processing order…'; MK.clear(msg);
          MK.post('/api/store/cart-purchase', {
            items: curValid.map(function (v) { return { productId: v.product.id, quantity: v.quantity }; }),
            idempotencyKey: key,
            couponCode: couponBox.code() || undefined,
          }).then(function (r) {
            c.balancePaise = r.balancePaise;
            MK.cart.clear();
            MK.renderHeader(MK.activeSection);
            MK.clear(body).appendChild(h('div', { class: 'stack' },
              h('div', { class: 'alert good', text: r.orders.length + ' order(s) placed successfully ✓' }),
              r.discountPaise > 0 ? h('p', { class: 'muted small', text: 'Coupon ' + r.couponCode + ' saved ' + MK.money(r.discountPaise) + ' · Total paid: ' + MK.money(r.totalPaise) }) : null,
              h('p', { class: 'muted', text: 'Orders ' + r.orders.map(function (o) { return o.id; }).join(', ') + ' are queued for delivery to ' + c.minecraft.username + '.' }),
              h('div', { class: 'checkout-actions' },
                h('a', { class: 'btn', href: '/account#orders', text: 'Track my deliveries' }),
                h('button', { class: 'btn ghost', type: 'button', text: 'Keep browsing', onclick: function () { modal.close(); } }))));
          }).catch(function (e) {
            busy = false; buyBtn.disabled = false; buyBtn.textContent = 'Checkout with Wallet · ' + MK.money(finalPaise);
            MK.clear(msg).appendChild(h('div', { class: 'alert bad', text: e.message }));
          });
        });
        actions.appendChild(buyBtn);
      }

      actions.appendChild(h('button', { class: 'btn ghost sm', type: 'button', text: 'Clear cart', onclick: function () { MK.cart.clear(); couponBox.clear(); paint(); } }));
    }

    function paint() {
      MK.clear(body);
      var catalog = (MK.catalog && MK.catalog.products) || [];
      var byId = {};
      catalog.forEach(function (p) { byId[p.id] = p; });
      var raw = MK.cart.items();
      var valid = [];
      var removed = 0;
      raw.forEach(function (it) {
        var p = byId[it.productId];
        if (p) valid.push({ product: p, quantity: it.quantity });
        else removed++;
      });
      if (removed) {
        writeCart(valid.map(function (v) { return { productId: v.product.id, quantity: v.quantity }; }));
      }
      curValid = valid;
      if (!valid.length) {
        body.appendChild(h('div', { class: 'cart-empty', text: 'Your cart is empty. Browse ranks, crate keys, and bundles to add items.' }));
        body.appendChild(h('div', { class: 'checkout-actions' }, h('a', {
          class: 'btn',
          href: '/store',
          text: 'Browse Store',
          onclick: function (e) { if (MK.onNavigate) { e.preventDefault(); modal.close(); MK.onNavigate('store'); } },
        })));
        return;
      }

      subtotalPaise = 0;
      var listEl = h('div', { class: 'cart-list' });
      valid.forEach(function (entry) {
        var p = entry.product;
        var linePaise = p.pricePaise * entry.quantity;
        subtotalPaise += linePaise;
        var thumbSrc = p.image || (/crate|key/i.test(p.name) ? '/img/crate-chest.jpg' : '/img/mango-emblem.jpg');
        var row = h('div', { class: 'cart-row' },
          h('img', { class: 'cart-thumb', alt: '', src: thumbSrc }),
          h('div', { class: 'cart-info' },
            h('b', { text: p.name }),
            h('span', { text: MK.money(p.pricePaise) + ' each' })),
          h('div', { class: 'cart-side' },
            h('div', { class: 'cart-qty' },
              h('button', { type: 'button', 'aria-label': 'Decrease quantity', text: '−', onclick: function () { MK.cart.setQty(p.id, entry.quantity - 1); key = MK.uuid(); paint(); } }),
              h('output', { text: String(entry.quantity) }),
              h('button', { type: 'button', 'aria-label': 'Increase quantity', text: '+', disabled: entry.quantity >= 10, onclick: function () { MK.cart.setQty(p.id, entry.quantity + 1); key = MK.uuid(); paint(); } })),
            h('span', { class: 'cart-line', text: MK.money(linePaise) }),
            h('button', { class: 'cart-remove', type: 'button', text: 'Remove', onclick: function () { MK.cart.remove(p.id); key = MK.uuid(); paint(); } })));
        listEl.appendChild(row);
      });

      body.appendChild(listEl);
      body.appendChild(couponBox.el);
      body.appendChild(subtotalWrap);
      body.appendChild(discountWrap);
      body.appendChild(totalWrap);
      body.appendChild(msg);
      body.appendChild(actions);

      renderTotalsAndActions();
      if (couponBox.code()) couponBox.refresh();
    }

    paint();
    modal = MK.modal('Shopping Cart', body);
  };

  /* ---------- shell: header / footer ---------- */
  var COMMUNITY_LINKS = [
    ['vote', '/vote', 'Vote'],
    ['leaderboard', '/leaderboard', 'Leaderboard'],
    ['news', '/news', 'News & Updates'],
    ['rules', '/rules', 'Server Rules'],
    ['staff', '/staff', 'Staff Team'],
    ['discord', '/discord', 'Discord Community'],
  ];
  var PRIMARY_LINKS = [
    ['home', '/', 'Home'],
    ['store', '/store', 'Store'],
    ['ranks', '/ranks', 'Ranks'],
    ['crates', '/crates', 'Crates & Keys'],
  ];

  function navLink(sec, href, label, active, closeFn) {
    return MK.h('a', {
      href: href,
      'aria-current': active === sec ? 'page' : null,
      text: label,
      onclick: function (e) {
        if (MK.onNavigate) {
          e.preventDefault();
          if (closeFn) closeFn();
          MK.onNavigate(sec);
        }
      },
    });
  }

  function brandNode(store) {
    var a = MK.h('a', {
      class: 'brand',
      href: '/',
      'aria-label': 'MANGO SMP Home',
      onclick: function (e) { if (MK.onNavigate) { e.preventDefault(); MK.onNavigate('home'); } },
    });
    var src = store.logo || store.icon || '/img/mango-emblem.jpg';
    var img = MK.h('img', { class: 'logo', alt: '', src: src });
    img.addEventListener('error', function () {
      img.replaceWith(MK.h('span', { class: 'logo-fallback', text: (store.name || 'M').charAt(0).toUpperCase() }));
    });
    a.appendChild(img);
    a.appendChild(MK.h('span', { id: 'brandName', text: store.name }));
    return a;
  }

  MK.renderHeader = function (active) {
    MK.activeSection = active || MK.activeSection || 'home';
    var s = MK.store, c = MK.customer, host = MK.$('app-header');
    if (!host || !s) return;

    var drawerOpen = false;
    var dropOpen = false;
    var drawer = MK.h('div', { class: 'mobile-drawer', id: 'mobileNavDrawer' });
    var dropMenu = MK.h('div', { class: 'nav-drop-menu', hidden: true });
    var dropBtn = MK.h('button', {
      class: 'nav-drop-btn',
      type: 'button',
      'aria-expanded': 'false',
      'aria-current': COMMUNITY_LINKS.some(function (x) { return x[0] === active; }) ? 'page' : null,
      onclick: function (e) {
        e.stopPropagation();
        dropOpen = !dropOpen;
        dropMenu.hidden = !dropOpen;
        dropBtn.setAttribute('aria-expanded', dropOpen ? 'true' : 'false');
      },
    }, 'Community ▾');

    var closeDrop = function () { dropOpen = false; dropMenu.hidden = true; dropBtn.setAttribute('aria-expanded', 'false'); };
    var closeDrawer = function () { drawerOpen = false; drawer.classList.remove('open'); };

    COMMUNITY_LINKS.forEach(function (it) { dropMenu.appendChild(navLink(it[0], it[1], it[2], active, closeDrop)); });
    document.addEventListener('click', closeDrop);

    var nav = MK.h('nav', { class: 'top-nav', 'aria-label': 'Main' },
      PRIMARY_LINKS.map(function (it) { return navLink(it[0], it[1], it[2], active); }),
      MK.h('div', { class: 'nav-drop' }, dropBtn, dropMenu),
      c ? MK.h('a', { href: '/account', 'aria-current': active === 'account' ? 'page' : null, text: 'Account' }) : null
    );

    var tools = MK.h('div', { class: 'top-tools' });
    if (s.mcHost) {
      var ip = s.mcHost + (s.mcPort && s.mcPort !== 25565 ? ':' + s.mcPort : '');
      var dotCls = 'status-dot';
      if (MK.serverStatus && MK.serverStatus.configured) {
        var isUp = (MK.serverStatus.java && MK.serverStatus.java.online) || (MK.serverStatus.bedrock && MK.serverStatus.bedrock.online);
        dotCls += isUp ? ' online' : ' offline';
      }
      tools.appendChild(MK.h('button', { class: 'mini-copy', type: 'button', title: 'Copy Java IP', onclick: function () { MK.copy(ip, 'Server IP copied'); } },
        MK.h('span', { class: dotCls }),
        MK.h('span', { text: ip }),
        MK.h('b', { text: 'Copy' })));
    }

    tools.appendChild(MK.h('button', { class: 'cart-btn', type: 'button', 'aria-label': 'Open shopping cart', onclick: function () { MK.openCart(); } },
      MK.h('span', { text: 'Cart' }),
      MK.h('span', { class: 'cart-count', text: String(MK.cart.count()) })));

    if (c) {
      var animOn = c.animationEnabled !== false;
      tools.appendChild(MK.h('button', {
        class: 'btn ghost sm',
        id: 'headerAnimToggle',
        type: 'button',
        title: 'Toggle background animation for your account',
        text: animOn ? 'Anim: ON' : 'Anim: OFF',
        onclick: function () { MK.setAnimationEnabled(!(MK.customer && MK.customer.animationEnabled !== false)); },
      }));
      tools.appendChild(MK.h('a', { class: 'wallet-chip', href: '/account#wallet', title: 'Wallet balance', text: MK.money(c.balancePaise) }));
      var name = c.minecraft ? c.minecraft.username : (c.discord && (c.discord.name || c.discord.username)) || 'Account';
      var head = c.minecraft ? MK.h('img', { class: 'user-head', alt: '', src: MK.mcHead(c.minecraft.username) }) : (c.discord && c.discord.avatar ? MK.h('img', { class: 'user-head', alt: '', src: c.discord.avatar }) : null);
      tools.appendChild(MK.h('a', { class: 'user-chip', href: '/account', 'aria-label': 'My account' }, head, MK.h('span', { text: name })));
    } else {
      tools.appendChild(MK.h('a', { class: 'user-chip', href: '/login' }, MK.h('span', { text: 'Sign in' })));
    }

    var toggle = MK.h('button', {
      class: 'mobile-toggle',
      type: 'button',
      'aria-label': 'Menu',
      text: '☰',
      onclick: function () { drawerOpen = !drawerOpen; drawer.classList.toggle('open', drawerOpen); },
    });
    tools.appendChild(toggle);

    var allLinks = PRIMARY_LINKS.concat(COMMUNITY_LINKS);
    var grid = MK.h('div', { class: 'mobile-drawer-grid' },
      allLinks.map(function (it) { return navLink(it[0], it[1], it[2], active, closeDrawer); }),
      MK.h('a', { href: c ? '/account' : '/login', text: c ? 'Player Account' : 'Sign In' }),
      MK.h('a', { href: '/admin', text: 'Admin Dashboard' })
    );
    drawer.appendChild(grid);
    if (c) {
      var mobAnimBtn = MK.h('button', {
        class: 'btn ghost sm',
        type: 'button',
        text: c.animationEnabled !== false ? 'Background Animation: ON (Tap to turn OFF)' : 'Background Animation: OFF (Tap to turn ON)',
        onclick: function () {
          MK.setAnimationEnabled(!(MK.customer && MK.customer.animationEnabled !== false)).then(function (on) {
            mobAnimBtn.textContent = on ? 'Background Animation: ON (Tap to turn OFF)' : 'Background Animation: OFF (Tap to turn ON)';
          });
        },
      });
      drawer.appendChild(mobAnimBtn);
    }
    if (s.mcHost) {
      var ipMob = s.mcHost + (s.mcPort && s.mcPort !== 25565 ? ':' + s.mcPort : '');
      drawer.appendChild(MK.h('button', { class: 'btn ghost sm', type: 'button', text: 'Copy IP: ' + ipMob, onclick: function () { MK.copy(ipMob, 'Server IP copied'); } }));
    }

    var header = MK.h('header', { class: 'top' }, brandNode(s), nav, tools);
    var wrap = MK.h('div', null, header, drawer);
    MK.clear(host).appendChild(wrap);
  };

  MK.renderFooter = function () {
    var s = MK.store, host = MK.$('app-footer'); if (!host) return;
    var links = MK.h('nav', { class: 'footer-links', 'aria-label': 'Footer' },
      s && s.discordInvite ? MK.h('a', { href: s.discordInvite, target: '_blank', rel: 'noopener noreferrer', text: 'Discord' }) : null,
      s && s.website ? MK.h('a', { href: s.website, target: '_blank', rel: 'noopener noreferrer', text: 'Website' }) : null,
      navLink('store', '/store', 'Store'),
      navLink('ranks', '/ranks', 'Ranks'),
      navLink('crates', '/crates', 'Crates & Keys'),
      navLink('vote', '/vote', 'Vote'),
      navLink('rules', '/rules', 'Rules'),
      navLink('staff', '/staff', 'Staff'),
      MK.h('a', { href: '/account', text: 'Account' })
    );
    var footer = MK.h('footer', { class: 'site-footer' }, MK.h('div', { class: 'footer-inner' },
      MK.h('div', { class: 'footer-brand' },
        MK.h('p', { class: 'footer-kicker', text: 'Java & Bedrock Survival Multiplayer' }),
        MK.h('h2', { class: 'footer-name', text: (s && s.name) || 'MANGO SMP' }),
        MK.h('p', { class: 'footer-note', text: (s && s.description) || 'Official webstore & community hub. Automatic in-game delivery for verified players.' })),
      MK.h('div', { class: 'footer-meta' }, links,
        MK.h('p', { class: 'footer-copy', id: 'copyrightLink', text: '© All rights reserved by @Mango SMP' })))) ;
    MK.clear(host).appendChild(footer);
  };

  /* ---------- global background ---------- */
  function safeMediaUrl(u) {
    if (!u) return null;
    if (/^(\/uploads\/|\/img\/)[A-Za-z0-9_.-]+$/.test(u)) return u;
    return MK.safeHref(u, 'https');
  }

  MK.renderBackgroundLayer = function (host, bg, animOn) {
    bg = bg || { type: 'animated', url: '', opacity: 55, blur: 0, overlay: 45, position: 'center center', loop: true };
    MK.clear(host);
    var op = (Number.isFinite(Number(bg.opacity)) ? Number(bg.opacity) : 55) / 100;
    var blur = Number.isFinite(Number(bg.blur)) ? Number(bg.blur) : 0;
    var ov = (Number.isFinite(Number(bg.overlay)) ? Number(bg.overlay) : 45) / 100;
    var pos = bg.position || 'center center';
    var url = safeMediaUrl(bg.url);

    if (bg.type === 'video' && url) {
      var vid = MK.h('video', {
        class: 'global-bg-video',
        src: url,
        muted: true,
        playsinline: true,
        preload: 'metadata',
        loop: bg.loop !== false ? true : null,
        autoplay: animOn ? true : null,
        style: {
          opacity: String(op),
          filter: blur ? 'blur(' + blur + 'px)' : 'none',
          'object-position': pos,
        },
      });
      vid.muted = true;
      vid.playsInline = true;
      if (animOn) {
        var p = vid.play();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } else {
        vid.pause();
      }
      vid.addEventListener('error', function () { vid.remove(); });
      host.appendChild(vid);
    } else if (bg.type === 'image' && url) {
      host.appendChild(MK.h('div', {
        class: 'global-bg-media',
        style: {
          'background-image': 'url("' + url.replace(/"/g, '%22') + '")',
          'background-position': pos,
          opacity: String(op),
          filter: blur ? 'blur(' + blur + 'px)' : 'none',
        },
      }));
    } else {
      var embers = [];
      for (var i = 0; i < 14; i++) {
        embers.push(MK.h('span', {
          class: 'global-bg-ember' + (i % 3 === 0 ? ' alt' : ''),
          style: {
            left: ((i * 7 + 4) % 94) + '%',
            'animation-delay': (-i * 1.1) + 's',
            'animation-duration': (11 + (i % 5) * 2) + 's',
          },
        }));
      }
      host.appendChild(MK.h('div', {
        class: 'global-bg-animated',
        style: {
          opacity: String(op),
          filter: blur ? 'blur(' + blur + 'px)' : 'none',
          'transform-origin': pos,
        },
      },
      MK.h('div', { class: 'global-bg-aurora a1' }),
      MK.h('div', { class: 'global-bg-aurora a2' }),
      MK.h('div', { class: 'global-bg-embers' }, embers)));
    }

    host.appendChild(MK.h('div', {
      class: 'global-bg-overlay',
      style: { background: 'rgba(5, 7, 11, ' + ov + ')' },
    }));
  };

  MK.applyBackground = function () {
    var animOn = MK.customer ? MK.customer.animationEnabled !== false : true;
    document.documentElement.classList.toggle('bg-anim-off', !animOn);
    var host = MK.$('globalBgLayer');
    if (!host) {
      host = MK.h('div', { id: 'globalBgLayer', class: 'global-bg', 'aria-hidden': 'true' });
      document.body.insertBefore(host, document.body.firstChild);
    }
    MK.renderBackgroundLayer(host, MK.store && MK.store.background, animOn);
    var btn = MK.$('headerAnimToggle');
    if (btn) btn.textContent = animOn ? 'Anim: ON' : 'Anim: OFF';
  };

  MK.setAnimationEnabled = function (enabled) {
    if (!MK.customer) return Promise.reject(new Error('Please log in to customize animation settings.'));
    return MK.put('/api/me/animation', { enabled: !!enabled }).then(function (r) {
      MK.customer.animationEnabled = !!r.animationEnabled;
      MK.applyBackground();
      MK.toast(MK.customer.animationEnabled ? 'Background animation enabled ✓' : 'Background animation disabled for your account ✓');
      return MK.customer.animationEnabled;
    }).catch(function (e) { MK.toast(e.message); throw e; });
  };

  /* ---------- modal ---------- */
  MK.modal = function (title, body, opts) {
    opts = opts || {};
    var close = function () { ov.remove(); document.removeEventListener('keydown', esc); if (opts.onClose) opts.onClose(); };
    var esc = function (e) { if (e.key === 'Escape') close(); };
    var ov = MK.h('div', { class: 'checkout' }, MK.h('div', { class: 'checkout-panel' + (opts.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' },
      MK.h('div', { class: 'checkout-head' }, MK.h('h2', { text: title }), MK.h('button', { class: 'checkout-close', type: 'button', 'aria-label': 'Close', onclick: close, text: '✕' })), body));
    ov.addEventListener('mousedown', function (e) { if (e.target === ov) close(); });
    document.addEventListener('keydown', esc); document.body.appendChild(ov);
    return { close: close, el: ov };
  };

  /* ---------- Minecraft login / link widget ---------- */
  MK.mcChallenge = function (host, onDone) {
    var input = MK.h('input', { type: 'text', maxlength: 16, placeholder: 'Your Minecraft username', autocomplete: 'off', spellcheck: 'false' });
    var out = MK.h('div'); var timer = null, poll = null;
    var go = MK.h('button', { class: 'btn', type: 'button', text: 'Get login command' });
    function stop() { clearInterval(timer); clearInterval(poll); }
    function start() {
      var u = input.value.trim(); go.disabled = true; MK.clear(out);
      MK.post('/api/auth/minecraft/start', { username: u }).then(function (ch) {
        var left = MK.h('span', { class: 'muted small' });
        var tick = function () { var s = Math.max(0, Math.floor((ch.expiresAt - Date.now()) / 1000)); left.textContent = 'Expires in ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); if (!s) { stop(); MK.clear(out).appendChild(MK.h('div', { class: 'alert warn', text: 'The command expired. Request a new one.' })); } };
        tick(); timer = setInterval(tick, 1000);
        MK.clear(out).appendChild(MK.h('div', { class: 'stack' },
          MK.h('p', { class: 'muted', text: 'Join the Minecraft server and run this command in chat:' }),
          MK.h('div', { class: 'cmd' }, MK.h('code', { text: ch.command }), MK.h('button', { class: 'btn ghost sm', type: 'button', text: 'Copy', onclick: function () { MK.copy(ch.command, 'Command copied'); } })),
          MK.h('p', { class: 'small muted', text: 'Waiting for the server to confirm… this page continues automatically.' }), left));
        poll = setInterval(function () {
          MK.get('/api/auth/minecraft/status?id=' + ch.id).then(function (s) {
            if (s.csrf) MK.csrf = s.csrf;
            if (s.status === 'COMPLETED') { stop(); MK.clear(out).appendChild(MK.h('div', { class: 'alert good', text: 'Verified! ✓' })); if (s.twoFactor) { location.href = '/login'; return; } onDone(); }
            else if (s.status === 'FAILED' || s.status === 'EXPIRED') { stop(); MK.clear(out).appendChild(MK.h('div', { class: 'alert bad', text: s.reason === 'claimed' ? 'That Minecraft account belongs to another customer.' : 'This login request is no longer valid. Try again.' })); }
          }).catch(function () {});
        }, 2500);
      }).catch(function (e) { MK.clear(out).appendChild(MK.h('div', { class: 'alert bad', text: e.message })); }).then(function () { go.disabled = false; });
    }
    go.addEventListener('click', function () { stop(); start(); });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { stop(); start(); } });
    MK.add(host, MK.h('div', { class: 'stack' }, MK.h('div', { class: 'field' }, MK.h('label', { text: 'Minecraft username' }), input), go, out));
  };

  /* ---------- boot ---------- */
  MK.init = function (active, opts) {
    opts = opts || {};
    return MK.get('/api/session').then(function (s) {
      MK.csrf = s.csrf; MK.customer = s.customer; MK.twoFactorPending = s.twoFactorPending; MK.isAdmin = !!s.isAdmin;
      return MK.get('/api/store');
    }).then(function (d) {
      MK.store = d.store; MK.catalog = d;
      document.title = (opts.title ? opts.title + ' – ' : '') + d.store.name;
      MK.setFavicon(d.store.favicon || d.store.icon);
      MK.applyTheme(); MK.applyGlassTheme(d.store && d.store.glassTheme); MK.applyBackground(); MK.renderHeader(active); MK.renderFooter();
      return d;
    }).catch(function (e) {
      if (e.status === 503 && e.code === 'not_configured') { location.href = '/setup'; return; }
      var m = MK.$('main'); if (m) MK.add(MK.clear(m), MK.h('div', { class: 'wrap' }, MK.h('div', { class: 'alert bad', text: 'Could not load the store: ' + e.message })));
    });
  };
})();
