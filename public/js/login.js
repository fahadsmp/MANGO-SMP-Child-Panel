(function () {
  'use strict';
  var h = MK.h;
  var ERR = { discord_denied: 'Discord login was cancelled.', invalid_state: 'That login link expired. Please try again.', discord_failed: 'Discord login failed. Please try again.', discord_not_configured: 'Discord login is not enabled on this store yet.', discord_taken: 'That Discord account is already linked to another customer.' };
  function askCode() {
    MK.$('optDiscord').hidden = true; MK.$('optMc').hidden = true;
    var code = h('input', { type: 'text', maxlength: 14, autocomplete: 'one-time-code', placeholder: '6-digit or recovery code' });
    var go = h('button', { class: 'btn', type: 'button', text: 'Verify' });
    var out = h('div');
    function submit() {
      go.disabled = true; MK.clear(out);
      MK.post('/api/auth/2fa', { code: code.value }).then(function () { location.href = '/account'; })
        .catch(function (e) { go.disabled = false; out.appendChild(h('div', { class: 'alert bad', text: e.message })); });
    }
    go.addEventListener('click', submit); code.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); });
    MK.$('loginError').appendChild(h('div', { class: 'panel stack' }, h('h2', { text: 'Two-factor authentication' }),
      h('p', { class: 'sub', text: 'Enter the code from your authenticator app, or one of your recovery codes.' }),
      h('div', { class: 'field' }, h('label', { text: 'Code' }), code), go, out,
      h('button', { class: 'btn ghost sm', type: 'button', text: 'Cancel', onclick: function () { MK.post('/api/auth/logout').then(function () { location.href = '/login'; }); } })));
    code.focus();
  }

  function renderEmailAuth() {
    var slot = MK.$('emailSlot');
    if (!slot) return;
    var mode = 'login';
    var qReset = new URLSearchParams(location.search).get('resetToken');
    if (qReset) {
      MK.$('optDiscord').hidden = true;
      MK.$('optMc').hidden = true;
      var newPw = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'New password (10+ characters)' });
      var out = h('div');
      var resetBtn = h('button', { class: 'btn', type: 'button', text: 'Update Password', onclick: function () {
        resetBtn.disabled = true; MK.clear(out);
        MK.post('/api/auth/reset-password', { token: qReset, password: newPw.value }).then(function () {
          MK.clear(out).appendChild(h('div', { class: 'alert good', text: 'Password updated ✓ Redirecting to sign in…' }));
          setTimeout(function () { location.href = '/login'; }, 900);
        }).catch(function (e) {
          resetBtn.disabled = false;
          MK.clear(out).appendChild(h('div', { class: 'alert bad', text: e.message }));
        });
      } });
      MK.add(MK.clear(slot), out, h('div', { class: 'field' }, h('label', { text: 'New password' }), newPw), resetBtn);
      return;
    }

    function draw() {
      MK.clear(slot);
      var out = h('div');
      var emailInp = h('input', { type: 'email', autocomplete: 'email', placeholder: 'player@example.com' });
      var pwInp = h('input', { type: 'password', autocomplete: mode === 'register' ? 'new-password' : 'current-password', placeholder: 'Password (10+ chars)' });
      var actBtn = h('button', {
        class: 'btn',
        type: 'button',
        text: mode === 'register' ? 'Create Account' : (mode === 'forgot' ? 'Send Reset Link' : 'Sign In'),
        onclick: function () {
          actBtn.disabled = true; MK.clear(out);
          var url = mode === 'register' ? '/api/auth/email/register' : (mode === 'forgot' ? '/api/auth/forgot-password' : '/api/auth/email/login');
          var body = mode === 'forgot' ? { email: emailInp.value.trim() } : { email: emailInp.value.trim(), password: pwInp.value };
          MK.post(url, body).then(function (r) {
            if (mode === 'forgot') {
              actBtn.disabled = false;
              MK.clear(out).appendChild(h('div', { class: 'alert good', text: 'If that email is registered, a single-use reset link has been sent ✓' }));
              return;
            }
            if (r.csrf) MK.csrf = r.csrf;
            if (r.twoFactorPending) { askCode(); return; }
            location.href = '/account';
          }).catch(function (e) {
            actBtn.disabled = false;
            MK.clear(out).appendChild(h('div', { class: 'alert bad', text: e.message }));
          });
        },
      });
      var tabs = h('div', { class: 'row' },
        h('button', { class: 'btn sm' + (mode === 'login' ? '' : ' ghost'), type: 'button', text: 'Sign In', onclick: function () { mode = 'login'; draw(); } }),
        h('button', { class: 'btn sm' + (mode === 'register' ? '' : ' ghost'), type: 'button', text: 'Register', onclick: function () { mode = 'register'; draw(); } }),
        h('button', { class: 'btn sm' + (mode === 'forgot' ? '' : ' ghost'), type: 'button', text: 'Forgot Password', onclick: function () { mode = 'forgot'; draw(); } }));
      MK.add(slot, tabs, out,
        h('div', { class: 'field' }, h('label', { text: 'Email' }), emailInp),
        mode !== 'forgot' ? h('div', { class: 'field' }, h('label', { text: 'Password' }), pwInp) : null,
        actBtn);
    }
    draw();
  }

  MK.init('none', { title: 'Sign in' }).then(function (d) {
    if (!d) return;
    if (MK.customer) { location.href = '/account'; return; }
    if (MK.twoFactorPending) { askCode(); return; }
    var q = new URLSearchParams(location.search).get('error');
    if (q) MK.$('loginError').appendChild(h('div', { class: 'alert bad', text: ERR[q] || 'Login failed.' }));
    var ds = MK.$('discordSlot');
    if (d.store.discordLogin) ds.appendChild(h('a', { class: 'btn', href: '/auth/discord', text: 'Continue with Discord' }));
    else ds.appendChild(h('div', { class: 'alert', text: 'Discord login is not set up yet. Use your Minecraft account or email instead.' }));
    if (!d.store.serverConnected) MK.$('mcSlot').appendChild(h('div', { class: 'alert warn', text: 'The Minecraft server is not connected yet, so Minecraft login is unavailable.' }));
    else MK.mcChallenge(MK.$('mcSlot'), function () { setTimeout(function () { location.href = '/account'; }, 600); });
    renderEmailAuth();
  });
})();
