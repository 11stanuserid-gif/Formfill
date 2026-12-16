// License system (2026-12-16) — Smart Bot (@Valtessa_bot) ke license
// pattern par, FormFill ke hisaab se.
//
// Admin license key banata hai: kitne din validity + kitne points.
// User /redeem se key lagata hai — points turant judte hain, validity
// users.license_until me badh jati hai (purani validity bachi ho to
// uske aage judti hai). Key ek baar hi redeem hoti hai.
//
// License Required toggle (settings 'license_required', default OFF):
// OFF = sab pehle jaisa, bina license ke bhi run hoga.
// ON  = bina valid license wale user ka run rukega, saaf message aayega.
// Admin hamesha exempt hai (check bot/index.js me hota hai).
// License expire hone par points NAHI katte — sirf required mode me
// run rukta hai, nayi key lagate hi phir chal padta hai.
const crypto = require('crypto');
const db = require('./db');

const MAX_DAYS = 3650;
const MAX_POINTS = 100000;

function licenseRequired() {
  return db.getSetting('license_required', '0') === '1';
}
function setLicenseRequired(on) {
  db.setSetting('license_required', on ? '1' : '0');
  return licenseRequired();
}

// User ka license abhi valid hai ya nahi. license_until ISO datetime hai.
function hasValidLicense(userId, now = new Date()) {
  const u = db.getUser(userId);
  if (!u || !u.license_until) return false;
  return new Date(u.license_until).getTime() > now.getTime();
}

// Run rokna hai ya nahi (admin exempt caller check karta hai).
// reason: 'none' (kabhi license nahi) | 'expired' (tha, khatm ho gaya)
function runBlocked(userId, now = new Date()) {
  if (!licenseRequired()) return { blocked: false };
  const u = db.getUser(userId);
  if (u && u.license_until && new Date(u.license_until).getTime() > now.getTime()) {
    return { blocked: false, until: u.license_until };
  }
  return {
    blocked: true,
    reason: u && u.license_until ? 'expired' : 'none',
    until: u ? u.license_until : null,
  };
}

function createLicense(days, points) {
  const d = Math.round(Number(days));
  const p = Math.round(Number(points));
  if (!Number.isFinite(d) || d < 1 || d > MAX_DAYS) {
    return { ok: false, error: `Din 1 se ${MAX_DAYS} ke beech rakho.` };
  }
  if (!Number.isFinite(p) || p < 0 || p > MAX_POINTS) {
    return { ok: false, error: `Points 0 se ${MAX_POINTS} ke beech rakho.` };
  }
  const part = () => crypto.randomBytes(2).toString('hex').toUpperCase();
  for (let i = 0; i < 10; i++) {
    const key = `FF-${part()}-${part()}-${part()}`;
    try {
      const r = db.getDb().prepare('INSERT INTO licenses (key, days, points) VALUES (?, ?, ?)')
        .run(key, d, p);
      return { ok: true, key, days: d, points: p, id: r.lastInsertRowid };
    } catch (e) {
      if (!/UNIQUE/i.test(String(e && e.message))) throw e;
      // key takra gayi (bahut kam chance) — nayi banao
    }
  }
  return { ok: false, error: 'Key nahi ban payi, dobara try karo.' };
}

// Key redeem karo. reason: 'not_found' | 'used' | 'revoked' | 'no_user'
// Galat/used/revoked par koi points nahi judte, kuch change nahi hota.
function redeemLicense(userId, rawKey, now = new Date()) {
  const key = String(rawKey || '').trim().toUpperCase();
  if (!key) return { ok: false, reason: 'not_found' };
  const d = db.getDb();
  d.exec('BEGIN IMMEDIATE');
  try {
    const lic = d.prepare('SELECT * FROM licenses WHERE key = ?').get(key);
    if (!lic) { d.exec('ROLLBACK'); return { ok: false, reason: 'not_found' }; }
    if (lic.revoked) { d.exec('ROLLBACK'); return { ok: false, reason: 'revoked' }; }
    if (lic.redeemed_by) { d.exec('ROLLBACK'); return { ok: false, reason: 'used' }; }
    const me = db.getUser(userId);
    if (!me) { d.exec('ROLLBACK'); return { ok: false, reason: 'no_user' }; }
    const base = me.license_until && new Date(me.license_until) > now
      ? new Date(me.license_until) : now;
    const until = new Date(base.getTime() + lic.days * 24 * 60 * 60 * 1000);
    const untilIso = until.toISOString();
    d.prepare("UPDATE licenses SET redeemed_by = ?, redeemed_at = datetime('now'), expires_at = ? WHERE id = ?")
      .run(userId, untilIso, lic.id);
    d.prepare('UPDATE users SET license_until = ?, points = COALESCE(points, 0) + ? WHERE telegram_id = ?')
      .run(untilIso, lic.points, userId);
    d.exec('COMMIT');
    const after = db.getUser(userId);
    return {
      ok: true, key, days: lic.days, points: lic.points,
      until: untilIso, untilDate: untilIso.slice(0, 10),
      balance: after ? after.points : null,
    };
  } catch (e) {
    try { d.exec('ROLLBACK'); } catch (_) {}
    throw e;
  }
}

function listLicenses(limit = 50) {
  return db.getDb().prepare(
    `SELECT l.*, u.username AS redeemed_username, u.first_name AS redeemed_name
     FROM licenses l LEFT JOIN users u ON u.telegram_id = l.redeemed_by
     ORDER BY l.id DESC LIMIT ?`
  ).all(Math.min(500, Math.max(1, Number(limit) || 50)));
}

function getLicense(rawKey) {
  const key = String(rawKey || '').trim().toUpperCase();
  return db.getDb().prepare('SELECT * FROM licenses WHERE key = ?').get(key) || null;
}

// Key revoke karo. Unused key band ho jati hai. Use hui key revoke karne
// par us user ka license bhi khatm ho jata hai (agar uski validity isi
// key se aayi thi) — points phir bhi nahi katte.
function revokeLicense(rawKey) {
  const key = String(rawKey || '').trim().toUpperCase();
  const lic = getLicense(key);
  if (!lic) return { ok: false, reason: 'not_found' };
  if (lic.revoked) return { ok: false, reason: 'already_revoked' };
  const d = db.getDb();
  d.prepare('UPDATE licenses SET revoked = 1 WHERE id = ?').run(lic.id);
  let userLicenseCleared = false;
  if (lic.redeemed_by && lic.expires_at) {
    const u = db.getUser(lic.redeemed_by);
    if (u && u.license_until === lic.expires_at) {
      d.prepare('UPDATE users SET license_until = NULL WHERE telegram_id = ?').run(lic.redeemed_by);
      userLicenseCleared = true;
    }
  }
  return { ok: true, key, wasRedeemed: Boolean(lic.redeemed_by), redeemedBy: lic.redeemed_by, userLicenseCleared };
}

function licenseStats() {
  const d = db.getDb();
  const total = d.prepare('SELECT COUNT(*) c FROM licenses').get().c;
  const used = d.prepare('SELECT COUNT(*) c FROM licenses WHERE redeemed_by IS NOT NULL AND revoked = 0').get().c;
  const revoked = d.prepare('SELECT COUNT(*) c FROM licenses WHERE revoked = 1').get().c;
  const activeUsers = d.prepare(
    "SELECT COUNT(*) c FROM users WHERE license_until IS NOT NULL AND license_until > ?"
  ).get(new Date().toISOString()).c;
  return { total, used, revoked, unused: total - used - revoked, activeUsers, required: licenseRequired() };
}

module.exports = {
  licenseRequired, setLicenseRequired, hasValidLicense, runBlocked,
  createLicense, redeemLicense, listLicenses, getLicense, revokeLicense,
  licenseStats, MAX_DAYS, MAX_POINTS,
};
