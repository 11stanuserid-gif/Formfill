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
function startRun(siteId, userId) {
  ensureTables();
  const r = db.getDb().prepare(
    'INSERT INTO create_runs (site_id, user_telegram_id) VALUES (?, ?)'
  ).run(siteId || null, userId);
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
  startRun, finishRun, listRuns, createStats,
};
