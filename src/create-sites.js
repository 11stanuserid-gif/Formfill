// Auto Create Account mode (2026-12-16, Arbaz ki design — Smart Bot merge).
//
// Ek hi bot (@GoldDrop2026bot), do mode:
//   Form Fill          — purana Gold Drop wala (default ON)
//   Auto Create Account — naya (default OFF, admin ON kare tab button dikhe)
//
// Har site ka setup sirf admin ek martaba karta hai: link deta hai, bot
// page dekh kar ek-ek cheez mangta hai, kaunsa button dabana hai admin
// chunta hai. Poora flow yahan save ho jata hai (create_sites.flow_json).
// Agli baar bot wahi flow bina poochhe dohraata hai — naam/DOB/username/
// password khud banata hai, email Email API se khud leta hai aur OTP/code
// bhi wahi se padhta hai (src/email-api.js).
const crypto = require('crypto');
const db = require('./db');
const privacy = require('./privacy');
const { normalizeUrl } = require('./create-url');

function ensureTables() {
  db.getDb().exec(`
    CREATE TABLE IF NOT EXISTS create_sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      flow_json TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS create_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id INTEGER,
      user_telegram_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      username TEXT,
      email TEXT,
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at TEXT
    );
  `);
  // Privacy Encryption (2026-12-17): site naam/URL/flow details_enc me
  // AES-256-GCM encrypted rehte hain (src/privacy.js). name/url column
  // me sirf masked placeholder (Site-<id> / •••) rehta hai, flow_json
  // khaali rehta hai — plain details DB me kahin nahi.
  const siteCols = db.getDb().prepare('PRAGMA table_info(create_sites)').all().map((c) => c.name);
  if (!siteCols.includes('details_enc')) db.getDb().exec('ALTER TABLE create_sites ADD COLUMN details_enc TEXT');
  if (!siteCols.includes('ready')) db.getDb().exec('ALTER TABLE create_sites ADD COLUMN ready INTEGER NOT NULL DEFAULT 0');
  migratePlainSites();
  // Bulk + manager tag (2026-12-17): purani DB me column jodo.
  const cols = db.getDb().prepare('PRAGMA table_info(create_runs)').all().map((c) => c.name);
  if (!cols.includes('manager')) db.getDb().exec('ALTER TABLE create_runs ADD COLUMN manager TEXT');
  if (!cols.includes('bulk_id')) db.getDb().exec('ALTER TABLE create_runs ADD COLUMN bulk_id TEXT');
  // Manual creation (2026-12-17): run ka mode — single | bulk | manual.
  if (!cols.includes('mode')) db.getDb().exec('ALTER TABLE create_runs ADD COLUMN mode TEXT');
  // Manual privacy (2026-12-17): manual username/email/name details_enc
  // me AES-256-GCM encrypted (privacy master/passphrase key), columns me
  // masked hi rehta hai. Password/OTP yahan kabhi save nahi hote.
  if (!cols.includes('details_enc')) db.getDb().exec('ALTER TABLE create_runs ADD COLUMN details_enc TEXT');
  migrateManualRuns();
  // Ready Account Stock (2026-12-17): pehle se bane account stock me
  // rehte hain, manager mange to turant milte hain. Password yahan
  // rakhna padta hai (baad me dena hai) — isliye AES-256-GCM se
  // encrypted rakha jata hai, plain kabhi nahi. Diya gaya account
  // status='given' ho jata hai aur dobara kisi ko nahi milta.
  db.getDb().exec(`
    CREATE TABLE IF NOT EXISTS create_stock (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id INTEGER NOT NULL,
      name TEXT,
      username TEXT,
      email TEXT,
      password_enc TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'auto',
      status TEXT NOT NULL DEFAULT 'available',
      given_to INTEGER,
      given_manager TEXT,
      given_at TEXT,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_create_stock_site_status
      ON create_stock(site_id, status);
  `);
}

// --- Stock password encryption ------------------------------------------
// Key DB settings me ek baar banti hai (random 32 byte). Password DB me
// sirf encrypted rehta hai; log/hisaab/report me kabhi nahi jata, admin
// list me masked dikhta hai, poora sirf lene wale ko milta hai.
function stockKey() {
  let hex = db.getSetting('stock_enc_key', '');
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) {
    hex = crypto.randomBytes(32).toString('hex');
    db.setSetting('stock_enc_key', hex);
  }
  return Buffer.from(hex, 'hex');
}

function encryptPassword(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', stockKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function decryptPassword(stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('stock password format galat hai');
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm', stockKey(), Buffer.from(parts[1], 'base64'));
  decipher.setAuthTag(Buffer.from(parts[2], 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(parts[3], 'base64')), decipher.final(),
  ]).toString('utf8');
}

function maskPassword() {
  return '••••••••';
}

// --- Mode toggles -------------------------------------------------------
// Form Fill default ON (production users na rukein), Auto Create default
// OFF (admin ON kare tabhi user panel me button dikhega).
function formFillOn() {
  return db.getSetting('mode_formfill_on', '1') !== '0';
}
function autoCreateOn() {
  return db.getSetting('mode_autocreate_on', '0') === '1';
}
function setFormFillOn(on) {
  db.setSetting('mode_formfill_on', on ? '1' : '0');
  return formFillOn();
}
function setAutoCreateOn(on) {
  db.setSetting('mode_autocreate_on', on ? '1' : '0');
  return autoCreateOn();
}

// --- Sites --------------------------------------------------------------
// Purani plain site details ko encrypt karke plain hata do. Passphrase
// set hone se pehle ye local key se hota hai; passphrase set hone ke
// baad nayi site pehle se encrypted save hoti hai, isliye yahan kuch
// bachta hi nahi. Locked halat me plain mile to chhuo mat (key nahi
// hai) — unlock ke baad agle ensureTables par ho jayega.
let plainMigrated = false;
function migratePlainSites() {
  if (plainMigrated) return;
  const d = db.getDb();
  const rows = d.prepare(
    `SELECT * FROM create_sites
     WHERE details_enc IS NULL AND (url LIKE 'http%' OR flow_json IS NOT NULL)`
  ).all();
  if (!rows.length) { plainMigrated = true; return; }
  if (!privacy.isUnlocked()) return; // unlock ke baad dobara try hoga
  const upd = d.prepare(
    `UPDATE create_sites
     SET name = ?, url = '•••', flow_json = NULL, details_enc = ?, ready = ?
     WHERE id = ?`);
  for (const row of rows) {
    let flow = null;
    try { flow = row.flow_json ? JSON.parse(row.flow_json) : null; } catch (_) { flow = null; }
    const ready = flow && Array.isArray(flow.steps) && flow.steps.length ? 1 : 0;
    upd.run(privacy.maskedName(row.id),
      privacy.encryptDetails({ name: row.name, url: row.url, flow }), ready, row.id);
  }
  plainMigrated = true;
  // Plain text DB file/WAL me bacha na rahe.
  try {
    d.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    d.exec('VACUUM;');
  } catch (_) {}
  console.log(`[privacy] ${rows.length} purani site details encrypted kar di, plain hata diya`);
}

// DB row -> site object. Details encrypted hain: unlock ho to asli
// naam/URL/flow milega, locked ho to sirf masked label (Site-<id>),
// URL ••• aur flow nahi — run tab tak nahi chal sakta.
function parseSite(row) {
  if (!row) return null;
  const details = row.details_enc ? privacy.decryptDetails(row.details_enc) : null;
  const locked = Boolean(row.details_enc && !details);
  const flow = details ? details.flow || null : null;
  return {
    id: row.id,
    name: details && details.name ? details.name : privacy.maskedName(row.id),
    url: details && details.url ? details.url : '•••',
    flow,
    // Kaam karne wala page-load rasta (direct/proxy/mobile) — details
    // ke saath encrypted hi rehta hai, plain column me kabhi nahi.
    route: details ? (details.route || (flow && flow.route) || null) : null,
    ready: Boolean(row.ready || (flow && Array.isArray(flow.steps) && flow.steps.length)),
    active: row.active,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    locked,
  };
}

// Dikhane wala naam: user apni chuni site ka asli naam dekh sakta hai.
// Admin panel/website/hisaab/log me Privacy Mode ON ho (ya locked ho)
// to sirf masked label dikhega.
function displayName(site, audience) {
  if (!site) return '(site delete)';
  if (audience === 'user' && !site.locked) return site.name;
  if (privacy.privacyOn() || site.locked) return privacy.maskedName(site.id);
  return site.name;
}

// Site id -> dikhane wala naam (hisaab/report ke liye).
function siteNameMap(audience) {
  const map = new Map();
  for (const s of listSites(false)) map.set(s.id, displayName(s, audience));
  return map;
}

function listSites(activeOnly = false) {
  ensureTables();
  const rows = activeOnly
    ? db.getDb().prepare('SELECT * FROM create_sites WHERE active = 1 ORDER BY id').all()
    : db.getDb().prepare('SELECT * FROM create_sites ORDER BY id').all();
  return rows.map(parseSite);
}

function getSite(id) {
  ensureTables();
  const row = db.getDb().prepare('SELECT * FROM create_sites WHERE id = ?').get(Number(id));
  return parseSite(row || null);
}

function addSite({ name, url, createdBy }) {
  ensureTables();
  // Details hamesha encrypted save hoti hain, Privacy Mode OFF ho tab
  // bhi. Locked ho to encryptDetails saaf error dega — plain save
  // karne ka koi rasta nahi hai.
  const enc = privacy.encryptDetails({
    name: String(name).trim(), url: normalizeUrl(url), flow: null,
  });
  const d = db.getDb();
  const r = d.prepare(
    "INSERT INTO create_sites (name, url, details_enc, ready, created_by) VALUES ('🔒 Site', '•••', ?, 0, ?)"
  ).run(enc, createdBy || null);
  d.prepare('UPDATE create_sites SET name = ? WHERE id = ?')
    .run(privacy.maskedName(r.lastInsertRowid), r.lastInsertRowid);
  return getSite(r.lastInsertRowid);
}

// Setup pura hone par flow save karo. Flow me admin ke diye password/OTP
// kabhi save nahi hote (engine source hi record karta hai, value nahi —
// sirf fixed text/select value rehti hai jo admin ne chuni thi).
function saveFlow(id, flow) {
  ensureTables();
  const site = getSite(id);
  if (!site) return null;
  if (site.locked) {
    throw new Error('🔒 Privacy locked hai — pehle admin passphrase de kar unlock karo, tabhi setup save hoga.');
  }
  const enc = privacy.encryptDetails({
    name: site.name, url: site.url, flow,
    route: (flow && flow.route) || site.route || null,
  });
  const ready = flow && Array.isArray(flow.steps) && flow.steps.length ? 1 : 0;
  db.getDb().prepare(
    `UPDATE create_sites
     SET name = ?, url = '•••', flow_json = NULL, details_enc = ?, ready = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(privacy.maskedName(site.id), enc, ready, Number(id));
  return getSite(id);
}

// Kaam karne wala rasta yaad rakho (encrypted details me) taaki agli
// baar bot seedha wahi rasta pehle try kare. Locked ho to chup-chaap
// chhod do — rasta yaad na rahe to bot phir se raste try kar lega.
function saveRoute(id, route) {
  ensureTables();
  if (!route || !/^(direct|proxy)-(desktop|mobile)$/.test(String(route))) return null;
  const site = getSite(id);
  if (!site || site.locked || site.route === route) return site;
  const enc = privacy.encryptDetails({
    name: site.name, url: site.url, flow: site.flow, route,
  });
  db.getDb().prepare(
    `UPDATE create_sites SET details_enc = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(enc, Number(id));
  return getSite(id);
}

function setSiteActive(id, active) {
  ensureTables();
  db.getDb().prepare(
    "UPDATE create_sites SET active = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(active ? 1 : 0, Number(id));
  return getSite(id);
}

function deleteSite(id) {
  ensureTables();
  const r = db.getDb().prepare('DELETE FROM create_sites WHERE id = ?').run(Number(id));
  return r.changes > 0;
}

// --- Manual run privacy -------------------------------------------------
// Purane manual run me username/email plain ho to encrypt karke columns
// masked kar do. Locked halat me plain phir bhi nahi chhodna — masked
// karke hata do (details wapas nahi milengi, suraksha pehle).
let manualMigrated = false;
function isMaskedValue(v) {
  return !v || String(v).includes('•');
}
function migrateManualRuns() {
  if (manualMigrated) return;
  const d = db.getDb();
  let rows;
  try {
    rows = d.prepare(
      `SELECT id, username, email, details_enc FROM create_runs
       WHERE mode = 'manual' AND (username IS NOT NULL OR email IS NOT NULL)`
    ).all().filter((r) => !isMaskedValue(r.username) || !isMaskedValue(r.email));
  } catch (_) { return; }
  if (!rows.length) { manualMigrated = true; return; }
  const upd = d.prepare(
    'UPDATE create_runs SET username = ?, email = ?, details_enc = ? WHERE id = ?');
  for (const r of rows) {
    let enc = r.details_enc || null;
    if (!enc && privacy.isUnlocked()) {
      try {
        enc = privacy.encryptDetails({
          username: isMaskedValue(r.username) ? null : r.username,
          email: isMaskedValue(r.email) ? null : r.email,
        });
      } catch (_) { enc = null; }
    }
    upd.run(privacy.maskUsername(r.username), privacy.maskEmail(r.email), enc, r.id);
  }
  manualMigrated = true;
  try {
    d.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    d.exec('VACUUM;');
  } catch (_) {}
  console.log(`[privacy] ${rows.length} purane manual run details encrypted/masked kar di`);
}

// Admin/website hisaab ke liye run row saaf karo: details_enc kabhi
// bahar nahi, manual username/email hamesha masked, error scrubbed.
function publicRun(r, names, urls, showUrl) {
  const manual = r.mode === 'manual';
  const { details_enc, ...rest } = r;
  return {
    ...rest,
    username: manual ? privacy.maskUsername(r.username) : r.username,
    email: manual ? privacy.maskEmail(r.email) : r.email,
    site_name: r.site_id ? (names.get(r.site_id) || privacy.maskedName(r.site_id)) : null,
    ...(urls ? { site_url: showUrl && r.site_id ? (urls.get(r.site_id) || null) : null } : {}),
    error: r.error
      ? (manual ? privacy.scrubSensitive(r.error) : privacy.scrub(r.error, null))
      : r.error,
  };
}

// --- Runs (admin hisaab: kisne kab kaunsi site par account banaya) ------
// Password DB me kabhi save nahi hota — result message me ek baar user ko
// milta hai, bas. Manual username/email/name encrypted + masked columns.
function startRun(siteId, userId, opts = {}) {
  ensureTables();
  const r = db.getDb().prepare(
    'INSERT INTO create_runs (site_id, user_telegram_id, manager, bulk_id, mode) VALUES (?, ?, ?, ?, ?)'
  ).run(siteId || null, userId,
    opts.manager ? String(opts.manager).slice(0, 60) : null,
    opts.bulkId ? String(opts.bulkId).slice(0, 40) : null,
    opts.mode ? String(opts.mode).slice(0, 20) : null);
  return r.lastInsertRowid;
}

function finishRun(id, { status, username, email, error, name, sensitiveValues } = {}) {
  ensureTables();
  const run = db.getDb().prepare(
    'SELECT site_id, mode FROM create_runs WHERE id = ?').get(Number(id));
  const manual = run && run.mode === 'manual';
  // Error me site naam/URL/details aa sakte hain — hisaab me plain kabhi
  // save nahi hoga. Manual par exact details + pattern scrub, baaki par
  // site scrub. Issue code wala saaf message hi rakho jahan ho sake.
  let cleanError = null;
  if (error) {
    const site = run && run.site_id ? getSite(run.site_id) : null;
    const values = [...(sensitiveValues || []), username, email, name].filter(Boolean);
    cleanError = manual
      ? privacy.scrubSensitive(String(error), values).slice(0, 300)
      : privacy.scrub(String(error), site && !site.locked ? site : null).slice(0, 300);
  }
  let storedUsername = username || null;
  let storedEmail = email || null;
  let detailsEnc = null;
  if (manual) {
    // Poori details sirf encrypted; columns masked. Password/OTP is
    // function tak aate hi nahi aur save bhi nahi hote.
    if ((username || email || name) && privacy.isUnlocked()) {
      try {
        detailsEnc = privacy.encryptDetails({
          username: username || null, email: email || null, name: name || null,
        });
      } catch (_) { detailsEnc = null; }
    }
    storedUsername = privacy.maskUsername(username);
    storedEmail = privacy.maskEmail(email);
  }
  db.getDb().prepare(
    `UPDATE create_runs
     SET status = ?, username = ?, email = ?, details_enc = ?, error = ?,
         finished_at = datetime('now')
     WHERE id = ?`
  ).run(status, storedUsername, storedEmail, detailsEnc, cleanError, Number(id));
}

function listRuns(limit = 20) {
  ensureTables();
  const names = siteNameMap('admin');
  const showUrl = !privacy.privacyOn() && privacy.isUnlocked();
  const urls = new Map(listSites(false).map((s) => [s.id, s.url]));
  return db.getDb().prepare(
    `SELECT r.*, u.username AS tg_username, u.first_name AS tg_name
     FROM create_runs r
     LEFT JOIN users u ON u.telegram_id = r.user_telegram_id
     ORDER BY r.id DESC LIMIT ?`
  ).all(Math.min(200, Math.max(1, Number(limit) || 20)))
    .map((r) => publicRun(r, names, urls, showUrl));
}

// Ek user ka apna hisaab — sirf usi user ke run, dusre ke kabhi nahi.
function listRunsForUser(userId, limit = 20) {
  ensureTables();
  const names = siteNameMap('user');
  return db.getDb().prepare(
    `SELECT * FROM create_runs WHERE user_telegram_id = ?
     ORDER BY id DESC LIMIT ?`
  ).all(Number(userId), Math.min(200, Math.max(1, Number(limit) || 20))).map((r) => {
    const out = publicRun(r, names, null, false);
    // Apna hisaab: manual details decrypt karke sirf usi user ko.
    // Dusre user ki query me ye row aati hi nahi. Locked ho to masked.
    if (r.mode === 'manual' && r.details_enc) {
      const details = privacy.decryptDetails(r.details_enc);
      if (details) {
        out.username = details.username || out.username;
        out.email = details.email || out.email;
        if (details.name) out.name = details.name;
      }
    }
    return out;
  });
}

// Manager-wise report: kis manager ko kul kitne safal account mile,
// kaunsi site par, aakhri kab. Password yahan bhi nahi hota.
function managerReport(limit = 50) {
  ensureTables();
  const names = siteNameMap('admin');
  return db.getDb().prepare(
    `SELECT COALESCE(NULLIF(TRIM(manager), ''), '(bina manager)') AS manager,
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS ok,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
            GROUP_CONCAT(DISTINCT r.site_id) AS site_ids,
            MAX(r.created_at) AS last_at
     FROM create_runs r
     WHERE COALESCE(r.mode, '') != 'stockfill'
     GROUP BY COALESCE(NULLIF(TRIM(manager), ''), '(bina manager)')
     ORDER BY ok DESC, total DESC
     LIMIT ?`
  ).all(Math.min(200, Math.max(1, Number(limit) || 50))).map((r) => ({
    ...r,
    sites: String(r.site_ids || '').split(',').filter(Boolean)
      .map((id) => names.get(Number(id)) || privacy.maskedName(Number(id))).join(', ') || null,
  }));
}

// --- Ready Account Stock -------------------------------------------------
// Admin stock bharta hai (bot bana kar ya haath se dal kar), user stock
// se turant leta hai. Lene par account 'given' ho jata hai — dobara
// kisi ko nahi milta. Hisaab create_runs me mode='stock' se jata hai
// (manager report me bhi gin-ta hai), password wahan kabhi nahi jata.
function addStock(siteId, { name, username, email, password, source, createdBy }) {
  ensureTables();
  if (!password) throw new Error('stock account ke liye password zaroori hai');
  const r = db.getDb().prepare(
    `INSERT INTO create_stock (site_id, name, username, email, password_enc, source, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(Number(siteId),
    name ? String(name).slice(0, 80) : null,
    username ? String(username).slice(0, 80) : null,
    email ? String(email).slice(0, 120) : null,
    encryptPassword(password),
    source === 'manual' ? 'manual' : 'auto',
    createdBy || null);
  return r.lastInsertRowid;
}

function stockCount(siteId) {
  ensureTables();
  return db.getDb().prepare(
    "SELECT COUNT(*) c FROM create_stock WHERE site_id = ? AND status = 'available'"
  ).get(Number(siteId)).c;
}

// Site-wise stock ginti (har site, stock 0 ho tab bhi).
function stockCounts() {
  ensureTables();
  const names = siteNameMap('admin');
  const showUrl = !privacy.privacyOn() && privacy.isUnlocked();
  const urls = new Map(listSites(false).map((s) => [s.id, s.url]));
  return db.getDb().prepare(
    `SELECT s.id AS site_id, s.active,
            SUM(CASE WHEN st.status = 'available' THEN 1 ELSE 0 END) AS available,
            SUM(CASE WHEN st.status = 'given' THEN 1 ELSE 0 END) AS given
     FROM create_sites s
     LEFT JOIN create_stock st ON st.site_id = s.id
     GROUP BY s.id
     ORDER BY s.id`
  ).all().map((r) => ({
    ...r,
    site_name: names.get(r.site_id) || privacy.maskedName(r.site_id),
    url: showUrl ? (urls.get(r.site_id) || null) : null,
    available: r.available || 0, given: r.given || 0,
  }));
}

// Admin list — password hamesha masked, poora kabhi nahi.
function listStock(siteId, limit = 30) {
  ensureTables();
  const rows = siteId
    ? db.getDb().prepare(
      `SELECT id, site_id, name, username, email, source, created_at
       FROM create_stock WHERE site_id = ? AND status = 'available'
       ORDER BY id LIMIT ?`).all(Number(siteId), Math.min(200, Math.max(1, Number(limit) || 30)))
    : db.getDb().prepare(
      `SELECT st.id, st.site_id, st.name, st.username, st.email, st.source, st.created_at
       FROM create_stock st
       WHERE st.status = 'available' ORDER BY st.id LIMIT ?`
    ).all(Math.min(200, Math.max(1, Number(limit) || 30)));
  const names = siteNameMap('admin');
  return rows.map((r) => ({
    ...r,
    site_name: r.site_name || names.get(r.site_id) || privacy.maskedName(r.site_id),
    password_masked: maskPassword(),
  }));
}

// Stock se account lo — atomic: kam ho to kuch nahi milta, kitne bache
// hain wo batao. Mile hue account 'given' ho jate hain aur hisaab
// (create_runs, mode='stock') me manager tag ke saath jud jate hain.
function takeStock(siteId, count, { userId, manager } = {}) {
  ensureTables();
  const d = db.getDb();
  const n = Math.floor(Number(count));
  if (!Number.isInteger(n) || n < 1) return { ok: false, available: stockCount(siteId), accounts: [] };
  d.exec('BEGIN IMMEDIATE');
  try {
    const rows = d.prepare(
      `SELECT * FROM create_stock
       WHERE site_id = ? AND status = 'available' ORDER BY id LIMIT ?`
    ).all(Number(siteId), n);
    if (rows.length < n) {
      const available = d.prepare(
        "SELECT COUNT(*) c FROM create_stock WHERE site_id = ? AND status = 'available'"
      ).get(Number(siteId)).c;
      d.exec('ROLLBACK');
      return { ok: false, available, accounts: [] };
    }
    const accounts = rows.map((r) => ({
      id: r.id, name: r.name || '', username: r.username || '',
      email: r.email || '', password: decryptPassword(r.password_enc),
    }));
    const upd = d.prepare(
      `UPDATE create_stock SET status = 'given', given_to = ?, given_manager = ?,
       given_at = datetime('now') WHERE id = ? AND status = 'available'`);
    const insRun = d.prepare(
      `INSERT INTO create_runs (site_id, user_telegram_id, status, username, email, manager, mode, finished_at)
       VALUES (?, ?, 'success', ?, ?, ?, 'stock', datetime('now'))`);
    for (const a of accounts) {
      const r = upd.run(userId || null, manager ? String(manager).slice(0, 60) : null, a.id);
      if (!r.changes) throw new Error('stock account pehle hi diya ja chuka hai');
      insRun.run(Number(siteId), userId, a.username || null, a.email || null,
        manager ? String(manager).slice(0, 60) : null);
    }
    d.exec('COMMIT');
    return { ok: true, available: stockCount(siteId), accounts };
  } catch (e) {
    try { d.exec('ROLLBACK'); } catch (_) {}
    throw e;
  }
}

// Stock saaf karo — sirf available wale mitte hain, diya gaya hisaab
// (given) rehta hai.
function clearStock(siteId) {
  ensureTables();
  const r = db.getDb().prepare(
    "DELETE FROM create_stock WHERE site_id = ? AND status = 'available'"
  ).run(Number(siteId));
  return r.changes;
}

// Kis ko kab kitne diye — password yahan kabhi nahi.
function stockGivenHistory(limit = 20) {
  ensureTables();
  const names = siteNameMap('admin');
  return db.getDb().prepare(
    `SELECT st.id, st.site_id, st.username, st.email,
            st.given_to, st.given_manager, st.given_at,
            u.username AS tg_username, u.first_name AS tg_name
     FROM create_stock st
     LEFT JOIN users u ON u.telegram_id = st.given_to
     WHERE st.status = 'given'
     ORDER BY st.id DESC LIMIT ?`
  ).all(Math.min(200, Math.max(1, Number(limit) || 20))).map((r) => ({
    ...r,
    site_name: names.get(r.site_id) || privacy.maskedName(r.site_id),
  }));
}

function createStats() {
  ensureTables();
  const d = db.getDb();
  const sites = d.prepare('SELECT COUNT(*) c FROM create_sites').get().c;
  const readySites = listSites(false).filter((s) => s.ready).length;
  const runs = d.prepare('SELECT COUNT(*) c FROM create_runs').get().c;
  const okRuns = d.prepare("SELECT COUNT(*) c FROM create_runs WHERE status = 'success'").get().c;
  const stockAvailable = d.prepare(
    "SELECT COUNT(*) c FROM create_stock WHERE status = 'available'").get().c;
  const stockGiven = d.prepare(
    "SELECT COUNT(*) c FROM create_stock WHERE status = 'given'").get().c;
  return {
    formFillOn: formFillOn(),
    autoCreateOn: autoCreateOn(),
    privacy: privacy.status(),
    sites, readySites, runs, okRuns, stockAvailable, stockGiven,
  };
}

module.exports = {
  ensureTables,
  formFillOn, autoCreateOn, setFormFillOn, setAutoCreateOn,
  listSites, getSite, addSite, saveFlow, saveRoute, setSiteActive, deleteSite,
  displayName,
  startRun, finishRun, listRuns, listRunsForUser, managerReport, createStats,
  addStock, stockCount, stockCounts, listStock, takeStock, clearStock,
  stockGivenHistory,
};
