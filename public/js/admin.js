(function () {
  'use strict';
  var h = MK.h; var root, main, SET = null, cur = 'overview';
  var A = {
    get: function (p) { return MK.get('/api/admin' + p, { admin: true }); },
    post: function (p, b) { return MK.post('/api/admin' + p, b, { admin: true }); },
    put: function (p, b) { return MK.put('/api/admin' + p, b, { admin: true }); },
    del: function (p) { return MK.del('/api/admin' + p, { admin: true }); },
  };
  var PALKEYS = ['mango', 'red', 'blue', 'yellow', 'purple', 'white', 'pink', 'orange', 'green', 'lime', 'teal', 'cyan', 'indigo', 'magenta', 'gold', 'crimson', 'slate'];
  var err = function (e) { MK.toast(e.message); };

  /* ---------- tiny UI kit ---------- */
  function field(label, input, hint) { return h('div', { class: 'field' }, h('label', null, label), input, hint ? h('small', { text: hint }) : null); }
  function inp(v, o) { return h('input', Object.assign({ type: 'text', value: v === undefined || v === null ? '' : v, autocomplete: 'off' }, o || {})); }
  function area(v, o) { return h('textarea', Object.assign({ value: v || '' }, o || {})); }
  function check(label, on) { var i = h('input', { type: 'checkbox' }); i.checked = !!on; return { el: h('label', { class: 'check' }, i, label), get: function () { return i.checked; } }; }
  function sel(opts, v) { var s = h('select'); opts.forEach(function (o) { var op = h('option', { value: o[0], text: o[1] }); if (String(o[0]) === String(v)) op.selected = true; s.appendChild(op); }); return s; }
  function table(cols, rows, o) {
    o = o || {};
    var t = h('table', { class: 'tbl' }, h('thead', null, h('tr', null, cols.map(function (c) { return h('th', { class: /^#/.test(c) ? 'num' : null, text: c.replace(/^#/, '') }); }))), h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: cols.length, class: 'muted', text: o.empty || 'Nothing here yet.' }))));
    return h('div', { class: 'tbl-wrap' }, t);
  }
  function stat(label, value) { return h('div', { class: 'panel stat' }, h('b', { text: value }), h('span', { text: label })); }
  function title(t, actions) { return h('div', { class: 'page-title' }, h('h1', { text: t }), actions); }
  function confirmPassword(label, fn) {
    var pw = inp('', { type: 'password', autocomplete: 'current-password' }); var m;
    var go = h('button', { class: 'btn danger', type: 'button', text: label, onclick: function () { go.disabled = true; fn(pw.value).then(function () { m.close(); }).catch(function (e) { go.disabled = false; MK.toast(e.message); }); } });
    m = MK.modal('Confirm with your password', h('div', { class: 'stack' }, field('Admin password', pw), go));
  }
  function pre(o) { return h('pre', { class: 'mono small', style: { 'white-space': 'pre-wrap' }, text: JSON.stringify(o, null, 2) }); }

  /* ---------- login ---------- */
  function loginScreen(msg) {
    MK.clear(root);
    var email = inp('', { type: 'email', autocomplete: 'username' }), pw = inp('', { type: 'password', autocomplete: 'current-password' });
    var out = h('div'); var go = h('button', { class: 'btn', type: 'submit', text: 'Log in' });
    var f = h('form', { class: 'panel narrow', style: { margin: 'clamp(20px,5vw,60px) auto' } }, h('h2', { text: 'Store admin' }), h('p', { class: 'sub', text: 'Sign in with the owner email from your Main Panel.' }), msg ? h('div', { class: 'alert warn', text: msg }) : null, out, field('Email', email), field('Password', pw), go);
    f.addEventListener('submit', function (e) {
      e.preventDefault(); go.disabled = true; MK.clear(out);
      MK.post('/api/admin/login', { email: email.value.trim(), password: pw.value }).then(function (r) { MK.adminCsrf = r.csrf; start(r.email); }).catch(function (x) { go.disabled = false; out.appendChild(h('div', { class: 'alert bad', text: x.message })); });
    });
    root.appendChild(f);
  }

  /* ---------- shell ---------- */
  var NAV = [
    ['overview', 'Overview'], ['products', 'Products & bundles'], ['categories', 'Categories'], ['orders', 'Orders'], ['custom', 'Custom orders'], ['coupons', 'Coupons'], ['giftcards', 'Gift Cards'], ['transactions', 'Transactions'], ['customers', 'Customers'],
    '-',
    ['news', 'News & Updates'], ['votes', 'Vote Sites'], ['staff', 'Staff Team'], ['rules', 'Server Rules'],
    '-',
    ['server', 'Minecraft server'], ['customize', 'Store customization'], ['maintenance', 'Maintenance', { sub: true }], ['discord', 'Discord'], ['email', 'Email'], ['payments', 'Payments'], ['account', 'Security & audit'],
    '-',
    ['settings', 'Settings'], ['save-data', 'Save data', { sub: true }],
  ];
  function start(email) {
    A.get('/settings').then(function (s) { SET = s; MK.clear(root);
      var hdr = MK.$('app-header'); MK.clear(hdr).appendChild(h('header', { class: 'top' }, h('a', { class: 'brand', href: '/' }, MK.store && MK.store.logo ? (function () { var i = h('img', { class: 'logo', alt: '', src: MK.store.logo }); i.addEventListener('error', function () { i.replaceWith(h('span', { class: 'logo-fallback', text: 'A' })); }); return i; })() : h('span', { class: 'logo-fallback', text: 'A' }), h('span', { text: 'Admin' })),
        h('div', { class: 'top-tools' }, h('span', { class: 'muted small', text: email }), h('a', { class: 'btn ghost sm', href: '/', text: 'View store' }), h('button', { class: 'btn ghost sm', type: 'button', text: 'Log out', onclick: function () { A.post('/logout').then(function () { location.reload(); }); } }))));
      var side = h('nav', { class: 'side panel', 'aria-label': 'Admin' }, NAV.map(function (n) {
        if (n === '-') return h('div', { class: 'sep' });
        var opts = n[2] || {};
        return h('button', { type: 'button', class: opts.sub ? 'side-sub' : null, 'data-k': n[0], text: n[1], onclick: function () { go(n[0]); } });
      }));
      main = h('div', { class: 'stack', style: { 'min-width': '0' } });
      root.appendChild(h('div', { class: 'adm' }, side, main));
      var onHash = function () {
        var next = location.hash.replace('#', '');
        if (NAV.some(function (n) { return n[0] === next; }) && next !== cur) go(next);
      };
      if (!window.__mkHashBound) { window.__mkHashBound = true; window.addEventListener('hashchange', onHash); }
      var hsh = location.hash.replace('#', ''); go(NAV.some(function (n) { return n[0] === hsh; }) ? hsh : 'overview');
    }).catch(function (e) { if (e.status === 401) loginScreen('Session expired. Please log in again.'); else err(e); });
  }
  function go(k) {
    cur = k; history.replaceState(null, '', '#' + k);
    document.querySelectorAll('.side button').forEach(function (b) { if (b.getAttribute('data-k') === k) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    MK.clear(main); main.appendChild(h('div', { class: 'muted', text: 'Loading…' }));
    var fn = SECTIONS[k] || SECTIONS.overview;
    Promise.resolve().then(fn).then(function (nodes) { MK.clear(main); MK.add(main, nodes); }).catch(function (e) { if (e.status === 401) { loginScreen('Session expired. Please log in again.'); return; } MK.clear(main).appendChild(h('div', { class: 'alert bad', text: e.message })); });
  }
  var reload = function () { go(cur); };

  /* ---------- overview ---------- */
  function overview() {
    return Promise.all([A.get('/dashboard'), A.get('/settings')]).then(function (r) {
      var d = r[0], s = d.stats; SET = r[1]; var out = [title('Overview')];
      if (['SUSPENDED', 'REVOKED', 'AUTH_ERROR'].indexOf(d.mainPanel.state) >= 0) out.push(h('div', { class: 'alert bad', text: 'Main Panel status: ' + d.mainPanel.state + (d.mainPanel.lastError ? ' - ' + d.mainPanel.lastError : '') }));
      if (!d.plugin || d.plugin.status !== 'ACTIVE') out.push(h('div', { class: 'alert warn', text: 'No Minecraft server is connected. Customers cannot log in with Minecraft or buy items. Open "Minecraft server" to pair one.' }));
      if (s.failedTasks) out.push(h('div', { class: 'alert warn', text: s.failedTasks + ' delivery task(s) failed - open Orders to review and re-queue.' }));
      out.push(h('div', { class: 'grid3' }, stat('Revenue (all time)', MK.money(s.revenuePaise)), stat('Revenue (24h)', MK.money(s.revenue24hPaise)), stat('Deposits credited', MK.money(s.depositsPaise)), stat('Wallet balances held', MK.money(s.walletHeldPaise)),
        stat('Customers', s.customers), stat('Paid orders', s.orders), stat('Products', s.products), stat('Pending deposits', s.pendingDeposits), stat('Open deliveries', s.queued)));
      var online = d.plugin && d.plugin.lastSeenAt && Date.now() - d.plugin.lastSeenAt < 12 * 60 * 1000;
      out.push(h('div', { class: 'grid2' },
        h('div', { class: 'panel stack' }, h('h2', { text: 'Plugin connection' }), d.plugin ? h('div', { class: 'stack' }, h('div', { class: 'row' }, MK.pill(d.plugin.status), h('span', { class: 'pill ' + (online ? 'good' : 'warn'), text: online ? 'ONLINE' : 'NO RECENT CONTACT' })),
          h('p', { class: 'muted small', text: 'Last contact ' + MK.ago(d.plugin.lastSeenAt) + ' · last poll ' + MK.ago(d.plugin.lastPollAt) + (d.plugin.version ? ' · plugin ' + d.plugin.version : '') })) : h('p', { class: 'muted', text: 'Not paired.' })),
        h('div', { class: 'panel stack' }, h('h2', { text: 'Main Panel' }), h('div', { class: 'row' }, MK.pill(d.mainPanel.state)), h('p', { class: 'muted small', text: 'Last OK ' + MK.ago(d.mainPanel.lastOkAt) + ' · last heartbeat ' + MK.ago(d.mainPanel.lastHeartbeatAt) }))));
      out.push(h('h2', { text: 'Recent orders' }), ordersTable(d.recentOrders));
      return out;
    });
  }

  /* ---------- products ---------- */
  function products() {
    return Promise.all([A.get('/products'), A.get('/categories')]).then(function (r) {
      var cats = r[1].categories, byId = {}; cats.forEach(function (c) { byId[c.id] = c.name; });
      var rows = r[0].products.map(function (p) {
        var tr = h('tr', { class: 'click' }, h('td', null, h('b', { text: p.name })), h('td', { text: p.categoryId ? byId[p.categoryId] || '-' : '-' }), h('td', null, p.isBundle ? MK.pill('BUNDLE') : h('span', { class: 'muted small', text: 'single' })), h('td', { class: 'num', text: MK.money(p.pricePaise) }), h('td', { class: 'num', text: p.rewards.length }), h('td', null, p.active ? MK.pill('ACTIVE') : MK.pill('HIDDEN')));
        tr.addEventListener('click', function () { productForm(p, cats); }); return tr;
      });
      return [title('Products & bundles', h('button', { class: 'btn', type: 'button', text: '+ New product', onclick: function () { productForm(null, cats); } })), table(['Name', 'Category', 'Type', '#Price', '#Rewards', 'Status'], rows, { empty: 'No products yet. Create your first one.' })];
    });
  }
  function productForm(p, cats) {
    var isNew = !p; p = p || { name: '', tagline: '', description: '', pricePaise: 0, image: '', perks: [], badge: '', colour: '', featured: false, active: true, isBundle: false, sort: 0, categoryId: '', rewards: [{ label: '', command: '' }] };
    var f = {
      name: inp(p.name, { maxlength: 80 }), tagline: inp(p.tagline, { maxlength: 140 }), description: area(p.description, { maxlength: 1000 }), price: inp(isNew ? '' : (p.pricePaise / 100).toFixed(2), { inputmode: 'decimal', placeholder: '49.00' }),
      image: inp(p.image, { placeholder: 'https://…' }), cat: sel([['', '— none —']].concat(cats.map(function (c) { return [c.id, c.name]; })), p.categoryId || ''), badge: inp(p.badge, { maxlength: 24 }), sort: inp(p.sort, { inputmode: 'numeric' }),
      colour: sel([['', 'Store default']].concat(PALKEYS.map(function (k) { return [k, k]; })), p.colour), perks: area((p.perks || []).join('\n'), { placeholder: 'One perk per line' }),
    };
    var cf = check('Featured ("most popular")', p.featured), ca = check('Visible in store', p.active), cb = check('Bundle (several rewards tracked separately)', p.isBundle);
    var rewardsHost = h('div'); var rows = [];
    function addRow(r) {
      var l = inp(r.label, { placeholder: 'Reward label (e.g. 64 Diamonds)', maxlength: 80 }), c = inp(r.command, { placeholder: 'give %player% diamond 64', maxlength: 256 });
      var row = { l: l, c: c }; rows.push(row);
      var el = h('div', { class: 'reward-row' }, l, c, h('button', { type: 'button', title: 'Remove', text: '✕', onclick: function () { if (rows.length < 2) return; rows.splice(rows.indexOf(row), 1); el.remove(); } }));
      rewardsHost.appendChild(el);
    }
    (p.rewards.length ? p.rewards : [{ label: '', command: '' }]).forEach(addRow);
    var msg = h('div'); var m;
    var save = h('button', { class: 'btn', type: 'button', text: isNew ? 'Create product' : 'Save changes', onclick: function () {
      var body = { name: f.name.value, tagline: f.tagline.value, description: f.description.value, price: f.price.value.trim(), image: f.image.value.trim(), categoryId: f.cat.value === '' ? null : Number(f.cat.value), badge: f.badge.value, colour: f.colour.value, sort: f.sort.value || 0,
        featured: cf.get(), active: ca.get(), isBundle: cb.get(), perks: f.perks.value.split('\n'), rewards: rows.map(function (r) { return { label: r.l.value, command: r.c.value }; }) };
      save.disabled = true; MK.clear(msg);
      (isNew ? A.post('/products', body) : A.put('/products/' + p.id, body)).then(function () { m.close(); MK.toast('Saved ✓'); reload(); }).catch(function (e) { save.disabled = false; msg.appendChild(h('div', { class: 'alert bad', text: e.message })); });
    } });
    var del = isNew ? null : h('button', { class: 'btn danger', type: 'button', text: 'Delete', onclick: function () { if (confirm('Delete "' + p.name + '"? Past orders keep their history.')) A.del('/products/' + p.id).then(function () { m.close(); reload(); }).catch(err); } });
    var body = h('div', { class: 'stack' }, msg, h('div', { class: 'grid2' }, field('Product name', f.name), field('Price (₹)', f.price, 'Always read from the database at purchase time.')), field('Tagline', f.tagline), field('Description', f.description),
      h('div', { class: 'grid2' }, field('Image URL', f.image, 'https only'), field('Category', f.cat)), h('div', { class: 'grid3' }, field('Badge', f.badge), field('Card colour', f.colour), field('Sort order', f.sort)),
      field('Perks shown on the card', f.perks), h('div', { class: 'row' }, cf.el, ca.el, cb.el),
      h('div', null, h('label', { class: 'muted small', text: 'DELIVERY COMMANDS / REWARDS' }), h('p', { class: 'muted small', text: 'Use %player% for the buyer\'s verified Minecraft name. Every row is delivered and tracked as its own task.' }), rewardsHost,
        h('button', { class: 'btn ghost sm', type: 'button', text: '+ Add reward', onclick: function () { addRow({ label: '', command: '' }); } })), h('div', { class: 'row end' }, del, save));
    m = MK.modal(isNew ? 'New product' : 'Edit product', body, { wide: true });
  }

  /* ---------- categories ---------- */
  function categories() {
    return A.get('/categories').then(function (r) {
      var rows = r.categories.map(function (c) { var tr = h('tr', { class: 'click' }, h('td', null, h('b', { text: c.name })), h('td', { class: 'muted', text: c.description }), h('td', { class: 'num', text: c.products }), h('td', null, c.active ? MK.pill('ACTIVE') : MK.pill('HIDDEN'))); tr.addEventListener('click', function () { catForm(c); }); return tr; });
      return [title('Categories', h('button', { class: 'btn', type: 'button', text: '+ New category', onclick: function () { catForm(null); } })), table(['Name', 'Description', '#Products', 'Status'], rows, { empty: 'No categories yet.' })];
    });
  }
  function catForm(c) {
    var isNew = !c; c = c || { name: '', description: '', image: '', sort: 0, active: true };
    var n = inp(c.name, { maxlength: 60 }), d = area(c.description, { maxlength: 300 }), i = inp(c.image, { placeholder: 'https://…' }), s = inp(c.sort), act = check('Visible in store', c.active); var m, msg = h('div');
    var save = h('button', { class: 'btn', type: 'button', text: 'Save', onclick: function () { var b = { name: n.value, description: d.value, image: i.value.trim(), sort: s.value || 0, active: act.get() }; save.disabled = true; (isNew ? A.post('/categories', b) : A.put('/categories/' + c.id, b)).then(function () { m.close(); reload(); }).catch(function (e) { save.disabled = false; MK.clear(msg).appendChild(h('div', { class: 'alert bad', text: e.message })); }); } });
    var del = isNew ? null : h('button', { class: 'btn danger', type: 'button', text: 'Delete', onclick: function () { if (confirm('Delete this category? Its products stay in the store, uncategorised.')) A.del('/categories/' + c.id).then(function () { m.close(); reload(); }).catch(err); } });
    m = MK.modal(isNew ? 'New category' : 'Edit category', h('div', { class: 'stack' }, msg, field('Name', n), field('Description', d), field('Icon / image URL', i), field('Sort order', s), act.el, h('div', { class: 'row end' }, del, save)));
  }

  /* ---------- orders ---------- */
  function ordersTable(list) {
    var rows = list.map(function (o) {
      var tr = h('tr', { class: 'click' }, h('td', { class: 'mono', text: o.id }), h('td', null, o.discord || h('span', { class: 'muted', text: '—' })), h('td', { text: o.minecraft }), h('td', null, h('b', { text: o.product }), o.kind !== 'PURCHASE' ? h('span', { class: 'muted small', text: ' · ' + o.kind.toLowerCase() }) : null, o.isBundle ? h('span', { class: 'muted small', text: ' · bundle' }) : null),
        h('td', { class: 'num', text: o.amountPaise ? MK.money(o.amountPaise) : '—' }), h('td', null, MK.pill(o.paymentStatus === 'PAID' ? 'PAID' : 'NOT_APPLICABLE')), h('td', null, MK.pill(o.deliveryStatus), h('span', { class: 'muted small', text: ' ' + o.progress.delivered + '/' + o.progress.total })), h('td', { text: MK.date(o.createdAt) }));
      tr.addEventListener('click', function () { orderDetail(o.id); }); return tr;
    });
    return table(['Order', 'Discord', 'Minecraft', 'Product', '#Amount', 'Payment', 'Delivery', 'Created'], rows, { empty: 'No orders found.' });
  }
  var oq = { q: '', status: '', kind: '', sort: 'created', dir: 'desc', offset: 0 };
  function orders() {
    var qs = new URLSearchParams(Object.assign({}, oq, { limit: 25 })).toString();
    return A.get('/orders?' + qs).then(function (r) {
      var q = inp(oq.q, { placeholder: 'Search order, player, Discord, product' }); var st = sel([['', 'Any delivery status'], ['PENDING', 'Pending'], ['PROCESSING', 'Processing'], ['RECEIVED', 'Received'], ['SCHEDULED', 'Scheduled'], ['DELIVERED', 'Delivered'], ['FAILED', 'Failed'], ['CANCELLED', 'Cancelled']], oq.status);
      var kd = sel([['', 'All types'], ['PURCHASE', 'Purchases'], ['GIVEAWAY', 'Giveaways'], ['MANUAL', 'Manual'], ['CUSTOM', 'Custom']], oq.kind); var so = sel([['created', 'Newest'], ['amount', 'Amount'], ['product', 'Product'], ['status', 'Status']], oq.sort);
      var apply = function () { oq.q = q.value; oq.status = st.value; oq.kind = kd.value; oq.sort = so.value; oq.offset = 0; reload(); };
      q.addEventListener('keydown', function (e) { if (e.key === 'Enter') apply(); });
      var pager = h('div', { class: 'row' }, h('button', { class: 'btn ghost sm', type: 'button', text: '← Prev', disabled: oq.offset === 0, onclick: function () { oq.offset = Math.max(0, oq.offset - 25); reload(); } }), h('span', { class: 'muted small', text: (r.total ? oq.offset + 1 : 0) + '–' + Math.min(oq.offset + 25, r.total) + ' of ' + r.total }), h('button', { class: 'btn ghost sm', type: 'button', text: 'Next →', disabled: oq.offset + 25 >= r.total, onclick: function () { oq.offset += 25; reload(); } }));
      return [title('Order history'), h('div', { class: 'panel row' }, h('div', { class: 'grow' }, q), st, kd, so, h('button', { class: 'btn sm', type: 'button', text: 'Apply', onclick: apply })), ordersTable(r.orders), pager];
    });
  }
  function orderDetail(id) {
    var body = h('div', { class: 'stack' }), m = MK.modal('Order ' + id, body, { wide: true });
    A.get('/orders/' + id).then(function (r) {
      var o = r.order; MK.clear(body);
      body.appendChild(h('div', { class: 'row' }, h('b', { text: o.product }), MK.pill(o.deliveryStatus), MK.pill(o.paymentStatus === 'PAID' ? 'PAID' : 'NOT_APPLICABLE'), h('span', { class: 'muted small', text: o.kind.toLowerCase() + ' · ' + MK.date(o.createdAt) })));
      body.appendChild(h('p', { class: 'muted small', text: 'Minecraft: ' + o.minecraft + (o.discord ? ' · Discord: ' + o.discord : '') + ' · Amount: ' + (o.amountPaise ? MK.money(o.amountPaise) : 'none') + (o.quantity > 1 ? ' · qty ' + o.quantity : '') + (o.createdBy ? ' · by ' + o.createdBy : '') + (o.note ? ' · note: ' + o.note : '') }));
      body.appendChild(h('p', { class: 'muted small', text: 'Progress: ' + o.progress.delivered + ' of ' + o.progress.total + ' rewards delivered' }));
      body.appendChild(table(['Reward', 'Command', 'Status', 'Polls', ''], o.tasks.map(function (t) {
        var acts = h('div', { class: 'row' });
        if (['FETCHED', 'QUEUED'].indexOf(t.rawStatus) >= 0) acts.appendChild(h('button', { class: 'btn ghost sm', type: 'button', text: 'Cancel', onclick: function () { A.post('/tasks/' + t.id + '/cancel').then(function () { m.close(); orderDetail(id); reload(); }).catch(err); } }));
        if (['FAILED', 'FETCHED', 'RECEIVED'].indexOf(t.rawStatus) >= 0) acts.appendChild(h('button', { class: 'btn ghost sm', type: 'button', text: 'Re-queue', onclick: function () { if (confirm('Re-queue this reward? If the plugin already ran it, the player may receive it twice.')) A.post('/tasks/' + t.id + '/requeue').then(function () { m.close(); orderDetail(id); reload(); }).catch(err); } }));
        return h('tr', null, h('td', { text: t.label }), h('td', { class: 'mono small', text: t.command }), h('td', null, MK.pill(t.status), t.failReason ? h('div', { class: 'small neg', text: t.failReason }) : null), h('td', { class: 'num', text: t.fetchCount }), h('td', null, acts));
      })));
      var footerActs = h('div', { class: 'row end' });
      if (o.tasks.some(function (t) { return ['QUEUED', 'FETCHED'].indexOf(t.rawStatus) >= 0; })) {
        footerActs.appendChild(h('button', { class: 'btn danger sm', type: 'button', text: 'Cancel undelivered rewards', onclick: function () { if (confirm('Cancel every reward the plugin has not confirmed yet?')) A.post('/orders/' + id + '/cancel').then(function () { m.close(); reload(); }).catch(err); } }));
      }
      if (o.kind === 'PURCHASE' && o.paymentStatus === 'PAID' && o.amountPaise > 0) {
        footerActs.appendChild(h('button', { class: 'btn ghost sm', type: 'button', text: 'Refund to Wallet (' + MK.money(o.amountPaise) + ')', onclick: function () {
          var reason = prompt('Optional refund note for customer email & ledger:', 'Admin refund');
          if (reason === null) return;
          A.post('/orders/' + id + '/refund', { note: reason }).then(function () {
            MK.toast('Order refunded to customer wallet ✓');
            m.close();
            reload();
          }).catch(err);
        } }));
      }
      if (footerActs.childNodes.length) body.appendChild(footerActs);
    }).catch(function (e) { MK.clear(body).appendChild(h('div', { class: 'alert bad', text: e.message })); });
  }

  /* ---------- custom orders ---------- */
  function custom() {
    var kind = sel([['GIVEAWAY', 'Giveaway'], ['MANUAL', 'Manual order'], ['CUSTOM', 'Custom reward']], 'GIVEAWAY'), mc = inp('', { maxlength: 16, placeholder: 'Minecraft username' }), name = inp('', { maxlength: 80, placeholder: 'e.g. Event winner prize' }), note = inp('', { maxlength: 300 }), when = inp('', { type: 'datetime-local' });
    var host = h('div'), rows = [];
    function add() { var l = inp('', { placeholder: 'Label', maxlength: 80 }), c = inp('', { placeholder: 'give %player% diamond 5', maxlength: 256 }); var row = { l: l, c: c }; rows.push(row); var el = h('div', { class: 'reward-row' }, l, c, h('button', { type: 'button', text: '✕', onclick: function () { if (rows.length < 2) return; rows.splice(rows.indexOf(row), 1); el.remove(); } })); host.appendChild(el); }
    add(); var msg = h('div');
    var go2 = h('button', { class: 'btn', type: 'button', text: 'Queue delivery', onclick: function () {
      go2.disabled = true; MK.clear(msg);
      A.post('/orders/custom', { kind: kind.value, minecraft: mc.value.trim(), name: name.value, note: note.value, deliverAt: when.value ? new Date(when.value).getTime() : null, rewards: rows.map(function (r) { return { label: r.l.value, command: r.c.value }; }) })
        .then(function (r) { MK.toast('Queued: order ' + r.order.id); go('orders'); }).catch(function (e) { go2.disabled = false; msg.appendChild(h('div', { class: 'alert bad', text: e.message })); });
    } });
    return [title('Custom orders & giveaways'), h('div', { class: 'panel stack' }, h('p', { class: 'sub', text: 'Not shown in the catalogue and never charges a wallet. Delivered through the same plugin queue with the same confirmation steps.' }), msg,
      h('div', { class: 'grid2' }, field('Type', kind), field('Minecraft username', mc)), field('Title', name), field('Internal note', note), field('Deliver at (optional, leave empty for now)', when),
      h('div', null, h('label', { class: 'muted small', text: 'COMMANDS' }), host, h('button', { class: 'btn ghost sm', type: 'button', text: '+ Add command', onclick: add })), go2)];
  }

  /* ---------- transactions ---------- */
  function transactions() {
    return A.get('/transactions?limit=200').then(function (r) {
      var rows = r.transactions.map(function (t) {
        var dep = t.kind === 'deposit';
        return h('tr', null, h('td', { text: MK.date(t.at) }), h('td', { text: t.customer || '-' }), h('td', null, MK.pill(dep ? 'DEPOSIT' : t.type)), h('td', { class: 'num ' + (dep || t.amountPaise > 0 ? 'pos' : 'neg'), text: (dep ? '+' : t.amountPaise > 0 ? '+' : '') + MK.money(dep ? t.amountPaise : t.amountPaise) }),
          h('td', null, dep ? MK.pill(t.expired && t.status === 'PENDING' ? 'EXPIRED' : t.status) : h('span', { class: 'muted small', text: 'bal ' + MK.money(t.balanceAfterPaise) })), h('td', { class: 'muted small mono', text: dep ? t.id : (t.note || '') }));
      });
      return [title('Transaction history'), h('p', { class: 'muted small', text: 'Deposits and wallet movements. Orders are listed separately under Orders.' }), table(['Date', 'Customer', 'Type', '#Amount', 'Status', 'Reference'], rows, { empty: 'No transactions yet.' })];
    });
  }

  /* ---------- customers ---------- */
  var cq = '';
  function customers() {
    return A.get('/customers?q=' + encodeURIComponent(cq)).then(function (r) {
      var q = inp(cq, { placeholder: 'Search Discord, Minecraft or ID' }); var s = function () { cq = q.value.trim(); reload(); }; q.addEventListener('keydown', function (e) { if (e.key === 'Enter') s(); });
      var rows = r.customers.map(function (c) { var tr = h('tr', { class: 'click' }, h('td', { text: '#' + c.id }), h('td', { text: c.discord ? c.discord.username : '—' }), h('td', { text: c.minecraft ? c.minecraft.username : '—' }), h('td', { class: 'num', text: MK.money(c.balancePaise) }), h('td', { text: MK.date(c.createdAt) })); tr.addEventListener('click', function () { customerDetail(c.id); }); return tr; });
      return [title('Customers'), h('div', { class: 'panel row' }, h('div', { class: 'grow' }, q), h('button', { class: 'btn sm', type: 'button', text: 'Search', onclick: s })), table(['ID', 'Discord', 'Minecraft', '#Wallet', 'Joined'], rows, { empty: 'No customers yet.' })];
    });
  }
  function customerDetail(id) {
    var body = h('div', { class: 'stack' }), m = MK.modal('Customer #' + id, body, { wide: true });
    A.get('/customers/' + id).then(function (r) {
      var c = r.customer; MK.clear(body);
      body.appendChild(h('div', { class: 'row' }, c.minecraft ? h('img', { class: 'head-mc', alt: '', src: MK.mcHead(c.minecraft.username) }) : null, h('div', { class: 'grow' }, h('b', { text: (c.discord ? c.discord.username : '') + (c.discord && c.minecraft ? ' · ' : '') + (c.minecraft ? c.minecraft.username : '') }), h('div', { class: 'muted small', text: c.discord ? 'Discord ID ' + c.discord.id : 'Minecraft-only account' })), h('div', { class: 'balance', text: MK.money(c.balancePaise) })));
      var amt = inp('', { placeholder: '+100 or -50 (₹)', inputmode: 'decimal' }), note = inp('', { placeholder: 'Reason', maxlength: 200 });
      body.appendChild(h('div', { class: 'panel stack' }, h('h3', { text: 'Wallet adjustment' }), h('div', { class: 'grid2' }, field('Amount', amt), field('Note', note)), h('button', { class: 'btn sm', type: 'button', text: 'Apply adjustment', onclick: function () { A.post('/customers/' + id + '/adjust', { amount: amt.value, note: note.value }).then(function (x) { MK.toast('New balance ' + MK.money(x.balancePaise)); m.close(); customerDetail(id); reload(); }).catch(err); } })));
      body.appendChild(h('h3', { text: 'Orders' })); body.appendChild(ordersTable(r.orders));
      body.appendChild(h('h3', { text: 'Wallet activity' }));
      body.appendChild(table(['Date', 'Details', '#Amount', 'Status'], r.transactions.map(function (t) { var dep = t.kind === 'deposit'; return h('tr', null, h('td', { text: MK.date(t.at) }), h('td', { text: dep ? 'Deposit ' + t.id : t.type + (t.note ? ' - ' + t.note : '') }), h('td', { class: 'num', text: MK.money(t.amountPaise) }), h('td', null, MK.pill(dep ? t.status : 'DONE'))); }), { empty: 'No activity.' }));
    }).catch(function (e) { MK.clear(body).appendChild(h('div', { class: 'alert bad', text: e.message })); });
  }

  /* ---------- Minecraft server + Main Panel ---------- */
  function server() {
    return A.get('/settings').then(function (s) {
      SET = s; var sv = s.server, mp = s.main, out = [title('Minecraft server & plugin')];
      var online = sv && sv.lastSeenAt && Date.now() - sv.lastSeenAt < 12 * 60 * 1000;
      var card = h('div', { class: 'panel stack' }, h('h2', { text: 'Connected server' }));
      if (sv && sv.status === 'ACTIVE') {
        card.appendChild(h('div', { class: 'row' }, MK.pill('ACTIVE'), h('span', { class: 'pill ' + (online ? 'good' : 'warn'), text: online ? 'PLUGIN ONLINE' : 'NO RECENT CONTACT' })));
        card.appendChild(h('p', { class: 'muted small', text: sv.name + ' · ID ' + sv.id + ' · paired ' + MK.date(sv.pairedAt) + ' · last contact ' + MK.ago(sv.lastSeenAt) + ' · last poll ' + MK.ago(sv.lastPollAt) + (sv.version ? ' · plugin ' + sv.version : '') }));
        card.appendChild(h('p', { class: 'muted small', text: 'Exactly one server can be connected. To use a different one, disconnect this one first.' }));
        card.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn danger sm', type: 'button', text: 'Disconnect / revoke server', onclick: function () { confirmPassword('Revoke server', function (pw) { return A.post('/server/revoke', { password: pw }).then(function () { MK.toast('Server revoked'); reload(); }); }); } })));
      } else {
        card.appendChild(h('div', { class: 'alert warn', text: sv && sv.status === 'REVOKED' ? 'The previous server was revoked and can no longer connect. Pair a new one.' : 'No server connected yet.' }));
        var box = h('div');
        card.appendChild(h('button', { class: 'btn', type: 'button', text: 'Generate pairing code', onclick: function () {
          A.post('/server/pairing-code').then(function (r) {
            MK.clear(box).appendChild(h('div', { class: 'stack' }, h('div', { class: 'cmd' }, h('code', { text: r.code }), h('button', { class: 'btn ghost sm', type: 'button', text: 'Copy', onclick: function () { MK.copy(r.code, 'Code copied'); } })),
              h('p', { class: 'muted small', text: 'Valid for 15 minutes, single use. Send it from the plugin to POST ' + location.origin + '/api/plugin/pair as {"code": "…"}. The plugin receives its own API key.' })));
          }).catch(err);
        } })); card.appendChild(box);
      }
      out.push(card);
      var mpc = h('div', { class: 'panel stack' }, h('h2', { text: 'Main Panel connection' }));
      if (!mp.contractConfirmed) mpc.appendChild(h('div', { class: 'alert warn', text: 'API contract unconfirmed - see data/contract.json / README.' }));
      mpc.appendChild(h('div', { class: 'row' }, MK.pill(mp.state), h('span', { class: 'muted small', text: mp.url + ' · panel ' + mp.panelId })));
      mpc.appendChild(h('p', { class: 'muted small', text: 'Last OK ' + MK.ago(mp.lastOkAt) + ' · last heartbeat ' + MK.ago(mp.lastHeartbeatAt) + (mp.lastError ? ' · last error: ' + mp.lastError : '') + (mp.serverInfoError ? ' · server-info error: ' + mp.serverInfoError : '') }));
      mpc.appendChild(h('div', { class: 'row' }, h('button', { class: 'btn ghost sm', type: 'button', text: 'Send heartbeat & sync server info', onclick: function () { A.post('/main/refresh').then(function () { MK.toast('Synced'); reload(); }).catch(err); } }),
        h('button', { class: 'btn ghost sm', type: 'button', text: 'Rotate panel secret', onclick: function () { confirmPassword('Rotate secret', function (pw) { return A.post('/main/rotate-secret', { password: pw }).then(function () { MK.toast('Secret rotated ✓'); reload(); }); }); } })));
      out.push(mpc);
      return out;
    });
  }

  /* ---------- store customization ---------- */
  function customize() {
    return A.get('/settings').then(function (s) {
      var c = s.store;
      var bg0 = c.background || { type: 'animated', url: '', opacity: 55, blur: 0, overlay: 45, position: 'center center', loop: true };
      var f = {
        name: inp(c.name, { maxlength: 60 }), icon: inp(c.icon, { placeholder: 'https://…' }), logo: inp(c.logo, { placeholder: 'https://…' }), favicon: inp(c.favicon, { placeholder: 'https://…' }), invite: inp(c.discordInvite, { placeholder: 'https://discord.gg/…' }),
        host: inp(c.mcHost, { placeholder: 'play.mangomc.xyz' }), port: inp(c.mcPort, { placeholder: '25565', inputmode: 'numeric' }),
        bedrockHost: inp(c.bedrockHost, { placeholder: 'Same as Java IP if blank' }), bedrockPort: inp(c.bedrockPort || '19132', { placeholder: '19132', inputmode: 'numeric' }),
        editions: sel([['both', 'Java & Bedrock Edition'], ['java', 'Java Edition Only'], ['bedrock', 'Bedrock Edition Only']], c.serverEditions || 'both'),
        desc: area(c.description, { maxlength: 300 }), site: inp(c.website, { placeholder: 'https://…' }), colour: sel(PALKEYS.map(function (k) { return [k, k]; }), c.defaultColour),
      };
      var lbOn = check('Show public Supporter Leaderboard', c.leaderboardEnabled !== false);
      var lbSpend = check('Show total spend amounts on Leaderboard', !!c.showRevenueLeaderboard);

      /* Background controls inside Store customization */
      var bgType = sel([['animated', 'Animated Background'], ['image', 'Image Background'], ['video', 'Video Background']], bg0.type || 'animated');
      var bgUrl = inp(bg0.url || '', { placeholder: 'https://… or upload a file below' });
      var bgPos = sel([
        ['center center', 'Center'], ['top center', 'Top'], ['bottom center', 'Bottom'],
        ['left center', 'Left'], ['right center', 'Right'],
        ['top left', 'Top Left'], ['top right', 'Top Right'],
        ['bottom left', 'Bottom Left'], ['bottom right', 'Bottom Right'],
      ], bg0.position || 'center center');
      var bgOp = h('input', { type: 'range', min: '0', max: '100', value: String(bg0.opacity ?? 55) });
      var bgOpOut = h('output', { text: (bg0.opacity ?? 55) + '%' });
      var bgBlur = h('input', { type: 'range', min: '0', max: '30', value: String(bg0.blur ?? 0) });
      var bgBlurOut = h('output', { text: (bg0.blur ?? 0) + 'px' });
      var bgOv = h('input', { type: 'range', min: '0', max: '95', value: String(bg0.overlay ?? 45) });
      var bgOvOut = h('output', { text: (bg0.overlay ?? 45) + '%' });
      var bgLoop = check('Loop background video', bg0.loop !== false);
      var bgFile = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm' });
      var uploadStatus = h('div');
      var bgUrlField = field('Background image or video URL', bgUrl, 'Supports https:// links or uploaded /uploads/ files.');
      var bgUploadBtn = h('button', { class: 'btn ghost sm', type: 'button', text: 'Upload selected file' });
      var bgHeroBtn = h('button', { class: 'btn ghost sm', type: 'button', text: 'Use Hero Islands art', onclick: function () { bgType.value = 'image'; bgUrl.value = '/img/hero-islands.jpg'; paintBgPrev(); } });
      var bgPrevStage = h('div', { class: 'bg-preview-stage' });
      var bgPrevLayer = h('div');
      bgPrevStage.appendChild(bgPrevLayer);
      bgPrevStage.appendChild(h('div', { class: 'bg-preview-content' },
        h('div', { class: 'bg-preview-card' }, h('b', { text: 'Live Background Preview' }), h('div', { class: 'muted small', text: 'Applied globally across all MANGO SMP pages' }))));

      function currentBg() {
        return {
          type: bgType.value,
          url: bgUrl.value.trim(),
          opacity: Number(bgOp.value),
          blur: Number(bgBlur.value),
          overlay: Number(bgOv.value),
          position: bgPos.value,
          loop: bgLoop.get(),
        };
      }
      function paintBgPrev() {
        bgOpOut.textContent = bgOp.value + '%';
        bgBlurOut.textContent = bgBlur.value + 'px';
        bgOvOut.textContent = bgOv.value + '%';
        var t = bgType.value;
        bgUrlField.hidden = t === 'animated';
        bgLoop.el.hidden = t !== 'video';
        MK.renderBackgroundLayer(bgPrevLayer, currentBg(), true);
      }

      bgUploadBtn.addEventListener('click', function () {
        var file = bgFile.files && bgFile.files[0];
        if (!file) { MK.toast('Select an image or video file first'); return; }
        var isVid = /^video\//.test(file.type) || /\.(mp4|webm)$/i.test(file.name);
        var max = isVid ? 30 * 1024 * 1024 : 10 * 1024 * 1024;
        if (file.size > max) { MK.clear(uploadStatus).appendChild(h('div', { class: 'alert bad', text: 'File is too large (max ' + (isVid ? '30 MB for video' : '10 MB for image') + ').' })); return; }
        bgUploadBtn.disabled = true; bgUploadBtn.textContent = 'Uploading…'; MK.clear(uploadStatus);
        fetch('/api/admin/upload/background', {
          method: 'POST',
          headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-CSRF-Token': MK.adminCsrf || '' },
          credentials: 'same-origin',
          body: file,
        }).then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (j) {
            if (!r.ok) throw new Error((j.error && j.error.message) || 'Upload failed (' + r.status + ')');
            return j;
          });
        }).then(function (res) {
          bgType.value = res.kind;
          bgUrl.value = res.url;
          paintBgPrev();
          MK.clear(uploadStatus).appendChild(h('div', { class: 'alert good', text: 'Uploaded ' + res.kind + ' (' + Math.round(res.bytes / 1024) + ' KB) ✓ Click Save store settings to apply globally.' }));
        }).catch(function (e) {
          MK.clear(uploadStatus).appendChild(h('div', { class: 'alert bad', text: e.message }));
        }).then(function () {
          bgUploadBtn.disabled = false; bgUploadBtn.textContent = 'Upload selected file';
        });
      });

      [bgType, bgUrl, bgPos, bgOp, bgBlur, bgOv].forEach(function (el) { el.addEventListener('input', paintBgPrev); el.addEventListener('change', paintBgPrev); });
      bgLoop.el.addEventListener('change', paintBgPrev);

      var prev = h('div', { class: 'preview' }); var swatch = h('span', { class: 'swatch', style: { background: s.palette[c.defaultColour] || '#ff7a18', cursor: 'default' } });
      function paintPrev() {
        MK.clear(prev); var img = function (u) { if (!MK.safeHref(u)) return null; var i = h('img', { alt: '', src: u }); i.addEventListener('error', function () { i.style.opacity = '.25'; }); return i; };
        prev.appendChild(h('div', { class: 'row' }, img(f.logo.value) || img(f.icon.value) || h('span', { class: 'logo-fallback', text: (f.name.value || 'M').charAt(0).toUpperCase() }), h('b', { text: f.name.value || 'MANGO SMP' })));
        prev.appendChild(h('div', { class: 'row' }, h('span', { class: 'muted small', text: 'Favicon:' }), img(f.favicon.value) || h('span', { class: 'muted small', text: 'default' }), swatch));
        swatch.style.background = s.palette[f.colour.value] || '#ff7a18';
      }
      ['name', 'icon', 'logo', 'favicon', 'colour'].forEach(function (k) { f[k].addEventListener('input', paintPrev); f[k].addEventListener('change', paintPrev); }); paintPrev();
      paintBgPrev();

      var msg = h('div'); var save = h('button', { class: 'btn', type: 'button', text: 'Save store settings', onclick: function () {
        save.disabled = true; MK.clear(msg);
        var bgPayload = currentBg();
        A.put('/settings/store', {
          name: f.name.value, icon: f.icon.value.trim(), logo: f.logo.value.trim(), favicon: f.favicon.value.trim(),
          discordInvite: f.invite.value.trim(), mcHost: f.host.value.trim(), mcPort: f.port.value.trim(),
          bedrockHost: f.bedrockHost.value.trim(), bedrockPort: f.bedrockPort.value.trim(), serverEditions: f.editions.value,
          leaderboardEnabled: lbOn.get(), showRevenueLeaderboard: lbSpend.get(),
          description: f.desc.value, website: f.site.value.trim(), defaultColour: f.colour.value,
          background: bgPayload,
        })
          .then(function (r) {
            if (MK.store) MK.store.background = r.background || bgPayload;
            MK.applyBackground();
            MK.toast('Saved ✓ - synced to the Main Panel');
            MK.setFavicon(f.favicon.value.trim() || f.icon.value.trim());
            save.disabled = false;
          }).catch(function (e) { save.disabled = false; msg.appendChild(h('div', { class: 'alert bad', text: e.message })); });
      } });

      /* GLOBAL GLASS THEME controls immediately below Background (not inside Background) */
      var gl0 = Object.assign({}, MK.DEFAULT_GLASS, c.glassTheme || {});
      var presetsMap = s.glassPresets || {};
      var glEnabled = check('Enable Global Glass Theme across entire website', gl0.enabled !== false);
      var glPreset = gl0.preset || 'dark';
      var glPresets = [
        ['light', 'Light Glass'],
        ['dark', 'Dark Glass'],
        ['frosted', 'Frosted Glass'],
        ['clear', 'Clear Glass'],
        ['custom', 'Custom Glass'],
      ];
      var rangeCtl = function (min, max, val, suffix) {
        var r = h('input', { type: 'range', min: String(min), max: String(max), value: String(val) });
        var o = h('output', { text: String(val) + (suffix || '%') });
        return { r: r, o: o, wrap: h('div', { class: 'range-row' }, r, o) };
      };
      var glIntensity = rangeCtl(0, 100, gl0.intensity ?? 78, '%');
      var glBlur = rangeCtl(0, 45, gl0.blur ?? 22, 'px');
      var glTrans = rangeCtl(0, 100, gl0.transparency ?? 62, '%');
      var glBorder = rangeCtl(0, 100, gl0.borderIntensity ?? 58, '%');
      var glRefl = rangeCtl(0, 100, gl0.reflectionIntensity ?? 68, '%');
      var glShadow = rangeCtl(0, 100, gl0.shadowIntensity ?? 58, '%');
      var glRadius = rangeCtl(4, 36, gl0.cornerRoundness ?? 22, 'px');
      var glBright = rangeCtl(0, 100, gl0.highlightBrightness ?? 64, '%');

      var glAnimOn = check('Enable glass animations', gl0.animationsEnabled !== false);
      var glAnimSpeed = sel([['slow', 'Slow & Smooth'], ['normal', 'Normal (Default)'], ['fast', 'Fast & Snappy']], gl0.animationSpeed || 'normal');
      var glHover = check('Hover effects', gl0.hoverEffects !== false);
      var glFloat = check('Floating effects', gl0.floatingEffects !== false);
      var glReflMove = check('Reflection movement', gl0.reflectionMovement !== false);
      var glAccent = h('input', { type: 'color', value: gl0.accentColor || '#ffa726', 'aria-label': 'Glass accent color' });
      var glHighlight = h('input', { type: 'color', value: gl0.highlightColor || '#ffffff', 'aria-label': 'Glass highlight color' });

      var glMsg = h('div');
      var glPreviewBadge = MK.pill(gl0.enabled !== false ? 'LIVE PREVIEW ACTIVE' : 'GLASS DISABLED');
      var glPreviewStage = h('div', { class: 'lg-preview-stage' },
        h('div', { class: 'lg-preview-bg' }),
        h('div', { class: 'lg-preview-card panel' },
          h('div', { class: 'row', style: { 'justify-content': 'space-between' } },
            h('b', { style: { 'font-family': 'var(--head)' }, text: 'Liquid Glass Preview' }),
            glPreviewBadge),
          h('p', { class: 'muted small', style: { margin: '0' }, text: 'Translucent Apple-style surface preserving your active background image, video, or aurora.' }),
          h('div', { class: 'row' },
            h('button', { class: 'btn sm', type: 'button', text: 'Sample CTA' }),
            h('button', { class: 'btn ghost sm', type: 'button', text: 'Secondary Glass' }))));

      var presetBtns = {};
      function currentGlass() {
        return {
          enabled: glEnabled.get(),
          preset: glPreset,
          intensity: Number(glIntensity.r.value),
          blur: Number(glBlur.r.value),
          transparency: Number(glTrans.r.value),
          borderIntensity: Number(glBorder.r.value),
          reflectionIntensity: Number(glRefl.r.value),
          shadowIntensity: Number(glShadow.r.value),
          cornerRoundness: Number(glRadius.r.value),
          highlightBrightness: Number(glBright.r.value),
          animationsEnabled: glAnimOn.get(),
          animationSpeed: glAnimSpeed.value,
          hoverEffects: glHover.get(),
          floatingEffects: glFloat.get(),
          reflectionMovement: glReflMove.get(),
          accentColor: glAccent.value,
          highlightColor: glHighlight.value,
        };
      }
      function syncGlassOutputs() {
        glIntensity.o.textContent = glIntensity.r.value + '%';
        glBlur.o.textContent = glBlur.r.value + 'px';
        glTrans.o.textContent = glTrans.r.value + '%';
        glBorder.o.textContent = glBorder.r.value + '%';
        glRefl.o.textContent = glRefl.r.value + '%';
        glShadow.o.textContent = glShadow.r.value + '%';
        glRadius.o.textContent = glRadius.r.value + 'px';
        glBright.o.textContent = glBright.r.value + '%';
        Object.keys(presetBtns).forEach(function (k) {
          presetBtns[k].setAttribute('aria-pressed', k === glPreset ? 'true' : 'false');
        });
      }
      function setGlassInputs(obj) {
        if (!obj) return;
        if (obj.enabled !== undefined) {
          var chk = glEnabled.el.querySelector('input');
          if (chk) chk.checked = !!obj.enabled;
        }
        if (obj.preset) glPreset = obj.preset;
        if (obj.intensity !== undefined) glIntensity.r.value = String(obj.intensity);
        if (obj.blur !== undefined) glBlur.r.value = String(obj.blur);
        if (obj.transparency !== undefined) glTrans.r.value = String(obj.transparency);
        if (obj.borderIntensity !== undefined) glBorder.r.value = String(obj.borderIntensity);
        if (obj.reflectionIntensity !== undefined) glRefl.r.value = String(obj.reflectionIntensity);
        if (obj.shadowIntensity !== undefined) glShadow.r.value = String(obj.shadowIntensity);
        if (obj.cornerRoundness !== undefined) glRadius.r.value = String(obj.cornerRoundness);
        if (obj.highlightBrightness !== undefined) glBright.r.value = String(obj.highlightBrightness);
        if (obj.animationsEnabled !== undefined) glAnimOn.el.querySelector('input').checked = !!obj.animationsEnabled;
        if (obj.animationSpeed !== undefined) glAnimSpeed.value = obj.animationSpeed;
        if (obj.hoverEffects !== undefined) glHover.el.querySelector('input').checked = !!obj.hoverEffects;
        if (obj.floatingEffects !== undefined) glFloat.el.querySelector('input').checked = !!obj.floatingEffects;
        if (obj.reflectionMovement !== undefined) glReflMove.el.querySelector('input').checked = !!obj.reflectionMovement;
        if (obj.accentColor) glAccent.value = obj.accentColor;
        if (obj.highlightColor) glHighlight.value = obj.highlightColor;
        syncGlassOutputs();
      }
      function previewGlass(markDirty) {
        syncGlassOutputs();
        var curG = currentGlass();
        glPreviewBadge.textContent = curG.enabled ? ('PREVIEW · ' + curG.preset.toUpperCase() + ' GLASS') : 'GLASS DISABLED';
        MK.applyGlassTheme(curG, { preview: true });
        if (markDirty) {
          MK.clear(glMsg).appendChild(h('div', { class: 'alert warn', text: 'Unsaved preview active locally. Click Save Changes to publish globally.' }));
        }
      }

      var glPresetGrid = h('div', { class: 'lg-preset-grid' }, glPresets.map(function (it) {
        var b = h('button', {
          class: 'lg-preset-btn',
          type: 'button',
          'aria-pressed': it[0] === glPreset ? 'true' : 'false',
          text: it[1],
          onclick: function () {
            glPreset = it[0];
            if (it[0] !== 'custom' && presetsMap[it[0]]) {
              setGlassInputs(presetsMap[it[0]]);
            }
            previewGlass(true);
          },
        });
        presetBtns[it[0]] = b;
        return b;
      }));

      [glIntensity.r, glBlur.r, glTrans.r, glBorder.r, glRefl.r, glShadow.r, glRadius.r, glBright.r].forEach(function (sl) {
        sl.addEventListener('input', function () { previewGlass(true); });
        sl.addEventListener('change', function () { previewGlass(true); });
      });
      [glEnabled.el, glAnimOn.el, glHover.el, glFloat.el, glReflMove.el].forEach(function (el) {
        el.addEventListener('change', function () { previewGlass(true); });
      });
      [glAnimSpeed, glAccent, glHighlight].forEach(function (el) {
        el.addEventListener('input', function () { previewGlass(true); });
        el.addEventListener('change', function () { previewGlass(true); });
      });

      var glSaveBtn = h('button', { class: 'btn', type: 'button', text: 'Save Changes', onclick: function () {
        glSaveBtn.disabled = true; MK.clear(glMsg);
        var gPayload = currentGlass();
        A.put('/settings/glass-theme', gPayload).then(function (res) {
          if (MK.store) MK.store.glassTheme = res.glassTheme;
          if (SET && SET.store) SET.store.glassTheme = res.glassTheme;
          setGlassInputs(res.glassTheme);
          MK.applyGlassTheme(res.glassTheme);
          MK.clear(glMsg).appendChild(h('div', { class: 'alert good', text: 'Global Glass Theme saved & applied site-wide ✓' }));
          MK.toast('Global Glass Theme saved ✓');
          glSaveBtn.disabled = false;
        }).catch(function (e) {
          glSaveBtn.disabled = false;
          MK.clear(glMsg).appendChild(h('div', { class: 'alert bad', text: e.message }));
        });
      } });

      var glPreviewBtn = h('button', { class: 'btn ghost sm', type: 'button', text: 'Live Preview', onclick: function () {
        previewGlass(true);
        MK.toast('Live preview updated');
      } });

      var glRevertBtn = h('button', { class: 'btn ghost sm', type: 'button', text: 'Revert Unsaved', onclick: function () {
        var saved = (SET && SET.store && SET.store.glassTheme) || gl0;
        setGlassInputs(saved);
        MK.applyGlassTheme(saved);
        MK.clear(glMsg);
        MK.toast('Reverted to last saved Glass Theme');
      } });

      var glResetBtn = h('button', { class: 'btn ghost danger sm', type: 'button', text: 'Reset to Default', onclick: function () {
        glResetBtn.disabled = true; MK.clear(glMsg);
        A.post('/settings/glass-theme/reset', {}).then(function (res) {
          if (MK.store) MK.store.glassTheme = res.glassTheme;
          if (SET && SET.store) SET.store.glassTheme = res.glassTheme;
          setGlassInputs(res.glassTheme);
          MK.applyGlassTheme(res.glassTheme);
          MK.clear(glMsg).appendChild(h('div', { class: 'alert good', text: 'Glass Theme reset to Apple Liquid Glass defaults ✓' }));
          MK.toast('Reset to default ✓');
          glResetBtn.disabled = false;
        }).catch(function (e) {
          glResetBtn.disabled = false;
          MK.clear(glMsg).appendChild(h('div', { class: 'alert bad', text: e.message }));
        });
      } });

      syncGlassOutputs();

      return [title('Store customization'), customizeTabs('customize'), h('div', { class: 'panel stack' }, msg, h('h3', { text: 'Live preview' }), prev, h('div', { class: 'grid2' }, field('Store name', f.name), field('Default colour', f.colour, 'Customers can still pick their own accent.')),
        h('div', { class: 'grid2' }, field('Store icon URL', f.icon), field('Store logo URL', f.logo)), field('Favicon URL', f.favicon, 'Shown in the browser tab. https links only.'),
        h('div', { class: 'grid3' }, field('Java server IP', f.host), field('Java port', f.port), field('Supported editions', f.editions)),
        h('div', { class: 'grid3' }, field('Bedrock IP (optional)', f.bedrockHost, 'Leave blank to use Java IP.'), field('Bedrock port', f.bedrockPort, 'Default is 19132.'), field('Discord invite', f.invite)),
        field('Server description', f.desc), field('Website URL', f.site),
        h('div', { class: 'row' }, lbOn.el, lbSpend.el),
        h('div', { class: 'panel stack', style: { background: 'rgba(8,11,15,.55)' } },
          h('h2', { style: { 'margin-bottom': '2px' }, text: 'Background' }),
          h('p', { class: 'sub', style: { 'margin-bottom': '4px' }, text: 'Configure the global background across every page of the website. Animation is enabled by default; signed-in players can pause it for their own view.' }),
          bgPrevStage,
          h('div', { class: 'grid2' }, field('Background type', bgType), field('Position', bgPos)),
          bgUrlField,
          h('div', { class: 'field' },
            h('label', { text: 'Direct upload (PNG, JPG, WebP, GIF max 10 MB · MP4, WebM max 30 MB)' }),
            h('div', { class: 'row' }, h('div', { class: 'grow' }, bgFile), bgUploadBtn, bgHeroBtn)),
          uploadStatus,
          h('div', { class: 'grid3' },
            field('Opacity', h('div', { class: 'range-row' }, bgOp, bgOpOut)),
            field('Blur', h('div', { class: 'range-row' }, bgBlur, bgBlurOut)),
            field('Overlay darkness', h('div', { class: 'range-row' }, bgOv, bgOvOut))),
          bgLoop.el),
        h('div', { class: 'panel stack', id: 'globalGlassThemeSection' },
          h('div', { class: 'mnt-head-row' },
            h('div', null,
              h('h2', { style: { 'margin-bottom': '2px' }, text: 'GLOBAL GLASS THEME' }),
              h('p', { class: 'sub', style: { 'margin-bottom': '0' }, text: 'Apple iPhone Liquid Glass UI applied consistently across Storefront, Navigation, Account, Maintenance, Backup Manager, and Admin.' })),
            glEnabled.el),
          glPreviewStage,
          glMsg,
          field('Theme appearance', glPresetGrid),
          h('div', { class: 'grid3' },
            field('Glass intensity', glIntensity.wrap),
            field('Background blur', glBlur.wrap),
            field('Transparency', glTrans.wrap)),
          h('div', { class: 'grid3' },
            field('Border intensity', glBorder.wrap),
            field('Reflection intensity', glRefl.wrap),
            field('Shadow intensity', glShadow.wrap)),
          h('div', { class: 'grid3' },
            field('Corner roundness', glRadius.wrap),
            field('Highlight brightness', glBright.wrap),
            field('Animation speed', glAnimSpeed)),
          h('div', { class: 'grid2' },
            field('Accent color', glAccent),
            field('Glass highlight color', glHighlight)),
          h('div', { class: 'row' }, glAnimOn.el, glHover.el, glFloat.el, glReflMove.el),
          h('div', { class: 'row' }, glSaveBtn, glPreviewBtn, glRevertBtn, glResetBtn)),
        save)];
    });
  }

  /* ---------- CMS: News & Updates ---------- */
  function news() {
    return A.get('/news').then(function (r) {
      var rows = r.posts.map(function (p) {
        var tr = h('tr', { class: 'click' },
          h('td', null, h('b', { text: p.title }), p.pinned ? h('span', { class: 'pill warn', style: { 'margin-left': '8px' }, text: 'PINNED' }) : null),
          h('td', { text: p.category }),
          h('td', { text: p.author }),
          h('td', null, p.published ? MK.pill('ACTIVE') : MK.pill('HIDDEN')),
          h('td', { text: MK.date(p.createdAt) }));
        tr.addEventListener('click', function () { newsForm(p); });
        return tr;
      });
      return [title('News & Updates', h('button', { class: 'btn', type: 'button', text: '+ New post', onclick: function () { newsForm(null); } })),
        table(['Title', 'Category', 'Author', 'Status', 'Created'], rows, { empty: 'No news posts yet.' })];
    });
  }
  function newsForm(p) {
    var isNew = !p; p = p || { title: '', category: 'Update', summary: '', body: '', image: '', pinned: false, published: true, author: 'Staff' };
    var f = { title: inp(p.title, { maxlength: 120 }), cat: inp(p.category, { maxlength: 40, placeholder: 'Update / Event / Patch Notes' }), author: inp(p.author, { maxlength: 50 }), img: inp(p.image, { placeholder: 'https://…' }), summary: area(p.summary, { maxlength: 300 }), body: area(p.body, { maxlength: 8000, style: { 'min-height': '160px' } }) };
    var pin = check('Pin to top', p.pinned), pub = check('Published on site', p.published);
    var msg = h('div'), m;
    var save = h('button', { class: 'btn', type: 'button', text: isNew ? 'Publish post' : 'Save post', onclick: function () {
      save.disabled = true; MK.clear(msg);
      var b = { title: f.title.value, category: f.cat.value, author: f.author.value, image: f.img.value.trim(), summary: f.summary.value, body: f.body.value, pinned: pin.get(), published: pub.get() };
      (isNew ? A.post('/news', b) : A.put('/news/' + p.id, b)).then(function () { m.close(); MK.toast('Saved ✓'); reload(); }).catch(function (e) { save.disabled = false; msg.appendChild(h('div', { class: 'alert bad', text: e.message })); });
    } });
    var del = isNew ? null : h('button', { class: 'btn danger', type: 'button', text: 'Delete', onclick: function () { if (confirm('Delete this post?')) A.del('/news/' + p.id).then(function () { m.close(); reload(); }).catch(err); } });
    m = MK.modal(isNew ? 'New news post' : 'Edit news post', h('div', { class: 'stack' }, msg, field('Title', f.title), h('div', { class: 'grid2' }, field('Category', f.cat), field('Author', f.author)), field('Cover image URL', f.img, 'https only'), field('Short summary', f.summary), field('Full article content', f.body), h('div', { class: 'row' }, pin.el, pub.el), h('div', { class: 'row end' }, del, save)), { wide: true });
  }

  /* ---------- CMS: Vote Sites ---------- */
  function votes() {
    return A.get('/votes').then(function (r) {
      var rows = r.sites.map(function (v) {
        var tr = h('tr', { class: 'click' },
          h('td', null, h('b', { text: v.name })),
          h('td', { class: 'small muted', text: v.url }),
          h('td', { text: v.rewardText || '—' }),
          h('td', { class: 'num', text: v.cooldownHours + 'h' }),
          h('td', null, v.active ? MK.pill('ACTIVE') : MK.pill('HIDDEN')));
        tr.addEventListener('click', function () { voteForm(v); });
        return tr;
      });
      return [title('Vote Sites', h('button', { class: 'btn', type: 'button', text: '+ Add vote site', onclick: function () { voteForm(null); } })),
        table(['Site', 'URL', 'Reward', '#Cooldown', 'Status'], rows, { empty: 'No vote sites configured yet.' })];
    });
  }
  function voteForm(v) {
    var isNew = !v; v = v || { name: '', url: '', rewardText: '', cooldownHours: 24, sort: 0, active: true };
    var f = { name: inp(v.name, { maxlength: 80, placeholder: 'Minecraft-Server-List' }), url: inp(v.url, { placeholder: 'https://…' }), reward: inp(v.rewardText, { maxlength: 140, placeholder: '1x Vote Key + $500' }), cd: inp(v.cooldownHours, { inputmode: 'numeric' }), sort: inp(v.sort, { inputmode: 'numeric' }) };
    var act = check('Active', v.active); var msg = h('div'), m;
    var save = h('button', { class: 'btn', type: 'button', text: 'Save', onclick: function () {
      save.disabled = true; MK.clear(msg);
      var b = { name: f.name.value, url: f.url.value.trim(), rewardText: f.reward.value, cooldownHours: f.cd.value || 24, sort: f.sort.value || 0, active: act.get() };
      (isNew ? A.post('/votes', b) : A.put('/votes/' + v.id, b)).then(function () { m.close(); MK.toast('Saved ✓'); reload(); }).catch(function (e) { save.disabled = false; msg.appendChild(h('div', { class: 'alert bad', text: e.message })); });
    } });
    var del = isNew ? null : h('button', { class: 'btn danger', type: 'button', text: 'Delete', onclick: function () { if (confirm('Remove this vote site?')) A.del('/votes/' + v.id).then(function () { m.close(); reload(); }).catch(err); } });
    m = MK.modal(isNew ? 'Add vote site' : 'Edit vote site', h('div', { class: 'stack' }, msg, field('Site name', f.name), field('Vote URL', f.url, 'https only'), field('Reward description', f.reward), h('div', { class: 'grid2' }, field('Cooldown (hours)', f.cd), field('Sort order', f.sort)), act.el, h('div', { class: 'row end' }, del, save)));
  }

  /* ---------- CMS: Staff Team ---------- */
  var STAFF_PRESETS = [
    { label: 'OWNER', role: 'Owner', colour: 'red', hex: '#ff2e3b' },
    { label: 'ADMIN', role: 'Admin', colour: 'yellow', hex: '#facc15' },
    { label: 'MODERATOR', role: 'Moderator', colour: 'orange', hex: '#f97316' },
    { label: 'YOUTUBER', role: 'YouTuber', colour: 'red', hex: '#ff1f3d' },
    { label: 'MEDIA', role: 'Media', colour: 'pink', hex: '#ec4899' },
    { label: 'DEVELOPER', role: 'Developer', colour: 'purple', hex: '#a855f7' },
  ];
  function staff() {
    return A.get('/staff').then(function (r) {
      var rows = r.staff.map(function (s) {
        var tr = h('tr', { class: 'click' },
          h('td', null, h('div', { class: 'row' },
            h('img', { class: 'user-head', alt: '', src: MK.mcHead(s.mcUsername || s.name) }),
            h('b', { text: s.name }),
            s.profileUrl ? h('span', { class: 'muted small', text: '↗', title: s.profileUrl }) : null)),
          h('td', { text: s.role }),
          h('td', { text: s.mcUsername || '—' }),
          h('td', { text: s.discordTag || '—' }),
          h('td', null, s.active ? MK.pill('ACTIVE') : MK.pill('HIDDEN')));
        tr.addEventListener('click', function () { staffForm(s); });
        return tr;
      });
      return [title('Staff Team', h('button', { class: 'btn', type: 'button', text: '+ Add staff member', onclick: function () { staffForm(null); } })),
        table(['Member', 'Role', 'Minecraft IGN', 'Discord', 'Status'], rows, { empty: 'No staff profiles yet.' })];
    });
  }
  function staffForm(s) {
    var isNew = !s; s = s || { name: '', role: 'Moderator', mcUsername: '', discordTag: '', profileUrl: '', bio: '', colour: 'orange', sort: 0, active: true };
    var f = {
      name: inp(s.name, { maxlength: 60 }),
      role: inp(s.role, { maxlength: 50, placeholder: 'Owner / Admin / Moderator / YouTuber / Media / Developer' }),
      mc: inp(s.mcUsername, { maxlength: 16 }),
      dc: inp(s.discordTag, { maxlength: 50 }),
      link: inp(s.profileUrl || '', { maxlength: 400, placeholder: 'https://... (optional profile URL)' }),
      bio: area(s.bio, { maxlength: 300 }),
      colour: sel(PALKEYS.map(function (k) { return [k, k]; }), s.colour || 'mango'),
      sort: inp(s.sort, { inputmode: 'numeric' }),
    };
    var presetRow = h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
      STAFF_PRESETS.map(function (p) {
        return h('button', {
          class: 'btn ghost sm',
          type: 'button',
          style: { borderColor: p.hex, color: p.hex },
          text: p.label,
          onclick: function () { f.role.value = p.role; f.colour.value = p.colour; }
        });
      }));
    var act = check('Visible on site', s.active); var msg = h('div'), m;
    var save = h('button', { class: 'btn', type: 'button', text: 'Save', onclick: function () {
      save.disabled = true; MK.clear(msg);
      var b = {
        name: f.name.value,
        role: f.role.value,
        mcUsername: f.mc.value.trim(),
        discordTag: f.dc.value.trim(),
        profileUrl: f.link.value.trim(),
        bio: f.bio.value,
        colour: f.colour.value,
        sort: f.sort.value || 0,
        active: act.get(),
      };
      (isNew ? A.post('/staff', b) : A.put('/staff/' + s.id, b)).then(function () { m.close(); MK.toast('Saved ✓'); reload(); }).catch(function (e) { save.disabled = false; msg.appendChild(h('div', { class: 'alert bad', text: e.message })); });
    } });
    var del = isNew ? null : h('button', { class: 'btn danger', type: 'button', text: 'Delete', onclick: function () { if (confirm('Remove this staff member?')) A.del('/staff/' + s.id).then(function () { m.close(); reload(); }).catch(err); } });
    m = MK.modal(isNew ? 'Add staff member' : 'Edit staff member', h('div', { class: 'stack' }, msg,
      field('Category quick-fill (preserves existing entries unless clicked)', presetRow),
      h('div', { class: 'grid2' }, field('Display name', f.name), field('Role', f.role)),
      h('div', { class: 'grid2' }, field('Minecraft username', f.mc), field('Discord tag', f.dc)),
      field('Profile link URL (optional, https://)', f.link),
      h('div', { class: 'grid2' }, field('Role colour', f.colour), field('Sort order', f.sort)),
      field('Short bio', f.bio), act.el, h('div', { class: 'row end' }, del, save)));
  }

  /* ---------- CMS: Server Rules ---------- */
  function rules() {
    return A.get('/rules').then(function (r) {
      var rows = r.rules.map(function (x) {
        var tr = h('tr', { class: 'click' },
          h('td', { text: x.category }),
          h('td', null, h('b', { text: x.title })),
          h('td', { class: 'small muted', text: x.punishment || '—' }),
          h('td', null, x.active ? MK.pill('ACTIVE') : MK.pill('HIDDEN')));
        tr.addEventListener('click', function () { ruleForm(x); });
        return tr;
      });
      return [title('Server Rules', h('button', { class: 'btn', type: 'button', text: '+ Add rule', onclick: function () { ruleForm(null); } })),
        table(['Category', 'Rule', 'Punishment', 'Status'], rows, { empty: 'No server rules published yet.' })];
    });
  }
  function ruleForm(x) {
    var isNew = !x; x = x || { category: 'General', title: '', description: '', punishment: '', sort: 0, active: true };
    var f = { cat: inp(x.category, { maxlength: 50, placeholder: 'General / PvP / Economy / Chat' }), title: inp(x.title, { maxlength: 120 }), desc: area(x.description, { maxlength: 600 }), pun: inp(x.punishment, { maxlength: 120, placeholder: 'e.g. Mute / Temp Ban / Perm Ban' }), sort: inp(x.sort, { inputmode: 'numeric' }) };
    var act = check('Visible on site', x.active); var msg = h('div'), m;
    var save = h('button', { class: 'btn', type: 'button', text: 'Save', onclick: function () {
      save.disabled = true; MK.clear(msg);
      var b = { category: f.cat.value, title: f.title.value, description: f.desc.value, punishment: f.pun.value, sort: f.sort.value || 0, active: act.get() };
      (isNew ? A.post('/rules', b) : A.put('/rules/' + x.id, b)).then(function () { m.close(); MK.toast('Saved ✓'); reload(); }).catch(function (e) { save.disabled = false; msg.appendChild(h('div', { class: 'alert bad', text: e.message })); });
    } });
    var del = isNew ? null : h('button', { class: 'btn danger', type: 'button', text: 'Delete', onclick: function () { if (confirm('Delete this rule?')) A.del('/rules/' + x.id).then(function () { m.close(); reload(); }).catch(err); } });
    m = MK.modal(isNew ? 'Add server rule' : 'Edit server rule', h('div', { class: 'stack' }, msg, h('div', { class: 'grid2' }, field('Category', f.cat), field('Sort order', f.sort)), field('Rule title', f.title), field('Description', f.desc), field('Punishment / action', f.pun), act.el, h('div', { class: 'row end' }, del, save)));
  }

  /* ---------- Discord ---------- */
  function discord() {
    return Promise.all([
      A.get('/settings'),
      A.get('/webhooks/history?filter=' + encodeURIComponent(mntHistFilter) + '&limit=100'),
    ]).then(function (res) {
      var s = res[0];
      var histRes = res[1];
      var d = s.discord;
      var wh = histRes.overview;

      var f = {
        id: inp(d.clientId, { inputmode: 'numeric' }),
        secret: inp('', { type: 'password', placeholder: d.hasClientSecret ? '•••••••• saved - leave empty to keep' : 'Client secret', autocomplete: 'new-password' }),
        bot: inp('', { type: 'password', placeholder: d.hasBotToken ? '•••••••• saved - leave empty to keep' : 'Bot token (optional)', autocomplete: 'new-password' }),
        ch: inp(d.logChannel, { inputmode: 'numeric', placeholder: 'Deposit log channel ID (optional)' }),
      };
      var discordOnChk = check('Send Discord notifications on maintenance publish & progress updates', d.notifyDiscordOnUpdate !== false);
      var msg = h('div');
      var save = h('button', { class: 'btn', type: 'button', text: 'Save Discord settings', onclick: function () {
        save.disabled = true; MK.clear(msg);
        A.put('/settings/discord', {
          clientId: f.id.value.trim(),
          clientSecret: f.secret.value,
          botToken: f.bot.value,
          logChannel: f.ch.value.trim(),
          notifyDiscordOnUpdate: discordOnChk.get(),
        }).then(function () { MK.toast('Saved ✓'); reload(); }).catch(function (e) { save.disabled = false; msg.appendChild(h('div', { class: 'alert bad', text: e.message })); });
      } });

      var annTarget = sel([['maintenance', '#maintenance-logs (Maintenance Announcement)'], ['store', '#store-notifications (Store Announcement)']], 'store');
      var annTitle = inp('', { maxlength: 140, placeholder: 'Announcement headline' });
      var annMsg = area('', { maxlength: 1000, placeholder: 'Share an important announcement across Discord channels…' });
      var annRes = h('div');

      var filterDefs = [
        ['all', 'All notifications'],
        ['successful', 'Successful'],
        ['failed', 'Failed'],
        ['maintenance', 'Maintenance'],
        ['store', 'Store'],
        ['security', 'Security'],
        ['system', 'System'],
      ];
      var filterBar = h('div', { class: 'row' },
        filterDefs.map(function (flt) {
          return h('button', {
            class: 'btn sm ' + (mntHistFilter === flt[0] ? '' : 'ghost'),
            type: 'button',
            text: flt[1],
            onclick: function () { mntHistFilter = flt[0]; reload(); },
          });
        }),
        h('button', { class: 'btn ghost sm', type: 'button', text: 'Refresh', onclick: reload }));

      var histRows = (histRes.history || []).map(function (item) {
        return h('tr', null,
          h('td', { class: 'mono small', text: item.eventId }),
          h('td', null, h('div', null, MK.pill(item.category)), h('div', { class: 'mono muted small', text: item.eventType })),
          h('td', { class: 'small', text: item.channelName }),
          h('td', null, h('b', { class: 'small', text: item.title }), h('div', { class: 'muted small', text: item.description }), item.error ? h('div', { class: 'small neg', text: item.error }) : null),
          h('td', { class: 'small', text: MK.date(item.createdAt) }),
          h('td', null, MK.pill(item.status)),
          h('td', { class: 'num', text: String(item.retryCount) }));
      });

      var uri = d.redirectUri;
      return [
        title('Discord', h('div', { class: 'row' },
          MK.pill(wh.connected ? 'DISCORD CONNECTED' : (wh.configuredCount ? 'WEBHOOKS READY' : 'WEBHOOKS NOT SET')),
          MK.pill(d.clientId ? 'OAUTH2 CONFIGURED' : 'OAUTH2 NOT SET'))),

        h('div', { class: 'panel stack' },
          h('h2', { text: 'Discord Webhook Integration & Channels' }),
          h('p', { class: 'sub', text: 'Configure isolated webhooks for each operational channel (#maintenance-logs, #store-notifications, #security-alerts, #system-activity). Webhook URLs are encrypted at rest and never exposed to the browser.' }),
          h('div', { class: 'grid3' },
            stat('Configured channels', wh.configuredCount + ' / ' + wh.totalChannels),
            stat('Delivered (' + wh.retentionDays + 'd)', wh.stats.delivered),
            stat('Failed / In-flight', wh.stats.failed + ' / ' + wh.stats.inFlight)),
          h('div', { class: 'row', style: { 'justify-content': 'space-between', 'align-items': 'center' } },
            discordOnChk.el,
            h('button', { class: 'btn sm', type: 'button', text: 'Save notification preference', onclick: function () {
              A.put('/settings/discord', { notifyDiscordOnUpdate: discordOnChk.get() }).then(function () { MK.toast('Discord notification preference saved ✓'); reload(); }).catch(err);
            } })),
          h('div', { class: 'wh-grid' }, wh.channels.map(renderWebhookCard))),

        h('div', { class: 'panel stack' },
          h('h2', { text: 'Send Important Discord Announcement' }),
          annRes,
          h('div', { class: 'grid2' }, field('Target Discord Channel', annTarget), field('Headline', annTitle)),
          field('Message', annMsg),
          h('button', { class: 'btn', type: 'button', text: 'Dispatch Announcement', onclick: function () {
            MK.clear(annRes);
            A.post('/maintenance/announcement', { target: annTarget.value, title: annTitle.value.trim(), message: annMsg.value.trim() }).then(function (r) {
              if (r.notification && r.notification.ok) {
                annTitle.value = ''; annMsg.value = '';
                MK.clear(annRes).appendChild(h('div', { class: 'alert good', text: 'Announcement delivered ✓' }));
              } else {
                MK.clear(annRes).appendChild(h('div', { class: 'alert warn', text: (r.notification && r.notification.error) || 'Announcement queued/skipped' }));
              }
              reload();
            }).catch(function (e) { MK.clear(annRes).appendChild(h('div', { class: 'alert bad', text: e.message })); });
          } })),

        h('div', { class: 'panel stack' },
          h('h2', { text: 'Discord OAuth2 & Deposit Bot Settings' }),
          msg,
          h('p', { class: 'sub', text: 'Customers log in with Discord OAuth2. Create an application at discord.com/developers and add this redirect URL:' }),
          h('div', { class: 'cmd' }, h('code', { text: uri }), h('button', { class: 'btn ghost sm', type: 'button', text: 'Copy', onclick: function () { MK.copy(uri, 'Redirect URL copied'); } })),
          field('Client ID', f.id),
          field('Client secret', f.secret, 'Stored encrypted on the server. Never sent back to the browser.'),
          field('Bot token', f.bot, 'Only needed to post deposit notifications.'),
          field('Deposit log channel ID', f.ch),
          h('div', { class: 'row' },
            save,
            d.hasClientSecret ? h('button', { class: 'btn ghost sm', type: 'button', text: 'Remove client secret', onclick: function () { A.put('/settings/discord', { clientId: f.id.value.trim(), logChannel: f.ch.value.trim(), clearClientSecret: true }).then(reload).catch(err); } }) : null,
            d.hasBotToken ? h('button', { class: 'btn ghost sm', type: 'button', text: 'Remove bot token', onclick: function () { A.put('/settings/discord', { clientId: f.id.value.trim(), logChannel: f.ch.value.trim(), clearBotToken: true }).then(reload).catch(err); } }) : null)),

        h('div', { class: 'panel stack' },
          h('div', { class: 'mnt-head-row' },
            h('h2', { style: { margin: '0' }, text: 'Discord Notification History (90 Days)' }),
            h('span', { class: 'muted small', text: 'Expired records older than 90 days are deleted automatically' })),
          filterBar,
          table(['Event ID', 'Category / Event', 'Channel', 'Description', 'Timestamp', 'Delivery Status', '#Retries'], histRows, { empty: 'No notification events match this filter yet.' })),
      ];
    });
  }

  /* ---------- Email (Complete Advanced Email System) ---------- */
  var emailAdminAddr = '';
  var emailTab = 'overview';
  var emailLogFilter = { q: '', category: 'ALL', status: 'ALL', fromDate: '', toDate: '' };
  var emailTplCat = 'ALL';
  var emailSubSearch = '';

  function emailSection() {
    return Promise.all([
      A.get('/settings/email'),
      emailAdminAddr ? Promise.resolve({ email: emailAdminAddr }) : A.get('/me').catch(function () { return { email: '' }; }),
    ]).then(function (res) {
      var em = res[0];
      if (res[1] && res[1].email) emailAdminAddr = res[1].email;
      var stats = em.stats || { totalSent: 0, delivered: 0, confirmedDelivered: 0, failed: 0, pending: 0, deliveryRate: null };
      var subStats = em.subscriberStats || { active: 0, unsubscribed: 0 };
      var lc = em.lastCheck || null;
      var connStatus = lc && lc.connected ? 'CONNECTED' : (em.configured ? 'NOT TESTED' : 'NOT CONFIGURED');
      var domStatus = lc && lc.domainStatus ? String(lc.domainStatus).toUpperCase() : 'UNCHECKED';

      var tabsBar = h('div', { class: 'subnav-tabs' },
        [
          ['overview', '1. Overview'],
          ['provider', '2. Provider'],
          ['templates', '3. Templates'],
          ['automation', '4. Automation'],
          ['subscribers', '5. Subscribers'],
          ['logs', '6. Email Logs'],
          ['settings', '7. Settings'],
        ].map(function (t) {
          return h('button', {
            type: 'button',
            class: 'btn sm ' + (emailTab === t[0] ? '' : 'ghost'),
            text: t[1],
            onclick: function () { emailTab = t[0]; reload(); },
          });
        })
      );

      var bodyNode = h('div', { class: 'stack' });

      function openLogDetailModal(log) {
        var box = h('div', { class: 'stack' });
        box.appendChild(h('div', { class: 'row' },
          MK.pill(log.status),
          h('span', { class: 'pill info', text: log.category }),
          h('span', { class: 'mono small', text: log.id }),
          h('span', { class: 'muted small', text: 'Provider: ' + (log.provider || 'resend').toUpperCase() })));
        box.appendChild(h('div', { class: 'panel stack', style: { background: 'var(--glass)' } },
          h('div', { class: 'small muted', text: 'Recipient & Subject' }),
          h('div', { class: 'mono small', text: log.recipient }),
          h('b', { text: log.subject }),
          log.orderPublicId ? h('div', { class: 'small muted', text: 'Order Ref: ' + log.orderPublicId }) : null,
          log.providerMsgId ? h('div', { class: 'mono small muted', text: 'Provider Msg ID: ' + log.providerMsgId }) : null,
          h('div', { class: 'small muted', text: 'Template: ' + log.templateKey + ' · Event: ' + log.eventType + ' · Attempts: ' + log.attemptCount + '/' + log.maxAttempts }),
          h('div', { class: 'small muted', text: 'Queued: ' + MK.date(log.queuedAt) + (log.sentAt ? ' · Sent: ' + MK.date(log.sentAt) : '') + (log.deliveredAt ? ' · Delivered: ' + MK.date(log.deliveredAt) : '') })));
        if (log.failureReason) {
          box.appendChild(h('div', { class: 'alert bad', text: 'Failure reason' + (log.httpStatus ? ' (HTTP ' + log.httpStatus + ')' : '') + ': ' + log.failureReason }));
        }
        box.appendChild(h('div', { class: 'panel stack', style: { background: 'var(--glass)' } },
          h('div', { class: 'small muted', text: 'Message Text Preview (secrets & tokens redacted)' }),
          h('pre', { class: 'mono small eml-pre', text: log.previewText || '—' })));
        var m = MK.modal('Email Log ' + log.id, box, { wide: true });
        if (['FAILED', 'CANCELLED'].indexOf(log.status) >= 0 && log.templateKey !== 'password_reset' && log.templateKey !== 'registration_confirmation') {
          box.appendChild(h('div', { class: 'row end' }, h('button', {
            class: 'btn sm',
            type: 'button',
            text: 'Retry Delivery Now',
            onclick: function () {
              A.post('/email/logs/' + encodeURIComponent(log.id) + '/retry', {}).then(function (r) {
                MK.toast(r.ok ? 'Email retried & sent ✓' : 'Retry queued/failed');
                m.close();
                reload();
              }).catch(err);
            },
          })));
        }
      }

      function openTemplateModal(tpl) {
        var box = h('div', { class: 'stack' });
        var enChk = check('Template enabled (disabled templates are skipped automatically)', tpl.enabled);
        var subjInp = inp(tpl.subject, { maxlength: 200 });
        var headInp = inp(tpl.heading, { maxlength: 140 });
        var bodyArea = area(tpl.bodyTemplate, { rows: 6, maxlength: 4000 });
        var ctaLblInp = inp(tpl.ctaLabel || '', { maxlength: 60, placeholder: 'Optional button text' });
        var ctaUrlInp = inp(tpl.ctaUrl || '', { maxlength: 300, placeholder: 'e.g. {{site_url}}/account' });
        var senderInp = inp(tpl.senderName || '', { maxlength: 80, placeholder: em.fromName || 'Mango SMP' });
        var previewBox = h('div', { class: 'eml-preview-card' });
        var statusMsg = h('div');

        function renderLocalOrServerPreview(p) {
          MK.clear(previewBox);
          previewBox.appendChild(h('div', { class: 'eml-pv-head' },
            h('span', { class: 'pill warn', text: 'LIVE EMAIL PREVIEW' }),
            h('span', { class: 'small muted', text: 'Dark Obsidian · Mango Orange HTML + Text fallback' })));
          previewBox.appendChild(h('div', { class: 'eml-pv-subj' }, h('span', { class: 'muted small', text: 'Subject: ' }), h('b', { text: p.subject })));
          previewBox.appendChild(h('div', { class: 'eml-pv-mock' },
            h('div', { class: 'eml-pv-brand', text: 'MANGO SMP STORE' }),
            h('h3', { class: 'eml-pv-heading', text: p.heading || '' }),
            h('pre', { class: 'eml-pv-text', text: p.text || '' })));
        }

        renderLocalOrServerPreview({ subject: tpl.renderedSubject || tpl.subject, heading: tpl.heading, text: tpl.text });

        var m = MK.modal('Edit Template: ' + tpl.name, box, { wide: true });
        var saveTplBtn = h('button', { class: 'btn', type: 'button', text: 'Save Template', onclick: function () {
          saveTplBtn.disabled = true; MK.clear(statusMsg);
          A.put('/email/templates/' + encodeURIComponent(tpl.key), {
            enabled: enChk.get(),
            subject: subjInp.value,
            heading: headInp.value,
            bodyTemplate: bodyArea.value,
            ctaLabel: ctaLblInp.value,
            ctaUrl: ctaUrlInp.value,
            senderName: senderInp.value,
          }).then(function () {
            MK.toast('Template saved ✓');
            m.close();
            reload();
          }).catch(function (e) {
            saveTplBtn.disabled = false;
            MK.clear(statusMsg).appendChild(h('div', { class: 'alert bad', text: e.message }));
          });
        } });
        var prevBtn = h('button', { class: 'btn ghost sm', type: 'button', text: 'Save & Render Preview', onclick: function () {
          MK.clear(statusMsg);
          A.put('/email/templates/' + encodeURIComponent(tpl.key), {
            enabled: enChk.get(),
            subject: subjInp.value,
            heading: headInp.value,
            bodyTemplate: bodyArea.value,
            ctaLabel: ctaLblInp.value,
            ctaUrl: ctaUrlInp.value,
            senderName: senderInp.value,
          }).then(function () {
            return A.post('/email/templates/' + encodeURIComponent(tpl.key) + '/preview', {});
          }).then(function (r) {
            renderLocalOrServerPreview(r);
            MK.toast('Saved & rendered ✓');
          }).catch(function (e) { MK.clear(statusMsg).appendChild(h('div', { class: 'alert bad', text: e.message })); });
        } });
        var testTplBtn = h('button', { class: 'btn ghost sm', type: 'button', text: 'Send Test to ' + (emailAdminAddr || 'Admin'), onclick: function () {
          var target = prompt('Recipient email for test delivery:', emailAdminAddr || '');
          if (!target) return;
          A.post('/settings/email/test', { toEmail: target.trim(), templateType: tpl.key }).then(function (r) {
            MK.toast(r.ok ? 'Test email sent ✓' : ((r.result && r.result.error) || 'Failed'));
            reload();
          }).catch(err);
        } });
        var resetBtn = h('button', { class: 'btn danger sm', type: 'button', text: 'Restore Default', onclick: function () {
          if (!confirm('Reset "' + tpl.name + '" back to the default Mango SMP template?')) return;
          A.post('/email/templates/' + encodeURIComponent(tpl.key) + '/restore', {}).then(function () {
            MK.toast('Template restored to default ✓');
            m.close();
            reload();
          }).catch(err);
        } });

        box.appendChild(statusMsg);
        box.appendChild(h('div', { class: 'small muted', text: 'Safe template variables: {{customer_name}}, {{customer_email}}, {{order_id}}, {{order_total}}, {{payment_status}}, {{order_status}}, {{item_name}}, {{site_url}}, {{support_url}}, {{maintenance_message}}, {{progress}}, {{stage}}, {{security_event}}' }));
        box.appendChild(enChk.el);
        box.appendChild(h('div', { class: 'grid2' },
          field('Email Subject', subjInp),
          field('Custom Sender Display Name (optional)', senderInp)));
        box.appendChild(field('Email Heading', headInp));
        box.appendChild(field('Message Body (plain text with {{variables}}; converted to branded Mango SMP HTML + text fallback)', bodyArea));
        box.appendChild(h('div', { class: 'grid2' },
          field('CTA Button Label', ctaLblInp),
          field('CTA Button URL', ctaUrlInp)));
        box.appendChild(previewBox);
        box.appendChild(h('div', { class: 'row between' },
          h('div', { class: 'row' }, resetBtn, testTplBtn),
          h('div', { class: 'row' }, prevBtn, saveTplBtn)));
      }

      /* ---------- Tab 1: Overview ---------- */
      if (emailTab === 'overview') {
        var ovMsg = h('div');
        var flushBtn = h('button', { class: 'btn ghost sm', type: 'button', text: 'Process Pending Queue', onclick: function () {
          flushBtn.disabled = true;
          A.post('/email/queue/process', {}).then(function (r) {
            MK.toast('Processed ' + (r.processed || 0) + ' queued job(s)');
            reload();
          }).catch(function (e) { flushBtn.disabled = false; err(e); });
        } });
        var quickCheckBtn = h('button', { class: 'btn sm', type: 'button', text: 'Test Resend Connection', onclick: function () {
          quickCheckBtn.disabled = true; quickCheckBtn.textContent = 'Checking…';
          A.post('/email/provider/test', {}).then(function (r) {
            MK.toast(r.connected ? 'Resend connected ✓' : (r.error || 'Connection check failed'));
            reload();
          }).catch(function (e) { quickCheckBtn.disabled = false; quickCheckBtn.textContent = 'Test Resend Connection'; err(e); });
        } });
        var toggleSysBtn = h('button', { class: 'btn ghost sm', type: 'button', text: em.enabled ? 'Pause Email System' : 'Enable Email System', onclick: function () {
          A.put('/settings/email', { enabled: !em.enabled }).then(function () { MK.toast(em.enabled ? 'Email system paused' : 'Email system enabled ✓'); reload(); }).catch(err);
        } });

        bodyNode.appendChild(h('div', { class: 'panel stack' },
          h('div', { class: 'mnt-head-row' },
            h('div', { class: 'stack', style: { gap: '4px' } },
              h('h2', { style: { margin: '0' }, text: 'Email System Overview' }),
              h('div', { class: 'small muted', text: 'Sender: ' + (em.fromName || 'Mango SMP') + ' <' + em.fromEmail + '> · Provider: ' + String(em.providerId || 'resend').toUpperCase() })),
            h('div', { class: 'row' },
              MK.pill(em.enabled ? 'SYSTEM ON' : 'SYSTEM PAUSED'),
              MK.pill(connStatus),
              h('span', { class: 'pill ' + (domStatus === 'VERIFIED' ? 'good' : 'warn'), text: 'Domain: ' + domStatus }))),
          ovMsg,
          h('div', { class: 'grid3 eml-stat-grid' },
            stat('Total Sent / Queued', stats.totalSent),
            stat('Sent & Delivered', stats.delivered),
            stat('Confirmed Delivered (Webhook)', stats.confirmedDelivered),
            stat('Failed / Bounced', stats.failed),
            stat('Pending / Retrying', stats.pending),
            stat('Success Rate', stats.deliveryRate === null ? '—' : stats.deliveryRate + '%')),
          h('div', { class: 'row' }, quickCheckBtn, flushBtn, toggleSysBtn)));

        bodyNode.appendChild(h('div', { class: 'grid2' },
          h('div', { class: 'panel stack' },
            h('h2', { text: 'Last Successful Delivery' }),
            em.lastSuccessful
              ? h('div', { class: 'stack', style: { gap: '4px' } },
                  h('div', { class: 'row' }, MK.pill('SENT'), h('span', { class: 'mono small', text: em.lastSuccessful.logId })),
                  h('div', { class: 'small', text: 'To: ' + em.lastSuccessful.recipient + ' · Template: ' + em.lastSuccessful.templateKey }),
                  h('div', { class: 'small muted', text: MK.date(em.lastSuccessful.at) }))
              : h('p', { class: 'muted small', text: 'No emails have been delivered yet.' })),
          h('div', { class: 'panel stack' },
            h('h2', { text: 'Last Delivery Error' }),
            em.lastFailure
              ? h('div', { class: 'stack', style: { gap: '4px' } },
                  h('div', { class: 'row' }, MK.pill('FAILED'), h('span', { class: 'mono small', text: em.lastFailure.logId })),
                  h('div', { class: 'small', text: 'To: ' + em.lastFailure.recipient + ' · ' + em.lastFailure.reason }),
                  h('div', { class: 'small muted', text: MK.date(em.lastFailure.at) }))
              : h('p', { class: 'muted small', text: em.lastError ? em.lastError : 'No recent delivery errors recorded.' }))));

        var recRows = (em.recentLogs || []).map(function (l) {
          return h('tr', null,
            h('td', { class: 'mono small', text: l.id }),
            h('td', { class: 'mono small', text: l.recipient }),
            h('td', { text: l.category }),
            h('td', { text: l.templateKey }),
            h('td', null, MK.pill(l.status)),
            h('td', { text: MK.date(l.createdAt) }),
            h('td', null, h('button', { class: 'btn ghost sm', type: 'button', text: 'Details', onclick: function () { openLogDetailModal(l); } })));
        });
        bodyNode.appendChild(h('div', { class: 'panel stack' },
          h('div', { class: 'mnt-head-row' },
            h('h2', { style: { margin: '0' }, text: 'Recent Email Activity' }),
            h('button', { class: 'btn ghost sm', type: 'button', text: 'View All Logs →', onclick: function () { emailTab = 'logs'; reload(); } })),
          table(['Log ID', 'Recipient', 'Category', 'Template', 'Status', 'Created', ''], recRows, { empty: 'No email activity logged yet.' })));
      }

      /* ---------- Tab 2: Provider ---------- */
      if (emailTab === 'provider') {
        var provFromName = inp(em.fromName || 'Mango SMP', { maxlength: 80, placeholder: 'Mango SMP' });
        var provFrom = inp(em.fromEmail || '', { type: 'email', maxlength: 160, placeholder: 'updates@mangosmp.bond' });
        var provReply = inp(em.replyTo || '', { type: 'email', maxlength: 160, placeholder: 'optional reply-to@mangosmp.bond' });
        var provKey = inp('', {
          type: 'password',
          maxlength: 240,
          placeholder: em.hasApiKey ? (em.maskedApiKey + ' (' + String(em.apiKeySource || 'none').toUpperCase() + ') — leave blank to keep') : 're_... Resend API Key',
          autocomplete: 'new-password',
        });
        var provMsg = h('div');
        var saveProvBtn = h('button', { class: 'btn', type: 'button', text: 'Save Provider Config', onclick: function () {
          saveProvBtn.disabled = true; MK.clear(provMsg);
          A.put('/settings/email', {
            fromName: provFromName.value.trim(),
            fromEmail: provFrom.value.trim(),
            replyTo: provReply.value.trim(),
            apiKey: provKey.value.trim(),
          }).then(function () { MK.toast('Provider configuration saved ✓'); reload(); }).catch(function (e) {
            saveProvBtn.disabled = false;
            MK.clear(provMsg).appendChild(h('div', { class: 'alert bad', text: e.message }));
          });
        } });
        var clearKeyBtn = em.apiKeySource === 'saved' ? h('button', { class: 'btn danger sm', type: 'button', text: 'Clear Saved Key', onclick: function () {
          A.put('/settings/email', { clearApiKey: true }).then(function () { MK.toast('Saved API key removed'); reload(); }).catch(err);
        } }) : null;
        var connResBox = h('div');
        if (lc) {
          connResBox.appendChild(h('div', { class: 'alert ' + (lc.connected ? 'good' : 'warn'), text: (lc.connected ? 'Last API check passed ✓' : ('Last API check: ' + (lc.error || 'Failed'))) + ' · Domain ' + (lc.senderDomain || '') + ': ' + String(lc.domainStatus || 'UNKNOWN') + (lc.checkedAt ? ' · ' + MK.date(lc.checkedAt) : '') }));
        }
        var verifyBtn = h('button', { class: 'btn ghost sm', type: 'button', text: 'Test API & Domain Verification', onclick: function () {
          verifyBtn.disabled = true; verifyBtn.textContent = 'Checking Resend…';
          A.post('/email/provider/test', {}).then(function (r) {
            MK.toast(r.connected ? 'Resend API authenticated ✓' : (r.error || 'Check failed'));
            reload();
          }).catch(function (e) { verifyBtn.disabled = false; verifyBtn.textContent = 'Test API & Domain Verification'; err(e); });
        } });

        var testTo = inp(emailAdminAddr || '', { type: 'email', maxlength: 160, placeholder: 'test-recipient@example.com' });
        var testTpl = sel((em.templates || []).map(function (t) { return [t.key, t.label + ' (' + t.category + ')']; }), 'maintenance_announcement');
        var testMsg = h('div');
        var sendTestBtn = h('button', { class: 'btn sm', type: 'button', text: 'Send Real Test Email', onclick: function () {
          sendTestBtn.disabled = true; sendTestBtn.textContent = 'Sending…'; MK.clear(testMsg);
          A.post('/settings/email/test', { toEmail: testTo.value.trim(), templateType: testTpl.value }).then(function (r) {
            sendTestBtn.disabled = false; sendTestBtn.textContent = 'Send Real Test Email';
            if (r.ok) MK.clear(testMsg).appendChild(h('div', { class: 'alert good', text: 'Test email delivered (' + (r.result && r.result.logId || '') + ') ✓' }));
            else MK.clear(testMsg).appendChild(h('div', { class: 'alert warn', text: (r.result && r.result.error) || 'Test email skipped/failed.' }));
          }).catch(function (e) {
            sendTestBtn.disabled = false; sendTestBtn.textContent = 'Send Real Test Email';
            MK.clear(testMsg).appendChild(h('div', { class: 'alert bad', text: e.message }));
          });
        } });

        bodyNode.appendChild(h('div', { class: 'panel stack' },
          h('h2', { text: 'Resend Provider & Adapter Status' }),
          h('p', { class: 'sub', text: 'Modular provider-adapter layer with encrypted secret storage. API keys are never returned to the browser. Connection status only reads CONNECTED after a live Resend /domains check succeeds.' }),
          provMsg,
          connResBox,
          h('div', { class: 'grid2' },
            field('Sender Display Name', provFromName),
            field('Sender Address (EMAIL_FROM)', provFrom, 'Source: ' + String(em.fromSource || 'default').toUpperCase() + ' · Default: updates@mangosmp.bond')),
          h('div', { class: 'grid2' },
            field('Resend API Key (RESEND_API_KEY)', provKey, em.hasApiKey ? 'Active key: ' + em.maskedApiKey + ' (' + String(em.apiKeySource).toUpperCase() + ')' : 'Not configured yet'),
            field('Reply-To Address (optional)', provReply)),
          h('div', { class: 'row' }, saveProvBtn, verifyBtn, clearKeyBtn)));

        bodyNode.appendChild(h('div', { class: 'panel stack' },
          h('h2', { text: 'Send Safe Test Email' }),
          testMsg,
          h('div', { class: 'grid2' },
            field('Template to Test', testTpl),
            field('Test Recipient Address', testTo)),
          h('div', { class: 'row' }, sendTestBtn)));
      }

      /* ---------- Tab 3: Templates ---------- */
      if (emailTab === 'templates') {
        var catTabs = h('div', { class: 'row' },
          ['ALL', 'ACCOUNT', 'STORE', 'MAINTENANCE', 'ADMIN'].map(function (c) {
            return h('button', {
              type: 'button',
              class: 'btn sm ' + (emailTplCat === c ? '' : 'ghost'),
              text: c === 'ALL' ? 'All (' + (em.templates || []).length + ')' : c,
              onclick: function () { emailTplCat = c; reload(); },
            });
          })
        );
        var filteredTpls = (em.templates || []).filter(function (t) {
          return emailTplCat === 'ALL' || t.category === emailTplCat;
        });
        var tplCards = h('div', { class: 'eml-tpl-grid' }, filteredTpls.map(function (t) {
          return h('div', { class: 'panel stack eml-tpl-card' },
            h('div', { class: 'mnt-head-row' },
              h('div', { class: 'row' },
                h('span', { class: 'pill info', text: t.category }),
                MK.pill(t.enabled ? 'ENABLED' : 'DISABLED'),
                t.isCustomized ? h('span', { class: 'pill warn', text: 'CUSTOM' }) : null)),
            h('h3', { style: { margin: '2px 0' }, text: t.name }),
            h('div', { class: 'small muted', text: 'Subject: ' + t.subject }),
            h('div', { class: 'mono small muted', text: 'Key: ' + t.key }),
            h('div', { class: 'row' },
              h('button', { class: 'btn sm', type: 'button', text: 'Edit & Preview', onclick: function () { openTemplateModal(t); } }),
              t.isCustomized ? h('button', { class: 'btn ghost sm', type: 'button', text: 'Restore', onclick: function () {
                if (!confirm('Restore default for "' + t.name + '"?')) return;
                A.post('/email/templates/' + encodeURIComponent(t.key) + '/restore', {}).then(function () { MK.toast('Restored ✓'); reload(); }).catch(err);
              } }) : null));
        }));
        bodyNode.appendChild(h('div', { class: 'panel stack' },
          h('div', { class: 'mnt-head-row' },
            h('h2', { style: { margin: '0' }, text: 'HTML & Text Email Templates' }),
            catTabs),
          tplCards));
      }

      /* ---------- Tab 4: Automation ---------- */
      if (emailTab === 'automation') {
        var auto = Object.assign({}, em.automation || {});
        var evtGroups = [
          ['Account Workflows', [
            ['account_welcome', 'Welcome Email (first verified email link or registration)'],
            ['account_registration_confirm', 'Email Verification / Registration Confirmation (single-use link)'],
            ['account_security', 'Account Security Alerts (Discord link/unlink, 2FA toggle)'],
            ['account_password_reset', 'Password Reset (single-use 30-min expiring link)'],
            ['account_password_change', 'Password Change Notification'],
          ]],
          ['Store & Payment Workflows', [
            ['store_purchase', 'Purchase Confirmation (verified wallet checkout / cart purchase)'],
            ['store_order_details', 'Order Receipt & Details Summary'],
            ['store_payment_pending', 'Deposit / Payment Pending Notification'],
            ['store_payment_success', 'Payment Verified & Wallet Credited'],
            ['store_payment_failed', 'Payment Failed / Expired Alert'],
            ['store_order_status', 'Order Status Update (Delivered / Delivery Failed)'],
            ['store_refund', 'Refund Confirmation Email (Admin wallet refund)'],
          ]],
          ['Maintenance Subscriber Workflows', [
            ['maint_confirmation', 'Notify Me Subscription Confirmation'],
            ['maint_scheduled', 'Scheduled Maintenance Advance Notice'],
            ['maint_started', 'Maintenance Started Alert'],
            ['maint_progress', 'Important Maintenance Progress Milestones'],
            ['maint_announcement', 'Maintenance Public Announcements'],
            ['maint_completed', 'Maintenance Completed / Store Reopened'],
            ['maint_cancelled', 'Scheduled Maintenance Cancelled'],
          ]],
        ];
        var chks = {};
        var maintNotifyChk = check('Master Toggle: Send Notify Me maintenance subscriber emails (both_updates)', em.notifySubscribersOnUpdate !== false);
        var autoBox = h('div', { class: 'stack' });
        autoBox.appendChild(h('div', { class: 'panel stack', style: { background: 'var(--glass)' } }, maintNotifyChk.el));
        evtGroups.forEach(function (grp) {
          var box = h('div', { class: 'panel stack', style: { background: 'var(--glass)' } }, h('h3', { style: { margin: '0' }, text: grp[0] }));
          grp[1].forEach(function (item) {
            chks[item[0]] = check(item[1], auto[item[0]] !== false);
            box.appendChild(chks[item[0]].el);
          });
          autoBox.appendChild(box);
        });
        var saveAutoBtn = h('button', { class: 'btn', type: 'button', text: 'Save Automation Rules', onclick: function () {
          var nextAuto = {};
          Object.keys(chks).forEach(function (k) { nextAuto[k] = chks[k].get(); });
          saveAutoBtn.disabled = true;
          A.put('/settings/email', {
            notifySubscribersOnUpdate: maintNotifyChk.get(),
            automation: nextAuto,
          }).then(function () { MK.toast('Automation settings saved ✓'); reload(); }).catch(function (e) { saveAutoBtn.disabled = false; err(e); });
        } });
        bodyNode.appendChild(h('div', { class: 'panel stack' },
          h('h2', { text: 'Automated Email Event Routing' }),
          h('p', { class: 'sub', text: 'Enable or disable specific automated workflows. Payment success emails are only triggered after verified backend credit.' }),
          autoBox,
          h('div', { class: 'row end' }, saveAutoBtn)));
      }

      /* ---------- Tab 5: Subscribers ---------- */
      if (emailTab === 'subscribers') {
        var subSearchInp = inp(emailSubSearch, { placeholder: 'Filter by Minecraft IGN or masked email…' });
        var subRowsData = (em.subscribers || []).filter(function (s) {
          if (!emailSubSearch.trim()) return true;
          var q = emailSubSearch.trim().toLowerCase();
          return String(s.maskedEmail || '').toLowerCase().indexOf(q) >= 0 || String(s.mcUsername || '').toLowerCase().indexOf(q) >= 0;
        });
        var subRows = subRowsData.map(function (sub) {
          return h('tr', null,
            h('td', { class: 'mono', text: sub.maskedEmail }),
            h('td', { text: sub.mcUsername || '—' }),
            h('td', { text: sub.hasDiscord ? 'Provided' : '—' }),
            h('td', null, MK.pill(sub.status)),
            h('td', null, MK.pill(sub.emailDeliveryStatus)),
            h('td', { text: MK.date(sub.createdAt) }));
        });
        subSearchInp.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { emailSubSearch = subSearchInp.value; reload(); }
        });
        bodyNode.appendChild(h('div', { class: 'panel stack' },
          h('div', { class: 'mnt-head-row' },
            h('h2', { style: { margin: '0' }, text: 'Maintenance Notify Me Subscribers' }),
            h('span', { class: 'pill info', text: 'Mode: ' + (em.emailNotificationMode || 'both_updates') })),
          h('div', { class: 'grid3' },
            stat('Active Subscribers', subStats.active),
            stat('Unsubscribed', subStats.unsubscribed),
            stat('Sender Address', em.fromEmail)),
          h('div', { class: 'row' },
            h('div', { class: 'grow' }, subSearchInp),
            h('button', { class: 'btn sm', type: 'button', text: 'Filter', onclick: function () { emailSubSearch = subSearchInp.value; reload(); } })),
          table(['Masked Email', 'Minecraft IGN', 'Discord', 'Status', 'Email Delivery', 'Subscribed'], subRows, { empty: 'No matching Notify Me subscribers.' })));
      }

      /* ---------- Tab 6: Email Logs ---------- */
      if (emailTab === 'logs') {
        var logsContainer = h('div', { class: 'stack' });
        var qInp = inp(emailLogFilter.q, { placeholder: 'Search recipient, subject, log ID, template, order ID…' });
        var catSel = sel([['ALL', 'All Categories'], ['ACCOUNT', 'Account'], ['STORE', 'Store'], ['MAINTENANCE', 'Maintenance'], ['ADMIN', 'Admin'], ['TEST', 'Test']], emailLogFilter.category);
        var stSel = sel([['ALL', 'All Statuses'], ['QUEUED', 'Queued'], ['SENDING', 'Sending'], ['SENT', 'Sent'], ['DELIVERED', 'Delivered'], ['BOUNCED', 'Bounced'], ['FAILED', 'Failed'], ['CANCELLED', 'Cancelled']], emailLogFilter.status);
        var fromInp = inp(emailLogFilter.fromDate, { type: 'date' });
        var toInp = inp(emailLogFilter.toDate, { type: 'date' });

        function fetchFilteredLogs() {
          var qs = [];
          if (emailLogFilter.q) qs.push('q=' + encodeURIComponent(emailLogFilter.q));
          if (emailLogFilter.category !== 'ALL') qs.push('category=' + encodeURIComponent(emailLogFilter.category));
          if (emailLogFilter.status !== 'ALL') qs.push('status=' + encodeURIComponent(emailLogFilter.status));
          if (emailLogFilter.fromDate) qs.push('fromTs=' + Date.parse(emailLogFilter.fromDate + 'T00:00:00Z'));
          if (emailLogFilter.toDate) qs.push('toTs=' + Date.parse(emailLogFilter.toDate + 'T23:59:59Z'));
          qs.push('limit=100');
          A.get('/email/logs?' + qs.join('&')).then(function (r) {
            MK.clear(logsContainer);
            var rows = (r.logs || []).map(function (l) {
              var acts = h('div', { class: 'row' },
                h('button', { class: 'btn ghost sm', type: 'button', text: 'Inspect', onclick: function () { openLogDetailModal(l); } }));
              if (['FAILED', 'CANCELLED'].indexOf(l.status) >= 0 && l.templateKey !== 'password_reset' && l.templateKey !== 'registration_confirmation') {
                acts.appendChild(h('button', { class: 'btn sm', type: 'button', text: 'Retry', onclick: function () {
                  A.post('/email/logs/' + encodeURIComponent(l.id) + '/retry', {}).then(function (res2) {
                    MK.toast(res2.ok ? 'Retried & delivered ✓' : 'Retry failed');
                    fetchFilteredLogs();
                  }).catch(err);
                } }));
              }
              return h('tr', null,
                h('td', { class: 'mono small', text: l.id }),
                h('td', { class: 'mono small', text: l.recipient }),
                h('td', { text: l.category }),
                h('td', { text: l.subject }),
                h('td', { class: 'small', text: l.templateKey }),
                h('td', null, MK.pill(l.status), l.failureReason ? h('div', { class: 'small neg', text: l.failureReason.slice(0, 60) }) : null),
                h('td', { text: l.attemptCount + '/' + l.maxAttempts }),
                h('td', { text: MK.date(l.createdAt) }),
                h('td', null, acts));
            });
            logsContainer.appendChild(table(['ID', 'Recipient', 'Category', 'Subject', 'Template', 'Status', 'Attempts', 'Timestamp', ''], rows, { empty: 'No email logs match your filter.' }));
          }).catch(err);
        }

        function applyLogFilter() {
          emailLogFilter.q = qInp.value.trim();
          emailLogFilter.category = catSel.value;
          emailLogFilter.status = stSel.value;
          emailLogFilter.fromDate = fromInp.value;
          emailLogFilter.toDate = toInp.value;
          fetchFilteredLogs();
        }
        qInp.addEventListener('keydown', function (e) { if (e.key === 'Enter') applyLogFilter(); });

        bodyNode.appendChild(h('div', { class: 'panel stack' },
          h('div', { class: 'mnt-head-row' },
            h('h2', { style: { margin: '0' }, text: 'Email Delivery Logs & Queue History' }),
            h('button', { class: 'btn ghost sm', type: 'button', text: 'Process Queue Now', onclick: function () {
              A.post('/email/queue/process', {}).then(function (r) { MK.toast('Processed ' + (r.processed || 0) + ' job(s)'); fetchFilteredLogs(); }).catch(err);
            } })),
          h('div', { class: 'row' },
            h('div', { class: 'grow' }, qInp),
            catSel, stSel, fromInp, toInp,
            h('button', { class: 'btn sm', type: 'button', text: 'Search', onclick: applyLogFilter })),
          logsContainer));
        fetchFilteredLogs();
      }

      /* ---------- Tab 7: Settings ---------- */
      if (emailTab === 'settings') {
        var setEnabled = check('Enable Email System globally', em.enabled);
        var setProv = sel((em.adapters || [{ id: 'resend', name: 'Resend' }]).map(function (a) { return [a.id, a.name]; }), em.providerId || 'resend');
        var setFromName = inp(em.fromName || 'Mango SMP', { maxlength: 80 });
        var setFromEmail = inp(em.fromEmail || '', { type: 'email', maxlength: 160 });
        var setReplyTo = inp(em.replyTo || '', { type: 'email', maxlength: 160 });
        var setMaxRetry = inp(String(em.maxRetries || 4), { type: 'number', min: 1, max: 8 });
        var setRate = inp(String(em.rateLimitPerMin || 60), { type: 'number', min: 5, max: 500 });
        var setAlertsOn = check('Send Admin delivery failure alert emails when retries exhaust', !!em.adminAlertsEnabled);
        var setAlertTo = inp(em.adminAlertTo || '', { type: 'email', maxlength: 160, placeholder: emailAdminAddr || 'admin@mangosmp.bond' });
        var setMsg = h('div');
        var saveSetBtn = h('button', { class: 'btn', type: 'button', text: 'Save All Email Settings', onclick: function () {
          saveSetBtn.disabled = true; MK.clear(setMsg);
          A.put('/settings/email', {
            enabled: setEnabled.get(),
            provider: setProv.value,
            fromName: setFromName.value.trim(),
            fromEmail: setFromEmail.value.trim(),
            replyTo: setReplyTo.value.trim(),
            maxRetries: parseInt(setMaxRetry.value, 10) || 4,
            rateLimitPerMin: parseInt(setRate.value, 10) || 60,
            adminAlertsEnabled: setAlertsOn.get(),
            adminAlertTo: setAlertTo.value.trim(),
          }).then(function () { MK.toast('Email settings updated ✓'); reload(); }).catch(function (e) {
            saveSetBtn.disabled = false;
            MK.clear(setMsg).appendChild(h('div', { class: 'alert bad', text: e.message }));
          });
        } });

        bodyNode.appendChild(h('div', { class: 'panel stack' },
          h('h2', { text: 'General, Delivery Queue & Admin Alerts' }),
          setMsg,
          h('div', { class: 'grid2' },
            field('A. General — Email Provider', setProv),
            field('Sender Display Name', setFromName)),
          setEnabled.el,
          h('div', { class: 'grid2' },
            field('Default Sender Email (EMAIL_FROM)', setFromEmail),
            field('Reply-To Address', setReplyTo)),
          h('div', { class: 'grid2' },
            field('D. Delivery — Max Retry Attempts (1–8)', setMaxRetry, 'Exponential backoff starting at 15s (respects Retry-After headers)'),
            field('Rate Limit (emails / minute, 5–500)', setRate)),
          setAlertsOn.el,
          field('E. Notifications — Admin Failure Alert Recipient', setAlertTo),
          h('div', { class: 'row end' }, saveSetBtn)));
      }

      return [
        title('Email', h('div', { class: 'row' },
          MK.pill(em.enabled ? 'EMAIL ON' : 'EMAIL PAUSED'),
          MK.pill(connStatus),
          h('span', { class: 'pill info', text: (stats.totalSent || 0) + ' Sent · ' + subStats.active + ' Subscribers' }))),
        tabsBar,
        bodyNode,
      ];
    });
  }

  /* ---------- payments ---------- */
  function payments() {
    return Promise.all([A.get('/payment'), A.get('/settings')]).then(function (r) {
      var ps = r[0], g = r[1].general, out = [title('Payments')];
      out.push(h('div', { class: 'panel stack' }, h('h2', { text: 'Main Panel payment status' }), ps.ok ? pre(ps.status) : h('div', { class: 'alert bad', text: ps.error })));
      var upi = inp('', { placeholder: 'name@bank' }), gm = inp('', { type: 'email', placeholder: 'yourname@gmail.com', autocomplete: 'off' }), app = inp('', { type: 'password', placeholder: '16-character Google app password', autocomplete: 'new-password' }); var m1 = h('div');
      out.push(h('div', { class: 'panel stack' }, h('h2', { text: 'Payment configuration' }), h('p', { class: 'sub', text: 'Sent to the Main Panel, which watches the Gmail inbox for FamPay payment emails and confirms deposits. The app password is write-only: it is never shown again.' }), m1, field('UPI ID', upi), field('Gmail address', gm, 'The inbox that receives FamPay payment emails.'), field('Gmail app password', app, 'Google Account > Security > 2-Step Verification > App passwords.'),
        h('button', { class: 'btn', type: 'button', text: 'Save payment configuration', onclick: function () { A.put('/payment', { upiId: upi.value.trim(), gmail: gm.value.trim(), appPassword: app.value }).then(function () { MK.toast('Saved ✓'); reload(); }).catch(function (e) { MK.clear(m1).appendChild(h('div', { class: 'alert bad', text: e.message })); }); } })));
      var mn = inp(g.minDeposit, { inputmode: 'decimal' }), mx = inp(g.maxDeposit, { inputmode: 'decimal' }), pub = inp(g.publicUrl), hops = inp(g.trustProxyHops, { inputmode: 'numeric' });
      out.push(h('div', { class: 'panel stack' }, h('h2', { text: 'Limits & network' }), h('div', { class: 'grid2' }, field('Minimum deposit (₹)', mn), field('Maximum deposit (₹)', mx)), field('Public URL of this panel', pub, 'Used for Discord login redirects. Must match your Discord application.'), field('Reverse-proxy hops to trust for client IP', hops, '1 for Render/most hosts, 0 if exposed directly.'),
        h('button', { class: 'btn', type: 'button', text: 'Save', onclick: function () { A.put('/settings/general', { minDeposit: mn.value, maxDeposit: mx.value, publicUrl: pub.value.trim(), trustProxyHops: hops.value }).then(function () { MK.toast('Saved ✓'); }).catch(err); } })));
      return out;
    });
  }

  /* ---------- security & audit ---------- */
  function account() {
    return A.get('/audit').then(function (r) {
      var cur2 = inp('', { type: 'password', autocomplete: 'current-password' }), n1 = inp('', { type: 'password', autocomplete: 'new-password' }), n2 = inp('', { type: 'password', autocomplete: 'new-password' });
      var rows = r.entries.map(function (e) { return h('tr', null, h('td', { text: MK.date(e.created_at) }), h('td', { text: e.actor }), h('td', { class: 'mono', text: e.action }), h('td', { class: 'mono small', text: e.detail || '' }), h('td', { class: 'muted small', text: e.ip || '' })); });
      return [title('Security & audit'), h('div', { class: 'panel stack' }, h('h2', { text: 'Change admin password' }), field('Current password', cur2), field('New password (10+ characters)', n1), field('Repeat new password', n2),
        h('button', { class: 'btn', type: 'button', text: 'Change password', onclick: function () { if (n1.value !== n2.value) { MK.toast('Passwords do not match'); return; } A.put('/account/password', { current: cur2.value, next: n1.value }).then(function () { MK.toast('Password changed - other sessions logged out'); cur2.value = n1.value = n2.value = ''; }).catch(err); } })),
        h('h2', { text: 'Audit log' }), table(['Time', 'Actor', 'Action', 'Detail', 'IP'], rows, { empty: 'No entries.' })];
    });
  }

  /* ---------- coupons ---------- */
  function toDtLocal(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  function openCouponForm(existing) {
    var code = inp(existing ? existing.code : '', { maxlength: 32, placeholder: 'MANGO20' });
    code.addEventListener('input', function () { code.value = code.value.toUpperCase(); });
    var dtype = sel([['PERCENT', 'Percentage (%)'], ['FIXED', 'Fixed amount (₹)']], existing ? existing.discountType : 'PERCENT');
    var dvalInit = existing ? (existing.discountType === 'PERCENT' ? String(existing.discountValue) : String(existing.discountValue / 100)) : '';
    var dval = inp(dvalInit, { inputmode: 'decimal', placeholder: 'e.g. 15 or 50' });
    var minP = inp(existing && existing.minPurchasePaise ? String(existing.minPurchasePaise / 100) : '', { inputmode: 'decimal', placeholder: '0 (optional)' });
    var maxU = inp(existing && existing.maxUses ? String(existing.maxUses) : '', { inputmode: 'numeric', placeholder: 'Unlimited' });
    var perU = inp(existing && existing.perCustomerLimit ? String(existing.perCustomerLimit) : '', { inputmode: 'numeric', placeholder: 'Unlimited' });
    var exp = inp(toDtLocal(existing && existing.expiresAt), { type: 'datetime-local' });
    var note = inp(existing ? existing.note : '', { maxlength: 200, placeholder: 'Internal note (optional)' });
    var act = check('Coupon active', existing ? existing.active : true);
    var msg = h('div');
    var m;
    var saveBtn = h('button', { class: 'btn', type: 'button', text: existing ? 'Save coupon' : 'Create coupon', onclick: function () {
      saveBtn.disabled = true; MK.clear(msg);
      var payload = {
        code: code.value.trim(),
        discountType: dtype.value,
        discountValue: dval.value.trim(),
        minPurchase: minP.value.trim() || '0',
        maxUses: maxU.value.trim() || null,
        perCustomerLimit: perU.value.trim() || null,
        expiresAt: exp.value ? new Date(exp.value).getTime() : null,
        note: note.value.trim(),
        active: act.get(),
      };
      var req = existing ? A.put('/coupons/' + existing.id, payload) : A.post('/coupons', payload);
      req.then(function () { MK.toast(existing ? 'Coupon updated ✓' : 'Coupon created ✓'); m.close(); reload(); })
        .catch(function (e) { saveBtn.disabled = false; msg.appendChild(h('div', { class: 'alert bad', text: e.message })); });
    } });
    m = MK.modal(existing ? 'Edit coupon ' + existing.code : 'New coupon', h('div', { class: 'stack' },
      msg,
      h('div', { class: 'grid2' }, field('Coupon code', code), field('Discount type', dtype)),
      h('div', { class: 'grid2' }, field('Discount value (% or ₹)', dval), field('Minimum purchase (₹)', minP)),
      h('div', { class: 'grid2' }, field('Max total uses (optional)', maxU), field('Per-customer limit (optional)', perU)),
      field('Expiry date & time (optional)', exp),
      field('Internal note (optional)', note),
      act.el,
      saveBtn
    ));
  }

  function openCouponUsage(id, code) {
    var body = h('div', { class: 'stack' }, h('p', { class: 'muted', text: 'Loading usage history…' }));
    MK.modal('Coupon usage · ' + code, body, { wide: true });
    A.get('/coupons/' + id + '/usage').then(function (r) {
      MK.clear(body);
      var c = r.coupon;
      body.appendChild(h('p', { class: 'muted small', text: c.usedCount + (c.maxUses ? ' / ' + c.maxUses : '') + ' total redemptions' + (c.perCustomerLimit ? ' · Limit ' + c.perCustomerLimit + ' per customer' : '') }));
      var rows = r.usages.map(function (u) {
        return h('tr', null,
          h('td', { text: MK.date(u.createdAt) }),
          h('td', { class: 'mono', text: u.orderId }),
          h('td', { text: u.customer || ('Customer #' + u.customerId) }),
          h('td', { class: 'num', text: MK.money(u.subtotalPaise) }),
          h('td', { class: 'num pos', text: '−' + MK.money(u.discountPaise) }),
          h('td', { class: 'num', text: MK.money(u.finalPaise) }));
      });
      body.appendChild(table(['Date', 'Order', 'Customer', '#Subtotal', '#Discount', '#Final Paid'], rows, { empty: 'No redemptions yet.' }));
    }).catch(function (e) { MK.clear(body).appendChild(h('div', { class: 'alert bad', text: e.message })); });
  }

  function coupons() {
    return A.get('/coupons').then(function (r) {
      var rows = r.coupons.map(function (c) {
        var disc = c.discountType === 'PERCENT' ? c.discountValue + '% off' : MK.money(c.discountValue) + ' off';
        var usage = c.usedCount + (c.maxUses ? ' / ' + c.maxUses : ' / ∞') + (c.perCustomerLimit ? ' (' + c.perCustomerLimit + '/user)' : '');
        var st = c.expired ? 'EXPIRED' : (c.active ? 'ACTIVE' : 'INACTIVE');
        var toggleBtn = h('button', { class: 'btn ghost sm', type: 'button', text: c.active ? 'Deactivate' : 'Activate', onclick: function () {
          A.put('/coupons/' + c.id, {
            code: c.code,
            discountType: c.discountType,
            discountValue: c.discountType === 'PERCENT' ? c.discountValue : String(c.discountValue / 100),
            minPurchase: c.minPurchasePaise ? String(c.minPurchasePaise / 100) : '0',
            maxUses: c.maxUses || null,
            perCustomerLimit: c.perCustomerLimit || null,
            expiresAt: c.expiresAt || null,
            note: c.note || '',
            active: !c.active,
          }).then(function () { MK.toast(c.active ? 'Coupon deactivated' : 'Coupon activated ✓'); reload(); }).catch(err);
        } });
        return h('tr', null,
          h('td', { class: 'mono', text: c.code }),
          h('td', { text: disc }),
          h('td', { class: 'num', text: c.minPurchasePaise ? MK.money(c.minPurchasePaise) : 'None' }),
          h('td', { text: usage }),
          h('td', { text: c.expiresAt ? MK.date(c.expiresAt) : 'Never' }),
          h('td', null, MK.pill(st)),
          h('td', null, h('div', { class: 'row' },
            h('button', { class: 'btn ghost sm', type: 'button', text: 'Usage', onclick: function () { openCouponUsage(c.id, c.code); } }),
            h('button', { class: 'btn ghost sm', type: 'button', text: 'Edit', onclick: function () { openCouponForm(c); } }),
            toggleBtn,
            h('button', { class: 'btn danger sm', type: 'button', text: 'Delete', onclick: function () { if (confirm('Delete coupon ' + c.code + '?')) A.del('/coupons/' + c.id).then(function () { MK.toast('Coupon deleted'); reload(); }).catch(err); } })
          )));
      });
      return [
        title('Coupons & discounts', h('button', { class: 'btn sm', type: 'button', text: '+ New coupon', onclick: function () { openCouponForm(null); } })),
        h('p', { class: 'muted small', text: 'Create percentage or fixed-amount promo codes with expiry dates, minimum purchase thresholds, and atomic usage caps.' }),
        table(['Code', 'Discount', '#Min purchase', 'Usage', 'Expires', 'Status', ''], rows, { empty: 'No coupons created yet.' }),
      ];
    });
  }

  /* ---------- gift cards ---------- */
  var gcStatusFilter = '';
  function openGenerateGiftCards() {
    var amt = inp('100', { inputmode: 'decimal', placeholder: 'e.g. 100' });
    var count = inp('1', { inputmode: 'numeric', placeholder: '1 to 50' });
    var exp = inp('', { type: 'datetime-local' });
    var note = inp('', { maxlength: 200, placeholder: 'e.g. Event prize batch' });
    var msg = h('div');
    var body = h('div', { class: 'stack' });
    var m;
    var genBtn = h('button', { class: 'btn', type: 'button', text: 'Generate gift card(s)', onclick: function () {
      genBtn.disabled = true; MK.clear(msg);
      A.post('/giftcards', {
        amount: amt.value.trim(),
        count: Number(count.value.trim() || 1),
        expiresAt: exp.value ? new Date(exp.value).getTime() : null,
        note: note.value.trim(),
      }).then(function (r) {
        reload();
        var plainList = r.cards.map(function (c) { return c.code; }).join('\n');
        MK.clear(body).appendChild(h('div', { class: 'stack' },
          h('div', { class: 'alert warn', text: 'Save these codes now! Gift cards are stored as SHA-256 hashes and plaintext codes cannot be displayed again.' }),
          h('div', { class: 'code-sheet' }, r.cards.map(function (c) {
            return h('div', { class: 'code-sheet-row' },
              h('span', { text: c.code }),
              h('span', { class: 'muted small', text: MK.money(c.amountPaise) }));
          })),
          h('div', { class: 'row' },
            h('button', { class: 'btn', type: 'button', text: 'Copy all codes', onclick: function () {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(plainList).then(function () { MK.toast('Copied ' + r.cards.length + ' code(s) ✓'); });
              } else {
                MK.toast('Select codes above to copy');
              }
            } }),
            h('button', { class: 'btn ghost', type: 'button', text: 'Done', onclick: function () { m.close(); } }))));
      }).catch(function (e) { genBtn.disabled = false; msg.appendChild(h('div', { class: 'alert bad', text: e.message })); });
    } });
    body.appendChild(msg);
    body.appendChild(h('div', { class: 'grid2' }, field('Gift card value (₹)', amt), field('How many cards (1–50)', count)));
    body.appendChild(field('Expiry date & time (optional)', exp));
    body.appendChild(field('Note (optional)', note));
    body.appendChild(genBtn);
    m = MK.modal('Generate gift cards', body);
  }

  function giftcards() {
    return A.get('/giftcards' + (gcStatusFilter ? '?status=' + encodeURIComponent(gcStatusFilter) : '')).then(function (r) {
      var filters = [['', 'All'], ['ACTIVE', 'Active'], ['REDEEMED', 'Redeemed'], ['INACTIVE', 'Inactive'], ['REVOKED', 'Revoked'], ['EXPIRED', 'Expired']];
      var filterBar = h('div', { class: 'row' }, filters.map(function (f) {
        return h('button', {
          class: 'btn sm ' + (gcStatusFilter === f[0] ? '' : 'ghost'),
          type: 'button',
          text: f[1],
          onclick: function () { gcStatusFilter = f[0]; reload(); },
        });
      }));
      var rows = r.cards.map(function (g) {
        var acts = h('div', { class: 'row' });
        if (g.rawStatus === 'ACTIVE' || g.rawStatus === 'INACTIVE') {
          var nextStatus = g.rawStatus === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
          acts.appendChild(h('button', {
            class: 'btn ghost sm',
            type: 'button',
            text: g.rawStatus === 'ACTIVE' ? 'Deactivate' : 'Activate',
            onclick: function () {
              A.post('/giftcards/' + g.id + '/status', { status: nextStatus }).then(function () { MK.toast('Gift card updated ✓'); reload(); }).catch(err);
            },
          }));
          acts.appendChild(h('button', {
            class: 'btn danger sm',
            type: 'button',
            text: 'Revoke',
            onclick: function () {
              if (!confirm('Permanently revoke gift card ••••-' + g.codeHint + '? This cannot be undone.')) return;
              A.post('/giftcards/' + g.id + '/status', { status: 'REVOKED' }).then(function () { MK.toast('Gift card revoked'); reload(); }).catch(err);
            },
          }));
        }
        return h('tr', null,
          h('td', { class: 'mono', text: g.id }),
          h('td', { class: 'mono', text: '••••-' + g.codeHint }),
          h('td', { class: 'num', text: MK.money(g.amountPaise) }),
          h('td', null, MK.pill(g.status)),
          h('td', { text: g.expiresAt ? MK.date(g.expiresAt) : 'Never' }),
          h('td', { text: g.redeemedBy ? g.redeemedBy + ' · ' + MK.date(g.redeemedAt) : '—' }),
          h('td', { class: 'muted small', text: g.note || '' }),
          h('td', null, acts));
      });
      return [
        title('Gift cards', h('button', { class: 'btn sm', type: 'button', text: '+ Generate gift cards', onclick: openGenerateGiftCards })),
        h('p', { class: 'muted small', text: 'Generate hashed gift card codes for players to redeem directly into their store wallet.' }),
        filterBar,
        table(['ID', 'Code Hint', '#Value', 'Status', 'Expires', 'Redeemed', 'Note', ''], rows, { empty: 'No gift cards found.' }),
      ];
    });
  }

  /* ---------- store customization -> maintenance ---------- */
  function customizeTabs(active) {
    return h('div', { class: 'subnav-tabs', role: 'tablist', 'aria-label': 'Store customization submenu' },
      h('button', { type: 'button', class: active === 'customize' ? 'active' : null, role: 'tab', 'aria-selected': active === 'customize' ? 'true' : 'false', text: 'General & Background', onclick: function () { go('customize'); } }),
      h('button', { type: 'button', class: active === 'maintenance' ? 'active' : null, role: 'tab', 'aria-selected': active === 'maintenance' ? 'true' : 'false', text: 'maintenance', onclick: function () { go('maintenance'); } })
    );
  }

  var mntHistFilter = 'all';
  function openWebhookConfigModal(ch) {
    var urlInp = inp('', { type: 'password', placeholder: 'https://discord.com/api/webhooks/<id>/<token>', autocomplete: 'new-password' });
    var msg = h('div');
    var m;
    var saveBtn = h('button', { class: 'btn', type: 'button', text: 'Save encrypted webhook', onclick: function () {
      saveBtn.disabled = true; MK.clear(msg);
      A.put('/webhooks/' + ch.key, { url: urlInp.value.trim() }).then(function () {
        MK.toast(ch.name + ' webhook saved ✓');
        m.close();
        reload();
      }).catch(function (e) {
        saveBtn.disabled = false;
        msg.appendChild(h('div', { class: 'alert bad', text: e.message }));
      });
    } });
    var clearBtn = ch.source === 'saved' ? h('button', { class: 'btn ghost danger', type: 'button', text: 'Clear saved override', onclick: function () {
      A.put('/webhooks/' + ch.key, { clear: true }).then(function () {
        MK.toast('Saved override cleared');
        m.close();
        reload();
      }).catch(err);
    } }) : null;

    m = MK.modal('Configure ' + ch.name, h('div', { class: 'stack' },
      h('p', { class: 'muted small', text: ch.description }),
      h('div', { class: 'alert warn', text: 'Environment variable: ' + ch.envVar + '. Saved URLs are encrypted at rest with AES-256-GCM and never returned to the browser.' }),
      ch.maskedUrl ? h('div', null, h('span', { class: 'muted small', text: 'Current configured webhook:' }), h('div', { class: 'wh-masked', text: ch.maskedUrl })) : null,
      msg,
      field('Discord Webhook URL', urlInp, 'Only https://discord.com/api/webhooks/... URLs are accepted.'),
      h('div', { class: 'row' }, saveBtn, clearBtn)
    ));
  }

  function renderWebhookCard(ch) {
    var statusTag = !ch.configured ? 'NOT CONFIGURED' : (ch.deliveryStatus === 'DELIVERED' ? 'CONNECTED' : (ch.deliveryStatus === 'FAILED' ? 'FAILED' : 'CONFIGURED'));
    var cardCls = 'wh-card' + (ch.deliveryStatus === 'DELIVERED' ? ' is-ok' : (ch.deliveryStatus === 'FAILED' ? ' is-fail' : ''));
    var toggle = h('input', { type: 'checkbox' });
    toggle.checked = !!ch.enabled;
    toggle.addEventListener('change', function () {
      toggle.disabled = true;
      A.put('/webhooks/' + ch.key + '/toggle', { enabled: toggle.checked }).then(function () {
        MK.toast(ch.name + (toggle.checked ? ' notifications enabled' : ' notifications paused'));
        reload();
      }).catch(function (e) { toggle.disabled = false; toggle.checked = !toggle.checked; err(e); });
    });

    var testMsg = h('div');
    var testBtn = h('button', { class: 'btn sm', type: 'button', text: 'Test Discord Connection', onclick: function () {
      testBtn.disabled = true; testBtn.textContent = 'Testing…'; MK.clear(testMsg);
      A.post('/webhooks/' + ch.key + '/test', {}).then(function (r) {
        testBtn.disabled = false; testBtn.textContent = 'Test Discord Connection';
        if (r.ok) {
          MK.toast(ch.name + ' test delivered ✓');
          reload();
        } else {
          MK.clear(testMsg).appendChild(h('div', { class: 'alert bad', text: (r.result && r.result.error) || 'Discord test delivery failed.' }));
          reload();
        }
      }).catch(function (e) {
        testBtn.disabled = false; testBtn.textContent = 'Test Discord Connection';
        MK.clear(testMsg).appendChild(h('div', { class: 'alert bad', text: e.message }));
      });
    } });

    return h('div', { class: cardCls },
      h('div', { class: 'mnt-head-row' },
        h('div', null,
          h('b', { style: { color: '#FFA726', 'font-size': '1rem' }, text: ch.name }),
          h('div', { class: 'muted small', text: ch.category + ' · ' + ch.envVar })),
        MK.pill(statusTag)),
      h('p', { class: 'muted small', style: { margin: '0' }, text: ch.description }),
      h('div', { class: 'wh-masked', text: ch.maskedUrl ? ch.maskedUrl + ' (' + ch.source.toUpperCase() + ')' : 'Not configured — set ' + ch.envVar + ' or Configure below' }),
      h('div', { class: 'wh-meta-grid' },
        h('div', { class: 'wh-meta-item' }, h('span', { text: 'Delivery Status' }), MK.pill(ch.deliveryStatus)),
        h('div', { class: 'wh-meta-item' }, h('span', { text: 'Retry Status' }), h('b', { text: ch.retryCount ? ch.retryCount + ' retry(s)' : 'No retries' })),
        h('div', { class: 'wh-meta-item' }, h('span', { text: 'Last Success' }), h('b', { text: ch.lastSuccessAt ? MK.date(ch.lastSuccessAt) : 'Never' })),
        h('div', { class: 'wh-meta-item' }, h('span', { text: 'Last Failure' }), h('b', { text: ch.lastFailureAt ? MK.date(ch.lastFailureAt) : 'None' }))),
      ch.lastError ? h('div', { class: 'alert bad', text: ch.lastError }) : null,
      testMsg,
      h('div', { class: 'mnt-head-row' },
        h('label', { class: 'wh-toggle' }, toggle, h('span', { text: ch.enabled ? 'Enabled' : 'Disabled' })),
        h('div', { class: 'row' },
          h('button', { class: 'btn ghost sm', type: 'button', text: 'Configure / Update', onclick: function () { openWebhookConfigModal(ch); } }),
          testBtn)));
  }

  var mntActQ = '';
  var mntActType = 'all';

  function openMaintenancePreviewModal(d) {
    var logoSrc = (SET && SET.store && (SET.store.logo || SET.store.icon)) || '/img/mango-emblem.jpg';
    var storeName = (SET && SET.store && SET.store.name) || 'MANGO SMP';
    var body = h('div', { class: 'mnt-public-stage' + (d.mode === 'EMERGENCY' ? ' is-emergency' : ''), style: { margin: '0' } },
      h('div', { class: 'mnt-brand-row' },
        h('img', { class: 'mnt-brand-logo', alt: '', src: logoSrc }),
        h('div', { class: 'stack', style: { gap: '2px' } },
          h('b', { style: { color: '#FFD700', 'font-family': 'var(--head)' }, text: storeName }),
          h('span', { class: 'muted small', text: 'Customer Preview · Last updated ' + MK.date(Date.now()) })),
        h('div', { style: { 'margin-left': 'auto' } }, MK.pill(d.mode || 'UPDATING'))),
      h('h1', { style: { color: d.mode === 'EMERGENCY' ? '#ef4444' : '#FFA726' }, text: d.title || 'Scheduled Maintenance' }),
      h('p', { class: 'lead', text: d.announcement || d.message || 'Maintenance updates will appear here.' }),
      d.reason ? h('div', { class: 'mnt-info-box' },
        h('div', { class: 'muted small', style: { 'text-transform': 'uppercase', 'letter-spacing': '.06em', 'margin-bottom': '4px' }, text: 'Maintenance Details' }),
        h('p', { class: 'small', style: { margin: '0' }, text: d.reason })) : null,
      d.etaAt && d.showCountdown ? h('p', { class: 'muted small', text: 'Live countdown active toward ' + MK.date(d.etaAt) }) : null,
      h('div', { class: 'stack' },
        h('div', { class: 'row', style: { 'justify-content': 'space-between' } },
          h('span', { class: 'muted small', text: d.phase ? 'Current stage: ' + d.phase : 'Maintenance Progress' }),
          h('b', { style: { color: '#FFD700' }, text: (d.progress || 0) + '%' })),
        h('div', { class: 'mnt-progress-track' },
          h('div', { class: 'mnt-progress-fill', style: { width: Math.min(100, Math.max(0, d.progress || 0)) + '%' } })),
        d.stageDescription ? h('p', { class: 'small', style: { margin: '0' }, text: d.stageDescription }) : null),
      d.notifyMeEnabled ? h('div', { class: 'mnt-notify-card' },
        h('b', { style: { color: '#FFD700' }, text: 'Get Notified When Store Reopens' }),
        h('p', { class: 'muted small', style: { margin: '0' }, text: 'Public visitors see the Email + Discord + Minecraft Notify Me form here.' })) : null
    );
    MK.modal('Preview Customer Maintenance Page', body, { wide: true });
  }

  function maintenance() {
    return Promise.all([
      A.get('/maintenance'),
      A.get('/maintenance/services'),
      A.get('/maintenance/activity?q=' + encodeURIComponent(mntActQ) + '&type=' + encodeURIComponent(mntActType) + '&limit=60'),
    ]).then(function (res) {
      var m = res[0];
      var svcRes = res[1];
      var actRes = res[2];

      var modeSel = sel([
        ['NORMAL', '1. Normal Mode (Store Online)'],
        ['SCHEDULED', '2. Scheduled Maintenance'],
        ['READ_ONLY', '3. Read-only Mode'],
        ['PARTIAL', '4. Partial Maintenance'],
        ['EMERGENCY', '5. Emergency Maintenance'],
        ['UPDATING', '6. Updating Mode'],
        ['TESTING', '7. Testing Mode (Admin Bypass)'],
        ['COMPLETED', '8. Completed Mode'],
      ], m.mode || 'NORMAL');
      var mTitle = inp(m.title, { maxlength: 120, placeholder: 'Scheduled Store Maintenance' });
      var mAnnounce = area(m.announcement || m.message, { maxlength: 600, placeholder: 'Customer-facing announcement shown on maintenance screen or banner' });
      var mReason = area(m.reason || '', { maxlength: 600, placeholder: 'Detailed technical reason shown in Maintenance Details' });
      var mSupport = inp(m.supportUrl || '', { placeholder: 'https://discord.gg/... or support URL (optional)' });
      var mPhase = inp(m.phase, { maxlength: 100, placeholder: 'e.g. Database maintenance' });
      var mStageDesc = inp(m.stageDescription || '', { maxlength: 300, placeholder: 'Optional description of current stage work' });
      var mSched = inp(toDtLocal(m.scheduledAt), { type: 'datetime-local' });
      var mEta = inp(toDtLocal(m.etaAt), { type: 'datetime-local' });
      var mTargetMode = sel([
        ['UPDATING', 'Updating Mode'],
        ['READ_ONLY', 'Read-only Mode'],
        ['PARTIAL', 'Partial Maintenance'],
        ['TESTING', 'Testing Mode'],
      ], m.scheduledTargetMode || 'UPDATING');
      var mProg = h('input', { type: 'range', min: '0', max: '100', value: String(m.progress || 0) });
      var mProgOut = h('output', { text: (m.progress || 0) + '%' });
      var progBarFill = h('div', { class: 'mnt-progress-fill', style: { width: (m.progress || 0) + '%' } });
      mProg.addEventListener('input', function () {
        mProgOut.textContent = mProg.value + '%';
        progBarFill.style.width = mProg.value + '%';
      });
      var mThresh = sel([
        ['10', 'Every 10% milestone'],
        ['15', 'Every 15% milestone'],
        ['20', 'Every 20% milestone'],
        ['25', 'Every 25% milestone (Default)'],
        ['33', 'Every 33% milestone'],
        ['50', 'Every 50% milestone'],
      ], String(m.progressThreshold || 25));

      var mShowCd = check('Show live countdown timer', m.showCountdown !== false);
      var mAutoStart = check('Auto-start maintenance at scheduled start time', m.autoStart !== false);
      var mAutoRestore = check('Auto-restore to Normal Mode at ETA (explicit admin opt-in)', !!m.autoComplete);
      var mNotifyOn = check('Enable public Notify Me form', m.notifyMeEnabled !== false);

      var svcControls = m.serviceControls || {};
      var svcCheckDefs = [
        ['checkout', 'Checkout'],
        ['payments', 'Payments & Deposits'],
        ['cart', 'Shopping Cart'],
        ['inventory', 'Inventory / Products'],
        ['orders', 'Order Processing'],
        ['auth', 'Customer Auth'],
        ['minecraft_server', 'Minecraft Sync'],
      ];
      var svcChecks = {};
      svcCheckDefs.forEach(function (pair) {
        svcChecks[pair[0]] = check(pair[1] + ' operational', svcControls[pair[0]] !== false);
      });

      var ctlMsg = h('div');

      function payloadBase() {
        var controls = {};
        Object.keys(svcChecks).forEach(function (k) { controls[k] = svcChecks[k].get(); });
        return {
          mode: modeSel.value,
          title: mTitle.value.trim(),
          announcement: mAnnounce.value.trim(),
          message: mAnnounce.value.trim(),
          reason: mReason.value.trim(),
          supportUrl: mSupport.value.trim(),
          phase: mPhase.value.trim(),
          stageDescription: mStageDesc.value.trim(),
          scheduledAt: mSched.value ? new Date(mSched.value).getTime() : null,
          etaAt: mEta.value ? new Date(mEta.value).getTime() : null,
          scheduledTargetMode: mTargetMode.value,
          showCountdown: mShowCd.get(),
          autoStart: mAutoStart.get(),
          autoComplete: mAutoRestore.get(),
          progress: Number(mProg.value),
          progressThreshold: Number(mThresh.value),
          notifyMeEnabled: mNotifyOn.get(),
          serviceControls: controls,
        };
      }
      function runAction(path, body, okMsg) {
        MK.clear(ctlMsg);
        A.post(path, body).then(function () {
          MK.toast(okMsg || 'Updated ✓');
          reload();
        }).catch(function (e) {
          MK.clear(ctlMsg).appendChild(h('div', { class: 'alert bad', text: e.message }));
        });
      }

      var STAGES = [
        'Preparing infrastructure',
        'Database maintenance',
        'Backend updates',
        'Store updates',
        'Security verification',
        'Final testing',
        'Service restoration',
      ];
      var stageChips = h('div', { class: 'stage-chips' }, STAGES.map(function (st) {
        return h('button', { class: 'btn ghost sm', type: 'button', text: st, onclick: function () { mPhase.value = st; } });
      }));

      var svcHost = h('div', { class: 'svc-grid' });
      var svcCheckedLabel = h('span', { class: 'muted small', text: 'Last checked ' + MK.date(svcRes.checkedAt) });
      function renderServices(sr) {
        MK.clear(svcHost);
        svcCheckedLabel.textContent = 'Last checked ' + MK.date(sr.checkedAt) + ' · ' + sr.summary.online + ' Online / ' + sr.summary.degraded + ' Degraded / ' + sr.summary.offline + ' Offline / ' + sr.summary.unknown + ' Unknown';
        (sr.services || []).forEach(function (sv) {
          var cls = 'svc-card is-' + String(sv.status || 'unknown').toLowerCase();
          svcHost.appendChild(h('div', { class: cls },
            h('div', { class: 'mnt-head-row' }, h('b', { class: 'small', text: sv.name }), MK.pill(sv.status)),
            h('div', { class: 'muted small', text: sv.detail || '—' })));
        });
      }
      renderServices(svcRes);

      var actSearch = inp(mntActQ, { placeholder: 'Search activity description, event, or admin' });
      var actTypeSel = sel([
        ['all', 'All maintenance activity'],
        ['maintenance.enabled', 'Enabled'],
        ['maintenance.disabled', 'Disabled'],
        ['maintenance.published', 'Published'],
        ['maintenance.draft_saved', 'Drafts'],
        ['maintenance.scheduled', 'Scheduled'],
        ['maintenance.cancelled', 'Cancelled'],
        ['maintenance.progress_updated', 'Progress Updates'],
        ['maintenance.completed', 'Completed'],
        ['maintenance.emergency', 'Emergency Lockdowns'],
        ['monitoring.failure', 'Monitoring Failures'],
      ], mntActType);
      actSearch.addEventListener('keydown', function (e) { if (e.key === 'Enter') { mntActQ = actSearch.value.trim(); mntActType = actTypeSel.value; reload(); } });
      var actRows = (actRes.entries || []).map(function (e) {
        return h('tr', null,
          h('td', { class: 'small', text: MK.date(e.createdAt) }),
          h('td', { class: 'mono small', text: e.eventType }),
          h('td', null, MK.pill(e.mode)),
          h('td', { class: 'small', text: e.admin }),
          h('td', { class: 'small', text: e.description }),
          h('td', null, e.deliveryStatus ? MK.pill(e.deliveryStatus) : h('span', { class: 'muted small', text: '—' })));
      });

      return [
        title('Store customization · maintenance'),
        customizeTabs('maintenance'),

        h('div', { class: 'mnt-hero' },
          h('div', { class: 'mnt-head-row' },
            h('div', { class: 'mnt-accent-title', text: 'Enterprise Maintenance Control Center' }),
            h('div', { class: 'row' },
              MK.pill(m.modeLabel || m.status),
              m.draft ? MK.pill('DRAFT SAVED') : null,
              h('span', { class: 'pill info', text: (m.progress || 0) + '% Progress' }))),
          h('p', { class: 'sub', style: { margin: '0' }, text: 'Manage all 8 maintenance modes, drafts, countdown scheduling, stage progress, and service-level controls. Configure Discord webhooks in Discord and subscriber emails in Email.' }),
          h('div', { class: 'stack', style: { gap: '8px' } },
            h('div', { class: 'row', style: { 'justify-content': 'space-between' } },
              h('span', { class: 'muted small', text: 'Live Progress (' + (m.phase || 'Idle') + ')' }),
              mProgOut),
            h('div', { class: 'mnt-progress-track' }, progBarFill)),
          ctlMsg,
          h('div', { class: 'grid2' }, field('Maintenance mode', modeSel), field('Maintenance title', mTitle)),
          h('div', { class: 'grid2' }, field('Customer announcement', mAnnounce), field('Detailed maintenance reason', mReason)),
          h('div', { class: 'grid3' },
            field('Current maintenance stage', mPhase),
            field('Stage description', mStageDesc),
            field('Customer support URL', mSupport)),
          h('div', null, h('span', { class: 'muted small', text: 'STAGE PRESETS' }), stageChips),
          h('div', { class: 'grid3' },
            field('Scheduled start time', mSched),
            field('Estimated reopening time', mEta),
            field('Auto-start target mode', mTargetMode)),
          h('div', { class: 'grid2' },
            field('Update progress (%)', h('div', { class: 'range-row' }, mProg, h('button', { class: 'btn sm', type: 'button', text: 'Sync Progress', onclick: function () {
              A.post('/maintenance/progress', { progress: Number(mProg.value), phase: mPhase.value.trim(), stageDescription: mStageDesc.value.trim(), threshold: Number(mThresh.value) }).then(function (r) {
                MK.toast(r.notified ? 'Important progress milestone notified ✓' : 'Progress saved (' + mProg.value + '%) ✓');
                reload();
              }).catch(function (e) { MK.clear(ctlMsg).appendChild(h('div', { class: 'alert bad', text: e.message })); });
            } }), h('button', { class: 'btn ghost sm', type: 'button', text: 'Notify Milestone Now', onclick: function () {
              runAction('/maintenance/progress', { progress: Number(mProg.value), phase: mPhase.value.trim(), stageDescription: mStageDesc.value.trim(), threshold: Number(mThresh.value), important: true }, 'Important progress pushed ✓');
            } }))),
            field('Milestone notification threshold', mThresh)),
          h('div', { class: 'panel stack', style: { background: 'rgba(6,8,13,.62)', padding: '14px' } },
            h('b', { class: 'small', style: { color: '#FFD700' }, text: 'Service-Specific Controls (used in Partial Maintenance mode)' }),
            h('div', { class: 'row' }, svcCheckDefs.map(function (p) { return svcChecks[p[0]].el; }))),
          h('div', { class: 'row' }, mShowCd.el, mAutoStart.el, mAutoRestore.el, mNotifyOn.el),
          h('div', { class: 'row' },
            h('button', { class: 'btn', type: 'button', text: 'Publish Maintenance', onclick: function () { runAction('/maintenance/publish', payloadBase(), 'Maintenance settings published ✓'); } }),
            h('button', { class: 'btn ghost', type: 'button', text: 'Save Draft', onclick: function () { runAction('/maintenance/draft', payloadBase(), 'Maintenance draft saved ✓'); } }),
            m.draft ? h('button', { class: 'btn ghost', type: 'button', text: 'Load Draft', onclick: function () {
              var d = m.draft;
              if (d.mode) modeSel.value = d.mode;
              if (d.title !== undefined) mTitle.value = d.title;
              if (d.announcement !== undefined) mAnnounce.value = d.announcement;
              if (d.reason !== undefined) mReason.value = d.reason;
              if (d.phase !== undefined) mPhase.value = d.phase;
              if (d.stageDescription !== undefined) mStageDesc.value = d.stageDescription;
              if (d.progress !== undefined) { mProg.value = String(d.progress); mProgOut.textContent = d.progress + '%'; progBarFill.style.width = d.progress + '%'; }
              MK.toast('Draft loaded into editor');
            } }) : null,
            h('button', { class: 'btn ghost', type: 'button', text: 'Preview Customer Page', onclick: function () { openMaintenancePreviewModal(payloadBase()); } }),
            h('button', { class: 'btn ghost', type: 'button', text: 'Start Now (0%)', onclick: function () { runAction('/maintenance/start', payloadBase(), 'Maintenance started ✓'); } }),
            h('button', { class: 'btn ghost', type: 'button', text: 'Schedule', onclick: function () { runAction('/maintenance/schedule', payloadBase(), 'Maintenance scheduled ✓'); } }),
            m.scheduledAt ? h('button', { class: 'btn ghost', type: 'button', text: 'Cancel Schedule', onclick: function () { runAction('/maintenance/cancel', {}, 'Scheduled maintenance cancelled'); } }) : null,
            h('button', { class: 'btn ghost', type: 'button', text: 'Complete (100%)', onclick: function () { runAction('/maintenance/complete', payloadBase(), 'Maintenance marked completed ✓'); } }),
            h('button', { class: 'btn ghost', type: 'button', text: 'Disable (Normal Mode)', onclick: function () { runAction('/maintenance/disable', {}, 'Store restored to Normal Mode ✓'); } }),
            h('button', { class: 'btn danger', type: 'button', text: 'Emergency Lockdown', onclick: function () {
              if (!confirm('Activate Emergency Maintenance lockdown? Storefront purchases pause immediately.')) return;
              runAction('/maintenance/emergency', payloadBase(), 'Emergency lockdown activated');
            } }))),

        h('div', { class: 'panel stack' },
          h('div', { class: 'mnt-head-row' },
            h('div', null, h('h2', { style: { margin: '0' }, text: 'Service Status Monitoring' }), svcCheckedLabel),
            h('button', { class: 'btn ghost sm', type: 'button', text: 'Run Live Health Checks', onclick: function () {
              A.get('/maintenance/services?refresh=1').then(function (sr) { renderServices(sr); MK.toast('Service checks refreshed ✓'); }).catch(err);
            } })),
          svcHost),

        h('div', { class: 'panel stack' },
          h('div', { class: 'mnt-head-row' },
            h('h2', { style: { margin: '0' }, text: 'Maintenance Activity History' }),
            h('div', { class: 'row' }, actSearch, actTypeSel, h('button', { class: 'btn sm', type: 'button', text: 'Filter', onclick: function () { mntActQ = actSearch.value.trim(); mntActType = actTypeSel.value; reload(); } }))),
          table(['Time', 'Event', 'Mode', 'Admin', 'Description', 'Delivery'], actRows, { empty: 'No maintenance activity recorded yet.' })),
      ];
    });
  }

  /* ---------- Settings -> Save Data (Mango SMP Backup Manager) ---------- */
  function settingsTabs(active) {
    return h('div', { class: 'subnav-tabs', role: 'tablist', 'aria-label': 'Settings submenu' },
      h('button', { type: 'button', class: active === 'settings' ? 'active' : null, role: 'tab', 'aria-selected': active === 'settings' ? 'true' : 'false', text: 'General Settings', onclick: function () { go('settings'); } }),
      h('button', { type: 'button', class: active === 'save-data' ? 'active' : null, role: 'tab', 'aria-selected': active === 'save-data' ? 'true' : 'false', text: 'Save Data', onclick: function () { go('save-data'); } })
    );
  }

  function settingsSection() {
    return Promise.all([A.get('/settings'), A.get('/backups')]).then(function (res) {
      var g = res[0].general;
      var ov = res[1];
      var mn = inp(g.minDeposit, { inputmode: 'decimal' }), mx = inp(g.maxDeposit, { inputmode: 'decimal' });
      var pub = inp(g.publicUrl), hops = inp(g.trustProxyHops, { inputmode: 'numeric' });
      return [
        title('Settings', h('button', { class: 'btn sm', type: 'button', text: 'Open Save Data (Backup Manager)', onclick: function () { go('save-data'); } })),
        settingsTabs('settings'),
        h('div', { class: 'panel stack' },
          h('h2', { text: 'Platform Network & Wallet Limits' }),
          h('div', { class: 'grid2' }, field('Minimum deposit (₹)', mn), field('Maximum deposit (₹)', mx)),
          field('Public URL of this panel', pub, 'Used for Discord OAuth2 callbacks and email unsubscribe links.'),
          field('Reverse-proxy hops to trust', hops, '1 on Render, 0 when exposed directly.'),
          h('div', { class: 'row' },
            h('button', { class: 'btn', type: 'button', text: 'Save general settings', onclick: function () { A.put('/settings/general', { minDeposit: mn.value, maxDeposit: mx.value, publicUrl: pub.value.trim(), trustProxyHops: hops.value }).then(function () { MK.toast('Saved ✓'); }).catch(err); } }),
            h('button', { class: 'btn ghost', type: 'button', text: 'Go to Save Data →', onclick: function () { go('save-data'); } }))),
        h('div', { class: 'panel stack' },
          h('h2', { text: 'Mango SMP Backup Manager Summary' }),
          h('p', { class: 'sub', text: 'Website V' + ov.versions.appVersion + ' · Schema v' + ov.versions.schemaVersion + ' · ' + ov.stats.verifiedBackups + ' verified snapshot(s).' }),
          h('div', { class: 'row' }, h('button', { class: 'btn sm', type: 'button', text: 'Open Save Data Manager', onclick: function () { go('save-data'); } }))),
      ];
    });
  }

  var BKP_CAT_LABELS = {
    website_settings: 'Website settings (name, theme, nav)',
    branding_logo: 'Branding, logo & global background',
    store_config: 'Store configuration (Java/Bedrock IP, limits)',
    products_packages: 'Products, ranks, crates & coupons',
    community_cms: 'Community CMS (news, votes, staff, rules)',
    customer_data: 'Customer accounts & wallet balances (Sensitive)',
    orders_transactions: 'Orders, deposits & transactions (Sensitive)',
    email_config: 'Email sender configuration',
    discord_config: 'Discord public settings & channel toggles',
    maintenance_config: 'Maintenance mode & Notify Me subscribers',
    uploaded_files: 'Uploaded image & video media files',
    secrets: 'Encrypted secret vault (Requires passphrase)',
  };

  function fmtBytes(n) {
    if (!Number.isFinite(n) || n < 1024) return (n || 0) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function openRestorePreviewModal(preview, existingBackupId) {
    var available = preview ? preview.availableCategories : [
      'website_settings', 'branding_logo', 'store_config', 'products_packages', 'community_cms',
      'customer_data', 'orders_transactions', 'email_config', 'discord_config', 'maintenance_config', 'uploaded_files',
    ];
    var sensitiveSet = { customer_data: true, orders_transactions: true, secrets: true };
    var catState = {};
    var boxMap = {};

    available.forEach(function (k) {
      var defOn = !sensitiveSet[k];
      catState[k] = defOn;
      var cb = h('input', { type: 'checkbox' });
      cb.checked = defOn;
      cb.addEventListener('change', function () {
        catState[k] = cb.checked;
        refreshSensitive();
      });
      boxMap[k] = cb;
    });

    var sensWarn = h('div', { class: 'alert warn' });
    var sensConfirm = check('I understand restoring customer, order, transaction, or secret data will update live records.', false);
    var confirmChk = check('Confirm restoration (creates an automatic pre-restore safety backup before applying data)', false);
    var passInp = inp('', { type: 'password', placeholder: 'Backup encryption passphrase (only if restoring Encrypted Vault)', autocomplete: 'off' });
    var passWrap = field('Encryption Passphrase', passInp);
    var statusBox = h('div');

    function selectedList() { return available.filter(function (k) { return !!catState[k]; }); }
    function refreshSensitive() {
      var sel = selectedList();
      var hasSens = sel.some(function (k) { return !!sensitiveSet[k]; });
      sensWarn.hidden = !hasSens;
      sensConfirm.el.hidden = !hasSens;
      passWrap.hidden = !catState.secrets;
      if (hasSens) {
        sensWarn.textContent = 'Warning: Selected categories include sensitive customer, transaction, or secret records. A pre-restore snapshot will be taken automatically first.';
      }
    }
    refreshSensitive();

    var body = h('div', { class: 'stack' });
    if (preview) {
      var v = preview.versions;
      body.appendChild(h('div', { class: 'alert good', text: 'Verified ZIP Integrity (SHA-256: ' + preview.zipSha256.slice(0, 16) + '…) · Data-Only Restore (Current site stays V' + v.current.appVersion + ' / Schema v' + v.current.schemaVersion + ')' }));
      if (preview.compatibility && preview.compatibility.warnings && preview.compatibility.warnings.length) {
        preview.compatibility.warnings.forEach(function (w) { body.appendChild(h('div', { class: 'alert warn', text: w })); });
      }
      var sa = preview.settingsAnalysis || {};
      var c = preview.counts || {};
      body.appendChild(h('div', { class: 'grid3' },
        stat('Backup Version', 'V' + v.backupAppVersion + ' (Fmt v' + v.backupFormat + ')'),
        stat('Live Version (Preserved)', 'V' + v.current.appVersion + ' (Schema v' + v.current.schemaVersion + ')'),
        stat('V3 Settings Preserved', (sa.preservedLiveKeys || []).length)));
      body.appendChild(h('p', { class: 'muted small', text: 'Snapshot contents: ' + (c.settings || 0) + ' settings · ' + (c.products || 0) + ' products · ' + (c.coupons || 0) + ' coupons · ' + (c.customers || 0) + ' customers · ' + (c.orders || 0) + ' orders · ' + (c.uploads || 0) + ' uploaded files · ' + (sa.conflicts || []).length + ' setting diff(s) · ' + (sa.ignoredUnknownKeys || []).length + ' unknown key(s) ignored safely.' }));
      if (sa.conflicts && sa.conflicts.length) {
        var cRows = sa.conflicts.slice(0, 12).map(function (cf) {
          return h('tr', null, h('td', { class: 'mono', text: cf.key }), h('td', { class: 'small', text: cf.currentValue }), h('td', { class: 'small', text: cf.backupValue }));
        });
        body.appendChild(h('div', { class: 'stack', style: { gap: '6px' } },
          h('b', { class: 'small', style: { color: '#FFD700' }, text: 'Setting Conflicts / Changes Preview' }),
          table(['Setting Key', 'Current Live Value', 'Backup Value'], cRows)));
      }
    } else {
      body.appendChild(h('div', { class: 'alert info', text: 'Restoring from stored snapshot ' + existingBackupId + '. Current V3 code and schema migrations remain untouched.' }));
    }

    body.appendChild(h('div', { class: 'row' },
      h('b', { class: 'small', style: { color: '#FFA726' }, text: 'Selective Restore Categories' }),
      h('button', { class: 'btn ghost sm', type: 'button', text: 'Select All', onclick: function () { available.forEach(function (k) { catState[k] = true; boxMap[k].checked = true; }); refreshSensitive(); } }),
      h('button', { class: 'btn ghost sm', type: 'button', text: 'Deselect All', onclick: function () { available.forEach(function (k) { catState[k] = false; boxMap[k].checked = false; }); refreshSensitive(); } })));

    body.appendChild(h('div', { class: 'bkp-cat-grid' }, available.map(function (k) {
      return h('label', { class: 'bkp-cat-item' + (sensitiveSet[k] ? ' is-sensitive' : '') }, boxMap[k], h('span', { text: BKP_CAT_LABELS[k] || k }));
    })));

    body.appendChild(sensWarn);
    body.appendChild(passWrap);
    body.appendChild(sensConfirm.el);
    body.appendChild(confirmChk.el);
    body.appendChild(statusBox);

    var m;
    var goBtn = h('button', { class: 'btn', type: 'button', text: 'Restore Selected Categories', onclick: function () {
      var sel = selectedList();
      if (!sel.length) { MK.clear(statusBox).appendChild(h('div', { class: 'alert bad', text: 'Select at least one category.' })); return; }
      if (!confirmChk.get()) { MK.clear(statusBox).appendChild(h('div', { class: 'alert bad', text: 'Please check the restore confirmation box.' })); return; }
      var hasSens = sel.some(function (k) { return !!sensitiveSet[k]; });
      if (hasSens && !sensConfirm.get()) { MK.clear(statusBox).appendChild(h('div', { class: 'alert bad', text: 'Please confirm sensitive data restoration.' })); return; }

      goBtn.disabled = true; goBtn.textContent = 'Creating pre-restore backup & restoring…'; MK.clear(statusBox);
      A.post('/backups/restore', {
        previewToken: preview ? preview.previewToken : undefined,
        backupId: existingBackupId || undefined,
        categories: sel,
        confirm: true,
        confirmSensitive: hasSens ? true : false,
        passphrase: passInp.value,
      }).then(function (r) {
        MK.toast('Restore complete (V' + r.versions.appVersion + ' preserved) ✓');
        m.close();
        reload();
      }).catch(function (e) {
        goBtn.disabled = false; goBtn.textContent = 'Restore Selected Categories';
        MK.clear(statusBox).appendChild(h('div', { class: 'alert bad', text: e.message }));
      });
    } });
    body.appendChild(h('div', { class: 'row end' }, goBtn));
    m = MK.modal('Version-Safe Restore Preview', body, { wide: true });
  }

  function openBackupDetailsModal(b) {
    var c = b.counts || {};
    MK.modal('Backup Details · ' + b.id, h('div', { class: 'stack' },
      h('div', { class: 'grid3' },
        stat('Website Version', 'V' + b.websiteVersion),
        stat('Format / Schema', 'Fmt v' + b.backupFormatVersion + ' · DB v' + b.schemaVersion),
        stat('Archive Size', fmtBytes(b.sizeBytes))),
      h('div', { class: 'panel stack', style: { background: 'rgba(6,8,13,.65)', padding: '14px' } },
        h('div', { class: 'small', text: 'SHA-256: ' + b.checksumSha256 }),
        h('div', { class: 'small muted', text: 'Storage: ' + b.storageLocation + (b.externalKey ? ' (' + b.externalKey + ')' : '') }),
        h('div', { class: 'small muted', text: 'Encrypted secrets included: ' + (b.hasEncryptedSecrets ? 'Yes (AES-256-GCM)' : 'No (plaintext secrets excluded)') }),
        h('div', { class: 'small muted', text: 'Contents: ' + (c.settings || 0) + ' settings · ' + (c.products || 0) + ' products · ' + (c.coupons || 0) + ' coupons · ' + (c.customers || 0) + ' customers · ' + (c.orders || 0) + ' orders · ' + (c.uploads || 0) + ' uploads' }),
        b.notes ? h('div', { class: 'small muted', text: 'Notes: ' + b.notes }) : null),
      h('div', { class: 'row' },
        h('a', { class: 'btn sm', href: '/api/admin/backups/' + encodeURIComponent(b.id) + '/download', text: 'Download ZIP' }),
        h('button', { class: 'btn ghost sm', type: 'button', text: 'Restore From This Snapshot', onclick: function () { openRestorePreviewModal(null, b.id); } }))
    ), { wide: true });
  }

  function saveData() {
    return A.get('/backups').then(function (d) {
      var st = d.storage || {};
      var cfg = d.settings || {};
      var v = d.versions || {};
      var stats = d.stats || {};

      var noteInp = inp('', { maxlength: 140, placeholder: 'Optional snapshot note (e.g. Before Season 4 launch)' });
      var passInp = inp('', { type: 'password', placeholder: 'Optional secret passphrase (10+ chars)', autocomplete: 'new-password' });
      var actionStatus = h('div');

      var saveAllBtn = h('button', { class: 'btn', type: 'button', text: 'SAVE EVERYTHING', onclick: function () {
        saveAllBtn.disabled = true; saveAllBtn.textContent = 'Snapshotting & Verifying…'; MK.clear(actionStatus);
        A.post('/backups/create', { kind: 'MANUAL', notes: noteInp.value.trim(), passphrase: passInp.value }).then(function (r) {
          MK.toast('Full backup ' + r.backup.id + ' saved & verified ✓');
          if (r.storageWarning) MK.clear(actionStatus).appendChild(h('div', { class: 'alert warn', text: r.storageWarning }));
          reload();
        }).catch(function (e) {
          saveAllBtn.disabled = false; saveAllBtn.textContent = 'SAVE EVERYTHING';
          MK.clear(actionStatus).appendChild(h('div', { class: 'alert bad', text: e.message }));
        });
      } });

      var dlBtn = h('button', { class: 'btn', type: 'button', text: 'DOWNLOAD BACKUP', onclick: function () {
        dlBtn.disabled = true; dlBtn.textContent = 'Building ZIP…'; MK.clear(actionStatus);
        A.post('/backups/export', { passphrase: passInp.value }).then(function (r) {
          dlBtn.disabled = false; dlBtn.textContent = 'DOWNLOAD BACKUP';
          var a = document.createElement('a');
          a.href = r.downloadUrl;
          a.download = '';
          document.body.appendChild(a);
          a.click();
          a.remove();
          MK.toast('Backup ZIP ready for download ✓');
          reload();
        }).catch(function (e) {
          dlBtn.disabled = false; dlBtn.textContent = 'DOWNLOAD BACKUP';
          MK.clear(actionStatus).appendChild(h('div', { class: 'alert bad', text: e.message }));
        });
      } });

      var upFile = h('input', { type: 'file', accept: '.zip,application/zip,application/x-zip-compressed' });
      var upBtn = h('button', { class: 'btn', type: 'button', text: 'UPLOAD BACKUP', onclick: function () {
        var file = upFile.files && upFile.files[0];
        if (!file) { MK.toast('Select a MangoSMP_Backup_*.zip file first'); return; }
        upBtn.disabled = true; upBtn.textContent = 'Validating ZIP…'; MK.clear(actionStatus);
        fetch('/api/admin/backups/upload-preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/zip', 'X-Backup-Filename': file.name, 'X-CSRF-Token': MK.adminCsrf || '' },
          credentials: 'same-origin',
          body: file,
        }).then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (j) {
            if (!r.ok) throw new Error((j.error && j.error.message) || 'Upload validation failed (' + r.status + ')');
            return j;
          });
        }).then(function (res) {
          upBtn.disabled = false; upBtn.textContent = 'UPLOAD BACKUP';
          openRestorePreviewModal(res.preview, null);
        }).catch(function (e) {
          upBtn.disabled = false; upBtn.textContent = 'UPLOAD BACKUP';
          MK.clear(actionStatus).appendChild(h('div', { class: 'alert bad', text: e.message }));
        });
      } });

      // Automatic save & backup controls
      var cAutoSave = check('Automatic Save (debounced WAL checkpoint, ON)', cfg.autoSave !== false);
      var cAutoBackup = check('Automatic Backup Scheduler (ON)', cfg.autoBackup !== false);
      var cDaily = check('Daily Automated Backup (24h, ON)', cfg.dailyBackup !== false);
      var cPreDep = check('Pre-Deployment Backup Hook (ON)', cfg.preDeploy !== false);
      var cVerify = check('Verify Snapshot Integrity Automatically (ON)', cfg.verifyBackups !== false);
      var retInp = inp(String(cfg.retentionDays || 30), { inputmode: 'numeric', maxlength: '3' });
      var cfgSaveBtn = h('button', { class: 'btn sm', type: 'button', text: 'Save Backup Settings', onclick: function () {
        cfgSaveBtn.disabled = true;
        A.put('/backups/settings', {
          autoSave: cAutoSave.get(),
          autoBackup: cAutoBackup.get(),
          dailyBackup: cDaily.get(),
          preDeploy: cPreDep.get(),
          verifyBackups: cVerify.get(),
          retentionDays: Number(retInp.value || 30),
        }).then(function () { MK.toast('Backup schedule & retention settings saved ✓'); reload(); })
          .catch(function (e) { cfgSaveBtn.disabled = false; err(e); });
      } });

      var rows = (d.backups || []).map(function (b) {
        return h('tr', null,
          h('td', null, h('b', { class: 'mono small', text: b.id }), h('div', { class: 'muted small', text: b.name })),
          h('td', null, MK.pill(b.kind)),
          h('td', { class: 'small', text: 'V' + b.websiteVersion + ' · Fmt v' + b.backupFormatVersion + ' · DB v' + b.schemaVersion }),
          h('td', { class: 'small', text: MK.date(b.createdAt) }),
          h('td', { class: 'num small', text: fmtBytes(b.sizeBytes) }),
          h('td', null, MK.pill(b.storageLocation)),
          h('td', null, MK.pill(b.status)),
          h('td', null, MK.pill(b.verificationStatus)),
          h('td', null, h('div', { class: 'row' },
            h('a', { class: 'btn ghost sm', href: '/api/admin/backups/' + encodeURIComponent(b.id) + '/download', text: 'Download' }),
            h('button', { class: 'btn ghost sm', type: 'button', text: 'Details', onclick: function () { openBackupDetailsModal(b); } }),
            h('button', { class: 'btn ghost sm', type: 'button', text: 'Verify', onclick: function () {
              A.post('/backups/' + encodeURIComponent(b.id) + '/verify', {}).then(function () { MK.toast('Backup verified ✓'); reload(); }).catch(err);
            } }),
            h('button', { class: 'btn ghost sm', type: 'button', text: 'Restore', onclick: function () { openRestorePreviewModal(null, b.id); } }),
            h('button', { class: 'btn danger sm', type: 'button', text: 'Delete', onclick: function () {
              if (!confirm('Delete backup ' + b.id + '?')) return;
              A.del('/backups/' + encodeURIComponent(b.id)).then(function () { MK.toast('Backup deleted'); reload(); }).catch(err);
            } }))));
      });

      return [
        title('Settings · Save Data'),
        settingsTabs('save-data'),
        h('div', { class: 'mnt-hero' },
          h('div', { class: 'mnt-head-row' },
            h('div', { class: 'mnt-accent-title', text: 'Mango SMP Backup Manager' }),
            h('div', { class: 'row' },
              MK.pill('APP V' + (v.appVersion || '3.0.0')),
              MK.pill('SCHEMA V' + (v.schemaVersion || 8)),
              MK.pill(st.persistentDiskConfigured ? 'PERSISTENT DISK' : 'LOCAL STAGING ONLY'),
              MK.pill(st.external && st.external.configured ? 'OFF-SITE S3 CONNECTED' : 'OFF-SITE NOT CONFIGURED'))),
          h('p', { class: 'sub', style: { margin: '0' }, text: 'Complete A-to-Z data snapshot, encrypted ZIP export, version-safe migration preview, and selective rollback protection. Rule: Restore Data, Preserve Future Versions.' }),
          actionStatus,
          (st.warnings || []).map(function (w) { return h('div', { class: 'alert warn', text: w }); }),
          h('div', { class: 'grid3' },
            stat('Verified Backups', stats.verifiedBackups || 0),
            stat('Total Archive Size', fmtBytes(stats.totalBytes || 0)),
            stat('Last Auto-Save', stats.lastAutoSaveAt ? MK.ago(stats.lastAutoSaveAt) : 'Active')),
          h('div', { class: 'bkp-actions-grid' },
            h('div', { class: 'bkp-action-card' },
              h('h3', { text: '1. Save Complete Snapshot' }),
              h('p', { class: 'muted small', text: 'Creates a verified database, settings, and uploaded-media snapshot inside configured backup storage.' }),
              field('Snapshot Note (optional)', noteInp),
              field('Secret Vault Passphrase (optional)', passInp, 'Plaintext secrets are never exported. Provide 10+ char passphrase only to include AES-256-GCM vault.'),
              saveAllBtn),
            h('div', { class: 'bkp-action-card' },
              h('h3', { text: '2. Download Complete ZIP' }),
              h('p', { class: 'muted small', text: 'Generates an integrity-checked MangoSMP_Backup_YYYY-MM-DD.zip archive with manifest, metadata, and SHA-256 checksums.' }),
              dlBtn),
            h('div', { class: 'bkp-action-card' },
              h('h3', { text: '3. Upload & Version-Safe Restore' }),
              h('p', { class: 'muted small', text: 'Validates ZIP checksums, scans paths/files, previews V2/V3 compatibility, creates a pre-restore backup, and lets you select categories.' }),
              field('Backup ZIP File (.zip)', upFile),
              upBtn))),

        h('div', { class: 'panel stack' },
          h('h2', { text: 'Automatic Save & Scheduled Backup Configuration' }),
          h('p', { class: 'sub', text: 'Automatic Save keeps SQLite WAL checkpoints clean without duplicating full backups on every edit. Pre-deploy script: npm run predeploy:backup.' }),
          h('div', { class: 'grid2' }, cAutoSave.el, cAutoBackup.el, cDaily.el, cPreDep.el, cVerify.el, field('Retention Period (Days)', retInp, 'Default: 30 days. Never deletes the last valid verified backup.')),
          h('div', { class: 'row' }, cfgSaveBtn)),

        h('div', { class: 'panel stack' },
          h('h2', { text: 'Backup History' }),
          table(['Backup Name / ID', 'Kind', 'Versions', 'Created', '#Size', 'Storage', 'Status', 'Verified', 'Actions'], rows, { empty: 'No backups recorded yet. Click SAVE EVERYTHING to create your first snapshot.' })),
      ];
    });
  }

  var SECTIONS = {
    overview: overview, products: products, categories: categories, orders: orders, custom: custom,
    coupons: coupons, giftcards: giftcards, transactions: transactions, customers: customers,
    news: news, votes: votes, staff: staff, rules: rules,
    server: server, customize: customize, maintenance: maintenance, discord: discord, email: emailSection, payments: payments, account: account,
    settings: settingsSection, 'save-data': saveData,
  };

  MK.init('none', { title: 'Admin' }).then(function (d) {
    if (!d) return; root = MK.$('adminRoot');
    MK.get('/api/admin/me', { admin: true }).then(function (r) { MK.adminCsrf = r.csrf; start(r.email); }).catch(function () { loginScreen(); });
  });
})();
