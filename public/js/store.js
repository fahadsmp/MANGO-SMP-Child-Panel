(function () {
  'use strict';
  var h = MK.h;
  var D = null;       // /api/store payload
  var C = null;       // /api/community payload
  var C_ERR = null;
  var S_ERR = null;
  var cat = 'all';
  var searchQ = '';
  var sortMode = 'default';
  var newsCat = 'all';
  var ruleCat = 'all';
  var ruleQuery = '';
  var root;

  var SECTION_PATHS = {
    home: '/',
    store: '/store',
    ranks: '/ranks',
    crates: '/crates',
    vote: '/vote',
    leaderboard: '/leaderboard',
    news: '/news',
    rules: '/rules',
    staff: '/staff',
    discord: '/discord',
  };
  var SECTION_TITLES = {
    home: '',
    store: 'Store',
    ranks: 'Ranks',
    crates: 'Crates & Keys',
    vote: 'Vote',
    leaderboard: 'Leaderboard',
    news: 'News & Updates',
    rules: 'Server Rules',
    staff: 'Staff Team',
    discord: 'Discord Community',
  };

  function sectionFromPath() {
    var p = location.pathname.replace(/\/+$/, '') || '/';
    var keys = Object.keys(SECTION_PATHS);
    for (var i = 0; i < keys.length; i++) {
      if (SECTION_PATHS[keys[i]] === p) return keys[i];
    }
    return 'home';
  }

  function colourOf(p) { return p.colour || D.store.defaultColour; }
  function categoryName(id) {
    if (!id || !D) return '';
    var c = D.categories.find(function (x) { return x.id === id; });
    return c ? c.name : '';
  }
  function isCrateProduct(p) {
    return /crate|key/i.test(categoryName(p.categoryId) + ' ' + p.name);
  }
  function isRankProduct(p) {
    return /rank|vip|mvp|elite|legend|pro|hero|knight|mango/i.test(categoryName(p.categoryId) + ' ' + p.name) && !isCrateProduct(p);
  }

  /* ---------- product detail & instant checkout ---------- */
  function openDetail(p) {
    var c1 = colourOf(p);
    var qty = 1;
    var qtyOut = h('output', { text: '1' });
    var total = h('b', { text: MK.money(p.pricePaise) });
    var thumb = p.image || (isCrateProduct(p) ? '/img/crate-chest.jpg' : '/img/mango-emblem.jpg');
    var list = p.isBundle && p.rewards.length ? p.rewards : p.perks;
    var m;

    function syncQty(d) {
      var n = qty + d;
      if (n < 1 || n > 10) return;
      qty = n;
      qtyOut.textContent = String(qty);
      total.textContent = MK.money(p.pricePaise * qty);
    }

    var body = h('div', { class: 'stack' },
      h('div', { class: 'checkout-item', style: { '--c': c1.accent } },
        h('img', { class: 'checkout-thumb', alt: '', src: thumb }),
        h('div', { class: 'checkout-info' },
          h('b', { text: p.name }),
          h('span', { text: (categoryName(p.categoryId) || 'Store Item') + ' · Java & Bedrock Compatible' }))),
      p.tagline ? h('p', { class: 'lead', style: { 'font-size': '1rem' }, text: p.tagline }) : null,
      p.description ? h('p', { class: 'muted', style: { 'white-space': 'pre-wrap' }, text: p.description }) : null,
      list.length ? h('div', { class: 'panel stack', style: { padding: '14px 16px' } },
        h('span', { class: 'muted small', text: p.isBundle ? 'INCLUDED BUNDLE REWARDS' : 'INCLUDED PERKS' }),
        h('ul', { class: p.isBundle ? 'bundle-list' : 'shop-perks', style: { '--c': c1.accent, margin: '0' } },
          list.map(function (t) { return h('li', { text: t }); }))) : null,
      h('div', { class: 'checkout-row' },
        h('span', { class: 'label', text: 'Quantity' }),
        h('div', { class: 'checkout-qty' },
          h('button', { type: 'button', text: '−', onclick: function () { syncQty(-1); } }),
          qtyOut,
          h('button', { type: 'button', text: '+', onclick: function () { syncQty(1); } }))),
      h('div', { class: 'checkout-total' },
        h('span', { class: 'label', text: 'Subtotal' }),
        total,
        h('span', { text: 'INR' })),
      h('div', { class: 'grid2' },
        h('button', { class: 'btn ghost', type: 'button', text: 'Add to Cart', onclick: function () { MK.cart.add(p, qty); m.close(); } }),
        h('button', { class: 'btn', type: 'button', text: 'Buy Now', onclick: function () { m.close(); openBuy(p, qty); } }))
    );
    m = MK.modal(p.name, body);
  }

  function openBuy(p, initialQty) {
    var s = D.store, c = MK.customer, qty = initialQty || 1, key = MK.uuid(), busy = false, m;
    var c1 = colourOf(p);
    var body = h('div'); var qtyOut = h('output', { text: String(qty) });
    var subtotalRow = h('div', { class: 'checkout-row', style: { display: 'none' } });
    var discountRow = h('div', { class: 'checkout-row', style: { display: 'none' } });
    var totalLabel = h('span', { class: 'label', text: 'Total' });
    var total = h('b');
    var actions = h('div', { class: 'checkout-actions' }); var msg = h('div');
    var couponBox = MK.couponBox(function () { return [{ productId: p.id, quantity: qty }]; }, function () { paint(); });
    function paint() {
      var raw = p.pricePaise * qty;
      var prev = couponBox.preview();
      var disc = prev && prev.subtotalPaise === raw ? prev.discountPaise : 0;
      var t = Math.max(0, raw - disc);
      MK.clear(subtotalRow); MK.clear(discountRow);
      if (disc > 0) {
        subtotalRow.style.display = '';
        subtotalRow.appendChild(h('span', { class: 'label', text: 'Subtotal' }));
        subtotalRow.appendChild(h('span', { text: MK.money(raw) }));
        discountRow.style.display = '';
        discountRow.appendChild(h('span', { class: 'label', text: 'Coupon (' + prev.code + ')' }));
        discountRow.appendChild(h('span', { class: 'pos', text: '−' + MK.money(disc) }));
        totalLabel.textContent = 'Final Total';
      } else {
        subtotalRow.style.display = 'none';
        discountRow.style.display = 'none';
        totalLabel.textContent = 'Total';
      }
      total.textContent = MK.money(t); qtyOut.textContent = String(qty);
      MK.clear(actions);
      if (!c) { actions.appendChild(h('a', { class: 'btn', href: '/login', text: 'Log in to buy' })); return; }
      if (!c.minecraft) { actions.appendChild(h('p', { class: 'checkout-note', text: 'Verify your Minecraft account first so we know who to deliver to.' })); actions.appendChild(h('a', { class: 'btn', href: '/account#profile', text: 'Verify Minecraft account' })); return; }
      if (!s.serverConnected) { actions.appendChild(h('button', { class: 'btn', type: 'button', disabled: true, text: 'Store paused - server plugin offline' })); return; }
      if (s.paymentsBlocked) { actions.appendChild(h('button', { class: 'btn', type: 'button', disabled: true, text: 'Payments temporarily unavailable' })); return; }
      if (c.balancePaise < t) { actions.appendChild(h('p', { class: 'checkout-note', text: 'Wallet balance ' + MK.money(c.balancePaise) + ' - you need ' + MK.money(t - c.balancePaise) + ' more.' })); actions.appendChild(h('a', { class: 'btn', href: '/account#wallet', text: 'Add funds to wallet' })); return; }
      var b = h('button', { class: 'btn', type: 'button', text: 'Buy with wallet · ' + MK.money(t) });
      b.addEventListener('click', function () {
        if (busy) return; busy = true; b.disabled = true; b.textContent = 'Processing order…'; MK.clear(msg);
        MK.post('/api/store/purchase', { productId: p.id, quantity: qty, idempotencyKey: key, couponCode: couponBox.code() || undefined }).then(function (r) {
          c.balancePaise = r.balancePaise; MK.renderHeader(MK.activeSection);
          MK.clear(body).appendChild(h('div', { class: 'stack' }, h('div', { class: 'alert good', text: 'Order ' + r.order.id + ' placed ✓' }),
            r.order.discountPaise > 0 ? h('p', { class: 'muted small', text: 'Coupon ' + r.order.couponCode + ' saved ' + MK.money(r.order.discountPaise) + ' · Paid: ' + MK.money(r.order.amountPaise) }) : null,
            h('p', { class: 'muted', text: 'Your items are queued for delivery to ' + c.minecraft.username + '. Delivery happens automatically - track every reward in your account.' }),
            h('div', { class: 'checkout-actions' }, h('a', { class: 'btn', href: '/account#orders', text: 'View my orders' }), h('button', { class: 'btn ghost', type: 'button', text: 'Keep shopping', onclick: function () { m.close(); } }))));
        }).catch(function (e) { busy = false; b.disabled = false; b.textContent = 'Buy with wallet · ' + MK.money(t); MK.clear(msg).appendChild(h('div', { class: 'alert bad', text: e.message })); });
      });
      actions.appendChild(b);
    }
    var step = function (d) { return h('button', { type: 'button', text: d > 0 ? '+' : '−', onclick: function () { var n = qty + d; if (n < 1 || n > 10) return; qty = n; key = MK.uuid(); paint(); if (couponBox.code()) couponBox.refresh(); } }); };
    var thumb = p.image || (isCrateProduct(p) ? '/img/crate-chest.jpg' : '/img/mango-emblem.jpg');
    body.appendChild(h('div', { class: 'checkout-item', style: { '--c': c1.accent } },
      h('img', { class: 'checkout-thumb', alt: '', src: thumb }),
      h('div', { class: 'checkout-info' }, h('b', { text: p.name }), h('span', { text: p.tagline || p.description }))));
    if (p.description && p.tagline) body.appendChild(h('p', { class: 'muted small', style: { 'margin-bottom': '14px' }, text: p.description }));
    var list = p.isBundle ? p.rewards : p.perks;
    if (list.length) body.appendChild(h('ul', { class: 'bundle-list', style: { '--c': c1.accent } }, list.map(function (t) { return h('li', { text: t }); })));
    body.appendChild(h('div', { class: 'checkout-row' }, h('span', { class: 'label', text: 'Quantity' }), h('div', { class: 'checkout-qty' }, step(-1), qtyOut, step(1))));
    body.appendChild(couponBox.el);
    body.appendChild(subtotalRow);
    body.appendChild(discountRow);
    body.appendChild(h('div', { class: 'checkout-total' }, totalLabel, total, h('span', { text: 'INR' })));
    if (c && c.minecraft) body.appendChild(h('p', { class: 'checkout-note', style: { 'margin-bottom': '12px' }, text: 'Delivering to Minecraft account: ' + c.minecraft.username }));
    body.appendChild(msg); body.appendChild(actions); paint();
    m = MK.modal('Checkout', body);
  }

  /* ---------- product card ---------- */
  function productCard(p, i) {
    var c = colourOf(p);
    var isCrate = isCrateProduct(p);
    var cls = 'shop-card ' + (isCrate ? 'shop-card--key' : 'shop-card--rank') + ' is-clickable' + (p.featured ? ' is-featured' : '');
    var el = h('article', {
      class: cls,
      tabindex: '0',
      role: 'button',
      'aria-label': p.name + ' - view details',
      style: { '--c': c.accent, '--c2': c.accent2, '--c-on': MK.onColour(c.accent), 'animation-delay': Math.min(i, 10) * 55 + 'ms' },
    });
    var badge = p.badge || (p.featured ? 'Most popular' : (p.isBundle ? 'Bundle' : ''));

    if (isCrate) {
      var artImg = p.image || '/img/crate-chest.jpg';
      el.appendChild(h('div', { class: 'key-art' },
        h('div', { class: 'key-visual' }, h('img', { alt: p.name, src: artImg, loading: 'lazy' })),
        h('div', { class: 'row', style: { 'justify-content': 'flex-end' } },
          badge ? h('span', { class: 'shop-badge', text: badge }) : null)));
    } else {
      var top = h('div', { class: 'rank-top' }, h('span', { class: 'shop-index', text: String(i + 1).padStart(2, '0') }));
      if (badge) top.appendChild(h('span', { class: 'shop-badge', text: badge }));
      el.appendChild(top);
    }

    var body = h('div', { class: 'shop-body' });
    if (!isCrate && p.image) {
      var im = h('img', { class: 'shop-thumb', alt: '', src: p.image, loading: 'lazy' });
      im.addEventListener('error', function () { im.remove(); });
      body.appendChild(im);
    }
    body.appendChild(h('div', { class: 'shop-head' }, h('h3', { text: p.name })));
    body.appendChild(h('p', { class: 'shop-tag', text: p.tagline || p.description || 'Instant in-game delivery via verified username.' }));
    body.appendChild(h('div', { class: 'shop-price' }, h('b', { text: MK.money(p.pricePaise) }), h('span', { text: 'one-time' })));

    if (p.isBundle && p.rewards.length) {
      body.appendChild(h('ul', { class: 'bundle-list' }, p.rewards.slice(0, 5).map(function (r) { return h('li', { text: r }); })));
    } else if (p.perks.length) {
      body.appendChild(h('ul', { class: 'shop-perks' }, p.perks.slice(0, 5).map(function (t) { return h('li', { text: t }); })));
    }

    body.appendChild(h('div', { class: 'shop-actions' },
      h('button', { class: 'btn shop-cta', type: 'button', text: 'Buy now', onclick: function () { openBuy(p); } }),
      h('button', { class: 'shop-add', type: 'button', text: '+ Cart', onclick: function () { MK.cart.add(p, 1); } })));
    el.appendChild(body);
    el.addEventListener('click', function (e) { if (!e.target.closest('a,button')) openDetail(p); });
    el.addEventListener('keydown', function (e) { if (!e.target.closest('a,button') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openDetail(p); } });
    return el;
  }

  /* ---------- Server IP Card ---------- */
  function renderEditionCards() {
    var s = D.store;
    var st = MK.serverStatus;
    var serverIp = s.mcHost ? s.mcHost + (s.mcPort && s.mcPort !== 25565 ? ':' + s.mcPort : '') : '';

    var grid = h('div', { class: 'editions-grid' });
    var jStat = st && st.java;
    var jBadge = !s.mcHost ? h('span', { class: 'pill warn', text: 'NOT CONFIGURED' })
      : !st ? h('span', { class: 'pill info', text: 'CHECKING…' })
        : jStat && jStat.online ? h('span', { class: 'pill good', text: 'ONLINE · ' + (jStat.playersOnline !== null ? jStat.playersOnline + '/' + (jStat.playersMax || '?') : 'LIVE') })
          : h('span', { class: 'pill bad', text: 'OFFLINE / UNREACHABLE' });

    grid.appendChild(h('div', { class: 'edition-card java' },
      h('div', { class: 'edition-head' }, h('span', { class: 'edition-title', text: 'MANGO SMP IP' }), jBadge),
      h('div', { class: 'edition-ip', text: serverIp || 'IP not set in Admin' }),
      h('div', { class: 'edition-foot' },
        h('span', { class: 'muted small', text: jStat && jStat.version ? 'Version ' + jStat.version : 'Port ' + (s.mcPort || 25565) }),
        serverIp ? h('button', { class: 'btn ghost sm', type: 'button', text: 'Copy IP', onclick: function () { MK.copy(serverIp, 'Server IP copied'); } }) : null)));

    return grid;
  }

  function noticesBanner() {
    var s = D.store;
    var box = h('div', { class: 'stack' });
    if (!s.serverConnected) box.appendChild(h('div', { class: 'alert warn', text: 'Purchases are currently paused until the store owner pairs the Minecraft server plugin.' }));
    if (s.paymentsBlocked) box.appendChild(h('div', { class: 'alert warn', text: 'Wallet deposits and store purchases are temporarily suspended.' }));
    if (S_ERR) box.appendChild(h('div', { class: 'alert bad', text: 'Could not refresh live server status: ' + S_ERR }));
    return box.childNodes.length ? box : null;
  }

  /* ---------- 1. HOME ---------- */
  function renderHome() {
    var s = D.store;
    var st = MK.serverStatus;
    var onlineCount = st && st.totalOnline !== null && st.totalOnline !== undefined ? st.totalOnline + ' Players Online' : (st && st.configured ? 'Live Status Checked' : 'Survival Multiplayer');

    var frame = h('div', { class: 'island-frame' },
      h('img', { class: 'island-art', alt: 'MANGO SMP floating voxel islands', src: '/img/hero-islands.jpg' }),
      h('div', { class: 'island-overlay' },
        h('img', { class: 'island-emblem', alt: '', src: s.logo || s.icon || '/img/mango-emblem.jpg' }),
        h('div', { class: 'island-meta' },
          h('b', { text: s.name }),
          h('span', { text: onlineCount + ' · ' + (s.serverConnected ? 'Auto-Delivery Active' : 'Plugin Setup Pending') }))));

    frame.addEventListener('pointermove', function (e) {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      var r = frame.getBoundingClientRect();
      var dx = ((e.clientX - r.left) / r.width - 0.5) * 6;
      var dy = ((e.clientY - r.top) / r.height - 0.5) * -6;
      frame.style.transform = 'rotateY(' + dx.toFixed(2) + 'deg) rotateX(' + dy.toFixed(2) + 'deg)';
    });
    frame.addEventListener('pointerleave', function () { frame.style.transform = ''; });

    var hero = h('section', { class: 'mango-hero' },
      h('div', { class: 'hero-stage' },
        h('div', { class: 'hero-stage-bg' }),
        h('div', { class: 'hero-stage-vignette' }),
        h('div', { class: 'hero-copy' },
          h('p', { class: 'kicker', text: 'Survival Multiplayer · MANGO SMP' }),
          h('h1', { text: s.name }),
          h('p', { class: 'lead', text: s.description || 'Explore floating sky islands, unlock exclusive ranks, open custom crates, and trade with a vibrant survival community.' }),
          h('div', { class: 'hero-actions' },
            h('a', { class: 'btn', href: '/store', text: 'Open Store', onclick: function (e) { e.preventDefault(); navigate('store'); } }),
            h('a', { class: 'btn ghost', href: '/ranks', text: 'Explore Ranks', onclick: function (e) { e.preventDefault(); navigate('ranks'); } }),
            s.discordInvite ? h('a', { class: 'btn emerald', href: s.discordInvite, target: '_blank', rel: 'noopener noreferrer', text: 'Join Discord' }) : null,
            h('button', { class: 'btn ghost sm', type: 'button', text: '↻ Refresh Status', onclick: function () { loadServerStatus(true); } })),
          renderEditionCards()),
        h('div', { class: 'hero-visual' }, frame)));

    var body = h('div', { class: 'wrap stack' });
    var nb = noticesBanner();
    if (nb) body.appendChild(nb);

    // Quick section portals
    body.appendChild(h('div', { class: 'page-tabs', 'aria-label': 'Explore MANGO SMP' }, [
      ['store', 'Storefront'], ['ranks', 'Ranks'], ['crates', 'Crates & Keys'],
      ['vote', 'Vote'], ['leaderboard', 'Leaderboard'], ['news', 'News & Updates'],
      ['rules', 'Server Rules'], ['staff', 'Staff Team'], ['discord', 'Discord'],
    ].map(function (it) {
      return h('a', { href: SECTION_PATHS[it[0]], text: it[1], onclick: function (e) { e.preventDefault(); navigate(it[0]); } });
    })));

    // Featured Store Highlights
    var featured = D.products.filter(function (p) { return p.featured; });
    var picks = (featured.length ? featured : D.products).slice(0, 4);
    body.appendChild(h('section', { class: 'stack' },
      h('div', { class: 'section-head' },
        h('div', { class: 'head-text' }, h('h2', { text: 'Featured Store Picks' }), h('p', { text: 'Support MANGO SMP with instant in-game delivery upon verification.' })),
        h('a', { class: 'btn ghost sm', href: '/store', text: 'View All Products →', onclick: function (e) { e.preventDefault(); navigate('store'); } })),
      picks.length ? h('div', { class: 'card-grid' }, picks.map(productCard))
        : h('div', { class: 'empty', text: 'No store products have been published yet. Store admins can add products from the Admin Dashboard.' })));

    // Latest News preview (if real posts exist)
    if (C && C.news && C.news.length) {
      body.appendChild(h('section', { class: 'stack' },
        h('div', { class: 'section-head' },
          h('div', { class: 'head-text' }, h('h2', { text: 'Latest Announcements' }), h('p', { text: 'Server patch notes, seasonal resets, and community events.' })),
          h('a', { class: 'btn ghost sm', href: '/news', text: 'All News →', onclick: function (e) { e.preventDefault(); navigate('news'); } })),
        h('div', { class: 'news-grid' }, C.news.slice(0, 3).map(newsCard))));
    }

    return [hero, body];
  }

  /* ---------- 2. STORE ---------- */
  function renderStore() {
    var s = D.store;
    var uncat = D.products.some(function (p) { return p.categoryId === null; });
    var tabs = [{ id: 'all', name: 'All' }].concat(D.categories.map(function (c) { return { id: String(c.id), name: c.name }; }));
    if (uncat && D.categories.length) tabs.push({ id: 'none', name: 'Other' });

    var items = D.products.filter(function (p) {
      var catOk = cat === 'all' || (cat === 'none' ? p.categoryId === null : String(p.categoryId) === cat);
      if (!catOk) return false;
      if (!searchQ) return true;
      var q = searchQ.toLowerCase();
      return (p.name + ' ' + p.tagline + ' ' + p.description).toLowerCase().indexOf(q) >= 0;
    });

    if (sortMode === 'price_asc') items = items.slice().sort(function (a, b) { return a.pricePaise - b.pricePaise; });
    else if (sortMode === 'price_desc') items = items.slice().sort(function (a, b) { return b.pricePaise - a.pricePaise; });
    else if (sortMode === 'featured') items = items.slice().sort(function (a, b) { return (b.featured ? 1 : 0) - (a.featured ? 1 : 0); });

    var current = D.categories.find(function (c) { return String(c.id) === cat; });
    var searchInp = h('input', { type: 'search', value: searchQ, placeholder: 'Search ranks, crate keys, bundles…', 'aria-label': 'Search store' });
    searchInp.addEventListener('input', function () { searchQ = searchInp.value.trim(); paintSection('store', true); });
    var sortSel = h('select', { class: 'store-sort', 'aria-label': 'Sort products' },
      [['default', 'Sort: Default'], ['featured', 'Sort: Featured'], ['price_asc', 'Price: Low to High'], ['price_desc', 'Price: High to Low']].map(function (o) {
        return h('option', { value: o[0], text: o[1], selected: sortMode === o[0] ? 'selected' : null });
      }));
    sortSel.addEventListener('change', function () { sortMode = sortSel.value; paintSection('store'); });

    return [
      h('section', { class: 'store-hero' },
        h('p', { class: 'kicker', text: s.name + ' Webstore' }),
        h('h1', { text: current ? current.name : 'Server Store' }),
        h('p', { class: 'lead', text: (current && current.description) || 'Browse ranks, crate keys, and survival bundles. Add multiple items to your cart or buy instantly.' }),
        tabs.length > 1 ? h('div', { class: 'page-tabs', 'aria-label': 'Categories' }, tabs.map(function (t) {
          return h('button', { type: 'button', 'aria-current': t.id === cat ? 'page' : null, text: t.name, onclick: function () { cat = t.id; paintSection('store'); } });
        })) : null),
      h('section', { id: 'storeBody', class: 'stack' },
        noticesBanner(),
        h('div', { class: 'store-toolbar' },
          h('div', { class: 'store-search' }, searchInp),
          h('div', { class: 'row' },
            sortSel,
            h('button', { class: 'btn ghost sm', type: 'button', onclick: function () { MK.openCart(); } },
              'Open Cart (', h('span', { class: 'cart-inline-count', text: String(MK.cart.count()) }), ')'))),
        items.length ? h('div', { class: 'card-grid' }, items.map(productCard))
          : h('div', { class: 'empty', text: D.products.length ? 'No products match your current filter.' : 'The store catalog is empty right now.' }))
    ];
  }

  /* ---------- 3. RANKS ---------- */
  function renderRanks() {
    var ranks = D.products.filter(isRankProduct);
    return [
      h('section', { class: 'store-hero' },
        h('p', { class: 'kicker', text: 'Server Ranks' }),
        h('h1', { text: 'Ranks & Perks' }),
        h('p', { class: 'lead', text: 'Unlock cosmetics, home slots, custom prefixes, and survival quality-of-life perks across Java & Bedrock.' })),
      h('section', { id: 'storeBody', class: 'stack' },
        noticesBanner(),
        ranks.length ? h('div', { class: 'card-grid' }, ranks.map(productCard))
          : h('div', { class: 'notice' },
            h('h2', { text: 'No ranks listed yet' }),
            h('p', { text: 'Create a "Ranks" category or rank products in the Admin Dashboard to showcase them here.' }),
            h('a', { class: 'btn ghost sm', href: '/store', text: 'Browse All Store Items', onclick: function (e) { e.preventDefault(); navigate('store'); } })))
    ];
  }

  /* ---------- 4. CRATES & KEYS ---------- */
  function renderCrates() {
    var crates = D.products.filter(isCrateProduct);
    return [
      h('section', { class: 'store-hero' },
        h('div', { class: 'panel grid2', style: { 'align-items': 'center' } },
          h('div', { class: 'stack' },
            h('p', { class: 'kicker', text: 'MANGO SMP Vaults' }),
            h('h1', { style: { 'font-size': 'clamp(2rem,4.5vw,3.1rem)' }, text: 'Crates & Keys' }),
            h('p', { class: 'lead', text: 'Unlock enchanted gear, seasonal tools, claim blocks, and rare island treasures at /warp crates.' })),
          h('div', { style: { 'justify-self': 'end', 'max-width': '280px', width: '100%' } },
            h('img', { src: '/img/crate-chest.jpg', alt: 'MANGO SMP Crate Chest', style: { width: '100%', 'border-radius': '18px', border: '1px solid var(--stroke-2)', display: 'block' } })))),
      h('section', { id: 'storeBody', class: 'stack' },
        noticesBanner(),
        crates.length ? h('div', { class: 'card-grid' }, crates.map(productCard))
          : h('div', { class: 'notice' },
            h('h2', { text: 'No crate keys listed yet' }),
            h('p', { text: 'Create a "Crates" or "Keys" category or product in the Admin Dashboard to populate this section.' }),
            h('a', { class: 'btn ghost sm', href: '/store', text: 'Browse All Store Items', onclick: function (e) { e.preventDefault(); navigate('store'); } })))
    ];
  }

  /* ---------- 5. VOTE ---------- */
  function renderVote() {
    var sites = (C && C.voteSites) || [];
    var VOTE_STORE = 'mango_vote_clicks_v1';
    function getMarks() { try { return JSON.parse(localStorage.getItem(VOTE_STORE) || '{}'); } catch (_) { return {}; } }
    function markVote(id) { var m = getMarks(); m[id] = Date.now(); try { localStorage.setItem(VOTE_STORE, JSON.stringify(m)); } catch (_) {} }
    var marks = getMarks();

    return [
      h('section', { class: 'store-hero' },
        h('p', { class: 'kicker', text: 'Support Free-to-Play' }),
        h('h1', { text: 'Vote for MANGO SMP' }),
        h('p', { class: 'lead', text: 'Vote on our official server lists to earn in-game Vote Keys and help new players discover the islands.' })),
      h('section', { id: 'storeBody', class: 'stack' },
        C_ERR ? h('div', { class: 'alert bad', text: C_ERR }) : null,
        sites.length ? h('div', { class: 'grid2' }, sites.map(function (v, idx) {
          var last = marks[v.id];
          var cooldownMs = (v.cooldownHours || 24) * 36e5;
          var ready = !last || Date.now() - last >= cooldownMs;
          return h('article', { class: 'vote-card' },
            h('div', { class: 'row' },
              h('span', { class: 'shop-index', text: '#' + String(idx + 1).padStart(2, '0') }),
              h('h2', { style: { 'font-size': '1.25rem', 'margin-right': 'auto' }, text: v.name }),
              h('span', { class: 'pill ' + (ready ? 'good' : 'warn'), text: ready ? 'Ready' : 'Voted ' + MK.ago(last) })),
            v.rewardText ? h('p', { class: 'muted', text: 'Reward: ' + v.rewardText }) : null,
            h('div', { class: 'row', style: { 'margin-top': 'auto' } },
              h('span', { class: 'small muted', text: 'Cooldown: Every ' + v.cooldownHours + 'h' }),
              h('a', {
                class: 'btn sm',
                style: { 'margin-left': 'auto' },
                href: v.url,
                target: '_blank',
                rel: 'noopener noreferrer',
                text: 'Vote Now ↗',
                onclick: function () { markVote(v.id); setTimeout(function () { paintSection('vote'); }, 300); },
              })));
        })) : h('div', { class: 'notice' },
          h('h2', { text: 'Vote links not configured yet' }),
          h('p', { text: 'Server admins can add verified Minecraft server list voting links and rewards from Admin → Vote Sites.' })))
    ];
  }

  /* ---------- 6. LEADERBOARD ---------- */
  function renderLeaderboard() {
    var lb = C && C.leaderboard;
    return [
      h('section', { class: 'store-hero' },
        h('p', { class: 'kicker', text: 'Community Supporters' }),
        h('h1', { text: 'Leaderboard' }),
        h('p', { class: 'lead', text: 'Live verified rankings calculated directly from completed store orders.' })),
      h('section', { id: 'storeBody', class: 'stack' },
        C_ERR ? h('div', { class: 'alert bad', text: C_ERR }) : null,
        !lb || !lb.enabled ? h('div', { class: 'notice' }, h('h2', { text: 'Leaderboard disabled' }), h('p', { text: 'The store owner has hidden the public supporter leaderboard.' }))
          : lb.topSupporters.length ? [
            h('div', { class: 'podium-grid' }, lb.topSupporters.slice(0, 3).map(function (p, i) {
              return h('div', { class: 'podium-card rank-' + (i + 1) },
                h('span', { class: 'pill ' + (i === 0 ? 'warn' : 'info'), text: '#' + (i + 1) + ' Supporter' }),
                h('img', { class: 'podium-avatar', alt: p.mcUsername, src: MK.mcHead(p.mcUsername) }),
                h('h3', { text: p.mcUsername }),
                h('span', { class: 'muted small', text: p.ordersCount + ' completed order' + (p.ordersCount === 1 ? '' : 's') + (lb.showSpend && p.totalPaise !== undefined ? ' · ' + MK.money(p.totalPaise) : '') }));
            })),
            h('div', { class: 'grid2' },
              h('div', { class: 'panel stack' },
                h('h2', { text: 'Top Supporters' }),
                h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
                  h('thead', null, h('tr', null, ['#', 'Player', 'Orders', lb.showSpend ? 'Total' : 'Last Support'].map(function (x, i) { return h('th', { class: i >= 2 ? 'num' : null, text: x }); }))),
                  h('tbody', null, lb.topSupporters.map(function (p, i) {
                    return h('tr', null,
                      h('td', { text: '#' + (i + 1) }),
                      h('td', null, h('div', { class: 'row' }, h('img', { class: 'user-head', alt: '', src: MK.mcHead(p.mcUsername) }), h('b', { text: p.mcUsername }))),
                      h('td', { class: 'num', text: String(p.ordersCount) }),
                      h('td', { class: 'num muted small', text: lb.showSpend && p.totalPaise !== undefined ? MK.money(p.totalPaise) : MK.ago(p.lastOrderAt) }));
                  }))))),
              h('div', { class: 'panel stack' },
                h('h2', { text: 'Recent Store Activity' }),
                lb.recentPurchases.length ? h('div', { class: 'stack' }, lb.recentPurchases.map(function (o) {
                  return h('div', { class: 'row', style: { padding: '8px 0', 'border-bottom': '1px solid var(--stroke)' } },
                    h('img', { class: 'user-head', alt: '', src: MK.mcHead(o.mcUsername) }),
                    h('div', { class: 'grow' }, h('b', { text: o.mcUsername }), h('div', { class: 'muted small', text: o.product + (o.quantity > 1 ? ' ×' + o.quantity : '') })),
                    h('span', { class: 'muted small', text: MK.ago(o.createdAt) }));
                })) : h('p', { class: 'muted', text: 'No purchases yet.' })))
          ] : h('div', { class: 'notice' }, h('h2', { text: 'No orders recorded yet' }), h('p', { text: 'Completed player purchases will appear here automatically.' })))
    ];
  }

  /* ---------- 7. NEWS & UPDATES ---------- */
  function openArticle(n) {
    var body = h('div', { class: 'stack' },
      n.image ? h('img', { class: 'news-thumb', style: { height: '210px' }, alt: '', src: n.image }) : null,
      h('div', { class: 'row' },
        h('span', { class: 'pill info', text: n.category || 'Update' }),
        n.pinned ? h('span', { class: 'pill warn', text: 'Pinned' }) : null,
        h('span', { class: 'muted small', text: 'By ' + n.author + ' · ' + MK.date(n.createdAt) })),
      h('div', { class: 'news-body-text', text: n.body })
    );
    MK.modal(n.title, body, { wide: true });
  }
  function newsCard(n) {
    return h('article', {
      class: 'news-card' + (n.pinned ? ' is-pinned' : ''),
      tabindex: '0',
      role: 'button',
      onclick: function () { openArticle(n); },
      onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openArticle(n); } },
    },
    n.image ? h('img', { class: 'news-thumb', alt: '', src: n.image, loading: 'lazy' }) : null,
    h('div', { class: 'row' },
      h('span', { class: 'pill info', text: n.category || 'Update' }),
      n.pinned ? h('span', { class: 'pill warn', text: 'Pinned' }) : null,
      h('span', { class: 'muted small', style: { 'margin-left': 'auto' }, text: MK.date(n.createdAt) })),
    h('h3', { style: { 'font-size': '1.2rem' }, text: n.title }),
    h('p', { class: 'muted', text: n.summary || n.body.slice(0, 140) + (n.body.length > 140 ? '…' : '') }),
    h('span', { class: 'small', style: { color: 'var(--accent)', 'margin-top': 'auto', 'font-weight': '700' }, text: 'Read more →' }));
  }
  function renderNews() {
    var posts = (C && C.news) || [];
    var cats = ['all'];
    posts.forEach(function (p) { if (p.category && cats.indexOf(p.category) < 0) cats.push(p.category); });
    var filtered = posts.filter(function (p) { return newsCat === 'all' || p.category === newsCat; });

    return [
      h('section', { class: 'store-hero' },
        h('p', { class: 'kicker', text: 'Announcements & Changelogs' }),
        h('h1', { text: 'News & Updates' }),
        h('p', { class: 'lead', text: 'Stay up to date with seasonal resets, balance patches, events, and server maintenance.' }),
        cats.length > 1 ? h('div', { class: 'page-tabs' }, cats.map(function (cName) {
          return h('button', { type: 'button', 'aria-current': newsCat === cName ? 'page' : null, text: cName === 'all' ? 'All Posts' : cName, onclick: function () { newsCat = cName; paintSection('news'); } });
        })) : null),
      h('section', { id: 'storeBody', class: 'stack' },
        C_ERR ? h('div', { class: 'alert bad', text: C_ERR }) : null,
        filtered.length ? h('div', { class: 'news-grid' }, filtered.map(newsCard))
          : h('div', { class: 'notice' }, h('h2', { text: 'No news posts published yet' }), h('p', { text: 'Staff can publish announcements and patch notes from Admin → News & Updates.' })))
    ];
  }

  /* ---------- 8. SERVER RULES ---------- */
  function renderRules() {
    var rules = (C && C.rules) || [];
    var cats = ['all'];
    rules.forEach(function (r) { if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category); });
    var filtered = rules.filter(function (r) {
      if (ruleCat !== 'all' && r.category !== ruleCat) return false;
      if (!ruleQuery) return true;
      var q = ruleQuery.toLowerCase();
      return (r.title + ' ' + r.description + ' ' + r.category).toLowerCase().indexOf(q) >= 0;
    });
    var qInp = h('input', { type: 'search', value: ruleQuery, placeholder: 'Search rules…', 'aria-label': 'Search rules' });
    qInp.addEventListener('input', function () { ruleQuery = qInp.value.trim(); paintSection('rules', true); });

    return [
      h('section', { class: 'store-hero' },
        h('p', { class: 'kicker', text: 'Fair Play & Conduct' }),
        h('h1', { text: 'Server Rules' }),
        h('p', { class: 'lead', text: 'Keep MANGO SMP welcoming and competitive for everyone across Java & Bedrock.' }),
        cats.length > 1 ? h('div', { class: 'page-tabs' }, cats.map(function (cName) {
          return h('button', { type: 'button', 'aria-current': ruleCat === cName ? 'page' : null, text: cName === 'all' ? 'All Rules' : cName, onclick: function () { ruleCat = cName; paintSection('rules'); } });
        })) : null),
      h('section', { id: 'storeBody', class: 'stack' },
        C_ERR ? h('div', { class: 'alert bad', text: C_ERR }) : null,
        rules.length ? [
          h('div', { class: 'store-toolbar' }, h('div', { class: 'store-search' }, qInp)),
          filtered.length ? h('div', { class: 'stack' }, filtered.map(function (r, idx) {
            return h('article', { class: 'rule-card' },
              h('div', { class: 'row' },
                h('span', { class: 'shop-index', text: String(idx + 1).padStart(2, '0') }),
                h('span', { class: 'pill info', text: r.category }),
                h('h3', { style: { 'font-size': '1.12rem', 'margin-right': 'auto' }, text: r.title }),
                r.punishment ? h('span', { class: 'pill bad', text: r.punishment }) : null),
              r.description ? h('p', { class: 'muted', text: r.description }) : null);
          })) : h('div', { class: 'empty', text: 'No rules match your search.' })
        ] : h('div', { class: 'notice' }, h('h2', { text: 'Server rules not configured yet' }), h('p', { text: 'Administrators can publish official server rules from Admin → Server Rules.' })))
    ];
  }

  /* ---------- 9. STAFF TEAM ---------- */
  var STAFF_CATEGORIES = [
    { key: 'OWNER', label: 'OWNER', color: '#ff2e3b', lightColor: '#dc2626', icon: 'crown' },
    { key: 'ADMIN', label: 'ADMIN', color: '#facc15', lightColor: '#b45309', icon: 'shieldUser' },
    { key: 'MODERATOR', label: 'MODERATOR', color: '#f97316', lightColor: '#c2410c', icon: 'modShield' },
    { key: 'YOUTUBER', label: 'YOUTUBER', color: '#ff1f3d', lightColor: '#dc2626', icon: 'youtube' },
    { key: 'MEDIA', label: 'MEDIA', color: '#ec4899', lightColor: '#be185d', icon: 'camera' },
    { key: 'DEVELOPER', label: 'DEVELOPER', color: '#a855f7', lightColor: '#7e22ce', icon: 'code' },
    { key: 'OTHER', label: 'STAFF', color: '#ffa726', lightColor: '#c2410c', icon: 'shieldUser' },
  ];
  function classifyStaffRole(role) {
    var r = String(role || '').trim().toLowerCase();
    if (/\b(co-?owner|owner|founder)\b/.test(r)) return 'OWNER';
    if (/\b(admin|administrator|staff\s*manager|manager)\b/.test(r)) return 'ADMIN';
    if (/\b(mod|moderator|sr\.?\s*mod|trial\s*mod|helper|trainee)\b/.test(r)) return 'MODERATOR';
    if (/\b(youtuber|youtube|yt)\b/.test(r)) return 'YOUTUBER';
    if (/\b(media|creator|streamer|tiktok|twitch)\b/.test(r)) return 'MEDIA';
    if (/\b(dev|developer|programmer|engineer|scripter)\b/.test(r)) return 'DEVELOPER';
    return 'OTHER';
  }
  function staffSvgIcon(kind, size) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size || 16));
    svg.setAttribute('height', String(size || 16));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    function add(tag, attrs) {
      var el = document.createElementNS(ns, tag);
      Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
      svg.appendChild(el);
    }
    if (kind === 'crown') {
      add('path', { d: 'M3 18h18v2H3v-2Zm0-9 4.5 3.5L12 5l4.5 7.5L21 9l-2 7H5L3 9Z', fill: 'currentColor' });
    } else if (kind === 'shieldUser') {
      add('path', { d: 'M12 2.5 4 5.8v5.7c0 5 3.4 9.3 8 10.5 4.6-1.2 8-5.5 8-10.5V5.8L12 2.5Z', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linejoin': 'round' });
      add('circle', { cx: '12', cy: '9.6', r: '2.2', fill: 'currentColor' });
      add('path', { d: 'M8.2 15.8c.7-1.6 2.1-2.5 3.8-2.5s3.1.9 3.8 2.5', stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round' });
    } else if (kind === 'modShield') {
      add('path', { d: 'M12 2.5 4.5 5.6v5.4c0 4.9 3.2 9.1 7.5 10.3 4.3-1.2 7.5-5.4 7.5-10.3V5.6L12 2.5Z', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linejoin': 'round' });
      add('path', { d: 'M9 12.2 11 14.2 15.4 9.6', stroke: 'currentColor', 'stroke-width': '2.1', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    } else if (kind === 'youtube') {
      add('polygon', { points: '9.5,7.5 17.5,12 9.5,16.5', fill: 'currentColor' });
    } else if (kind === 'camera') {
      add('rect', { x: '3.5', y: '6.5', width: '17', height: '12', rx: '2.5', stroke: 'currentColor', 'stroke-width': '2' });
      add('path', { d: 'M8.5 6.5 10 4.2h4l1.5 2.3', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linejoin': 'round' });
      add('circle', { cx: '12', cy: '12.5', r: '2.8', stroke: 'currentColor', 'stroke-width': '2' });
    } else if (kind === 'code') {
      add('path', { d: 'm8.5 8-4 4 4 4M15.5 8l4 4-4 4M13.5 6.5l-3 11', stroke: 'currentColor', 'stroke-width': '2.1', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    } else {
      add('path', { d: 'M14 5h5v5M10 14 19 5M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    }
    return svg;
  }
  function renderStaff() {
    var staff = (C && C.staff) || [];
    var buckets = {};
    STAFF_CATEGORIES.forEach(function (c) { buckets[c.key] = []; });
    staff.forEach(function (m) {
      var k = classifyStaffRole(m.role);
      (buckets[k] || buckets.OTHER).push(m);
    });
    var sections = [];
    STAFF_CATEGORIES.forEach(function (cat) {
      var list = buckets[cat.key];
      if (!list || !list.length) return;
      sections.push(
        h('section', {
          class: 'staff-cat-sec',
          style: { '--cat-c': cat.color, '--cat-light-c': cat.lightColor },
        },
          h('div', { class: 'staff-cat-head' },
            h('span', { class: 'staff-cat-icon' }, staffSvgIcon(cat.icon, 16)),
            h('h2', { class: 'staff-cat-title', text: cat.label })),
          h('div', { class: 'staff-cat-line', 'aria-hidden': 'true' }),
          h('div', { class: 'staff-dir-grid' }, list.map(function (m) {
            var ign = m.mcUsername || m.name;
            var hasDistinctDisplay = m.name && m.mcUsername && m.name.toLowerCase() !== m.mcUsername.toLowerCase();
            var safeHref = /^https?:\/\//i.test(String(m.profileUrl || '').trim()) ? String(m.profileUrl).trim() : '';
            var nameEl = safeHref
              ? h('a', {
                class: 'staff-net-link',
                href: safeHref,
                target: '_blank',
                rel: 'noopener noreferrer',
                title: 'Open ' + ign + ' profile',
              },
                h('span', { class: 'staff-net-name', text: ign }),
                h('span', { class: 'staff-net-ext', 'aria-hidden': 'true' }, staffSvgIcon('ext', 13)))
              : h('div', { class: 'staff-net-name', text: ign });
            return h('article', { class: 'staff-net-card', style: { '--sc': cat.color } },
              h('div', { class: 'staff-skin-stage' }, MK.mcBustImg(ign, ign + ' Minecraft skin', 'staff-skin-img')),
              h('div', { class: 'staff-net-foot' },
                nameEl,
                hasDistinctDisplay ? h('div', { class: 'staff-net-sub', text: m.name + ' · ' + m.role }) : null,
                !hasDistinctDisplay && cat.key === 'OTHER' && m.role ? h('div', { class: 'staff-net-sub', text: m.role }) : null,
                m.discordTag ? h('div', { class: 'staff-net-meta', text: 'Discord: ' + m.discordTag }) : null,
                m.bio ? h('p', { class: 'staff-net-bio', text: m.bio }) : null));
          })))
      );
    });
    return [
      h('section', { class: 'store-hero' },
        h('p', { class: 'kicker', text: 'Team & Moderation' }),
        h('h1', { text: 'Our Staff Members' }),
        h('p', { class: 'lead', text: 'The dedicated owners, admins, moderators, creators, and developers powering MANGO SMP.' })),
      h('section', { id: 'storeBody', class: 'staff-dir-wrap' },
        C_ERR ? h('div', { class: 'alert bad', text: C_ERR }) : null,
        sections.length ? sections : h('div', { class: 'notice' },
          h('h2', { text: 'Staff roster not published yet' }),
          h('p', { text: 'Admins can add staff profiles with Minecraft skins and roles from Admin → Staff Team.' })))
    ];
  }

  /* ---------- 10. DISCORD COMMUNITY ---------- */
  function renderDiscord() {
    var s = D.store;
    return [
      h('section', { class: 'store-hero' },
        h('p', { class: 'kicker', text: 'Community Hub' }),
        h('h1', { text: 'Discord Community' }),
        h('p', { class: 'lead', text: 'Connect with MANGO SMP players, open support tickets, join island voice chats, and claim giveaways.' })),
      h('section', { id: 'storeBody', class: 'stack' },
        h('div', { class: 'discord-banner' },
          h('div', { class: 'stack' },
            h('h2', { text: 'Join ' + s.name + ' on Discord' }),
            h('p', { class: 'muted', text: 'Get notified about server updates, seasonal resets, crate drops, and community events. Link your Discord account to protect your store wallet.' }),
            h('div', { class: 'row' },
              s.discordInvite ? h('a', { class: 'btn', href: s.discordInvite, target: '_blank', rel: 'noopener noreferrer', text: 'Join Discord Server ↗' })
                : h('span', { class: 'pill warn', text: 'Discord invite link not set in Admin' }),
              s.discordLogin ? h('a', { class: 'btn ghost', href: MK.customer ? '/account' : '/login', text: MK.customer ? 'Manage Discord Link' : 'Sign in with Discord' }) : null)),
          h('div', { class: 'panel stack' },
            h('h3', { text: 'Why Link Discord?' }),
            h('ul', { class: 'shop-perks', style: { margin: '0' } },
              h('li', { text: 'Instant wallet & purchase history protection' }),
              h('li', { text: 'Re-link or change your Minecraft username safely' }),
              h('li', { text: 'Two-factor authentication support in Account' }),
              h('li', { text: 'Direct support from the MANGO SMP staff team' })))))
    ];
  }

  var RENDERERS = {
    home: renderHome,
    store: renderStore,
    ranks: renderRanks,
    crates: renderCrates,
    vote: renderVote,
    leaderboard: renderLeaderboard,
    news: renderNews,
    rules: renderRules,
    staff: renderStaff,
    discord: renderDiscord,
  };

  /* ---------- Maintenance & Notify Me ---------- */
  var mntCdTimer = null;
  var adminPreviewMaint = false;

  function buildNotifyMeForm() {
    var emailInp = h('input', { type: 'email', placeholder: 'player@example.com', maxlength: 160, autocomplete: 'email', 'aria-label': 'Email address for maintenance updates' });
    var discordInp = h('input', { type: 'text', placeholder: 'Discord username (optional)', maxlength: 40, autocomplete: 'off', 'aria-label': 'Discord username (optional)' });
    var mcInp = h('input', { type: 'text', placeholder: 'Minecraft username (optional)', maxlength: 16, autocomplete: 'off', 'aria-label': 'Minecraft username (optional)' });
    if (MK.customer && MK.customer.minecraft) mcInp.value = MK.customer.minecraft.username;
    if (MK.customer && MK.customer.discord && MK.customer.discord.username) discordInp.value = MK.customer.discord.username;
    var btn = h('button', { class: 'btn', type: 'button', text: 'Notify Me' });
    var unsubLink = h('button', { class: 'btn ghost sm', type: 'button', text: 'Unsubscribe' });
    var msg = h('div');

    function submit() {
      var email = emailInp.value.trim();
      if (!email) { MK.clear(msg).appendChild(h('div', { class: 'alert bad', text: 'Enter your email address.' })); return; }
      btn.disabled = true; btn.textContent = 'Subscribing…'; MK.clear(msg);
      MK.post('/api/maintenance/subscribe', {
        email: email,
        discordUsername: discordInp.value.trim(),
        mcUsername: mcInp.value.trim(),
      }).then(function (r) {
        btn.disabled = false; btn.textContent = 'Notify Me';
        emailInp.value = '';
        MK.clear(msg).appendChild(h('div', { class: 'alert good', text: 'Subscribed (' + r.maskedEmail + ') ✓ You will receive confirmation, maintenance updates, and reopening alerts.' }));
      }).catch(function (e) {
        btn.disabled = false; btn.textContent = 'Notify Me';
        MK.clear(msg).appendChild(h('div', { class: 'alert bad', text: e.message || 'Subscription failed.' }));
      });
    }

    unsubLink.addEventListener('click', function () {
      var email = emailInp.value.trim();
      if (!email) { MK.clear(msg).appendChild(h('div', { class: 'alert warn', text: 'Enter your subscribed email above first, then click Unsubscribe.' })); return; }
      unsubLink.disabled = true; MK.clear(msg);
      MK.post('/api/maintenance/unsubscribe', { email: email }).then(function () {
        unsubLink.disabled = false;
        emailInp.value = '';
        MK.clear(msg).appendChild(h('div', { class: 'alert good', text: 'Unsubscribed ✓ You will no longer receive maintenance emails.' }));
      }).catch(function (e) {
        unsubLink.disabled = false;
        MK.clear(msg).appendChild(h('div', { class: 'alert bad', text: e.message }));
      });
    });

    btn.addEventListener('click', submit);
    emailInp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    return h('div', { class: 'mnt-notify-card' },
      h('b', { style: { color: '#FFD700' }, text: 'Get Notified When Store Reopens' }),
      h('p', { class: 'muted small', text: 'Receive email confirmation, important progress updates, and instant reopening notification.' }),
      msg,
      emailInp,
      h('div', { class: 'grid2' }, discordInp, mcInp),
      h('div', { class: 'row' }, btn, unsubLink));
  }

  function openNotifyMeModal() {
    MK.modal('Maintenance Updates · Notify Me', buildNotifyMeForm());
  }

  function buildCountdown(targetMs) {
    if (!targetMs) return null;
    var dEl = h('b', { text: '00' }); var hEl = h('b', { text: '00' }); var mEl = h('b', { text: '00' }); var sEl = h('b', { text: '00' });
    function tick() {
      var diff = Math.max(0, targetMs - Date.now());
      var sec = Math.floor(diff / 1000);
      var days = Math.floor(sec / 86400);
      var hrs = Math.floor((sec % 86400) / 3600);
      var mins = Math.floor((sec % 3600) / 60);
      var secs = sec % 60;
      dEl.textContent = String(days).padStart(2, '0');
      hEl.textContent = String(hrs).padStart(2, '0');
      mEl.textContent = String(mins).padStart(2, '0');
      sEl.textContent = String(secs).padStart(2, '0');
    }
    tick();
    mntCdTimer = setInterval(tick, 1000);
    return h('div', { class: 'mnt-countdown', 'aria-label': 'Maintenance countdown' },
      h('div', { class: 'mnt-cd-box' }, dEl, h('span', { text: 'Days' })),
      h('div', { class: 'mnt-cd-box' }, hEl, h('span', { text: 'Hours' })),
      h('div', { class: 'mnt-cd-box' }, mEl, h('span', { text: 'Minutes' })),
      h('div', { class: 'mnt-cd-box' }, sEl, h('span', { text: 'Seconds' })));
  }

  function renderMaintenancePage(m) {
    var s = D.store;
    var logoSrc = s.logo || s.icon || '/img/mango-emblem.jpg';
    var etaText = m.etaAt ? 'Estimated reopening: ' + MK.date(m.etaAt) : 'Working to restore full store access shortly.';
    var serverIp = s.mcHost ? (s.mcHost + (s.mcPort && s.mcPort !== 25565 ? ':' + s.mcPort : '')) : '';
    var supportHref = MK.safeHref(m.supportUrl) || MK.safeHref(s.discordInvite);

    return [
      m.adminBypass ? h('div', { class: 'mnt-bypass-bar' },
        h('span', { class: 'small', text: 'Previewing Customer Maintenance View (' + (m.modeLabel || m.mode) + ')' }),
        h('button', { class: 'btn ghost sm', type: 'button', text: 'Back to Admin Bypass Store', onclick: function () { adminPreviewMaint = false; paintSection(MK.activeSection); } })) : null,
      h('section', { class: 'mnt-public-stage' + (m.emergency ? ' is-emergency' : '') },
        h('div', { class: 'mnt-brand-row' },
          h('img', { class: 'mnt-brand-logo', alt: '', src: logoSrc }),
          h('div', { class: 'stack', style: { gap: '2px' } },
            h('b', { style: { color: '#FFD700', 'font-family': 'var(--head)' }, text: s.name }),
            h('span', { class: 'muted small', text: m.updatedAt ? 'Last updated ' + MK.date(m.updatedAt) : 'Store Operations' })),
          h('div', { style: { 'margin-left': 'auto' } }, MK.pill(m.modeLabel || m.status || 'MAINTENANCE'))),
        h('h1', { style: { color: m.emergency ? '#ef4444' : '#FFA726' }, text: m.title || 'Scheduled Maintenance' }),
        h('p', { class: 'lead', text: m.announcement || m.message || 'Store purchases are temporarily paused while we complete upgrades.' }),
        m.reason ? h('div', { class: 'mnt-info-box' },
          h('div', { class: 'muted small', style: { 'text-transform': 'uppercase', 'letter-spacing': '.06em', 'margin-bottom': '4px' }, text: 'Maintenance Details' }),
          h('p', { class: 'small', style: { margin: '0' }, text: m.reason })) : null,
        (m.showCountdown !== false && m.etaAt) ? buildCountdown(m.etaAt) : null,
        h('div', { class: 'stack' },
          h('div', { class: 'row', style: { 'justify-content': 'space-between' } },
            h('span', { class: 'muted small', text: m.phase ? 'Current stage: ' + m.phase : 'Maintenance Progress' }),
            h('b', { style: { color: '#FFD700' }, text: (m.progress || 0) + '%' })),
          h('div', { class: 'mnt-progress-track' },
            h('div', { class: 'mnt-progress-fill', style: { width: Math.min(100, Math.max(0, m.progress || 0)) + '%' } })),
          m.stageDescription ? h('p', { class: 'small', style: { margin: '0' }, text: m.stageDescription }) : null,
          h('p', { class: 'muted small', style: { margin: '0' }, text: etaText })),
        m.notifyMeEnabled !== false ? buildNotifyMeForm() : null,
        h('div', { class: 'row' },
          serverIp ? h('button', { class: 'btn ghost sm', type: 'button', text: 'Copy IP: ' + serverIp, onclick: function () { MK.copy(serverIp, 'Server IP copied'); } }) : null,
          s.discordInvite ? h('a', { class: 'btn ghost sm', href: s.discordInvite, target: '_blank', rel: 'noopener noreferrer', text: 'Discord Community ↗' }) : null,
          supportHref ? h('a', { class: 'btn ghost sm', href: supportHref, target: '_blank', rel: 'noopener noreferrer', text: 'Customer Support ↗' }) : null))
    ];
  }

  function paintSection(sec, keepFocus) {
    if (!D) return;
    if (mntCdTimer) { clearInterval(mntCdTimer); mntCdTimer = null; }
    if (!RENDERERS[sec]) sec = 'home';
    var focusInfo = null;
    if (keepFocus && document.activeElement && document.activeElement.tagName === 'INPUT') {
      focusInfo = { sel: document.activeElement.type, pos: document.activeElement.selectionStart };
    }
    MK.activeSection = sec;
    document.title = (SECTION_TITLES[sec] ? SECTION_TITLES[sec] + ' – ' : '') + D.store.name;
    MK.renderHeader(sec);
    MK.clear(root);
    var m = D.store && D.store.maintenance;

    if (m && m.blocksAll && (!m.adminBypass || adminPreviewMaint)) {
      MK.add(root, renderMaintenancePage(m));
      return;
    }

    if (m && m.blocksAll && m.adminBypass && !adminPreviewMaint) {
      MK.add(root, h('div', { class: 'mnt-bypass-bar' },
        h('span', { class: 'small', text: 'Admin Bypass Active (' + (m.modeLabel || m.mode) + ') — Public players currently see the maintenance page.' }),
        h('button', { class: 'btn sm', type: 'button', text: 'Preview Customer Maintenance Page', onclick: function () { adminPreviewMaint = true; paintSection(MK.activeSection); } })));
    } else if (m && m.mode === 'SCHEDULED') {
      MK.add(root, h('div', { class: 'mnt-banner' },
        h('div', { class: 'stack', style: { gap: '2px' } },
          h('div', { class: 'row' }, MK.pill('SCHEDULED'), h('b', { style: { color: '#FFD700' }, text: m.title || 'Upcoming Maintenance' })),
          h('span', { class: 'muted small', text: (m.scheduledAt ? 'Starts ' + MK.date(m.scheduledAt) + ' · ' : '') + (m.announcement || m.message || '') })),
        m.notifyMeEnabled !== false ? h('button', { class: 'btn sm', type: 'button', text: 'Notify Me', onclick: openNotifyMeModal }) : null));
    } else if (m && m.mode === 'READ_ONLY') {
      MK.add(root, h('div', { class: 'mnt-banner' },
        h('div', { class: 'stack', style: { gap: '2px' } },
          h('div', { class: 'row' }, MK.pill('READ_ONLY'), h('b', { style: { color: '#FFD700' }, text: m.title || 'Read-only Mode' })),
          h('span', { class: 'muted small', text: m.announcement || 'Browsing is available, while purchases and wallet deposits are temporarily paused.' })),
        m.notifyMeEnabled !== false ? h('button', { class: 'btn sm', type: 'button', text: 'Notify Me', onclick: openNotifyMeModal }) : null));
    } else if (m && m.mode === 'PARTIAL') {
      var paused = Object.keys(m.serviceControls || {}).filter(function (k) { return m.serviceControls[k] === false; }).map(function (k) { return k.replace(/_/g, ' '); });
      MK.add(root, h('div', { class: 'mnt-banner' },
        h('div', { class: 'stack', style: { gap: '2px' } },
          h('div', { class: 'row' }, MK.pill('PARTIAL'), h('b', { style: { color: '#FFD700' }, text: m.title || 'Partial Maintenance' })),
          h('span', { class: 'muted small', text: (m.announcement || m.message || '') + (paused.length ? ' · Affected services: ' + paused.join(', ') : '') })),
        m.notifyMeEnabled !== false ? h('button', { class: 'btn sm', type: 'button', text: 'Notify Me', onclick: openNotifyMeModal }) : null));
    } else if (m && m.mode === 'COMPLETED') {
      MK.add(root, h('div', { class: 'mnt-banner', style: { 'border-color': 'rgba(34,197,94,.42)' } },
        h('div', { class: 'stack', style: { gap: '2px' } },
          h('div', { class: 'row' }, MK.pill('COMPLETED'), h('b', { style: { color: '#22c55e' }, text: 'Maintenance Completed' })),
          h('span', { class: 'muted small', text: m.announcement || 'All store systems have been restored.' }))));
    }

    MK.add(root, RENDERERS[sec]());
    if (focusInfo) {
      var inp = root.querySelector('input[type="' + focusInfo.sel + '"]');
      if (inp) { inp.focus(); try { inp.setSelectionRange(focusInfo.pos, focusInfo.pos); } catch (_) {} }
    }
  }

  function navigate(sec) {
    if (!RENDERERS[sec]) sec = 'home';
    var url = SECTION_PATHS[sec] || '/';
    if (location.pathname !== url) history.pushState({ sec: sec }, '', url);
    paintSection(sec);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function loadServerStatus(force) {
    return MK.get('/api/server-status' + (force ? '?refresh=1' : '')).then(function (st) {
      S_ERR = null;
      MK.serverStatus = st;
      MK.renderHeader(MK.activeSection);
      if (MK.activeSection === 'home') paintSection('home');
      if (force) MK.toast('Server status refreshed ✓');
    }).catch(function (e) {
      S_ERR = e.message;
      if (force) MK.toast('Status check failed: ' + e.message);
    });
  }

  MK.onNavigate = navigate;

  var initialSection = sectionFromPath();
  MK.init(initialSection, { title: SECTION_TITLES[initialSection] }).then(function (d) {
    if (!d) return;
    D = d;
    root = MK.$('sectionRoot');
    paintSection(initialSection);
    window.addEventListener('popstate', function () { paintSection(sectionFromPath()); });

    MK.get('/api/community').then(function (com) {
      C = com; C_ERR = null;
      paintSection(MK.activeSection);
    }).catch(function (e) {
      C_ERR = e.message;
      paintSection(MK.activeSection);
    });

    loadServerStatus(false);
  });
})();
