// Entry point: starts the admin panel and the Telegram bot.
// The admin panel runs even when BOT_TOKEN is missing; the bot logs a
// clear warning and stays off in that case.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('./src/db');

const shotDir = path.join(__dirname, 'data', 'screenshots');
fs.mkdirSync(shotDir, { recursive: true });

db.getDb();
// Fresh-deploy bootstrap (2026-12-15, one-click deploy): seed names and
// create the Gold Drop form automatically when the DB is empty, so a new
// deployment works without manual setup.
try {
  if (db.countNames() < 100) {
    const { generateNames } = require('./data/seed');
    db.insertNames(generateNames(2000));
    console.log('[main] seeded 2000 names (fresh deploy)');
  }
  if (!db.listForms(true).length) {
    db.addForm({
      name: 'https://golddropgolddhamaka.com/register',
      form_url: 'https://golddropgolddhamaka.com/register',
      otp_request_url: null,
      otp_verify_url: null,
    });
    console.log('[main] created Gold Drop form (fresh deploy)');
  }
} catch (e) {
  console.log('[main] bootstrap warning:', (e && e.message) || e);
}
console.log(`[main] DB ready at ${db.DB_PATH} (${db.countNames()} names stored)`);
// Speed: browser pehle se garam rakho, pehle account par launch wait na lage.
try { require('./src/chromium').prewarmBrowser().catch(() => {}); } catch (_) {}

// Privacy Encryption (2026-12-17): Auto Create site table taiyaar karo
// aur purani plain site details ho to encrypted karke plain hata do —
// restart par hi, admin ke kuch dabane ka intezaar kiye bina.
try {
  require('./src/create-sites').ensureTables();
} catch (e) {
  console.log('[main] privacy migration warning:', (e && e.message) || e);
}

// Setup-wizard deploy (2026-12-15): BOT_TOKEN DB config me hai matlab ye
// fresh install hai — join gate band rakho jab tak admin apne channel na
// add kare. Purana production bot (token .env me) isse nahi badlega.
try {
  const cfg = require('./src/config');
  if (cfg.get('BOT_TOKEN') && db.getSetting('required_channels') == null) {
    db.setSetting('required_channels', '[]');
    console.log('[main] fresh install: join gate OFF (admin panel se channel add karo)');
  }
  // Fresh install: user panel BAND shuru hota hai, sirf admin panel chalu.
  // Admin keys/channels setup karke admin panel se User Panel ON karega.
  if (cfg.get('BOT_TOKEN') && !cfg.get('USER_PANEL')) {
    cfg.set('USER_PANEL', '0');
    console.log('[main] fresh install: user panel OFF (admin panel se ON karo)');
  }
  // Browser Mode (2026-12-16, Chromium API mode): FRESH install par
  // 'api' — Chromium is machine par install hi nahi hota, alag server
  // se API key + base URL se chalta hai (chhota device bhi chalega).
  // Existing production DB par 'local' — abhi wahi chal raha hai, live
  // route na tute. Admin baad me panel se mode badal sakta hai.
  if (!cfg.get('BROWSER_MODE')) {
    let userCount = 0;
    try { userCount = db.getDb().prepare('SELECT COUNT(*) AS c FROM users').get().c; } catch (_) {}
    // Fresh = abhi tak koi user nahi aur .env me purana token nahi.
    // (Pehle DB token manga tha, lekin pehle boot par setup se pehle
    // token hota hi nahi, isliye fresh install galti se Local ho jata tha.)
    const freshInstall = userCount === 0 && !process.env.BOT_TOKEN;
    if (cfg.get('CHROMIUM_URL')) {
      cfg.set('BROWSER_MODE', 'api');
      console.log('[main] browser mode: API (Chromium URL pehle se set hai)');
    } else if (freshInstall) {
      cfg.set('BROWSER_MODE', 'api');
      console.log('[main] fresh install: browser mode API — admin panel (🔑 Keys) me Chromium base URL + API key dalo, warna sirf Arkose proxy route chalega');
    } else {
      cfg.set('BROWSER_MODE', 'local');
      console.log('[main] browser mode: Local (existing deployment, pehle jaisa hi)');
    }
  }
} catch (_) {}

// Startup cleanup (2026-12-10): a restart wipes the in-memory OTP waiters
// and engine jobs, so any order left in waiting_otp/filling is dead — its
// OTP can never be accepted. Mark them failed so users get a clear message
// instead of a stuck order, and so a later 6-digit OTP is not misread as a
// "wrong number".
const stale = db.getDb().prepare(
  "UPDATE orders SET status = 'failed', result_text = 'Order interrupted (bot restarted). Please try again.' WHERE status IN ('waiting_otp', 'filling')"
).run();
if (stale.changes) console.log(`[main] cleaned ${stale.changes} stale order(s) left by a restart`);

// Local CONNECT proxy (see src/local-proxy.js): Chromium cannot use the
// egress proxy directly, so it goes through this localhost proxy, which
// chains to the egress proxy. Started before the bot so the engine can use it.
try {
  const localProxy = require('./src/local-proxy');
  localProxy.start((m) => console.log(`[local-proxy] ${m}`));
} catch (e) {
  console.log(`[local-proxy] failed to start (${e && e.message}) — Chromium will fall back to the egress proxy`);
}

// Per-user proxies (2026-12-10): (re)start a dedicated localhost proxy
// instance for every user who set their own proxy (users.proxy). Each
// instance is used ONLY for that user's own requests.
try {
  const userProxy = require('./src/user-proxy');
  userProxy.startAllUserProxies();
} catch (e) {
  console.log(`[user-proxy] failed to restore per-user proxies (${e && e.message})`);
}

const { startAdmin } = require('./admin');
const { startBot } = require('./bot');
// Setup wizard (2026-12-15): if no bot token is configured yet, the
// admin server prints a one-time secret setup URL in the logs. When the
// owner completes setup in the browser, the bot starts live here —
// no restart needed. Already-configured deployments start immediately.
startAdmin({ onSetupComplete: () => startBot() });
startBot();

process.on('SIGINT', () => { console.log('\n[main] shutting down'); process.exit(0); });
process.on('SIGTERM', () => { console.log('\n[main] shutting down'); process.exit(0); });
