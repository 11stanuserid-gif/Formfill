// Bot ka apna route hisaab (2026-12-18, Arbaz speed): kaunsi line
// (US/Telangana, desktop/mobile) tez hai, kaunsi fail ho rahi hai.
// 2 baar lagatar fail wali line 3 minute bahar (bench), tez line
// pehle. Record restart ke baad bhi rehta hai (data/route-stats.json,
// git me kabhi nahi). Sirf route naam + ginti + samay — site/IP/key
// kabhi nahi.
const fs = require('fs');
const path = require('path');

const FILE = process.env.ROUTE_STATS_FILE ||
  (process.env.DATA_DIR ? path.join(process.env.DATA_DIR, 'route-stats.json') : path.join(__dirname, '..', 'data', 'route-stats.json'));
const BENCH_MS = Number(process.env.ROUTE_BENCH_MS) || 3 * 60 * 1000;
const BENCH_AFTER = 2;

let cache = null;
function load() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; }
  catch (_) { cache = {}; }
  return cache;
}
function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(cache));
  } catch (_) {}
}

function record(routeId, ok, ms) {
  if (!routeId) return;
  const all = load();
  const s = all[routeId] || { ok: 0, fail: 0, totalMs: 0, streakFail: 0, benchUntil: 0 };
  if (ok) {
    s.ok++; s.totalMs += Math.max(0, ms || 0); s.streakFail = 0; s.benchUntil = 0;
  } else {
    s.fail++; s.streakFail++;
    if (s.streakFail >= BENCH_AFTER) s.benchUntil = Date.now() + BENCH_MS;
  }
  s.lastAt = Date.now();
  all[routeId] = s;
  save();
}

// Score: kam = tez/bharosemand. Bina record wali line beech me.
function score(routeId) {
  const s = load()[routeId];
  if (!s || (!s.ok && !s.fail)) return 20000;
  const avg = s.ok ? s.totalMs / s.ok : 60000;
  const failRate = s.fail / Math.max(1, s.ok + s.fail);
  return avg + failRate * 30000 + (s.streakFail || 0) * 10000;
}
const benched = (routeId) => {
  const s = load()[routeId];
  return !!(s && s.benchUntil && s.benchUntil > Date.now());
};

// Routes ko tez-pehle kram me rakho. US main niyam bacha kar: US
// group pehle, Telangana backup — lekin group ke andar tez pehle,
// aur bench wali line sabse peeche (sab bench hon to bhi koshish
// hogi, bench wali aakhir me). US dono bench hon to Telangana aage.
function orderRoutes(routes) {
  const rank = (r) => (benched(r.id) ? 2 : 0) + (r.kind === 'us' ? 0 : 1);
  return [...routes].sort((a, b) =>
    rank(a) - rank(b) || score(a.id) - score(b.id));
}

// HTTP discovery ke liye kind kram (us/in), wahi niyam.
function orderKinds(kinds) {
  const idOf = (k) => (k === 'us' ? 'us-desktop' : 'proxy-desktop');
  return [...kinds].sort((a, b) => {
    const ra = (benched(idOf(a)) ? 2 : 0) + (a === 'us' ? 0 : 1);
    const rb = (benched(idOf(b)) ? 2 : 0) + (b === 'us' ? 0 : 1);
    return ra - rb || score(idOf(a)) - score(idOf(b));
  });
}

module.exports = { record, score, benched, orderRoutes, orderKinds, _load: load };
