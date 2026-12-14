// Admin panel (Express) for formfill-bot.
// Password login (ADMIN_PASSWORD env), forms CRUD, names manager (list/search/
// CSV import/generate), orders, users, stats, settings (key status only —
// never the key values). Serves the static dashboard from admin/public/.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const db = require('../src/db');
const config = require('../src/config');

const sessions = new Map(); // token -> expiresAt

function newSession() {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + 24 * 60 * 60 * 1000);
  return token;
}

function authRequired(req, res, next) {
  const token = req.cookies && req.cookies.ff_admin;
  if (token && sessions.has(token) && sessions.get(token) > Date.now()) return next();
  return res.status(401).json({ ok: false, error: 'unauthorized' });
}

function parseCookies(req, _res, next) {
  req.cookies = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k) req.cookies[k] = decodeURIComponent(v.join('='));
  }
  next();
}

function parseCsv(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (const line of lines) {
    const parts = line.split(',').map((s) => s.trim());
    if (!parts[0]) continue;
    if (/^first_name$/i.test(parts[0])) continue; // header
    const first = parts[0];
    const last = parts[1] || '';
    const gender = (parts[2] || '').toUpperCase().startsWith('F') ? 'F' : 'M';
    out.push({ first_name: first, last_name: last, full_name: `${first} ${last}`.trim(), gender });
  }
  return out;
}

// Setup wizard (2026-12-15, one-click deploy): on a fresh deployment
// (no BOT_TOKEN configured) a one-time secret URL is printed in the
// server logs: /setup/<32 random chars>. Whoever has the server sees
// the link; nobody can guess it. Opening it shows a form for the
// Telegram bot token + admin ID. On confirm the token is verified with
// Telegram, config is saved, the link expires forever, and the bot
// starts live — no restart, no .env editing.
let setupSecret = null;
let onSetupComplete = null;

function ensureSetupSecret() {
  if (config.isConfigured()) return null;
  if (!setupSecret) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    setupSecret = Array.from(crypto.randomBytes(32)).map((b) => chars[b % chars.length]).join('');
  }
  return setupSecret;
}

function setupPage(error) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FormFill Bot — Setup</title>
<style>
  body{font-family:system-ui,sans-serif;background:#0f1220;color:#eef;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px;box-sizing:border-box}
  .card{background:#1a1e33;border:1px solid #2c3157;border-radius:16px;padding:28px;max-width:420px;width:100%}
  h1{font-size:22px;margin:0 0 6px} p{color:#aab;font-size:14px;line-height:1.5}
  label{display:block;font-size:13px;color:#ccd;margin:16px 0 6px}
  input{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #2c3157;background:#12152a;color:#fff;font-size:15px}
  button{width:100%;margin-top:22px;padding:14px;border:0;border-radius:10px;background:#6c4cf1;color:#fff;font-size:16px;font-weight:600;cursor:pointer}
  .err{background:#3a1620;border:1px solid #7a2438;color:#ffb3c0;padding:10px 12px;border-radius:10px;font-size:14px;margin-top:14px}
  .ok{background:#123324;border:1px solid #1f6b45;color:#a7f0c5;padding:12px;border-radius:10px;font-size:15px;line-height:1.6}
</style></head><body>
<div class="card">
  <h1>🚀 FormFill Bot Setup</h1>
  <p>Enter your Telegram bot token (from @BotFather) and your Telegram admin ID. The bot goes live immediately. This setup link works only once.</p>
  ${error ? `<div class="err">${error}</div>` : ''}
  <form method="POST">
    <label>Telegram Bot Token</label>
    <input name="bot_token" placeholder="123456789:AAE..." required autocomplete="off">
    <label>Admin Telegram ID</label>
    <input name="admin_id" placeholder="6769498003" required inputmode="numeric" autocomplete="off">
    <label>Web Admin Panel Password</label>
    <input name="admin_password" placeholder="Apna password banao (kam se kam 6 character)" required autocomplete="new-password">
    <button type="submit">Confirm &amp; Start Bot</button>
  </form>
</div></body></html>`;
}

function setupDonePage(botUsername) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FormFill Bot — Live</title>
<style>
  body{font-family:system-ui,sans-serif;background:#0f1220;color:#eef;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px;box-sizing:border-box}
  .card{background:#1a1e33;border:1px solid #2c3157;border-radius:16px;padding:28px;max-width:420px;width:100%}
  h1{font-size:22px;margin:0 0 10px} p{color:#aab;font-size:15px;line-height:1.6}
  a{color:#9d8cff}
</style></head><body>
<div class="card">
  <h1>✅ Bot is LIVE!</h1>
  <p>Your bot <b>@${botUsername}</b> is running. Open it in Telegram and send /start.</p>
  <p>Next: open the admin panel inside the bot and add your Arkose keys (🔑 Keys), batch codes, pack photo and channels (📣 Channels).</p>
  <p>Web admin panel: this same address without /setup/... — login with the password you just set.</p>
  <p>This setup link has now expired.</p>
</div></body></html>`;
}

async function verifyBotToken(token) {
  const https = require('https');
  const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy || '';
  let agent;
  if (proxyUrl) {
    try { agent = new (require('https-proxy-agent').HttpsProxyAgent)(proxyUrl); } catch (_) {}
  }
  return new Promise((resolve) => {
    const req = https.request(
      { hostname: 'api.telegram.org', path: `/bot${token}/getMe`, method: 'GET', agent, timeout: 20000 },
      (res) => {
        let c = '';
        res.on('data', (d) => { c += d; });
        res.on('end', () => {
          try {
            const j = JSON.parse(c);
            resolve(j && j.ok && j.result ? j.result : null);
          } catch (_) { resolve(null); }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end();
  });
}

function createAdminApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(parseCookies);

  app.use(express.urlencoded({ extended: false }));

  // One-time setup wizard (secret URL). 404 when already configured or
  // the secret does not match — the link expires after first use.
  app.get('/setup/:secret', (req, res) => {
    const secret = ensureSetupSecret();
    if (!secret || req.params.secret !== secret) return res.status(404).send('not found');
    return res.type('html').send(setupPage(''));
  });
  app.post('/setup/:secret', async (req, res) => {
    const secret = ensureSetupSecret();
    if (!secret || req.params.secret !== secret) return res.status(404).send('not found');
    const botToken = String((req.body && req.body.bot_token) || '').trim();
    const adminId = String((req.body && req.body.admin_id) || '').trim();
    const adminPassword = String((req.body && req.body.admin_password) || '').trim();
    if (adminPassword.length < 6) {
      return res.type('html').send(setupPage('Web admin password kam se kam 6 character ka rakho.'));
    }
    if (!/^\d+$/.test(adminId)) {
      return res.type('html').send(setupPage('Admin ID must be numbers only (your Telegram user ID).'));
    }
    const me = await verifyBotToken(botToken);
    if (!me) {
      return res.type('html').send(setupPage('Bot token verify nahi hua — @BotFather se sahi token copy karke dobara dalo.'));
    }
    // Fresh deploy: join gate OFF until admin adds own channels
    // (purane default channels naye bot me nahi aane chahiye).
    try {
      const db = require('../src/db');
      if (db.getSetting('required_channels') == null) db.setSetting('required_channels', '[]');
      // Shuru me user panel BAND, sirf admin panel chalu.
      if (!config.get('USER_PANEL')) config.set('USER_PANEL', '0');
    } catch (_) {}
    config.set('BOT_TOKEN', botToken);
    config.set('ADMIN_TELEGRAM_ID', adminId);
    config.set('ADMIN_PASSWORD', adminPassword);
    setupSecret = null; // link expires forever
    console.log(`[setup] Bot configured: @${me.username}, admin ${adminId}. Setup link expired.`);
    if (typeof onSetupComplete === 'function') {
      try { onSetupComplete(); } catch (e) { console.log('[setup] start error:', (e && e.message) || e); }
    }
    return res.type('html').send(setupDonePage(me.username || 'yourbot'));
  });

  app.post('/api/login', (req, res) => {
    const password = String((req.body && req.body.password) || '');
    const expected = config.get('ADMIN_PASSWORD') || '';
    if (!expected) return res.status(500).json({ ok: false, error: 'ADMIN_PASSWORD not set on server' });
    const a = Buffer.from(password);
    const b = Buffer.from(expected);
    const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!ok) return res.status(401).json({ ok: false, error: 'wrong password' });
    const token = newSession();
    res.cookie('ff_admin', token, { httpOnly: true, maxAge: 24 * 60 * 60 * 1000, sameSite: 'lax', path: '/' });
    return res.json({ ok: true });
  });

  app.get('/api/me', (req, res) => {
    const token = req.cookies && req.cookies.ff_admin;
    const loggedIn = Boolean(token && sessions.has(token) && sessions.get(token) > Date.now());
    return res.json({ loggedIn });
  });

  app.post('/api/logout', (req, res) => {
    const token = req.cookies && req.cookies.ff_admin;
    if (token) sessions.delete(token);
    res.clearCookie('ff_admin', { path: '/' });
    return res.json({ ok: true });
  });

  const api = express.Router();
  api.use(authRequired);

  api.get('/stats', (req, res) => res.json(db.getStats()));

  api.get('/forms', (req, res) => res.json(db.listForms(false)));
  api.post('/forms', (req, res) => {
    const { name, form_url, otp_url, otp_request_url, otp_verify_url, active } = req.body || {};
    if (!name || !form_url) return res.status(400).json({ ok: false, error: 'name and form_url required' });
    const r = db.getDb().prepare(
      'INSERT INTO forms (name, form_url, otp_url, otp_request_url, otp_verify_url, active) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(name, form_url, otp_url || '', otp_request_url || '', otp_verify_url || '', active === false ? 0 : 1);
    return res.json(db.getForm(r.lastInsertRowid));
  });
  api.put('/forms/:id', (req, res) => {
    const { name, form_url, otp_url, otp_request_url, otp_verify_url, active } = req.body || {};
    db.getDb().prepare(
      'UPDATE forms SET name=?, form_url=?, otp_url=?, otp_request_url=?, otp_verify_url=?, active=? WHERE id=?'
    ).run(name, form_url, otp_url || '', otp_request_url || '', otp_verify_url || '', active === false ? 0 : 1, req.params.id);
    return res.json(db.getForm(req.params.id));
  });
  api.delete('/forms/:id', (req, res) => {
    db.getDb().prepare('DELETE FROM forms WHERE id=?').run(req.params.id);
    return res.json({ ok: true });
  });

  api.get('/names', (req, res) => {
    const search = String(req.query.search || '');
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    return res.json(db.listNames({ search, limit, offset }));
  });
  api.post('/names/import', (req, res) => {
    const records = parseCsv((req.body && req.body.csv) || '');
    if (!records.length) return res.status(400).json({ ok: false, error: 'no valid rows found' });
    const inserted = db.insertNames(records);
    return res.json({ inserted, total: db.countNames() });
  });
  api.post('/names/generate', (req, res) => {
    const count = Math.min(5000, Math.max(1, Number((req.body && req.body.count) || 500)));
    let seed;
    try {
      seed = require('../data/seed');
    } catch (e) {
      return res.status(500).json({ ok: false, error: 'seed module missing: data/seed.js' });
    }
    const records = seed.generateNames(count);
    const inserted = db.insertNames(records);
    return res.json({ inserted, total: db.countNames() });
  });

  api.get('/orders', (req, res) => {
    const rows = db.getDb().prepare(
      `SELECT o.*, f.name AS form_name, u.username, u.first_name AS user_first
       FROM orders o LEFT JOIN forms f ON f.id = o.form_id
       LEFT JOIN users u ON u.telegram_id = o.user_telegram_id
       ORDER BY o.id DESC LIMIT 200`
    ).all();
    return res.json(rows);
  });
  api.get('/users', (req, res) => {
    const rows = db.getDb().prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT 200').all();
    return res.json(rows);
  });

  // Admin user management (2026-12-10): add/remove points (credits) and
  // block/unblock a user. Body: { telegram_id, points } for points,
  // { telegram_id, blocked } for block. Points are clamped at 0.
  api.post('/users/points', (req, res) => {
    const id = Number(req.body && req.body.telegram_id);
    const delta = Number(req.body && req.body.points);
    if (!id || !Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 10000) {
      return res.status(400).json({ error: 'Send telegram_id and a non-zero points amount (-10000..10000, not 0).' });
    }
    const u = db.getUser(id);
    if (!u) return res.status(404).json({ error: 'User not found.' });
    db.addPoints(id, delta);
    return res.json(db.getUser(id));
  });
  api.post('/users/block', (req, res) => {
    const id = Number(req.body && req.body.telegram_id);
    const blocked = req.body && req.body.blocked ? 1 : 0;
    if (!id) return res.status(400).json({ error: 'Send telegram_id.' });
    const u = db.getUser(id);
    if (!u) return res.status(404).json({ error: 'User not found.' });
    const ok = db.setBlocked(id, blocked, process.env.ADMIN_TELEGRAM_ID || '6769498003');
    if (!ok) return res.status(400).json({ error: 'The admin cannot be blocked.' });
    return res.json(db.getUser(id));
  });

  api.get('/settings', (req, res) => {
    return res.json({
      botTokenSet: Boolean((process.env.BOT_TOKEN || '').trim()),
      emailApiKeySet: Boolean((process.env.EMAIL_API_KEY || '').trim()),
      emailApiBase: process.env.EMAIL_API_BASE || '',
      captchaApiKeySet: Boolean((process.env.CAPTCHA_API_KEY || '').trim()),
      captchaApiBase: process.env.CAPTCHA_API_BASE || 'https://2captcha.com',
      emailDomain: process.env.EMAIL_DOMAIN || 'mail.example.com',
    });
  });

  api.get('/screenshots/:file', (req, res) => {
    const file = path.basename(req.params.file);
    const full = path.join(__dirname, '..', 'data', 'screenshots', file);
    if (!fs.existsSync(full)) return res.status(404).send('not found');
    return res.sendFile(full);
  });

  app.use('/api', api);

  // Static dashboard (login page is part of it).
  app.use(express.static(path.join(__dirname, 'public')));
  app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

  return app;
}

function startAdmin(opts = {}) {
  onSetupComplete = opts.onSetupComplete || null;
  const port = Number(process.env.ADMIN_PORT) || 3101;
  const app = createAdminApp();
  app.listen(port, () => {
    console.log(`[admin] Admin panel running at http://127.0.0.1:${port} (login with ADMIN_PASSWORD)`);
    const secret = ensureSetupSecret();
    if (secret) {
      console.log('');
      console.log('==============================================================');
      console.log('  🚀 FIRST-TIME SETUP — open this one-time link in browser:');
      console.log(`  http://<your-server-ip>:${port}/setup/${secret}`);
      console.log('  (localhost pe ho to: http://localhost:' + port + '/setup/' + secret + ')');
      console.log('  Link ek baar use hote hi expire ho jayega.');
      console.log('==============================================================');
      console.log('');
    }
  });
  return app;
}

module.exports = { createAdminApp, startAdmin };
