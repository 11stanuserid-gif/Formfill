// SQLite storage for formfill-bot (Node 24 built-in node:sqlite, no extra dep).
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'formfill.db');

let db = null;

function getDb() {
  if (db) return db;
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  // Mita hua plain text DB file me bacha na rahe (privacy encryption).
  db.exec('PRAGMA secure_delete = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS forms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      form_url TEXT NOT NULL,
      otp_url TEXT,
      otp_request_url TEXT,
      otp_verify_url TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS names (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      full_name TEXT NOT NULL,
      gender TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_names_full ON names(full_name);
    CREATE TABLE IF NOT EXISTS users (
      telegram_id INTEGER PRIMARY KEY,
      username TEXT,
      first_name TEXT,
      phone TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_telegram_id INTEGER NOT NULL,
      form_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'filling',
      name_used TEXT,
      email_used TEXT,
      phone TEXT,
      result_text TEXT,
      screenshot_path TEXT,
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS licenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      days INTEGER NOT NULL DEFAULT 0,
      points INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      redeemed_by INTEGER,
      redeemed_at TEXT,
      expires_at TEXT,
      revoked INTEGER NOT NULL DEFAULT 0
    );
  `);
  // Migration: OTP request/verify endpoint columns (added 2026-12-09).
  // The old otp_url column stays for compatibility — never dropped.
  const cols = db.prepare('PRAGMA table_info(forms)').all().map((c) => c.name);
  if (!cols.includes('otp_request_url')) db.exec('ALTER TABLE forms ADD COLUMN otp_request_url TEXT;');
  if (!cols.includes('otp_verify_url')) db.exec('ALTER TABLE forms ADD COLUMN otp_verify_url TEXT;');
  // Migration: referral + points system (added 2026-12-10).
  // points: 1 point = 1 OTP request (form fill). New users start with 3
  // free points. referred_by: telegram_id of the user who referred this
  // user (NULL if none). referral_credited: 1 once the referrer has been
  // paid 5 points for this user's first successful OTP. referrals_count:
  // how many referred users completed their first form.
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!userCols.includes('points')) db.exec('ALTER TABLE users ADD COLUMN points INTEGER NOT NULL DEFAULT 3;');
  if (!userCols.includes('referred_by')) db.exec('ALTER TABLE users ADD COLUMN referred_by INTEGER;');
  if (!userCols.includes('referral_credited')) db.exec('ALTER TABLE users ADD COLUMN referral_credited INTEGER NOT NULL DEFAULT 0;');
  if (!userCols.includes('referrals_count')) db.exec('ALTER TABLE users ADD COLUMN referrals_count INTEGER NOT NULL DEFAULT 0;');
  // Daily bonus (added 2026-12-10): last_daily is the YYYY-MM-DD (Asia/Kolkata)
  // the user last claimed their +1 daily point.
  if (!userCols.includes('last_daily')) db.exec('ALTER TABLE users ADD COLUMN last_daily TEXT;');
  // Channel-join gate (added 2026-12-10): gate_passed = 1 once the user has
  // seen the join prompt and passed it (verified joined, or tapped "I Joined"
  // while the bot could not verify yet). New users see the join prompt FIRST,
  // before the welcome message.
  if (!userCols.includes('gate_passed')) db.exec('ALTER TABLE users ADD COLUMN gate_passed INTEGER NOT NULL DEFAULT 0;');
  // Admin block (added 2026-12-10): blocked = 1 means the admin blocked the
  // user — they cannot use the bot at all (no forms, no OTP). Set/unset from
  // the admin panel (in-bot or web). Never blocks the admin themself.
  if (!userCols.includes('blocked')) db.exec('ALTER TABLE users ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0;');
  // Per-user proxy (added 2026-12-10): proxy = the user's own proxy
  // (e.g. "host:port" or "host:port:user:pass"), used ONLY for that
  // user's own requests — never for any other user. NULL = use the
  // shared pool / AeonProxy fallback. Set via the "Set Proxy" button.
  if (!userCols.includes('proxy')) db.exec('ALTER TABLE users ADD COLUMN proxy TEXT;');
  if (!userCols.includes('language')) db.exec("ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT 'en';");
  // Daily streak (added 2026-12-15): consecutive-day bonus claims.
  if (!userCols.includes('daily_streak')) db.exec('ALTER TABLE users ADD COLUMN daily_streak INTEGER NOT NULL DEFAULT 0;');
  // License system (added 2026-12-16): license_until = ISO datetime tak
  // user ka license valid hai (NULL = kabhi license nahi liya). License
  // Required toggle OFF (default) par iska koi asar nahi — sab pehle
  // jaisa chalta hai. Logic src/license.js me hai.
  if (!userCols.includes('license_until')) db.exec('ALTER TABLE users ADD COLUMN license_until TEXT;');
  // Win tracking (added 2026-12-10): win = 1 when the site's verify response
  // for this order was a win (a reward code was returned), 0 for a loss,
  // NULL when the order never reached verify. Powers the "Score: X Wins /
  // Y Claims" line in the professional result message.
  const orderCols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  if (!orderCols.includes('win')) db.exec('ALTER TABLE orders ADD COLUMN win INTEGER;');
  // Route tracking (added 2026-12-15): route = 'proxy' (Arkose Telangana
  // proxy API) or 'browser' (Chromium + free pool / user proxy). Powers
  // admin stats on which path serves jobs.
  if (!orderCols.includes('route')) db.exec('ALTER TABLE orders ADD COLUMN route TEXT;');
  return db;
}

function randomName() {
  const d = getDb();
  const row = d.prepare('SELECT * FROM names ORDER BY RANDOM() LIMIT 1').get();
  return row || null;
}

function countNames() {
  return getDb().prepare('SELECT COUNT(*) AS c FROM names').get().c;
}

function insertNames(records) {
  const d = getDb();
  const stmt = d.prepare('INSERT INTO names (first_name, last_name, full_name, gender) VALUES (?, ?, ?, ?)');
  let n = 0;
  d.exec('BEGIN');
  try {
    for (const r of records) {
      stmt.run(r.first_name, r.last_name, r.full_name, r.gender || null);
      n++;
    }
    d.exec('COMMIT');
  } catch (e) {
    try { d.exec('ROLLBACK'); } catch (_) { /* already rolled back */ }
    throw e;
  }
  return n;
}

function listNames({ search = '', limit = 50, offset = 0 } = {}) {
  const d = getDb();
  const q = search ? `%${search}%` : '%';
  const rows = d.prepare(
    'SELECT * FROM names WHERE full_name LIKE ? OR first_name LIKE ? OR last_name LIKE ? ORDER BY id LIMIT ? OFFSET ?'
  ).all(q, q, q, limit, offset);
  const total = d.prepare(
    'SELECT COUNT(*) AS c FROM names WHERE full_name LIKE ? OR first_name LIKE ? OR last_name LIKE ?'
  ).get(q, q, q).c;
  return { rows, total };
}

function upsertUser({ telegram_id, username, first_name, phone }) {
  const d = getDb();
  d.prepare(
    `INSERT INTO users (telegram_id, username, first_name, phone)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(telegram_id) DO UPDATE SET
       username = excluded.username,
       first_name = excluded.first_name,
       phone = COALESCE(excluded.phone, users.phone)`
  ).run(telegram_id, username || null, first_name || null, phone || null);
}

// --- Referral + points system (2026-12-10) --------------------------------
// 1 point = 1 OTP request (form fill). New users start with 3 free points.
// A successful referral (referred user completes their first OTP) pays the
// referrer 5 points. The bot owner/admin is exempt from points.
function getUser(telegram_id) {
  return getDb().prepare('SELECT * FROM users WHERE telegram_id = ?').get(telegram_id) || null;
}

function getPoints(telegram_id) {
  const u = getUser(telegram_id);
  return u ? (u.points || 0) : 0;
}

function addPoints(telegram_id, delta) {
  getDb().prepare('UPDATE users SET points = MAX(0, COALESCE(points, 0) + ?) WHERE telegram_id = ?').run(delta, telegram_id);
}

// Per-user proxy (2026-12-10): store the user's own proxy string
// ("host:port" or "host:port:user:pass"). Pass null/'' to clear it.
// The proxy is used ONLY for that user's own requests.
function setUserProxy(telegram_id, proxyStr) {
  getDb().prepare('UPDATE users SET proxy = ? WHERE telegram_id = ?').run(proxyStr ? String(proxyStr) : null, telegram_id);
}

// --- Admin block (2026-12-10) --------------------------------------------
// Blocked users cannot use the bot at all. The admin themself can never be
// blocked (setBlocked refuses the admin ID).
function isBlocked(telegram_id) {
  const u = getUser(telegram_id);
  return Boolean(u && u.blocked);
}

function setBlocked(telegram_id, blocked, adminId) {
  if (adminId && Number(telegram_id) === Number(adminId)) return false;
  getDb().prepare('UPDATE users SET blocked = ? WHERE telegram_id = ?').run(blocked ? 1 : 0, telegram_id);
  return true;
}

// Record who referred this user (only once, never self-referral, only if
// the referrer actually exists). Returns true if recorded.
function setReferredBy(telegram_id, referrerId) {
  const d = getDb();
  if (!referrerId || Number(referrerId) === Number(telegram_id)) return false;
  const referrer = getUser(referrerId);
  if (!referrer) return false;
  const me = getUser(telegram_id);
  if (me && me.referred_by) return false; // already has a referrer
  d.prepare('UPDATE users SET referred_by = ? WHERE telegram_id = ?').run(Number(referrerId), telegram_id);
  return true;
}

// Pay the referrer 5 points for this user's first successful OTP.
// Only once per referred user (referral_credited flag). Returns the
// referrer's telegram_id if paid, else null.
function creditReferrerForFirstOtp(telegram_id) {
  const d = getDb();
  const me = getUser(telegram_id);
  if (!me || !me.referred_by || me.referral_credited) return null;
  const referrerId = me.referred_by;
  d.prepare('UPDATE users SET points = COALESCE(points, 0) + 5, referrals_count = COALESCE(referrals_count, 0) + 1 WHERE telegram_id = ?').run(referrerId);
  d.prepare('UPDATE users SET referral_credited = 1 WHERE telegram_id = ?').run(telegram_id);
  return referrerId;
}

function createOrder({ user_telegram_id, form_id, name_used, email_used, phone }) {
  const d = getDb();
  const r = d.prepare(
    `INSERT INTO orders (user_telegram_id, form_id, status, name_used, email_used, phone)
     VALUES (?, ?, 'filling', ?, ?, ?)`
  ).run(user_telegram_id, form_id, name_used || null, email_used || null, phone || null);
  return r.lastInsertRowid;
}

function updateOrder(id, fields) {
  const d = getDb();
  const allowed = ['status', 'name_used', 'email_used', 'phone', 'result_text', 'screenshot_path', 'error', 'win'];
  const sets = [];
  const vals = [];
  for (const k of allowed) {
    if (fields[k] !== undefined) { sets.push(`${k} = ?`); vals.push(fields[k]); }
  }
  if (!sets.length) return;
  sets.push(`updated_at = datetime('now')`);
  d.prepare(`UPDATE orders SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
}

// Site-wide score for the professional result message: total successful
// claims and how many of them were wins. Counts only orders that reached
// a verify result (status 'success'); win is 1 for a win, 0 for a loss.
function getScoreStats() {
  const d = getDb();
  const claims = d.prepare(`SELECT COUNT(*) c FROM orders WHERE status = 'success'`).get().c;
  const wins = d.prepare(`SELECT COUNT(*) c FROM orders WHERE status = 'success' AND win = 1`).get().c;
  return { wins: wins || 0, claims: claims || 0 };
}

// Backfill win for old successful orders whose result_text already says
// whether they won (old format "Congratulations" / new format "YOU WON").
// Runs once at startup; only touches rows with win NULL.
function backfillWins() {
  const d = getDb();
  d.prepare(`UPDATE orders SET win = 1 WHERE status = 'success' AND win IS NULL AND result_text LIKE '%CONGRATULATIONS%'`).run();
  d.prepare(`UPDATE orders SET win = 1 WHERE status = 'success' AND win IS NULL AND result_text LIKE '%Congratulations%'`).run();
  d.prepare(`UPDATE orders SET win = 0 WHERE status = 'success' AND win IS NULL`).run();
}

function getOrder(id) {
  return getDb().prepare('SELECT * FROM orders WHERE id = ?').get(id);
}

function getForm(id) {
  return getDb().prepare('SELECT * FROM forms WHERE id = ?').get(id);
}

function addForm({ name, form_url, otp_url, otp_request_url, otp_verify_url }) {
  const r = getDb().prepare(
    'INSERT INTO forms (name, form_url, otp_url, otp_request_url, otp_verify_url) VALUES (?, ?, ?, ?, ?)'
  ).run(name, form_url, otp_url || null, otp_request_url || null, otp_verify_url || null);
  return r.lastInsertRowid;
}

function updateForm(id, fields) {
  const d = getDb();
  const allowed = ['name', 'form_url', 'otp_url', 'otp_request_url', 'otp_verify_url', 'active'];
  const sets = [];
  const vals = [];
  for (const k of allowed) {
    if (fields[k] !== undefined) { sets.push(`${k} = ?`); vals.push(fields[k]); }
  }
  if (!sets.length) return;
  d.prepare(`UPDATE forms SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
}

function deleteForm(id) {
  getDb().prepare('DELETE FROM forms WHERE id = ?').run(id);
}

function listOrders(limit = 10) {
  // LEFT JOIN: form may have been deleted after the order was placed.
  return getDb().prepare(
    `SELECT o.*, f.name AS form_name FROM orders o
     LEFT JOIN forms f ON f.id = o.form_id
     ORDER BY o.id DESC LIMIT ?`
  ).all(limit);
}

// Attempts for one phone in the last 24h (rolling window). The site's
// T&Cs cap a number at 3 registrations per day — the cap appears to count
// ATTEMPTS (not just successes), so count every order row for the phone,
// whatever its status. Used before starting a job to refuse a 4th attempt
// instead of burning a point + a SolveGate solve on a doomed retry.
function countPhoneAttemptsLast24h(phone) {
  const row = getDb().prepare(
    `SELECT COUNT(*) c FROM orders WHERE phone = ? AND created_at >= datetime('now', '-24 hours')`
  ).get(String(phone));
  return row ? row.c : 0;
}

function listAllUserIds() {
  return getDb().prepare('SELECT telegram_id FROM users').all().map((r) => r.telegram_id);
}

function listUsers(limit = 10) {
  return getDb().prepare(
    'SELECT * FROM users ORDER BY rowid DESC LIMIT ?'
  ).all(limit);
}

function listForms(activeOnly = false) {
  const d = getDb();
  return activeOnly
    ? d.prepare('SELECT * FROM forms WHERE active = 1 ORDER BY id').all()
    : d.prepare('SELECT * FROM forms ORDER BY id').all();
}

function getStats() {
  const d = getDb();
  const s = {};
  s.totalForms = d.prepare('SELECT COUNT(*) c FROM forms').get().c;
  s.activeForms = d.prepare('SELECT COUNT(*) c FROM forms WHERE active = 1').get().c;
  s.totalOrders = d.prepare('SELECT COUNT(*) c FROM orders').get().c;
  s.successOrders = d.prepare("SELECT COUNT(*) c FROM orders WHERE status = 'success'").get().c;
  s.failedOrders = d.prepare("SELECT COUNT(*) c FROM orders WHERE status = 'failed'").get().c;
  s.pendingOrders = d.prepare("SELECT COUNT(*) c FROM orders WHERE status IN ('filling','waiting_otp')").get().c;
  s.totalUsers = d.prepare('SELECT COUNT(*) c FROM users').get().c;
  s.totalNames = d.prepare('SELECT COUNT(*) c FROM names').get().c;
  s.successRate = s.totalOrders ? Math.round((s.successOrders / s.totalOrders) * 100) : 0;
  s.totalWins = d.prepare('SELECT COUNT(*) c FROM orders WHERE win = 1').get().c;
  s.todayOrders = d.prepare("SELECT COUNT(*) c FROM orders WHERE date(created_at) = date('now')").get().c;
  s.todaySuccess = d.prepare("SELECT COUNT(*) c FROM orders WHERE status = 'success' AND date(created_at) = date('now')").get().c;
  s.proxyRouteOrders = d.prepare("SELECT COUNT(*) c FROM orders WHERE route = 'proxy'").get().c;
  s.browserRouteOrders = d.prepare("SELECT COUNT(*) c FROM orders WHERE route = 'browser'").get().c;
  s.proxyRouteSuccess = d.prepare("SELECT COUNT(*) c FROM orders WHERE route = 'proxy' AND status = 'success'").get().c;
  s.browserRouteSuccess = d.prepare("SELECT COUNT(*) c FROM orders WHERE route = 'browser' AND status = 'success'").get().c;
  return s;
}

// Batch codes (2026-12-15): managed from the admin panel, stored as JSON
// in settings. Falls back to the two original pack codes.
const DEFAULT_BATCH_CODES = ['KKD2LS01261026', 'KKD2LS05031126'];
function getBatchCodes() {
  try {
    const raw = getSetting('batch_codes', null);
    if (raw) {
      const list = JSON.parse(raw);
      if (Array.isArray(list) && list.length) return list.filter((c) => typeof c === 'string' && c.trim());
    }
  } catch (_) {}
  return DEFAULT_BATCH_CODES.slice();
}
function setBatchCodes(list) {
  setSetting('batch_codes', JSON.stringify(list));
}
function countUserOrdersToday(telegramId) {
  return getDb().prepare(
    "SELECT COUNT(*) c FROM orders WHERE user_telegram_id = ? AND date(created_at) = date('now')"
  ).get(telegramId).c;
}

function getSetting(key, fallback = null) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  getDb().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

module.exports = {
  getDb, DB_PATH, randomName, countNames, insertNames, listNames,
  upsertUser, getUser, getPoints, addPoints, setUserProxy, setReferredBy, creditReferrerForFirstOtp,
  isBlocked, setBlocked,
  createOrder, updateOrder, getOrder, getForm, listForms,
  addForm, updateForm, deleteForm, listOrders, listUsers, listAllUserIds, countPhoneAttemptsLast24h,
  getStats, getSetting, setSetting, getScoreStats, backfillWins,
  getBatchCodes, setBatchCodes, countUserOrdersToday,
};
