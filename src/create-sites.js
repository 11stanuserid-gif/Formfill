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
const db = require('./db');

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
  // Bulk + manager tag (2026-12-17): purani DB me column jodo.
  const cols = db.getDb().prepare('PRAGMA table_info(create_runs)').all().map((c) => c.name);
  if (!cols.includes('manager')) db.getDb().exec('ALTER TABLE create_runs ADD COLUMN manager TEXT');
  if (!cols.includes('bulk_id')) db.getDb().exec('ALTER TABLE create_runs ADD COLUMN bulk_id TEXT');
  // Manual creation (2026-12-17): run ka mode — single | bulk | manual.
  if (!cols.includes('mode')) db.getDb().exec('ALTER TABLE create_runs ADD COLUMN mode TEXT');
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
function parseFlow(row) {
  if (!row) return null;
  let flow = null;
  try { flow = row.flow_json ? JSON.parse(row.flow_json) : null; } catch (_) { flow = null; }
  return { ...row, flow, ready: Boolean(flow && Array.isArray(flow.steps) && flow.steps.length) };
}

function listSites(activeOnly = false) {
  ensureTables();
  const rows = activeOnly
    ? db.getDb().prepare('SELECT * FROM create_sites WHERE active = 1 ORDER BY id').all()
    : db.getDb().prepare('SELECT * FROM create_sites ORDER BY id').all();
  return rows.map(parseFlow);
}

function getSite(id) {
  ensureTables();
  const row = db.getDb().prepare('SELECT * FROM create_sites WHERE id = ?').get(Number(id));
  return parseFlow(row || null);
}

function addSite({ name, url, createdBy }) {
  ensureTables();
  const r = db.getDb().prepare(
    'INSERT INTO create_sites (name, url, created_by) VALUES (?, ?, ?)'
  ).run(String(name).trim(), String(url).trim(), createdBy || null);
  return getSite(r.lastInsertRowid);
}

// Setup pura hone par flow save karo. Flow me admin ke diye password/OTP
// kabhi save nahi hote (engine source hi record karta hai, value nahi —
// sirf fixed text/select value rehti hai jo admin ne chuni thi).
function saveFlow(id, flow) {
  ensureTables();
  db.getDb().prepare(
    "UPDATE create_sites SET flow_json = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(JSON.stringify(flow), Number(id));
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

// --- Runs (admin hisaab: kisne kab kaunsi site par account banaya) ------
// Password DB me kabhi save nahi hota — result message me ek baar user ko
// milta hai, bas.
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

function finishRun(id, { status, username, email, error }) {
  ensureTables();
  db.getDb().prepare(
    "UPDATE create_runs SET status = ?, username = ?, email = ?, error = ?, finished_at = datetime('now') WHERE id = ?"
  ).run(status, username || null, email || null, error ? String(error).slice(0, 300) : null, Number(id));
}

function listRuns(limit = 20) {
  ensureTables();
  return db.getDb().prepare(
    `SELECT r.*, s.name AS site_name, s.url AS site_url,
            u.username AS tg_username, u.first_name AS tg_name
     FROM create_runs r
     LEFT JOIN create_sites s ON s.id = r.site_id
     LEFT JOIN users u ON u.telegram_id = r.user_telegram_id
     ORDER BY r.id DESC LIMIT ?`
  ).all(Math.min(200, Math.max(1, Number(limit) || 20)));
}

// Manager-wise report: kis manager ko kul kitne safal account mile,
// kaunsi site par, aakhri kab. Password yahan bhi nahi hota.
function managerReport(limit = 50) {
  ensureTables();
  return db.getDb().prepare(
    `SELECT COALESCE(NULLIF(TRIM(manager), ''), '(bina manager)') AS manager,
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS ok,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
            GROUP_CONCAT(DISTINCT s.name) AS sites,
            MAX(r.created_at) AS last_at
     FROM create_runs r
     LEFT JOIN create_sites s ON s.id = r.site_id
     GROUP BY COALESCE(NULLIF(TRIM(manager), ''), '(bina manager)')
     ORDER BY ok DESC, total DESC
     LIMIT ?`
  ).all(Math.min(200, Math.max(1, Number(limit) || 50)));
}

function createStats() {
  ensureTables();
  const d = db.getDb();
  const sites = d.prepare('SELECT COUNT(*) c FROM create_sites').get().c;
  const readySites = listSites(false).filter((s) => s.ready).length;
  const runs = d.prepare('SELECT COUNT(*) c FROM create_runs').get().c;
  const okRuns = d.prepare("SELECT COUNT(*) c FROM create_runs WHERE status = 'success'").get().c;
  return {
    formFillOn: formFillOn(),
    autoCreateOn: autoCreateOn(),
    sites, readySites, runs, okRuns,
  };
}

module.exports = {
  ensureTables,
  formFillOn, autoCreateOn, setFormFillOn, setAutoCreateOn,
  listSites, getSite, addSite, saveFlow, setSiteActive, deleteSite,
  startRun, finishRun, listRuns, managerReport, createStats,
};
