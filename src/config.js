// Central config (2026-12-15, one-click deploy + setup wizard).
//
// Values come from the DB settings table first (set via the setup wizard
// or the in-bot admin Keys section), falling back to environment
// variables (.env). This lets a fresh deployment be configured entirely
// from the browser/bot with no file editing, while existing .env-based
// deployments keep working unchanged.
//
// Keys: BOT_TOKEN, ADMIN_TELEGRAM_ID, ARKOSE_CAPTCHA_KEY,
// ARKOSE_PROXY_KEY, CAPTCHA_API_KEY, ADMIN_PASSWORD.
const db = require('./db');

const cache = new Map();
const CACHE_MS = 5000;

function get(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  let value = '';
  try {
    value = db.getSetting(`config:${key}`, '') || '';
  } catch (_) {}
  if (!value) value = process.env[key] || '';
  value = String(value).trim();
  cache.set(key, { at: Date.now(), value });
  return value;
}

function set(key, value) {
  db.setSetting(`config:${key}`, String(value || '').trim());
  cache.delete(key);
}

function isConfigured() {
  return Boolean(get('BOT_TOKEN'));
}

function adminId() {
  return get('ADMIN_TELEGRAM_ID') || '6769498003';
}

function mask(value) {
  const v = String(value || '');
  if (!v) return 'not set';
  if (v.length <= 8) return '••••';
  return `${v.slice(0, 4)}••••${v.slice(-4)}`;
}

module.exports = { get, set, isConfigured, adminId, mask };
