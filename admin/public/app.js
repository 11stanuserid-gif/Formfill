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
    // No logout endpoint — clear the view; cookie expires server-side.
    // Reloading forces a fresh /api/me check.
    window.location.reload();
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
        body.innerHTML = '<tr><td colspan="5" class="empty">Koi name nahi mila.</td></tr>';
      } else {
        body.innerHTML = rows.map(function (n) {
          return '<tr><td>' + escapeHtml(n.id) + '</td>' +
            '<td>' + escapeHtml(n.first_name) + '</td>' +
            '<td>' + escapeHtml(n.last_name) + '</td>' +
            '<td>' + escapeHtml(n.full_name || ((n.first_name || '') + ' ' + (n.last_name || '')).trim()) + '</td>' +
            '<td>' + escapeHtml(n.gender || '—') + '</td></tr>';
        }).join('');
      }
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
        body.innerHTML = '<tr><td colspan="9" class="empty">Abhi tak koi order nahi hai.</td></tr>';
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
          '<td>' + escapeHtml(fmtDate(o.created_at)) + '</td></tr>';
      }).join('');
    }).catch(function (err) { showMsg(err.message, 'error'); });
  }

  // ---------- users ----------
  function loadUsers() {
    api('/api/users').then(function (users) {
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
      setBadge($('set-emailApiKey'), !!s.emailApiKeySet);
      setBadge($('set-captchaApiKey'), !!s.captchaApiKeySet);
      $('set-emailBase').textContent = 'Base URL: ' + (s.emailApiBase || '—');
      $('set-captchaBase').textContent = 'Base URL: ' + (s.captchaApiBase || '—');
      var domainEl = $('set-emailDomain');
      var domain = s.emailDomain || '';
      domainEl.textContent = domain ? domain : 'Not set';
      domainEl.className = 'badge ' + (domain ? 'badge-set' : 'badge-notset');
    }).catch(function (err) { showMsg(err.message, 'error'); });
  }

  // ---------- boot ----------
  checkLogin();
})();
