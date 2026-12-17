// FormFill Bot — Admin Panel (no dependencies, plain JS)
(function () {
  'use strict';

  var PAGE_SIZE = 50;
  var namesOffset = 0;
  var namesTotal = 0;
  var namesSearch = '';

  // ---------- helpers ----------
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function $(id) { return document.getElementById(id); }

  function showMsg(text, kind) {
    var el = $('global-msg');
    el.textContent = text;
    el.className = 'msg show ' + (kind === 'error' ? 'error' : 'ok');
    window.scrollTo(0, 0);
    setTimeout(function () { el.className = 'msg'; el.textContent = ''; }, 6000);
  }

  function fmtDate(value) {
    if (!value) return '—';
    var d = new Date(value);
    if (isNaN(d.getTime())) return String(value);
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function fmtMoney(value) {
    var n = Number(value);
    if (isNaN(n)) return '—';
    return n.toLocaleString('en-IN');
  }

  function statusBadge(status) {
    var map = {
      success: 'badge-success',
      failed: 'badge-failed',
      cancelled: 'badge-failed',
      filling: 'badge-info',
      waiting_otp: 'badge-pending'
    };
    var label = {
      success: 'Success',
      failed: 'Failed',
      cancelled: 'Cancelled',
      filling: 'Filling',
      waiting_otp: 'Waiting OTP'
    };
    var cls = map[status] || 'badge-gray';
    var text = label[status] || status || '—';
    return '<span class="badge ' + cls + '">' + escapeHtml(text) + '</span>';
  }

  // ---------- api ----------
  function showLogin() {
    $('login-screen').style.display = 'flex';
    $('app').classList.remove('visible');
    $('login-password').value = '';
    $('login-password').focus();
  }

  function showApp() {
    $('login-screen').style.display = 'none';
    $('app').classList.add('visible');
  }

  function api(path, options) {
    var opts = options || {};
    opts.credentials = 'include';
    opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    return fetch(path, opts).then(function (res) {
      if (res.status === 401) {
        showLogin();
        throw new Error('Not logged in — please login again.');
      }
      return res.json().then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || ('Request failed (' + res.status + ')'));
        return data;
      });
    });
  }

  // ---------- auth ----------
  function checkLogin() {
    return api('/api/me').then(function (data) {
      if (data && data.loggedIn) {
        showApp();
        loadDashboard();
        return true;
      }
      showLogin();
      return false;
    }).catch(function (err) {
      // /api/me failing (e.g. server down) — still show login so user can retry.
      if (err && err.message && err.message.indexOf('Not logged in') === -1) showMsg(err.message, 'error');
      showLogin();
      return false;
    });
  }

  $('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('login-btn');
    var errEl = $('login-error');
    errEl.className = 'msg error';
    errEl.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Logging in…';
    api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ password: $('login-password').value })
    }).then(function (data) {
      if (data && data.ok) {
        showApp();
        loadDashboard();
      } else {
        throw new Error('Galat password.');
      }
    }).catch(function (err) {
      errEl.textContent = err.message || 'Login failed.';
      errEl.className = 'msg error show';
    }).finally(function () {
      btn.disabled = false;
      btn.textContent = 'Login';
    });
  });

  $('logout-btn').addEventListener('click', function () {
    api('/api/logout', { method: 'POST', body: '{}' })
      .catch(function () {})
      .finally(function () { window.location.reload(); });
  });

  // ---------- tabs ----------
  var navBtns = document.querySelectorAll('.nav-btn');
  navBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      navBtns.forEach(function (b) { b.classList.remove('active'); });
      btn.classList.add('active');
      document.querySelectorAll('.tab').forEach(function (t) { t.classList.remove('active'); });
      var tab = btn.getAttribute('data-tab');
      $('tab-' + tab).classList.add('active');
      if (tab === 'dashboard') loadDashboard();
      else if (tab === 'forms') loadForms();
      else if (tab === 'names') loadNames();
      else if (tab === 'orders') loadOrders();
      else if (tab === 'users') loadUsers();
      else if (tab === 'broadcast') { /* kuch load nahi karna */ }
      else if (tab === 'batchcodes') loadBatchCodes();
      else if (tab === 'packphoto') loadPackPhotos();
      else if (tab === 'keys') loadKeys();
      else if (tab === 'channels') loadChannels();
      else if (tab === 'clones') loadClones();
      else if (tab === 'license') loadLicense();
      else if (tab === 'create') loadCreate();
      else if (tab === 'settings') loadSettings();
    });
  });

  // ---------- dashboard ----------
  function loadDashboard() {
    api('/api/stats').then(function (s) {
      $('stat-totalForms').textContent = s.totalForms != null ? s.totalForms : '—';
      $('stat-activeForms').textContent = s.activeForms != null ? s.activeForms : '—';
      $('stat-totalOrders').textContent = s.totalOrders != null ? s.totalOrders : '—';
      $('stat-successOrders').textContent = s.successOrders != null ? s.successOrders : '—';
      $('stat-failedOrders').textContent = s.failedOrders != null ? s.failedOrders : '—';
      $('stat-pendingOrders').textContent = s.pendingOrders != null ? s.pendingOrders : '—';
      $('stat-successRate').textContent = s.successRate != null ? (Number(s.successRate).toFixed(1) + '%') : '—';
      $('stat-totalUsers').textContent = s.totalUsers != null ? s.totalUsers : '—';
      $('stat-totalNames').textContent = s.totalNames != null ? s.totalNames : '—';
      $('stat-totalWins').textContent = s.totalWins != null ? s.totalWins : '—';
      $('stat-todayOrders').textContent = s.todayOrders != null ? s.todayOrders : '—';
      $('stat-proxyRoute').textContent = (s.proxyRouteOrders || 0) + ' (✅ ' + (s.proxyRouteSuccess || 0) + ')';
      $('stat-browserRoute').textContent = (s.browserRouteOrders || 0) + ' (✅ ' + (s.browserRouteSuccess || 0) + ')';
      $('stat-userPanel').textContent = s.userPanelOn ? '🟢 ON' : '🔴 OFF';
      $('stat-browser').textContent = s.browserOn ? '🟢 ON' : '🔴 OFF';
    }).catch(function (err) { showMsg(err.message, 'error'); });

    api('/api/orders').then(function (orders) {
      var body = $('recent-orders-body');
      var rows = (orders || []).slice(0, 10);
      if (!rows.length) {
        body.innerHTML = '<tr><td colspan="5" class="empty">Abhi tak koi order nahi hai.</td></tr>';
        return;
      }
      body.innerHTML = rows.map(function (o) {
        return '<tr><td>' + escapeHtml(o.id) + '</td>' +
          '<td>' + escapeHtml(o.username || o.user_telegram_id || '—') + '</td>' +
          '<td>' + escapeHtml(o.form_name || o.form_id || '—') + '</td>' +
          '<td>' + statusBadge(o.status) + '</td>' +
          '<td>' + escapeHtml(fmtDate(o.created_at)) + '</td></tr>';
      }).join('');
    }).catch(function () {
      $('recent-orders-body').innerHTML = '<tr><td colspan="5" class="empty">Orders load nahi hue.</td></tr>';
    });
  }

  // ---------- forms ----------
  function resetFormEditor() {
    $('form-id').value = '';
    $('form-name').value = '';
    $('form-url').value = '';
    $('form-otp-request-url').value = '';
    $('form-otp-verify-url').value = '';
    $('form-active').checked = true;
    $('form-editor-title').textContent = 'Add Form';
    $('form-save-btn').textContent = 'Save';
  }

  function loadForms() {
    api('/api/forms').then(function (forms) {
      var body = $('forms-body');
      if (!forms || !forms.length) {
        body.innerHTML = '<tr><td colspan="8" class="empty">Koi form nahi hai — upar se Add Form karein.</td></tr>';
        return;
      }
      body.innerHTML = forms.map(function (f) {
        return '<tr><td>' + escapeHtml(f.id) + '</td>' +
          '<td>' + escapeHtml(f.name) + '</td>' +
          '<td><span class="url">' + escapeHtml(f.form_url) + '</span></td>' +
          '<td><span class="url">' + escapeHtml(f.otp_request_url || f.otp_url || '—') + '</span></td>' +
          '<td><span class="url">' + escapeHtml(f.otp_verify_url || '—') + '</span></td>' +
          '<td>' + (f.active ? '<span class="badge badge-success">Active</span>' : '<span class="badge badge-gray">Inactive</span>') + '</td>' +
          '<td>' + escapeHtml(fmtDate(f.created_at)) + '</td>' +
          '<td class="actions">' +
            '<button class="btn btn-secondary btn-small" data-edit="' + escapeHtml(f.id) + '">Edit</button>' +
            '<button class="btn btn-danger btn-small" data-delete="' + escapeHtml(f.id) + '">Delete</button>' +
          '</td></tr>';
      }).join('');
      // Wire edit/delete buttons (data attributes carry ids; no inline JS).
      body.querySelectorAll('[data-edit]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var form = forms.find(function (x) { return String(x.id) === btn.getAttribute('data-edit'); });
          if (!form) return;
          $('form-id').value = form.id;
          $('form-name').value = form.name || '';
          $('form-url').value = form.form_url || '';
          $('form-otp-request-url').value = form.otp_request_url || form.otp_url || '';
          $('form-otp-verify-url').value = form.otp_verify_url || '';
          $('form-active').checked = !!form.active;
          $('form-editor-title').textContent = 'Edit Form — ' + (form.name || form.id);
          $('form-save-btn').textContent = 'Update';
          window.scrollTo(0, 0);
          $('form-name').focus();
        });
      });
      body.querySelectorAll('[data-delete]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-delete');
          var form = forms.find(function (x) { return String(x.id) === id; });
          var label = form ? (form.name || id) : id;
          if (!window.confirm('Delete this form?\n\n' + label + '\n\nYe action undo nahi hoga.')) return;
          api('/api/forms/' + encodeURIComponent(id), { method: 'DELETE' })
            .then(function () { showMsg('Form delete ho gaya.', 'ok'); loadForms(); })
            .catch(function (err) { showMsg(err.message, 'error'); });
        });
      });
    }).catch(function (err) { showMsg(err.message, 'error'); });
  }

  $('form-editor').addEventListener('submit', function (e) {
    e.preventDefault();
    var id = $('form-id').value;
    var payload = {
      name: $('form-name').value.trim(),
      form_url: $('form-url').value.trim(),
      otp_request_url: $('form-otp-request-url').value.trim(),
      otp_verify_url: $('form-otp-verify-url').value.trim(),
      active: $('form-active').checked
    };
    var req = id
      ? api('/api/forms/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify(payload) })
      : api('/api/forms', { method: 'POST', body: JSON.stringify(payload) });
    req.then(function () {
      showMsg(id ? 'Form update ho gaya.' : 'Form add ho gaya.', 'ok');
      resetFormEditor();
      loadForms();
    }).catch(function (err) { showMsg(err.message, 'error'); });
  });

  $('form-cancel-btn').addEventListener('click', resetFormEditor);

  // ---------- names ----------
  function loadNames() {
    var url = '/api/names?search=' + encodeURIComponent(namesSearch) +
      '&limit=' + PAGE_SIZE + '&offset=' + namesOffset;
    api(url).then(function (data) {
      var rows = data.rows || [];
      namesTotal = data.total != null ? data.total : rows.length;
      $('names-count').textContent = 'Total: ' + namesTotal.toLocaleString('en-IN') + ' names';
      var body = $('names-body');
      if (!rows.length) {
        body.innerHTML = '<tr><td colspan="6" class="empty">Koi name nahi mila.</td></tr>';
      } else {
        body.innerHTML = rows.map(function (n) {
          return '<tr><td>' + escapeHtml(n.id) + '</td>' +
            '<td>' + escapeHtml(n.first_name) + '</td>' +
            '<td>' + escapeHtml(n.last_name) + '</td>' +
            '<td>' + escapeHtml(n.full_name || ((n.first_name || '') + ' ' + (n.last_name || '')).trim()) + '</td>' +
            '<td>' + escapeHtml(n.gender || '—') + '</td>' +
          '<td><button class="btn btn-danger btn-small" data-name-del="' + escapeHtml(n.id) + '">Delete</button></td></tr>';
        }).join('');
      }
      body.querySelectorAll('[data-name-del]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (!window.confirm('Ye name delete kar dun?')) return;
          api('/api/names/' + encodeURIComponent(btn.getAttribute('data-name-del')), { method: 'DELETE' })
            .then(function () { showMsg('Name delete ho gaya.', 'ok'); loadNames(); })
            .catch(function (err) { showMsg(err.message, 'error'); });
        });
      });
      var page = Math.floor(namesOffset / PAGE_SIZE) + 1;
      var pages = Math.max(1, Math.ceil(namesTotal / PAGE_SIZE));
      $('names-page-info').textContent = 'Page ' + page + ' of ' + pages;
      $('names-prev').disabled = namesOffset <= 0;
      $('names-next').disabled = namesOffset + PAGE_SIZE >= namesTotal;
    }).catch(function (err) { showMsg(err.message, 'error'); });
  }

  function doNamesSearch() {
    namesSearch = $('names-search').value.trim();
    namesOffset = 0;
    loadNames();
  }

  $('names-search-btn').addEventListener('click', doNamesSearch);
  $('names-search').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); doNamesSearch(); }
  });
  $('names-prev').addEventListener('click', function () {
    if (namesOffset <= 0) return;
    namesOffset = Math.max(0, namesOffset - PAGE_SIZE);
    loadNames();
  });
  $('names-next').addEventListener('click', function () {
    if (namesOffset + PAGE_SIZE >= namesTotal) return;
    namesOffset += PAGE_SIZE;
    loadNames();
  });

  $('names-import-btn').addEventListener('click', function () {
    var csv = $('names-csv').value.trim();
    if (!csv) { showMsg('Pehle CSV textarea mein names daalein.', 'error'); return; }
    var btn = $('names-import-btn');
    btn.disabled = true;
    btn.textContent = 'Importing…';
    api('/api/names/import', { method: 'POST', body: JSON.stringify({ csv: csv }) })
      .then(function (data) {
        showMsg((data.inserted != null ? data.inserted : 0) + ' names import ho gaye.', 'ok');
        $('names-csv').value = '';
        namesOffset = 0;
        loadNames();
      })
      .catch(function (err) { showMsg(err.message, 'error'); })
      .finally(function () { btn.disabled = false; btn.textContent = 'Import CSV'; });
  });

  $('names-generate-btn').addEventListener('click', function () {
    var count = Number($('names-generate-count').value) || 500;
    var btn = $('names-generate-btn');
    btn.disabled = true;
    btn.textContent = 'Generating…';
    api('/api/names/generate', { method: 'POST', body: JSON.stringify({ count: count }) })
      .then(function (data) {
        showMsg((data.inserted != null ? data.inserted : 0) + ' names generate ho gaye. Total: ' + (data.total != null ? data.total : '—'), 'ok');
        namesOffset = 0;
        loadNames();
      })
      .catch(function (err) { showMsg(err.message, 'error'); })
      .finally(function () { btn.disabled = false; btn.textContent = 'Generate'; });
  });

  // ---------- orders ----------
  function loadOrders() {
    api('/api/orders').then(function (orders) {
      var body = $('orders-body');
      if (!orders || !orders.length) {
        body.innerHTML = '<tr><td colspan="10" class="empty">Abhi tak koi order nahi hai.</td></tr>';
        return;
      }
      body.innerHTML = orders.map(function (o) {
        return '<tr><td>' + escapeHtml(o.id) + '</td>' +
          '<td>' + escapeHtml(o.username || o.user_telegram_id || '—') + '</td>' +
          '<td>' + escapeHtml(o.form_name || o.form_id || '—') + '</td>' +
          '<td>' + escapeHtml(o.phone || '—') + '</td>' +
          '<td>' + statusBadge(o.status) + '</td>' +
          '<td>' + escapeHtml(o.name_used || '—') + '</td>' +
          '<td>' + escapeHtml(o.email_used || '—') + '</td>' +
          '<td><div class="truncate" title="' + escapeHtml(o.result_text || '') + '">' + escapeHtml(o.result_text || '—') + '</div></td>' +
          '<td>' + escapeHtml(fmtDate(o.created_at)) + '</td>' +
          '<td><button class="btn btn-secondary btn-small" data-order-detail="' + escapeHtml(o.id) + '">Detail</button></td></tr>';
      }).join('');
      body.querySelectorAll('[data-order-detail]').forEach(function (btn) {
        btn.addEventListener('click', function () { loadOrderDetail(btn.getAttribute('data-order-detail')); });
      });
    }).catch(function (err) { showMsg(err.message, 'error'); });
  }

  function loadOrderDetail(id) {
    api('/api/orders/' + encodeURIComponent(id)).then(function (o) {
      $('order-detail-title').textContent = 'Order #' + o.id + ' — ' + (o.status || '');
      var rows = [
        ['User', (o.username ? '@' + o.username : '') + ' (' + o.user_telegram_id + ')'],
        ['Form', o.form_name || o.form_id],
        ['Phone', o.phone || '—'],
        ['Name Used', o.name_used || '—'],
        ['Email Used', o.email_used || '—'],
        ['Route', o.route || '—'],
        ['Win', o.win === 1 ? '🏆 YES' : (o.win === 0 ? 'No' : '—')],
        ['Result', o.result_text || '—'],
        ['Error', o.error || '—'],
        ['Date', fmtDate(o.created_at)],
      ];
      var html = rows.map(function (r) {
        return '<div><strong>' + escapeHtml(r[0]) + ':</strong> ' + escapeHtml(r[1]) + '</div>';
      }).join('');
      if (o.screenshot_file) {
        html += '<div style="margin-top:10px;"><img src="/api/screenshots/' + encodeURIComponent(o.screenshot_file) + '" style="max-width:100%; border-radius:8px; border:1px solid var(--border);"></div>';
      }
      $('order-detail-body').innerHTML = html;
      $('order-detail-card').style.display = 'block';
      $('order-detail-card').scrollIntoView({ behavior: 'smooth' });
    }).catch(function (err) { showMsg(err.message, 'error'); });
  }
  $('order-detail-close').addEventListener('click', function () { $('order-detail-card').style.display = 'none'; });

  // ---------- users ----------
  function loadUsers() {
    var q = ($('users-search') && $('users-search').value.trim()) || '';
    api('/api/users' + (q ? '?search=' + encodeURIComponent(q) : '')).then(function (users) {
      var body = $('users-body');
      if (!users || !users.length) {
        body.innerHTML = '<tr><td colspan="7" class="empty">Abhi tak koi user nahi hai.</td></tr>';
        return;
      }
      body.innerHTML = users.map(function (u) {
        var blocked = !!u.blocked;
        return '<tr><td>' + escapeHtml(u.telegram_id) + '</td>' +
          '<td>' + escapeHtml(u.username ? '@' + u.username : '—') + '</td>' +
          '<td>' + escapeHtml(u.first_name || '—') + '</td>' +
          '<td>' + escapeHtml(u.phone || '—') + '</td>' +
          '<td>' + escapeHtml(u.points || 0) + '</td>' +
          '<td>' + (blocked ? '🚫 Blocked' : '✅ Active') + '</td>' +
          '<td>' +
            '<button class="btn-small" onclick="addPoints(' + u.telegram_id + ')">+ Points</button> ' +
            '<button class="btn-small" onclick="toggleBlock(' + u.telegram_id + ',' + (blocked ? '0' : '1') + ')">' + (blocked ? 'Unblock' : 'Block') + '</button>' +
          '</td></tr>';
      }).join('');
    }).catch(function (err) { showMsg(err.message, 'error'); });
  }

  // Admin user actions (2026-12-10): add/remove points (credits) and
  // block/unblock, from the web panel. Exposed on window for the buttons.
  window.addPoints = function (telegramId) {
    var n = prompt('How many points to ADD to user ' + telegramId + '? (use a negative number to remove, e.g. -5)');
    if (n === null) return;
    var delta = parseInt(n, 10);
    if (!isFinite(delta) || delta === 0 || Math.abs(delta) > 10000) { showMsg('Send a valid non-zero number (-10000..10000).', 'error'); return; }
    api('/api/users/points', { method: 'POST', body: JSON.stringify({ telegram_id: telegramId, points: delta }) })
      .then(function () { showMsg('Points updated.', 'ok'); loadUsers(); })
      .catch(function (err) { showMsg(err.message, 'error'); });
  };
  window.toggleBlock = function (telegramId, blocked) {
    if (blocked && !confirm('Block user ' + telegramId + '? They will not be able to use the bot.')) return;
    api('/api/users/block', { method: 'POST', body: JSON.stringify({ telegram_id: telegramId, blocked: blocked }) })
      .then(function () { showMsg(blocked ? 'User blocked.' : 'User unblocked.', 'ok'); loadUsers(); })
      .catch(function (err) { showMsg(err.message, 'error'); });
  };

  // ---------- settings ----------
  function setBadge(el, isSet) {
    el.textContent = isSet ? 'Set' : 'Not set';
    el.className = 'badge ' + (isSet ? 'badge-set' : 'badge-notset');
  }

  function loadSettings() {
    api('/api/settings').then(function (s) {
      setBadge($('set-botToken'), !!s.botTokenSet);
      $('set-botToken').textContent = s.botTokenMasked || '—';
      $('set-admin-id').textContent = s.adminId || '—';
      setBadge($('set-emailApiKey'), !!s.emailApiKeySet);
      setBadge($('set-captchaApiKey'), !!s.captchaApiKeySet);
      $('set-emailBase').textContent = 'Base URL: ' + (s.emailApiBase || '—');
      $('set-captchaBase').textContent = 'Base URL: ' + (s.captchaApiBase || '—');
      var domainEl = $('set-emailDomain');
      var domain = s.emailDomain || '';
      domainEl.textContent = domain ? domain : 'Not set';
      domainEl.className = 'badge ' + (domain ? 'badge-set' : 'badge-notset');
    }).catch(function (err) { showMsg(err.message, 'error'); });
    api('/api/bot-info').then(function (info) {
      $('set-bot-username').textContent = info.ok ? ('@' + info.username) : 'Bot verify nahi hua';
    }).catch(function () { $('set-bot-username').textContent = '—'; });
  }


  // ---------- name add ----------
  $('name-add-btn').addEventListener('click', function () {
    var first = $('name-add-first').value.trim();
    if (!first) { showMsg('First name dalo.', 'error'); return; }
    api('/api/names', { method: 'POST', body: JSON.stringify({
      first_name: first, last_name: $('name-add-last').value.trim(), gender: $('name-add-gender').value
    }) }).then(function () {
      showMsg('Name add ho gaya.', 'ok');
      $('name-add-first').value = ''; $('name-add-last').value = '';
      loadNames();
    }).catch(function (err) { showMsg(err.message, 'error'); });
  });

  // ---------- users search ----------
  $('users-search-btn').addEventListener('click', loadUsers);
  $('users-search').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); loadUsers(); }
  });

  // ---------- broadcast ----------
  $('broadcast-preview-btn').addEventListener('click', function () {
    var message = $('broadcast-message').value.trim();
    if (!message) { showMsg('Pehle message likho.', 'error'); return; }
    api('/api/broadcast/preview', { method: 'POST', body: JSON.stringify({ message: message }) })
      .then(function (d) {
        $('broadcast-preview-text').textContent = '📢 ' + d.total + ' users ko ye jayega:\n\n' + d.message;
        $('broadcast-preview-text').style.whiteSpace = 'pre-wrap';
        $('broadcast-preview').style.display = 'block';
        $('broadcast-result').textContent = '';
      }).catch(function (err) { showMsg(err.message, 'error'); });
  });
  $('broadcast-cancel-btn').addEventListener('click', function () {
    $('broadcast-preview').style.display = 'none';
  });
  $('broadcast-send-btn').addEventListener('click', function () {
    var btn = $('broadcast-send-btn');
    btn.disabled = true; btn.textContent = 'Bhej raha hoon…';
    api('/api/broadcast', { method: 'POST', body: JSON.stringify({ message: $('broadcast-message').value.trim(), confirm: true }) })
      .then(function (d) {
        $('broadcast-preview').style.display = 'none';
        $('broadcast-result').textContent = '✅ Broadcast ho gaya — Sent: ' + d.sent + ', Failed: ' + d.failed + ', Total: ' + d.total;
        showMsg('Broadcast ho gaya.', 'ok');
      }).catch(function (err) { showMsg(err.message, 'error'); })
      .finally(function () { btn.disabled = false; btn.textContent = '✅ Haan, sabko bhejo'; });
  });

  // ---------- batch codes ----------
  function loadBatchCodes() {
    api('/api/batch-codes').then(function (d) {
      var codes = d.codes || [];
      $('batch-list').innerHTML = codes.length ? codes.map(function (c) {
        return '<div class="settings-row"><div><div class="key">' + escapeHtml(c) + '</div></div>' +
          '<button class="btn btn-danger btn-small" data-batch-del="' + escapeHtml(c) + '">🗑 Remove</button></div>';
      }).join('') : '<p class="empty">Koi batch code nahi hai.</p>';
      $('batch-list').querySelectorAll('[data-batch-del]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (!window.confirm('Batch code ' + btn.getAttribute('data-batch-del') + ' hata dun?')) return;
          api('/api/batch-codes/' + encodeURIComponent(btn.getAttribute('data-batch-del')), { method: 'DELETE' })
            .then(function () { showMsg('Batch code hat gaya.', 'ok'); loadBatchCodes(); })
            .catch(function (err) { showMsg(err.message, 'error'); });
        });
      });
    }).catch(function (err) { showMsg(err.message, 'error'); });
  }
  $('batch-add-btn').addEventListener('click', function () {
    var code = $('batch-add-input').value.trim();
    if (!code) { showMsg('Batch code dalo.', 'error'); return; }
    api('/api/batch-codes', { method: 'POST', body: JSON.stringify({ code: code }) })
      .then(function () { showMsg('Batch code add ho gaya.', 'ok'); $('batch-add-input').value = ''; loadBatchCodes(); })
      .catch(function (err) { showMsg(err.message, 'error'); });
  });

  // ---------- pack photo ----------
  function loadPackPhotos() {
    api('/api/pack-photos').then(function (d) {
      var photos = d.photos || [];
      $('pack-list').innerHTML = photos.length
        ? '<p style="margin-bottom:12px;">Rotation me <strong>' + photos.length + '</strong> asli pack photo(s) hain.</p>' +
          photos.map(function (ph) {
            return '<div class="settings-row"><div style="display:flex; gap:12px; align-items:center;">' +
              '<img src="/api/pack-photos/' + encodeURIComponent(ph.file) + '" style="width:64px; height:64px; object-fit:cover; border-radius:8px; border:1px solid var(--border);">' +
              '<div><div class="key">' + escapeHtml(ph.file) + '</div><div class="val">' + Math.round((ph.size || 0) / 1024) + ' KB</div></div></div>' +
              '<button class="btn btn-danger btn-small" data-pack-del="' + escapeHtml(ph.file) + '">🗑 Remove</button></div>';
          }).join('')
        : '<p class="empty">Abhi koi asli pack photo nahi hai — placeholder chal raha hai. Upar se asli photo upload karo.</p>';
      $('pack-list').querySelectorAll('[data-pack-del]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (!window.confirm('Ye photo hata dun?')) return;
          api('/api/pack-photos/' + encodeURIComponent(btn.getAttribute('data-pack-del')), { method: 'DELETE' })
            .then(function () { showMsg('Photo hat gayi.', 'ok'); loadPackPhotos(); })
            .catch(function (err) { showMsg(err.message, 'error'); });
        });
      });
    }).catch(function (err) { showMsg(err.message, 'error'); });
  }
  $('pack-upload-btn').addEventListener('click', function () {
    var input = $('pack-file');
    if (!input.files || !input.files[0]) { showMsg('Pehle photo chuno.', 'error'); return; }
    var file = input.files[0];
    if (file.size > 2 * 1024 * 1024) { showMsg('Photo 2 MB se badi hai — chhoti photo dalo.', 'error'); return; }
    var reader = new FileReader();
    reader.onload = function () {
      api('/api/pack-photos', { method: 'POST', body: JSON.stringify({ data_base64: String(reader.result || '') }) })
        .then(function () { showMsg('Pack photo upload ho gayi.', 'ok'); input.value = ''; loadPackPhotos(); })
        .catch(function (err) { showMsg(err.message, 'error'); });
    };
    reader.readAsDataURL(file);
  });
  $('pack-clear-btn').addEventListener('click', function () {
    if (!window.confirm('Saari pack photos hata dun? Phir placeholder chalega.')) return;
    api('/api/pack-photos/clear', { method: 'POST', body: JSON.stringify({ confirm: true }) })
      .then(function () { showMsg('Saari photos hat gayin.', 'ok'); loadPackPhotos(); })
      .catch(function (err) { showMsg(err.message, 'error'); });
  });

  // ---------- keys + toggles ----------
  var toggleState = { browserOn: true, resultImageOn: true, userPanelOn: true };
  function paintToggles() {
    $('toggle-browser').textContent = toggleState.browserOn ? '🟢 Browser: ON (band karne ko dabao)' : '🔴 Browser: OFF (chalu karne ko dabao)';
    $('toggle-result-image').textContent = toggleState.resultImageOn ? '🟢 Result Image: ON' : '🔴 Result Image: OFF';
    $('toggle-user-panel').textContent = toggleState.userPanelOn ? '🟢 User Panel: ON' : '🔴 User Panel: OFF';
  }
  function loadKeys() {
    api('/api/settings').then(function (s) {
      $('keys-captcha-masked').textContent = s.arkoseCaptchaKeyMasked || 'not set';
      $('keys-proxy-masked').textContent = s.arkoseProxyKeyMasked || 'not set';
      $('keys-us-proxy-masked').textContent = s.arkoseUsProxyKeyMasked || 'not set';
      $('keys-base-current').textContent = s.arkoseBase || '—';
      toggleState = { browserOn: !!s.browserOn, resultImageOn: !!s.resultImageOn, userPanelOn: !!s.userPanelOn };
      paintToggles();
      $('chr-mode-current').textContent = s.browserMode === 'api' ? 'API (alag server se, is machine par install nahi)' : 'Local (isi machine ka Chromium)';
      $('chr-url-current').textContent = s.chromiumUrl || 'set nahi hai';
      $('chr-key-masked').textContent = s.chromiumKeyMasked || 'not set';
      $('chr-mode-input').value = s.browserMode || 'api';
      $('chr-auth-input').value = s.chromiumAuth || 'x-api-key';
    }).catch(function (err) { showMsg(err.message, 'error'); });
  }
  $('keys-save-btn').addEventListener('click', function () {
    var payload = {
      arkose_captcha_key: $('keys-captcha-input').value.trim(),
      arkose_proxy_key: $('keys-proxy-input').value.trim(),
      arkose_us_proxy_key: $('keys-us-proxy-input').value.trim(),
      arkose_base: $('keys-base-input').value.trim(),
    };
    if (!payload.arkose_captcha_key && !payload.arkose_proxy_key && !payload.arkose_us_proxy_key && !payload.arkose_base) {
      showMsg('Kuch dala hi nahi — jo change karna hai wo bharo.', 'error'); return;
    }
    api('/api/settings/keys', { method: 'POST', body: JSON.stringify(payload) })
      .then(function () {
        showMsg('Keys save ho gayin — turant live hain.', 'ok');
        $('keys-captcha-input').value = ''; $('keys-proxy-input').value = ''; $('keys-us-proxy-input').value = ''; $('keys-base-input').value = '';
        loadKeys();
      }).catch(function (err) { showMsg(err.message, 'error'); });
  });
  function sendToggle(payload) {
    api('/api/settings/toggles', { method: 'POST', body: JSON.stringify(payload) })
      .then(function (d) {
        toggleState = { browserOn: !!d.browserOn, resultImageOn: !!d.resultImageOn, userPanelOn: !!d.userPanelOn };
        paintToggles();
        showMsg('Setting live ho gayi.', 'ok');
      }).catch(function (err) { showMsg(err.message, 'error'); });
  }
  $('chr-save-btn').addEventListener('click', function () {
    var payload = {
      browser_mode: $('chr-mode-input').value,
      chromium_auth: $('chr-auth-input').value,
      chromium_url: $('chr-url-input').value.trim(),
      chromium_key: $('chr-key-input').value.trim(),
    };
    api('/api/settings/keys', { method: 'POST', body: JSON.stringify(payload) })
      .then(function () {
        showMsg('Chromium settings save ho gayin — turant live hain.', 'ok');
        $('chr-url-input').value = ''; $('chr-key-input').value = '';
        loadKeys();
      }).catch(function (err) { showMsg(err.message, 'error'); });
  });
  $('chr-test-btn').addEventListener('click', function () {
    var btn = $('chr-test-btn');
    btn.disabled = true; btn.textContent = '🧪 Test ho raha hai…';
    $('chr-test-result').textContent = '';
    api('/api/settings/chromium-test', { method: 'POST', body: JSON.stringify({}) })
      .then(function (r) {
        $('chr-test-result').textContent = r.ok
          ? ('✅ Chromium jud gaya! Mode: ' + r.mode + ' (' + r.kind + '), Chrome ' + r.version + ', page test ' + (r.pageOk ? 'OK' : 'fail') + ', ' + r.ms + 'ms')
          : ('❌ Test fail: ' + (r.error || 'connection fail'));
      }).catch(function (err) { $('chr-test-result').textContent = '❌ Test fail: ' + err.message; })
      .finally(function () { btn.disabled = false; btn.textContent = '🧪 Test Connection'; });
  });
  $('toggle-browser').addEventListener('click', function () { sendToggle({ browser_on: !toggleState.browserOn }); });
  $('toggle-result-image').addEventListener('click', function () { sendToggle({ result_image_on: !toggleState.resultImageOn }); });
  $('toggle-user-panel').addEventListener('click', function () {
    if (toggleState.userPanelOn && !window.confirm('User Panel band kar dun? Sirf admin bot chala payega, baaki sabko maintenance message milega.')) return;
    sendToggle({ user_panel_on: !toggleState.userPanelOn });
  });

  // ---------- channels ----------
  var channelsGateOn = false;
  function paintChannels(d) {
    var channels = d.channels || [];
    channelsGateOn = !!d.gateOn;
    $('channels-gate-status').textContent = channelsGateOn
      ? ('🟢 Gate ON — naye users ko ' + channels.length + ' channel(s) join karne padte hain')
      : '🔴 Gate OFF — naye users ko seedha access milta hai';
    $('channels-gate-btn').textContent = channelsGateOn ? 'Gate OFF karo' : 'Gate ON karo';
    $('channels-list').innerHTML = channels.length ? channels.map(function (c) {
      return '<div class="settings-row"><div><div class="key">' + escapeHtml(c.title || c.username) + '</div>' +
        '<div class="val">@' + escapeHtml(c.username) + '</div></div>' +
        '<button class="btn btn-danger btn-small" data-channel-del="' + escapeHtml(c.username) + '">🗑 Remove</button></div>';
    }).join('') : '<p class="empty">Koi channel nahi hai — gate band hai.</p>';
    $('channels-list').querySelectorAll('[data-channel-del]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!window.confirm('@' + btn.getAttribute('data-channel-del') + ' hata dun?')) return;
        api('/api/channels/' + encodeURIComponent(btn.getAttribute('data-channel-del')), { method: 'DELETE' })
          .then(function (dd) { showMsg('Channel hat gaya.', 'ok'); paintChannels(dd); })
          .catch(function (err) { showMsg(err.message, 'error'); });
      });
    });
  }
  function loadChannels() {
    api('/api/channels').then(paintChannels).catch(function (err) { showMsg(err.message, 'error'); });
  }
  $('channel-add-btn').addEventListener('click', function () {
    var username = $('channel-add-input').value.trim();
    if (!username) { showMsg('Channel username dalo.', 'error'); return; }
    var btn = $('channel-add-btn');
    btn.disabled = true; btn.textContent = 'Check kar raha hoon…';
    api('/api/channels', { method: 'POST', body: JSON.stringify({ username: username }) })
      .then(function (d) {
        $('channel-add-input').value = '';
        paintChannels(d);
        if (d.warning) showMsg('⚠️ ' + d.warning, 'error');
        else showMsg('✅ Channel add ho gaya, bot admin hai — gate live hai.', 'ok');
      }).catch(function (err) { showMsg(err.message, 'error'); })
      .finally(function () { btn.disabled = false; btn.textContent = '➕ Add Channel'; });
  });
  $('channels-gate-btn').addEventListener('click', function () {
    api('/api/channels/gate', { method: 'POST', body: JSON.stringify({ on: !channelsGateOn }) })
      .then(function (d) { paintChannels(d); showMsg(d.gateOn ? 'Gate ON ho gaya.' : 'Gate OFF ho gaya.', 'ok'); })
      .catch(function (err) { showMsg(err.message, 'error'); });
  });

  // ---------- clones ----------
  function paintClones(d) {
    var clones = d.clones || [];
    $('clones-list').innerHTML = clones.length ? clones.map(function (u) {
      return '<div class="settings-row"><div><div class="key">@' + escapeHtml(u) + '</div><div class="val">Chal raha hai</div></div>' +
        '<button class="btn btn-danger btn-small" data-clone-del="' + escapeHtml(u) + '">🗑 Band karo</button></div>';
    }).join('') : '<p class="empty">Abhi koi clone bot nahi chal raha.</p>';
    $('clones-list').querySelectorAll('[data-clone-del]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!window.confirm('Clone bot @' + btn.getAttribute('data-clone-del') + ' band kar dun?')) return;
        api('/api/clones/' + encodeURIComponent(btn.getAttribute('data-clone-del')), { method: 'DELETE' })
          .then(function (dd) { showMsg('Clone band ho gaya.', 'ok'); paintClones(dd); })
          .catch(function (err) { showMsg(err.message, 'error'); });
      });
    });
  }
  function loadClones() {
    api('/api/clones').then(paintClones).catch(function (err) { showMsg(err.message, 'error'); });
  }
  $('clone-add-btn').addEventListener('click', function () {
    var token = $('clone-token-input').value.trim();
    if (!token) { showMsg('Clone bot ka token dalo.', 'error'); return; }
    var btn = $('clone-add-btn');
    btn.disabled = true; btn.textContent = 'Chalu kar raha hoon…';
    api('/api/clones', { method: 'POST', body: JSON.stringify({ token: token }) })
      .then(function (d) {
        $('clone-token-input').value = '';
        paintClones(d);
        showMsg('✅ Clone bot live hai: @' + d.username, 'ok');
      }).catch(function (err) { showMsg(err.message, 'error'); })
      .finally(function () { btn.disabled = false; btn.textContent = '➕ Clone Chalu Karo'; });
  });


  // ---------- license ----------
  var licRequiredOn = false;
  function licStatus(k) {
    if (k.revoked) return '🚫 Revoked';
    if (k.redeemed_by) return (k.expires_at && new Date(k.expires_at) <= new Date()) ? '⌛ Expired' : '✅ Used';
    return '🟢 Unused';
  }
  function paintLicense(d) {
    licRequiredOn = !!d.required;
    $('lic-required-status').textContent = licRequiredOn
      ? '🟢 ON — bina valid license wale user ka run rukega'
      : '🔴 OFF — sab bina license chala sakte hain (default)';
    $('lic-required-btn').textContent = licRequiredOn ? 'License Required OFF karo' : 'License Required ON karo';
    var st = d.stats || {};
    $('lic-stats').textContent = 'Kul ' + (st.total || 0) + ' | 🟢 unused ' + (st.unused || 0) +
      ' | ✅ used ' + (st.used || 0) + ' | 🚫 revoked ' + (st.revoked || 0) +
      ' | abhi valid license wale users: ' + (st.activeUsers || 0);
    var keys = d.licenses || [];
    $('lic-list').innerHTML = keys.length ? keys.map(function (k) {
      var who = k.redeemed_by
        ? ('use: ' + escapeHtml(k.redeemed_name || '') + (k.redeemed_username ? ' @' + escapeHtml(k.redeemed_username) : '') +
           ' (' + escapeHtml(k.redeemed_by) + ') ' + escapeHtml(String(k.redeemed_at || '').slice(0, 10)) +
           (k.expires_at ? ' | expire: ' + escapeHtml(String(k.expires_at).slice(0, 10)) : ''))
        : 'abhi use nahi hui';
      return '<div class="settings-row"><div><div class="key">' + licStatus(k) + ' ' + escapeHtml(k.key) + '</div>' +
        '<div class="val">' + escapeHtml(k.days) + ' din | ' + escapeHtml(k.points) + ' points | bani: ' +
        escapeHtml(String(k.created_at || '').slice(0, 10)) + '<br>' + who + '</div></div>' +
        (k.revoked ? '' : '<button class="btn btn-danger btn-small" data-lic-revoke="' + escapeHtml(k.key) + '">🚫 Revoke</button>') +
        '</div>';
    }).join('') : '<p class="empty">Abhi koi license key nahi bani.</p>';
    $('lic-list').querySelectorAll('[data-lic-revoke]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var key = btn.getAttribute('data-lic-revoke');
        if (!window.confirm(key + ' revoke kar dun? Use hui key par us user ka license bhi khatm ho jayega (points nahi katte).')) return;
        api('/api/licenses/revoke', { method: 'POST', body: JSON.stringify({ key: key }) })
          .then(function () { showMsg('🚫 Key revoke ho gayi.', 'ok'); loadLicense(); })
          .catch(function (err) { showMsg(err.message, 'error'); });
      });
    });
  }
  function loadLicense() {
    api('/api/licenses').then(paintLicense).catch(function (err) { showMsg(err.message, 'error'); });
  }
  $('lic-create-btn').addEventListener('click', function () {
    var days = Number($('lic-days-input').value);
    var points = Number($('lic-points-input').value);
    if (!days || days < 1) { showMsg('Validity ke din dalo (jaise 30).', 'error'); return; }
    if (isNaN(points) || points < 0) { showMsg('Points dalo (jaise 100).', 'error'); return; }
    api('/api/licenses', { method: 'POST', body: JSON.stringify({ days: days, points: points }) })
      .then(function (d) {
        $('lic-created').textContent = '🎫 Nayi key: ' + d.key + ' (' + d.days + ' din, ' + d.points + ' points) — user ko do, wo /redeem se lagayega.';
        showMsg('✅ License key ban gayi.', 'ok');
        loadLicense();
      }).catch(function (err) { showMsg(err.message, 'error'); });
  });
  $('lic-required-btn').addEventListener('click', function () {
    if (!licRequiredOn && !window.confirm('License Required ON kar dun? Bina valid license wale users ka run ruk jayega.')) return;
    api('/api/licenses/required', { method: 'POST', body: JSON.stringify({ on: !licRequiredOn }) })
      .then(function (d) {
        showMsg(d.required ? '🟢 License Required ON ho gaya.' : '🔴 License Required OFF ho gaya.', 'ok');
        loadLicense();
      }).catch(function (err) { showMsg(err.message, 'error'); });
  });


  // ---------- auto create ----------
  var crFormOn = true, crCreateOn = false, crPrivacyOn = false;
  function paintCreate(d) {
    var st = d.stats || {};
    crFormOn = !!st.formFillOn;
    crCreateOn = !!st.autoCreateOn;
    $('cr-form-status').textContent = crFormOn ? '🟢 ON — user panel me button dikh raha hai' : '🔴 OFF — button chhupa hai, form run band';
    $('cr-form-btn').textContent = crFormOn ? 'Form Fill OFF karo' : 'Form Fill ON karo';
    $('cr-create-status').textContent = crCreateOn ? '🟢 ON — user panel me button dikh raha hai' : '🔴 OFF — button chhupa hai (default)';
    $('cr-create-btn').textContent = crCreateOn ? 'Auto Create OFF karo' : 'Auto Create ON karo';
    $('cr-stats').textContent = 'Sites: ' + (st.sites || 0) + ' (taiyaar ' + (st.readySites || 0) + ') | Account runs: ' +
      (st.runs || 0) + ' (✅ ' + (st.okRuns || 0) + ' bane)';
    var pv = d.privacy || st.privacy || {};
    crPrivacyOn = !!pv.on;
    $('cr-privacy-status').textContent = crPrivacyOn
      ? '🟢 ON — site naam masked (Site-1) dikh raha hai'
      : '🔴 OFF — site naam dikh raha hai (details phir bhi encrypted hain)';
    $('cr-privacy-btn').textContent = crPrivacyOn ? 'Privacy OFF karo' : 'Privacy ON karo';
    $('cr-privacy-lock-status').textContent = !pv.passphraseSet
      ? '❌ Passphrase set nahi hai — pehle set karo, phir Privacy ON hoga'
      : (pv.unlocked ? '🔓 Unlock hai — site details chal sakti hain' : '🔒 LOCKED hai — unlock karo tabhi account banega/setup hoga');
    var sites = d.sites || [];
    $('cr-sites').innerHTML = sites.length ? sites.map(function (s) {
      return '<div class="settings-row"><div><div class="key">' + (s.active ? '✅' : '❌') + ' ' + escapeHtml(s.name) +
        ' — ' + (s.ready ? 'taiyaar (' + escapeHtml(s.steps) + ' steps)' : 'setup baki hai') + '</div>' +
        '<div class="val">' + escapeHtml(s.url) + '</div></div>' +
        '<span><button class="btn btn-secondary btn-small" data-cr-site-toggle="' + escapeHtml(s.id) + '" data-active="' + (s.active ? '1' : '0') + '">' +
        (s.active ? 'Band Karo' : 'Chalu Karo') + '</button> ' +
        '<button class="btn btn-danger btn-small" data-cr-site-del="' + escapeHtml(s.id) + '">🗑 Delete</button></span></div>';
    }).join('') : '<p class="empty">Abhi koi site nahi hai. Pehli site add karke Telegram se setup karo.</p>';
    $('cr-sites').querySelectorAll('[data-cr-site-toggle]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        api('/api/create/sites/' + btn.getAttribute('data-cr-site-toggle') + '/active', {
          method: 'POST', body: JSON.stringify({ active: btn.getAttribute('data-active') !== '1' }),
        }).then(paintCreate).catch(function (err) { showMsg(err.message, 'error'); });
      });
    });
    $('cr-sites').querySelectorAll('[data-cr-site-del]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!window.confirm('Site delete kar dun? Setup flow bhi mit jayega.')) return;
        api('/api/create/sites/' + btn.getAttribute('data-cr-site-del'), { method: 'DELETE' })
          .then(paintCreate).catch(function (err) { showMsg(err.message, 'error'); });
      });
    });
    var em = d.email || {};
    $('cr-email-status').textContent = em.configured
      ? '✅ Set hai — ' + (em.base || '') + ' | key ' + (em.keyMasked || '')
      : '❌ Set nahi hai — base URL + API key dalo';
    if (document.activeElement !== $('cr-email-base')) $('cr-email-base').value = em.base || '';
    if (document.activeElement !== $('cr-email-new-path')) $('cr-email-new-path').value = em.newPath || '/v1/email/new';
    if (document.activeElement !== $('cr-email-code-path')) $('cr-email-code-path').value = em.codePath || '/v1/email/code';
    $('cr-email-auth').value = em.auth || 'x-api-key';
    var stock = d.stock || {};
    var counts = stock.counts || [];
    $('cr-stock-counts').innerHTML = counts.length ? counts.map(function (c) {
      return '<div class="settings-row"><div><div class="key">' + (c.active ? '✅' : '❌') + ' ' + escapeHtml(c.site_name) +
        ' — 📦 stock me ' + escapeHtml(c.available) + ' account (' + escapeHtml(c.given) + ' diye ja chuke)</div></div>' +
        (c.available ? '<button class="btn btn-danger btn-small" data-cr-stock-clear="' + escapeHtml(c.site_id) + '">🧹 Stock Saaf Karo</button>' : '') +
        '</div>';
    }).join('') : '<p class="empty">Abhi koi site nahi hai.</p>';
    $('cr-stock-counts').querySelectorAll('[data-cr-stock-clear]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!window.confirm('Is site ka poora stock saaf kar dun? Diye gaye account ka hisaab rehta hai.')) return;
        api('/api/create/stock/clear', {
          method: 'POST', body: JSON.stringify({ site_id: Number(btn.getAttribute('data-cr-stock-clear')) }),
        }).then(function (d2) { paintCreate(d2); showMsg('🧹 Stock saaf ho gaya — ' + d2.removed + ' account mite.', 'ok'); })
          .catch(function (err) { showMsg(err.message, 'error'); });
      });
    });
    var siteSel = $('cr-stock-site');
    var curSite = siteSel.value;
    siteSel.innerHTML = sites.map(function (s) {
      return '<option value="' + escapeHtml(s.id) + '">' + escapeHtml(s.name) + '</option>';
    }).join('');
    if (curSite) siteSel.value = curSite;
    var slist = stock.list || [];
    $('cr-stock-list').innerHTML = slist.length ? slist.map(function (r) {
      return '<div class="settings-row"><div><div class="key">📦 ' + escapeHtml(r.site_name || '') + ' — ' +
        (r.username ? '@' + escapeHtml(r.username) : '(username nahi)') + ' | ' + escapeHtml(r.email || '-') +
        ' | Password: ' + escapeHtml(r.password_masked || '••••••••') + '</div>' +
        '<div class="val">' + (r.source === 'manual' ? '✍️ haath se dala' : '🏭 bot ne banaya') + ' | ' +
        escapeHtml(String(r.created_at || '').slice(0, 16)) + '</div></div></div>';
    }).join('') : '<p class="empty">Stock khali hai.</p>';
    var given = stock.given || [];
    $('cr-stock-given').innerHTML = given.length ? given.map(function (r) {
      return '<div class="settings-row"><div><div class="key">📦 ' + escapeHtml(r.site_name || '') + ' — ' +
        escapeHtml(r.tg_name || 'User') + (r.tg_username ? ' @' + escapeHtml(r.tg_username) : '') +
        ' (' + escapeHtml(r.given_to) + ')</div>' +
        '<div class="val">' + escapeHtml(String(r.given_at || '').slice(0, 16)) +
        (r.given_manager ? ' | 👥 ' + escapeHtml(r.given_manager) : '') +
        (r.username ? ' | @' + escapeHtml(r.username) : '') + (r.email ? ' | ' + escapeHtml(r.email) : '') +
        '</div></div></div>';
    }).join('') : '<p class="empty">Abhi stock se koi account nahi diya gaya.</p>';
    var managers = d.managers || [];
    $('cr-managers').innerHTML = managers.length ? managers.map(function (r) {
      return '<div class="settings-row"><div><div class="key">👥 ' + escapeHtml(r.manager) +
        ' — ✅ ' + escapeHtml(r.ok) + ' account mile (kul ' + escapeHtml(r.total) + ' try, ❌ ' + escapeHtml(r.failed) + ' fail)</div>' +
        '<div class="val">🌐 ' + escapeHtml(r.sites || '-') + ' | aakhri: ' + escapeHtml(String(r.last_at || '').slice(0, 16)) +
        '</div></div></div>';
    }).join('') : '<p class="empty">Abhi koi bulk/manager hisaab nahi hai.</p>';
    var runs = d.runs || [];
    $('cr-runs').innerHTML = runs.length ? runs.map(function (r) {
      var icon = r.status === 'success' ? '✅' : (r.status === 'running' ? '⏳' : '❌');
      return '<div class="settings-row"><div><div class="key">' + icon + ' ' + escapeHtml(r.site_name || '(site delete)') +
        ' — ' + escapeHtml(r.tg_name || 'User') + (r.tg_username ? ' @' + escapeHtml(r.tg_username) : '') +
        ' (' + escapeHtml(r.user_telegram_id) + ')</div>' +
        '<div class="val">' + escapeHtml(String(r.created_at || '').slice(0, 16)) +
        (r.mode === 'manual' ? ' | ✍️ Manual' : (r.mode === 'bulk' ? ' | 📦 Bulk' : (r.mode === 'stock' ? ' | 📦 Ready Stock' : (r.mode === 'stockfill' ? ' | 🏭 Stock Bharna' : '')))) +
        (r.manager ? ' | 👥 ' + escapeHtml(r.manager) : '') +
        (r.username ? ' | @' + escapeHtml(r.username) : '') + (r.email ? ' | ' + escapeHtml(r.email) : '') +
        '</div></div></div>';
    }).join('') : '<p class="empty">Abhi koi account run nahi hua.</p>';
  }
  function loadCreate() {
    api('/api/create').then(paintCreate).catch(function (err) { showMsg(err.message, 'error'); });
  }
  $('cr-form-btn').addEventListener('click', function () {
    if (crFormOn && !window.confirm('Form Fill OFF kar dun? User panel se button chhup jayega aur form run band ho jayega.')) return;
    api('/api/create/toggles', { method: 'POST', body: JSON.stringify({ form_fill_on: !crFormOn }) })
      .then(function (d) { paintCreate(d); showMsg(crFormOn ? '🟢 Form Fill ON ho gaya.' : '🔴 Form Fill OFF ho gaya.', 'ok'); })
      .catch(function (err) { showMsg(err.message, 'error'); });
  });
  $('cr-create-btn').addEventListener('click', function () {
    api('/api/create/toggles', { method: 'POST', body: JSON.stringify({ auto_create_on: !crCreateOn }) })
      .then(function (d) { paintCreate(d); showMsg(crCreateOn ? '🟢 Auto Create ON ho gaya — user ko button dikhega.' : '🔴 Auto Create OFF ho gaya — button chhup gaya.', 'ok'); })
      .catch(function (err) { showMsg(err.message, 'error'); });
  });
  function privacyAction(action, extra, okMsg) {
    var body = { action: action };
    Object.keys(extra || {}).forEach(function (k) { body[k] = extra[k]; });
    api('/api/create/privacy', { method: 'POST', body: JSON.stringify(body) })
      .then(function (d) {
        $('cr-privacy-pass').value = ''; $('cr-privacy-new').value = '';
        paintCreate(d); showMsg(okMsg, 'ok');
      }).catch(function (err) { showMsg(err.message, 'error'); });
  }
  $('cr-privacy-btn').addEventListener('click', function () {
    api('/api/create/toggles', { method: 'POST', body: JSON.stringify({ privacy_on: !crPrivacyOn }) })
      .then(function (d) { paintCreate(d); showMsg(crPrivacyOn ? '🟢 Privacy Mode ON ho gaya — site naam masked dikhega.' : '🔴 Privacy Mode OFF ho gaya.', 'ok'); })
      .catch(function (err) { showMsg(err.message, 'error'); });
  });
  $('cr-privacy-set-btn').addEventListener('click', function () {
    var pass = $('cr-privacy-pass').value;
    if (!pass) { showMsg('Passphrase dalo.', 'error'); return; }
    if (!window.confirm('Passphrase set kar dun? Bhool gaye to site details wapas nahi milengi.')) return;
    privacyAction('set', { passphrase: pass }, '✅ Passphrase set ho gaya. Ab Privacy ON kar sakte ho.');
  });
  $('cr-privacy-unlock-btn').addEventListener('click', function () {
    var pass = $('cr-privacy-pass').value;
    if (!pass) { showMsg('Passphrase dalo.', 'error'); return; }
    privacyAction('unlock', { passphrase: pass }, '🔓 Unlock ho gaya — site details chal sakti hain.');
  });
  $('cr-privacy-lock-btn').addEventListener('click', function () {
    privacyAction('lock', {}, '🔒 Lock ho gaya — site details band hain.');
  });
  $('cr-privacy-change-btn').addEventListener('click', function () {
    var oldPass = $('cr-privacy-pass').value;
    var newPass = $('cr-privacy-new').value;
    if (!oldPass || !newPass) { showMsg('Purana passphrase pehle wale khane me aur naya dusre khane me dalo.', 'error'); return; }
    privacyAction('change', { old_passphrase: oldPass, new_passphrase: newPass }, '✅ Passphrase badal gaya.');
  });
  $('cr-site-add-btn').addEventListener('click', function () {
    var name = $('cr-site-name').value.trim();
    var url = $('cr-site-url').value.trim();
    if (!name || !url) { showMsg('Site ka naam aur signup link dono dalo.', 'error'); return; }
    api('/api/create/sites', { method: 'POST', body: JSON.stringify({ name: name, url: url }) })
      .then(function (d) {
        $('cr-site-name').value = ''; $('cr-site-url').value = '';
        paintCreate(d);
        showMsg('✅ Site add ho gayi. Ab Telegram me /admin → 🆕 Auto Create → 🌐 Sites se setup karo.', 'ok');
      }).catch(function (err) { showMsg(err.message, 'error'); });
  });
  $('cr-email-save-btn').addEventListener('click', function () {
    api('/api/create/email', { method: 'POST', body: JSON.stringify({
      email_api_base: $('cr-email-base').value.trim(),
      email_api_key: $('cr-email-key').value.trim(),
      email_api_new_path: $('cr-email-new-path').value.trim(),
      email_api_code_path: $('cr-email-code-path').value.trim(),
      email_api_auth: $('cr-email-auth').value,
    }) }).then(function (d) {
      $('cr-email-key').value = '';
      paintCreate(d);
      showMsg('✅ Email API save ho gayi. Ab Test Karo dabao.', 'ok');
    }).catch(function (err) { showMsg(err.message, 'error'); });
  });
  $('cr-email-test-btn').addEventListener('click', function () {
    $('cr-email-test-result').textContent = '🧪 Test kar raha hoon…';
    api('/api/create/email/test', { method: 'POST', body: '{}' })
      .then(function (d) {
        $('cr-email-test-result').textContent = d.ok
          ? '✅ Email API chal rahi hai — email mila: ' + d.email + ' (' + d.ms + 'ms). Code padhna asli run me check hoga.'
          : '❌ Test fail: ' + (d.error || 'unknown');
      }).catch(function (err) { $('cr-email-test-result').textContent = '❌ Test fail: ' + err.message; });
  });
  $('cr-stock-add-btn').addEventListener('click', function () {
    var siteId = Number($('cr-stock-site').value);
    var accounts = $('cr-stock-accounts').value.trim();
    if (!siteId) { showMsg('Pehle site chuno.', 'error'); return; }
    if (!accounts) { showMsg('Account dalo — har line me: username | email | password', 'error'); return; }
    api('/api/create/stock/add', {
      method: 'POST', body: JSON.stringify({ site_id: siteId, accounts: accounts }),
    }).then(function (d) {
      $('cr-stock-accounts').value = '';
      paintCreate(d);
      showMsg('✅ ' + d.added + ' account stock me dal diye' + (d.skipped ? ' (' + d.skipped + ' line chhod di)' : '') + '.', 'ok');
    }).catch(function (err) { showMsg(err.message, 'error'); });
  });

  // ---------- settings: token / admin id / password ----------
  $('set-bot-token-btn').addEventListener('click', function () {
    var token = $('set-bot-token-input').value.trim();
    if (!token) { showMsg('Naya bot token dalo.', 'error'); return; }
    if (!window.confirm('Bot token change kar dun? Bot naye token par live restart hoga.')) return;
    var btn = $('set-bot-token-btn');
    btn.disabled = true; btn.textContent = 'Verify + restart…';
    api('/api/settings/bot-token', { method: 'POST', body: JSON.stringify({ bot_token: token }) })
      .then(function (d) {
        $('set-bot-token-input').value = '';
        showMsg('✅ Bot naye token par live hai: @' + d.username, 'ok');
        loadSettings();
      }).catch(function (err) { showMsg(err.message, 'error'); })
      .finally(function () { btn.disabled = false; btn.textContent = 'Token Change Karo'; });
  });
  $('set-admin-id-btn').addEventListener('click', function () {
    var adminId = $('set-admin-id-input').value.trim();
    if (!adminId) { showMsg('Naya admin ID dalo.', 'error'); return; }
    if (!window.confirm('Admin ID ' + adminId + ' kar dun? Purana admin panel band ho jayega.')) return;
    api('/api/settings/admin-id', { method: 'POST', body: JSON.stringify({ admin_id: adminId }) })
      .then(function () { showMsg('✅ Admin ID change ho gaya — turant live hai.', 'ok'); $('set-admin-id-input').value = ''; loadSettings(); })
      .catch(function (err) { showMsg(err.message, 'error'); });
  });
  $('set-pass-btn').addEventListener('click', function () {
    var current = $('set-pass-current').value;
    var next = $('set-pass-new').value;
    if (!current || !next) { showMsg('Purana aur naya dono password dalo.', 'error'); return; }
    api('/api/settings/password', { method: 'POST', body: JSON.stringify({ current_password: current, new_password: next }) })
      .then(function () {
        showMsg('✅ Website password change ho gaya.', 'ok');
        $('set-pass-current').value = ''; $('set-pass-new').value = '';
      }).catch(function (err) { showMsg(err.message, 'error'); });
  });

  // ---------- boot ----------
  checkLogin();
})();
