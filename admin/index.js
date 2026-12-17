// Admin panel (Express) for formfill-bot.
// Password login (ADMIN_PASSWORD), aur Telegram /admin panel ki HAR cheez
// website par bhi editable (2026-12-16, Arbaz ki maang): forms, orders,
// users (points/block), names, stats, broadcast, batch codes, pack photo,
// keys (masked — value kabhi page par nahi), channels/gate, clone bots,
// Browser/User Panel/Result Image toggles, bot token change (getMe verify
// + live restart), admin ID change, web password change.
// Serves the static dashboard from admin/public/.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const db = require('../src/db');
const config = require('../src/config');
const license = require('../src/license');
const createSites = require('../src/create-sites');
const privacy = require('../src/privacy');
const emailApi = require('../src/email-api');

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

// --- Telegram client (current bot token) for broadcast / channel check ---
// Token kabhi log/print nahi hota. TELEGRAM_API_ROOT sirf testing ke liye.
function telegramClient(token) {
  const { Telegram } = require('telegraf');
  const opts = {};
  const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy || '';
  if (proxyUrl && !process.env.TELEGRAM_API_ROOT) {
    try { opts.agent = new (require('https-proxy-agent').HttpsProxyAgent)(proxyUrl); } catch (_) {}
  }
  if (process.env.TELEGRAM_API_ROOT) opts.apiRoot = process.env.TELEGRAM_API_ROOT;
  return new Telegram(token || config.get('BOT_TOKEN'), opts);
}

// --- Channel-join gate (bot/admin.js jaisa hi logic) ---
const DEFAULT_CHANNELS = [
  { id: -1005848594459, username: 'GoldDrop2026', title: 'Gold Drop', link: 'https://t.me/GoldDrop2026' },
  { id: -1004443479783, username: 'vynumdrops', title: 'Vynum Daily drops', link: 'https://t.me/vynumdrops' },
  { id: -1003909246557, username: 'pretiano', title: 'Pretiano', link: 'https://t.me/pretiano' },
];
function getChannels() {
  try {
    const raw = db.getSetting('required_channels', '');
    if (raw) {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) return list;
    }
  } catch (_) {}
  return DEFAULT_CHANNELS.slice();
}
function saveChannels(list) {
  db.setSetting('required_channels', JSON.stringify(list));
}

// --- Pack photos (real photo hi, generate kabhi nahi) ---
const PACK_PHOTO_DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'pack-photos');
function listPackPhotos() {
  try {
    return fs.readdirSync(PACK_PHOTO_DIR)
      .filter((f) => /\.(jpe?g|png)$/i.test(f))
      .map((f) => {
        let size = 0;
        try { size = fs.statSync(path.join(PACK_PHOTO_DIR, f)).size; } catch (_) {}
        return { file: f, size };
      });
  } catch (_) { return []; }
}

// Login brute-force rok: ek IP se 10 galat try / 10 minute ke baad rukawat.
const loginAttempts = new Map(); // ip -> {count, firstAt}
function loginRateLimited(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || now - rec.firstAt > 10 * 60 * 1000) return false;
  return rec.count >= 10;
}
function recordLoginFail(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || now - rec.firstAt > 10 * 60 * 1000) loginAttempts.set(ip, { count: 1, firstAt: now });
  else rec.count++;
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
  // TELEGRAM_API_ROOT sirf testing (mock server) ke liye; production me
  // hamesha api.telegram.org + proxy agent.
  if (process.env.TELEGRAM_API_ROOT) {
    try {
      const res = await fetch(`${process.env.TELEGRAM_API_ROOT}/bot${token}/getMe`);
      const j = await res.json();
      return j && j.ok && j.result ? j.result : null;
    } catch (_) { return null; }
  }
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
  // 10mb: pack photo base64 upload ke liye (photo khud 2MB tak hi allowed).
  app.use(express.json({ limit: '10mb' }));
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
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    if (loginRateLimited(ip)) {
      return res.status(429).json({ ok: false, error: 'Bahut zyada galat try — 10 minute baad dobara try karo.' });
    }
    const password = String((req.body && req.body.password) || '');
    const expected = config.get('ADMIN_PASSWORD') || '';
    if (!expected) return res.status(500).json({ ok: false, error: 'ADMIN_PASSWORD not set on server' });
    const a = Buffer.from(password);
    const b = Buffer.from(expected);
    const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!ok) {
      recordLoginFail(ip);
      return res.status(401).json({ ok: false, error: 'wrong password' });
    }
    loginAttempts.delete(ip);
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

  api.get('/stats', (req, res) => {
    const s = db.getStats();
    // Telegram Stats jaisi live jaankari bhi website par.
    try { s.tokenPool = require('../engine').getTokenPoolSize(); } catch (_) { s.tokenPool = null; }
    try {
      const pool = JSON.parse(fs.readFileSync(
        path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'proxy-pool.json'), 'utf8'));
      s.proxyPool = (pool.proxies || []).length;
    } catch (_) { s.proxyPool = null; }
    s.packPhotos = listPackPhotos().length;
    s.batchCodes = db.getBatchCodes().length;
    s.channels = getChannels().length;
    try { s.clones = require('../src/clones').listClones(); } catch (_) { s.clones = []; }
    s.userPanelOn = config.get('USER_PANEL') !== '0';
    try { s.license = license.licenseStats(); } catch (_) { s.license = null; }
    try { s.create = createSites.createStats(); } catch (_) { s.create = null; }
    s.browserOn = config.get('CHROMIUM_DISABLED') !== '1';
    s.resultImageOn = config.get('RESULT_IMAGE') !== '0';
    s.uptimeSec = Math.floor(process.uptime());
    return res.json(s);
  });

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
  // User ka apna proxy (credentials ke saath) website par kabhi nahi bhejte.
  function publicUser(u) {
    if (!u) return u;
    const { proxy, ...rest } = u;
    return { ...rest, has_proxy: Boolean(proxy) };
  }
  api.get('/users', (req, res) => {
    const search = String(req.query.search || '').trim();
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
    let rows;
    if (search) {
      const q = `%${search}%`;
      rows = db.getDb().prepare(
        'SELECT * FROM users WHERE CAST(telegram_id AS TEXT) LIKE ? OR username LIKE ? OR first_name LIKE ? OR phone LIKE ? ORDER BY created_at DESC LIMIT ?'
      ).all(q, q, q, q, limit);
    } else {
      rows = db.getDb().prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT ?').all(limit);
    }
    return res.json(rows.map(publicUser));
  });
  api.get('/users/:id', (req, res) => {
    const u = db.getUser(Number(req.params.id));
    if (!u) return res.status(404).json({ ok: false, error: 'User not found.' });
    const orders = db.getDb().prepare(
      'SELECT id, form_id, status, phone, result_text, win, route, created_at FROM orders WHERE user_telegram_id = ? ORDER BY id DESC LIMIT 20'
    ).all(u.telegram_id);
    return res.json({ ...publicUser(u), recent_orders: orders });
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
    return res.json(publicUser(db.getUser(id)));
  });
  api.post('/users/block', (req, res) => {
    const id = Number(req.body && req.body.telegram_id);
    const blocked = req.body && req.body.blocked ? 1 : 0;
    if (!id) return res.status(400).json({ error: 'Send telegram_id.' });
    const u = db.getUser(id);
    if (!u) return res.status(404).json({ error: 'User not found.' });
    const ok = db.setBlocked(id, blocked, config.adminId());
    if (!ok) return res.status(400).json({ error: 'The admin cannot be blocked.' });
    return res.json(publicUser(db.getUser(id)));
  });

  // Settings: secrets sirf MASKED dikhte hain, poori value kabhi nahi.
  api.get('/settings', (req, res) => {
    return res.json({
      botTokenSet: Boolean(config.get('BOT_TOKEN')),
      botTokenMasked: config.mask(config.get('BOT_TOKEN')),
      adminId: config.adminId(),
      arkoseCaptchaKeyMasked: config.mask(config.get('ARKOSE_CAPTCHA_KEY')),
      arkoseProxyKeyMasked: config.mask(config.get('ARKOSE_PROXY_KEY')),
      arkoseUsProxyKeyMasked: config.mask(config.get('ARKOSE_US_PROXY_KEY')),
      arkoseBase: config.get('ARKOSE_BASE') || 'https://arkose.coinivo.bond',
      browserOn: config.get('CHROMIUM_DISABLED') !== '1',
      // Chromium API mode (2026-12-16): mode api = Chromium alag server
      // se API key + base URL se, local = isi machine ka. Key masked hi.
      browserMode: require('../src/chromium').browserMode(),
      chromiumUrl: config.get('CHROMIUM_URL') || '',
      chromiumKeyMasked: config.mask(config.get('CHROMIUM_KEY')),
      chromiumKeySet: Boolean(config.get('CHROMIUM_KEY')),
      chromiumAuth: String(config.get('CHROMIUM_AUTH') || 'x-api-key').toLowerCase(),
      resultImageOn: config.get('RESULT_IMAGE') !== '0',
      userPanelOn: config.get('USER_PANEL') !== '0',
      emailApiKeySet: Boolean(config.get('EMAIL_API_KEY')),
      emailApiBase: config.get('EMAIL_API_BASE') || '',
      captchaApiKeySet: Boolean(config.get('CAPTCHA_API_KEY')),
      captchaApiBase: config.get('CAPTCHA_API_BASE') || 'https://2captcha.com',
      emailDomain: config.get('EMAIL_DOMAIN') || 'mail.example.com',
    });
  });

  // Bot ki pehchan (username) — token verify karke.
  api.get('/bot-info', async (req, res) => {
    const me = await verifyBotToken(config.get('BOT_TOKEN'));
    if (!me) return res.json({ ok: false, error: 'Bot token verify nahi hua (bot band ho sakta hai).' });
    return res.json({ ok: true, username: me.username, id: me.id, first_name: me.first_name });
  });

  // Keys change (Telegram Keys section jaisa): khaali field = koi change nahi.
  api.post('/settings/keys', async (req, res) => {
    const body = req.body || {};
    const captcha = String(body.arkose_captcha_key || '').trim();
    const proxy = String(body.arkose_proxy_key || '').trim();
    const usProxy = String(body.arkose_us_proxy_key || '').trim();
    const base = String(body.arkose_base || '').trim();
    const chrUrl = String(body.chromium_url || '').trim();
    const chrKey = String(body.chromium_key || '').trim();
    const chrAuth = String(body.chromium_auth || '').trim().toLowerCase();
    const chrMode = String(body.browser_mode || '').trim().toLowerCase();
    if (captcha && captcha.length < 8) return res.status(400).json({ ok: false, error: 'Captcha key bahut chhoti lagti hai — poori key dalo.' });
    if (proxy && proxy.length < 8) return res.status(400).json({ ok: false, error: 'Proxy key bahut chhoti lagti hai — poori key dalo.' });
    if (usProxy && usProxy.length < 8) return res.status(400).json({ ok: false, error: 'US proxy key bahut chhoti lagti hai — poori key dalo.' });
    if (base && !/^https?:\/\/.+/.test(base)) return res.status(400).json({ ok: false, error: 'Arkose server URL sahi nahi hai (http:// ya https:// se shuru ho).' });
    if (chrUrl && !/^(https?|wss?):\/\/.+/.test(chrUrl)) return res.status(400).json({ ok: false, error: 'Chromium base URL sahi nahi hai (http://, https://, ws:// ya wss:// se shuru ho).' });
    if (chrKey && chrKey.length < 8) return res.status(400).json({ ok: false, error: 'Chromium API key bahut chhoti lagti hai — poori key dalo.' });
    if (chrAuth && !['x-api-key', 'bearer', 'query', 'none'].includes(chrAuth)) return res.status(400).json({ ok: false, error: 'Chromium key tareeka galat hai (x-api-key / bearer / query / none).' });
    if (chrMode && !['api', 'local'].includes(chrMode)) return res.status(400).json({ ok: false, error: 'Browser mode galat hai (api ya local).' });
    if (!captcha && !proxy && !usProxy && !base && !chrUrl && !chrKey && !chrAuth && !chrMode) return res.status(400).json({ ok: false, error: 'Kuch change karne ko dala hi nahi.' });
    if (captcha) config.set('ARKOSE_CAPTCHA_KEY', captcha);
    if (proxy) config.set('ARKOSE_PROXY_KEY', proxy);
    if (usProxy) config.set('ARKOSE_US_PROXY_KEY', usProxy);
    if (base) config.set('ARKOSE_BASE', base.replace(/\/+$/, ''));
    if (chrUrl) { config.set('CHROMIUM_URL', chrUrl.replace(/\/+$/, '')); if (!chrMode) config.set('BROWSER_MODE', 'api'); }
    if (chrKey) config.set('CHROMIUM_KEY', chrKey);
    if (chrAuth) config.set('CHROMIUM_AUTH', chrAuth);
    if (chrMode) config.set('BROWSER_MODE', chrMode);
    if (chrUrl || chrKey || chrAuth || chrMode) {
      await require('../src/chromium').closeSharedBrowser().catch(() => {});
    }
    console.log('[admin-web] keys updated from web panel (values masked)');
    return res.json({
      ok: true,
      arkoseCaptchaKeyMasked: config.mask(config.get('ARKOSE_CAPTCHA_KEY')),
      arkoseProxyKeyMasked: config.mask(config.get('ARKOSE_PROXY_KEY')),
      arkoseUsProxyKeyMasked: config.mask(config.get('ARKOSE_US_PROXY_KEY')),
      arkoseBase: config.get('ARKOSE_BASE') || 'https://arkose.coinivo.bond',
      browserMode: require('../src/chromium').browserMode(),
      chromiumUrl: config.get('CHROMIUM_URL') || '',
      chromiumKeyMasked: config.mask(config.get('CHROMIUM_KEY')),
      chromiumAuth: String(config.get('CHROMIUM_AUTH') || 'x-api-key').toLowerCase(),
    });
  });

  // Chromium Test Connection (Telegram panel jaisa): jud kar version/health.
  api.post('/settings/chromium-test', async (req, res) => {
    const r = await require('../src/chromium').testChromiumConnection();
    return res.json(r);
  });

  // Toggles: Browser / Result Image / User Panel (Telegram panel jaisi values).
  api.post('/settings/toggles', (req, res) => {
    const body = req.body || {};
    let changed = false;
    if (typeof body.browser_on === 'boolean') { config.set('CHROMIUM_DISABLED', body.browser_on ? '' : '1'); changed = true; }
    if (typeof body.result_image_on === 'boolean') { config.set('RESULT_IMAGE', body.result_image_on ? '1' : '0'); changed = true; }
    if (typeof body.user_panel_on === 'boolean') { config.set('USER_PANEL', body.user_panel_on ? '1' : '0'); changed = true; }
    if (!changed) return res.status(400).json({ ok: false, error: 'Koi toggle bheja hi nahi.' });
    console.log(`[admin-web] toggles: browser=${config.get('CHROMIUM_DISABLED') !== '1'} resultImage=${config.get('RESULT_IMAGE') !== '0'} userPanel=${config.get('USER_PANEL') !== '0'}`);
    return res.json({
      ok: true,
      browserOn: config.get('CHROMIUM_DISABLED') !== '1',
      resultImageOn: config.get('RESULT_IMAGE') !== '0',
      userPanelOn: config.get('USER_PANEL') !== '0',
    });
  });

  // Bot token change: getMe verify, phir config save + main bot live restart.
  api.post('/settings/bot-token', async (req, res) => {
    const token = String((req.body && req.body.bot_token) || '').trim();
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) {
      return res.status(400).json({ ok: false, error: 'Ye sahi bot token nahi lagta. BotFather wala poora token dalo.' });
    }
    const me = await verifyBotToken(token);
    if (!me) return res.status(400).json({ ok: false, error: 'Bot token verify nahi hua — @BotFather se sahi token copy karke dobara dalo.' });
    config.set('BOT_TOKEN', token);
    try {
      await require('../src/clones').restartMainBot(token);
    } catch (e) {
      // Bot system ready nahi (setup pending tha) — startBot callback chalao.
      if (typeof onSetupComplete === 'function') {
        try { onSetupComplete(); } catch (_) {}
      } else {
        return res.status(500).json({ ok: false, error: `Token save ho gaya (@${me.username}) lekin bot restart nahi hua: ${(e && e.message) || e}. Server restart karo.` });
      }
    }
    console.log(`[admin-web] bot token changed from web panel: @${me.username} live`);
    return res.json({ ok: true, username: me.username, botTokenMasked: config.mask(token) });
  });

  // Admin ID change: turant apply (isAdmin live config padhta hai).
  api.post('/settings/admin-id', (req, res) => {
    const adminId = String((req.body && req.body.admin_id) || '').trim();
    if (!/^\d{5,}$/.test(adminId)) {
      return res.status(400).json({ ok: false, error: 'Admin ID sirf numbers me hona chahiye (Telegram user ID).' });
    }
    config.set('ADMIN_TELEGRAM_ID', adminId);
    console.log(`[admin-web] admin ID changed from web panel: ${adminId}`);
    return res.json({ ok: true, adminId });
  });

  // Web password change: purana password verify, baaki sessions band.
  api.post('/settings/password', (req, res) => {
    const current = String((req.body && req.body.current_password) || '');
    const next = String((req.body && req.body.new_password) || '');
    const expected = config.get('ADMIN_PASSWORD') || '';
    const a = Buffer.from(current);
    const b = Buffer.from(expected);
    if (!expected || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ ok: false, error: 'Purana password galat hai.' });
    }
    if (next.length < 6) return res.status(400).json({ ok: false, error: 'Naya password kam se kam 6 character ka rakho.' });
    config.set('ADMIN_PASSWORD', next);
    const myToken = req.cookies && req.cookies.ff_admin;
    for (const t of [...sessions.keys()]) if (t !== myToken) sessions.delete(t);
    console.log('[admin-web] web admin password changed');
    return res.json({ ok: true });
  });

  // --- Names: ek name add / delete (import+generate pehle se hai) ---
  api.post('/names', (req, res) => {
    const first = String((req.body && req.body.first_name) || '').trim();
    const last = String((req.body && req.body.last_name) || '').trim();
    const gender = String((req.body && req.body.gender) || 'M').toUpperCase().startsWith('F') ? 'F' : 'M';
    if (!first) return res.status(400).json({ ok: false, error: 'First name zaroor dalo.' });
    db.insertNames([{ first_name: first, last_name: last, full_name: `${first} ${last}`.trim(), gender }]);
    return res.json({ ok: true, total: db.countNames() });
  });
  api.delete('/names/:id', (req, res) => {
    const r = db.getDb().prepare('DELETE FROM names WHERE id = ?').run(Number(req.params.id));
    if (!r.changes) return res.status(404).json({ ok: false, error: 'Name nahi mila.' });
    return res.json({ ok: true, total: db.countNames() });
  });

  // --- Order detail ---
  api.get('/orders/:id', (req, res) => {
    const row = db.getDb().prepare(
      `SELECT o.*, f.name AS form_name, u.username, u.first_name AS user_first
       FROM orders o LEFT JOIN forms f ON f.id = o.form_id
       LEFT JOIN users u ON u.telegram_id = o.user_telegram_id
       WHERE o.id = ?`
    ).get(Number(req.params.id));
    if (!row) return res.status(404).json({ ok: false, error: 'Order nahi mila.' });
    if (row.screenshot_path) row.screenshot_file = path.basename(row.screenshot_path);
    return res.json(row);
  });

  // --- Broadcast (preview + confirm, Telegram panel jaisa) ---
  let broadcastRunning = false;
  api.post('/broadcast/preview', (req, res) => {
    const message = String((req.body && req.body.message) || '').trim();
    if (!message) return res.status(400).json({ ok: false, error: 'Message khaali hai.' });
    if (message.length > 4096) return res.status(400).json({ ok: false, error: 'Message bahut lamba hai (max 4096 character).' });
    return res.json({ ok: true, total: db.listAllUserIds().length, message });
  });
  api.post('/broadcast', async (req, res) => {
    const message = String((req.body && req.body.message) || '').trim();
    if (!message) return res.status(400).json({ ok: false, error: 'Message khaali hai.' });
    if (message.length > 4096) return res.status(400).json({ ok: false, error: 'Message bahut lamba hai (max 4096 character).' });
    if (!(req.body && req.body.confirm)) return res.status(400).json({ ok: false, error: 'Pehle preview dekho, phir confirm karo.' });
    if (broadcastRunning) return res.status(409).json({ ok: false, error: 'Ek broadcast pehle se chal raha hai.' });
    if (!config.get('BOT_TOKEN')) return res.status(400).json({ ok: false, error: 'Bot token set nahi hai.' });
    broadcastRunning = true;
    try {
      const tg = telegramClient();
      const ids = db.listAllUserIds();
      let sent = 0;
      let failed = 0;
      for (const id of ids) {
        try { await tg.sendMessage(id, message); sent++; } catch (_) { failed++; }
        await new Promise((r) => setTimeout(r, 60));
      }
      console.log(`[admin-web] broadcast done: sent=${sent} failed=${failed} total=${ids.length}`);
      return res.json({ ok: true, sent, failed, total: ids.length });
    } finally {
      broadcastRunning = false;
    }
  });

  // --- Batch codes (last code remove nahi hoga — Telegram wala rule) ---
  api.get('/batch-codes', (req, res) => res.json({ codes: db.getBatchCodes() }));
  api.post('/batch-codes', (req, res) => {
    const code = String((req.body && req.body.code) || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!code || code.length > 20) return res.status(400).json({ ok: false, error: 'Code sahi nahi hai — letters/numbers, max 20 character.' });
    const codes = db.getBatchCodes();
    if (codes.includes(code)) return res.status(400).json({ ok: false, error: `${code} pehle se rotation me hai.` });
    codes.push(code);
    db.setBatchCodes(codes);
    return res.json({ ok: true, codes });
  });
  api.delete('/batch-codes/:code', (req, res) => {
    const codes = db.getBatchCodes();
    const code = String(req.params.code || '').toUpperCase();
    if (!codes.includes(code)) return res.status(404).json({ ok: false, error: 'Code nahi mila.' });
    if (codes.length <= 1) {
      return res.status(400).json({ ok: false, error: 'Kam se kam ek batch code rehna chahiye. Pehle naya add karo, phir ye hatao.' });
    }
    const next = codes.filter((c) => c !== code);
    db.setBatchCodes(next);
    return res.json({ ok: true, codes: next });
  });

  // --- Pack photo (real photo upload; generate kabhi nahi) ---
  api.get('/pack-photos', (req, res) => res.json({ photos: listPackPhotos() }));
  api.get('/pack-photos/:file', (req, res) => {
    const file = path.basename(req.params.file);
    const full = path.join(PACK_PHOTO_DIR, file);
    if (!/\.(jpe?g|png)$/i.test(file) || !fs.existsSync(full)) return res.status(404).send('not found');
    return res.sendFile(full);
  });
  api.post('/pack-photos', (req, res) => {
    const dataBase64 = String((req.body && req.body.data_base64) || '');
    if (!dataBase64) return res.status(400).json({ ok: false, error: 'Photo bheji hi nahi.' });
    let buf;
    try { buf = Buffer.from(dataBase64.replace(/^data:image\/\w+;base64,/, ''), 'base64'); } catch (_) { buf = null; }
    if (!buf || !buf.length) return res.status(400).json({ ok: false, error: 'Photo padhi nahi gayi.' });
    if (buf.length > 2 * 1024 * 1024) return res.status(400).json({ ok: false, error: 'Photo 2 MB se badi hai — chhoti photo dalo (1 MB se kam best hai).' });
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (!isJpeg && !isPng) return res.status(400).json({ ok: false, error: 'Sirf JPG ya PNG photo chalegi.' });
    fs.mkdirSync(PACK_PHOTO_DIR, { recursive: true });
    const file = `pack-${Date.now()}.${isPng ? 'png' : 'jpg'}`;
    fs.writeFileSync(path.join(PACK_PHOTO_DIR, file), buf);
    console.log(`[admin-web] pack photo added: ${file} (${Math.round(buf.length / 1024)} KB)`);
    return res.json({ ok: true, file, size: buf.length, photos: listPackPhotos() });
  });
  api.delete('/pack-photos/:file', (req, res) => {
    const file = path.basename(req.params.file);
    const full = path.join(PACK_PHOTO_DIR, file);
    if (!/\.(jpe?g|png)$/i.test(file) || !fs.existsSync(full)) return res.status(404).json({ ok: false, error: 'Photo nahi mili.' });
    fs.unlinkSync(full);
    return res.json({ ok: true, photos: listPackPhotos() });
  });
  api.post('/pack-photos/clear', (req, res) => {
    if (!(req.body && req.body.confirm)) return res.status(400).json({ ok: false, error: 'Confirm karo pehle.' });
    for (const p of listPackPhotos()) {
      try { fs.unlinkSync(path.join(PACK_PHOTO_DIR, p.file)); } catch (_) {}
    }
    return res.json({ ok: true, photos: [] });
  });

  // --- Channels / join gate ---
  api.get('/channels', (req, res) => {
    const channels = getChannels();
    return res.json({ channels, gateOn: channels.length > 0 });
  });
  api.post('/channels', async (req, res) => {
    const text = String((req.body && req.body.username) || '').trim();
    const m = text.match(/(?:t\.me\/|@)([A-Za-z0-9_]{4,})/);
    const username = m ? m[1] : text.replace(/^@/, '').trim();
    if (!/^[A-Za-z0-9_]{4,}$/.test(username)) {
      return res.status(400).json({ ok: false, error: 'Sahi username dalo, jaise @mychannel.' });
    }
    const list = getChannels();
    if (list.some((c) => c.username.toLowerCase() === username.toLowerCase())) {
      return res.status(400).json({ ok: false, error: `@${username} pehle se list me hai.` });
    }
    if (!config.get('BOT_TOKEN')) return res.status(400).json({ ok: false, error: 'Bot token set nahi hai.' });
    const tg = telegramClient();
    let chat;
    try {
      chat = await tg.getChat('@' + username);
    } catch (_) {
      return res.status(400).json({ ok: false, error: `Channel nahi mila (@${username}). Username check karo — channel public hona chahiye.` });
    }
    let botIsAdmin = false;
    try {
      const me = await tg.getMe();
      const member = await tg.getChatMember(chat.id, me.id);
      botIsAdmin = ['administrator', 'creator'].includes(member.status);
    } catch (_) {}
    list.push({
      id: chat.id,
      username: chat.username || username,
      title: chat.title || username,
      link: 'https://t.me/' + (chat.username || username),
    });
    saveChannels(list);
    return res.json({
      ok: true,
      channels: list,
      gateOn: true,
      botIsAdmin,
      warning: botIsAdmin ? '' : 'Bot is channel me ADMIN nahi hai. Bot ko admin banao, warna join check kaam nahi karega aur users bina join kiye andar aa jayenge.',
    });
  });
  api.delete('/channels/:username', (req, res) => {
    const username = String(req.params.username || '');
    const list = getChannels().filter((c) => c.username.toLowerCase() !== username.toLowerCase());
    saveChannels(list);
    return res.json({ ok: true, channels: list, gateOn: list.length > 0 });
  });
  // Gate ON/OFF single toggle: OFF karne par list save karke khaali karte
  // hain, ON karne par wahi list wapas aa jati hai.
  api.post('/channels/gate', (req, res) => {
    const on = Boolean(req.body && req.body.on);
    const list = getChannels();
    if (!on) {
      if (list.length) db.setSetting('required_channels_saved', JSON.stringify(list));
      saveChannels([]);
      return res.json({ ok: true, channels: [], gateOn: false });
    }
    if (list.length) return res.json({ ok: true, channels: list, gateOn: true });
    let saved = [];
    try { saved = JSON.parse(db.getSetting('required_channels_saved', '[]') || '[]'); } catch (_) {}
    if (!Array.isArray(saved) || !saved.length) {
      return res.status(400).json({ ok: false, error: 'Pehle channel add karo, phir gate ON hoga.' });
    }
    saveChannels(saved);
    return res.json({ ok: true, channels: saved, gateOn: true });
  });

  // --- Clone bots (token kabhi print/return nahi hota) ---
  api.get('/clones', (req, res) => {
    let clones = [];
    try { clones = require('../src/clones').listClones(); } catch (_) {}
    return res.json({ clones });
  });
  api.post('/clones', async (req, res) => {
    const token = String((req.body && req.body.token) || '').trim();
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) {
      return res.status(400).json({ ok: false, error: 'Ye sahi bot token nahi lagta. BotFather wala poora token dalo.' });
    }
    try {
      const username = await require('../src/clones').startClone(token);
      console.log(`[admin-web] clone bot started from web panel: @${username}`);
      return res.json({ ok: true, username, clones: require('../src/clones').listClones() });
    } catch (e) {
      return res.status(400).json({ ok: false, error: `Clone chalu nahi hua: ${(e && e.message) || e}` });
    }
  });
  api.delete('/clones/:username', async (req, res) => {
    const username = String(req.params.username || '');
    try {
      await require('../src/clones').stopClone(username);
    } catch (e) {
      return res.status(400).json({ ok: false, error: `Clone band nahi hua: ${(e && e.message) || e}` });
    }
    console.log(`[admin-web] clone bot stopped from web panel: @${username}`);
    return res.json({ ok: true, clones: require('../src/clones').listClones() });
  });

  // --- License system (2026-12-16, Telegram panel jaisi parity) ---
  // Key banana (din + points), list, revoke, License Required toggle.
  // Toggle default OFF — ON karne par bina valid license run rukega.
  api.get('/licenses', (req, res) => {
    return res.json({
      ok: true,
      required: license.licenseRequired(),
      stats: license.licenseStats(),
      licenses: license.listLicenses(100),
    });
  });
  api.post('/licenses', (req, res) => {
    const days = Number(req.body && req.body.days);
    const points = Number(req.body && req.body.points);
    const r = license.createLicense(days, points);
    if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
    console.log(`[admin-web] license key created from web panel (${r.days} din, ${r.points} points)`);
    return res.json({ ok: true, key: r.key, days: r.days, points: r.points, licenses: license.listLicenses(100), stats: license.licenseStats() });
  });
  api.post('/licenses/revoke', (req, res) => {
    const key = String((req.body && req.body.key) || '').trim();
    if (!key) return res.status(400).json({ ok: false, error: 'Revoke karne wali key dalo.' });
    const r = license.revokeLicense(key);
    if (!r.ok) {
      return res.status(400).json({
        ok: false,
        error: r.reason === 'already_revoked' ? 'Ye key pehle se revoked hai.' : 'Ye key mili hi nahi.',
      });
    }
    console.log('[admin-web] license key revoked from web panel');
    return res.json({ ok: true, key: r.key, wasRedeemed: r.wasRedeemed, userLicenseCleared: r.userLicenseCleared, licenses: license.listLicenses(100), stats: license.licenseStats() });
  });
  api.post('/licenses/required', (req, res) => {
    if (typeof (req.body && req.body.on) !== 'boolean') {
      return res.status(400).json({ ok: false, error: 'on: true/false bhejo.' });
    }
    const required = license.setLicenseRequired(req.body.on);
    console.log(`[admin-web] license required ${required ? 'ON' : 'OFF'} from web panel`);
    return res.json({ ok: true, required, stats: license.licenseStats() });
  });


  // --- Auto Create Account (2026-12-16, Telegram panel jaisi parity) ---
  // Dono mode toggle, sites/setup list, Email API URL/key (masked) + test,
  // hisaab. Site ka SETUP Telegram se hota hai (bot page dekh kar mangta
  // hai, button admin chunta hai) — website se site add/active/delete aur
  // sab setting hoti hai.
  function createPayload() {
    const maskSite = privacy.privacyOn();
    return {
      ok: true,
      stats: createSites.createStats(),
      // Privacy: site naam/link website par bhi masked jab Privacy ON
      // ho ya details locked hon. Passphrase kabhi jawab me nahi jata.
      privacy: privacy.status(),
      sites: createSites.listSites(false).map((s) => ({
        id: s.id,
        name: createSites.displayName(s, 'admin'),
        url: maskSite || s.locked ? '•••' : s.url,
        active: s.active,
        ready: s.ready, locked: Boolean(s.locked),
        steps: s.ready && s.flow ? s.flow.steps.length : 0,
        created_at: s.created_at, updated_at: s.updated_at,
      })),
      email: emailApi.emailApiStatus(),
      runs: createSites.listRuns(30),
      managers: createSites.managerReport(50),
      // Ready Stock: ginti + list (password masked) + diya hisaab.
      stock: {
        counts: createSites.stockCounts(),
        list: createSites.listStock(null, 50),
        given: createSites.stockGivenHistory(30),
      },
    };
  }
  api.get('/create', (req, res) => res.json(createPayload()));
  api.post('/create/toggles', (req, res) => {
    const body = req.body || {};
    let changed = false;
    if (typeof body.form_fill_on === 'boolean') { createSites.setFormFillOn(body.form_fill_on); changed = true; }
    if (typeof body.auto_create_on === 'boolean') { createSites.setAutoCreateOn(body.auto_create_on); changed = true; }
    if (typeof body.privacy_on === 'boolean') {
      const r = privacy.setPrivacyOn(body.privacy_on);
      if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
      changed = true;
    }
    if (!changed) return res.status(400).json({ ok: false, error: 'Koi toggle bheja hi nahi.' });
    console.log(`[admin-web] mode toggles: formFill=${createSites.formFillOn()} autoCreate=${createSites.autoCreateOn()} privacy=${privacy.privacyOn()}`);
    return res.json(createPayload());
  });
  api.post('/create/sites', (req, res) => {
    const name = String((req.body && req.body.name) || '').trim();
    const url = String((req.body && req.body.url) || '').trim();
    if (!name || name.length > 60) return res.status(400).json({ ok: false, error: 'Site ka naam dalo (60 character tak).' });
    if (!/^https?:\/\/.+/.test(url)) return res.status(400).json({ ok: false, error: 'Sahi signup link dalo (https:// se shuru).' });
    let site;
    try {
      site = createSites.addSite({ name, url, createdBy: null });
    } catch (e) {
      return res.status(400).json({ ok: false, error: privacy.issueMessage(e && e.message, 'LOCK-423') });
    }
    // Log me site naam/link kabhi nahi (privacy encryption).
    console.log(`[admin-web] create site added: Site-${site.id} (details encrypted, setup Telegram se hoga)`);
    return res.json({ ...createPayload(), site: { id: site.id, name: createSites.displayName(site, 'admin') } });
  });
  api.post('/create/sites/:id/active', (req, res) => {
    if (typeof (req.body && req.body.active) !== 'boolean') {
      return res.status(400).json({ ok: false, error: 'active: true/false bhejo.' });
    }
    const site = createSites.setSiteActive(Number(req.params.id), req.body.active);
    if (!site) return res.status(404).json({ ok: false, error: 'Site nahi mili.' });
    return res.json(createPayload());
  });
  api.delete('/create/sites/:id', (req, res) => {
    if (!createSites.deleteSite(Number(req.params.id))) {
      return res.status(404).json({ ok: false, error: 'Site nahi mili.' });
    }
    return res.json(createPayload());
  });
  api.post('/create/email', (req, res) => {
    const body = req.body || {};
    const base = String(body.email_api_base || '').trim();
    const key = String(body.email_api_key || '').trim();
    const newPath = String(body.email_api_new_path || '').trim();
    const codePath = String(body.email_api_code_path || '').trim();
    const auth = String(body.email_api_auth || '').trim().toLowerCase();
    if (base && !/^https?:\/\/.+/.test(base)) return res.status(400).json({ ok: false, error: 'Email API base URL sahi nahi hai (http:// ya https:// se shuru ho).' });
    if (key && key.length < 8) return res.status(400).json({ ok: false, error: 'Email API key bahut chhoti lagti hai — poori key dalo.' });
    if (newPath && !newPath.startsWith('/')) return res.status(400).json({ ok: false, error: 'Email endpoint / se shuru hona chahiye.' });
    if (codePath && !codePath.startsWith('/')) return res.status(400).json({ ok: false, error: 'Code endpoint / se shuru hona chahiye.' });
    if (auth && !['x-api-key', 'bearer', 'none'].includes(auth)) return res.status(400).json({ ok: false, error: 'Key tareeka galat hai (x-api-key / bearer / none).' });
    if (!base && !key && !newPath && !codePath && !auth) return res.status(400).json({ ok: false, error: 'Kuch change karne ko dala hi nahi.' });
    if (base) config.set('EMAIL_API_BASE', base.replace(/\/+$/, ''));
    if (key) config.set('EMAIL_API_KEY', key);
    if (newPath) config.set('EMAIL_API_NEW_PATH', newPath);
    if (codePath) config.set('EMAIL_API_CODE_PATH', codePath);
    if (auth) config.set('EMAIL_API_AUTH', auth);
    console.log('[admin-web] email API settings updated from web panel (key masked)');
    return res.json(createPayload());
  });
  // Privacy Encryption: passphrase set/unlock/lock/badlo. Passphrase
  // jawab ya log me kabhi nahi jata.
  api.post('/create/privacy', (req, res) => {
    const body = req.body || {};
    const action = String(body.action || '');
    let r;
    if (action === 'set') r = privacy.setPassphrase(String(body.passphrase || ''));
    else if (action === 'unlock') r = privacy.unlock(String(body.passphrase || ''));
    else if (action === 'lock') r = privacy.lock();
    else if (action === 'change') {
      r = privacy.changePassphrase(String(body.old_passphrase || ''), String(body.new_passphrase || ''));
    } else {
      return res.status(400).json({ ok: false, error: 'action galat hai (set/unlock/lock/change).' });
    }
    if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
    console.log(`[admin-web] privacy ${action} ho gaya (on=${privacy.privacyOn()} unlocked=${privacy.isUnlocked()})`);
    return res.json(createPayload());
  });
  api.post('/create/email/test', async (req, res) => {
    const r = await emailApi.testEmailApi();
    return res.json(r);
  });
  // Ready Stock haath se bharna (website se). Bot se bana kar bharna
  // Telegram /admin se hota hai (page dekh kar sawal poochhne pad sakte
  // hain). Password yahan se aakar encrypted stock me jata hai, jawab
  // me kabhi wapas nahi aata.
  api.post('/create/stock/add', (req, res) => {
    const siteId = Number(req.body && req.body.site_id);
    const site = createSites.getSite(siteId);
    if (!site) return res.status(404).json({ ok: false, error: 'Site nahi mili.' });
    const text = String((req.body && req.body.accounts) || '');
    let added = 0;
    let skipped = 0;
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split('|').map((p) => p.trim());
      let username = null; let email = null; let password = null;
      if (parts.length >= 3) {
        [username, email] = parts;
        password = parts.slice(2).join('|').trim();
      } else if (parts.length === 2) {
        if (parts[0].includes('@')) email = parts[0]; else username = parts[0];
        password = parts[1];
      }
      if (!password || (!username && !email)) { skipped++; continue; }
      createSites.addStock(site.id, { username, email, password, source: 'manual', createdBy: null });
      added++;
    }
    if (!added) {
      return res.status(400).json({ ok: false, error: 'Koi account nahi dala. Format: username | email | password (har line me ek).' });
    }
    console.log(`[admin-web] stock manual add: ${added} account Site-${site.id} me (password masked)`);
    return res.json({ ...createPayload(), added, skipped });
  });
  api.post('/create/stock/clear', (req, res) => {
    const siteId = Number(req.body && req.body.site_id);
    const site = createSites.getSite(siteId);
    if (!site) return res.status(404).json({ ok: false, error: 'Site nahi mili.' });
    const removed = createSites.clearStock(site.id);
    console.log(`[admin-web] stock clear: Site-${site.id} se ${removed} account mite`);
    return res.json({ ...createPayload(), removed });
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
