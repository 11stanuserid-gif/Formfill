// Chromium API mode (2026-12-16, Arbaz ki design — Smart Bot jaisa hi):
//
// Browser mode do tarah ka hai:
//   'api'   — Chromium is machine par INSTALL HI NAHI hota. Alag server
//             se API key + base URL se chalta hai (Arkose second version
//             Chromium ka base URL + key deta hai). Isse bot halka rehta
//             hai aur chhote device (phone/Termux, chhota VPS) par bhi
//             browser route chal sakta hai. FRESH install ka default.
//   'local' — isi machine ka Chromium (optional, badi machine ke liye).
//             Existing production DB migration me 'local' milta hai
//             (index.js bootstrap), taaki live route na tute.
//
// Remote endpoint ki pehchan URL shape se hoti hai:
//   ws/wss + /devtools/browser/... -> CDP (connectOverCDP)
//   ws/wss (koi aur path)          -> Playwright server (connect)
//   http/https base                -> pehle /json/version CDP discovery;
//                                     path me playwright/pw ho to ws bana
//                                     kar Playwright connect; warna
//                                     connectOverCDP(http) try.
// API key bhejne ka tareeka admin chunta hai: X-API-Key header (default),
// Authorization Bearer, ya URL query (?api_key=...).
const config = require('./config');
const antiblock = require('./antiblock');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Lazy Playwright load (2026-12-15, Termux): Playwright package android
// par require time par throw kar sakta hai, isliye sirf tab load karo jab
// browser sach me chahiye. Browser OFF / proxy-only mode ise chhuta hi
// nahi. 'playwright' na chale to 'playwright-core' try karo (client-only
// hissa, remote connect ke liye kaafi hai).
let chromiumClient = null;
function loadChromium() {
  if (chromiumClient) return chromiumClient;
  try {
    chromiumClient = require('playwright').chromium;
  } catch (e1) {
    try {
      chromiumClient = require('playwright-core').chromium;
    } catch (_) {
      throw e1;
    }
  }
  return chromiumClient;
}

function browserMode() {
  const m = String(config.get('BROWSER_MODE') || '').toLowerCase();
  if (m === 'api' || m === 'local') return m;
  // Mode set nahi: URL set hai to API, warna Local (production safety —
  // purana deployment bina setting ke waise hi chalta rahe).
  return config.get('CHROMIUM_URL') ? 'api' : 'local';
}

function chromiumConfig() {
  return {
    mode: browserMode(),
    url: String(config.get('CHROMIUM_URL') || '').trim(),
    key: String(config.get('CHROMIUM_KEY') || '').trim(),
    auth: String(config.get('CHROMIUM_AUTH') || 'x-api-key').toLowerCase(),
  };
}

const configFingerprint = (c) =>
  `${c.mode}|${c.url}|${c.auth}|${c.key ? c.key.length + ':' + c.key.slice(-2) : ''}`;

// Browser band hai ya nahi (proxy-only mode). Admin ka Browser ON/OFF
// toggle (CHROMIUM_DISABLED) sabse upar hai. Android/Termux par LOCAL
// Chromium chal hi nahi sakta, isliye local mode me khud OFF — lekin
// API mode me Chromium bahar ke server par hai, isliye phone par bhi
// browser route chal sakta hai (client library load hona shart hai,
// asli Termux par test abhi baaki hai).
function chromiumDisabled() {
  if (config.get('CHROMIUM_DISABLED') === '1') return true;
  if (process.platform === 'android' && browserMode() !== 'api') return true;
  return false;
}

function chromiumError(message, code) {
  const e = new Error(message);
  e.code = code || 'CHROMIUM_ERROR';
  e.chromium = true;
  return e;
}

function authHeaders(cfg) {
  if (!cfg.key) return {};
  if (cfg.auth === 'bearer') return { Authorization: `Bearer ${cfg.key}` };
  if (cfg.auth === 'query' || cfg.auth === 'none') return {};
  return { 'X-API-Key': cfg.key };
}

function withKeyQuery(url, cfg) {
  if (!cfg.key || cfg.auth !== 'query') return url;
  try {
    const u = new URL(url);
    if (!u.searchParams.has('api_key')) u.searchParams.set('api_key', cfg.key);
    return u.toString();
  } catch (_) { return url; }
}

// Remote Chromium server se judo. Galat/missing URL par saaf error
// (code ke saath), connection fail par bhi saaf error — caller retry
// ka faisla code dekh kar karta hai.
async function connectRemote(cfg) {
  const raw = cfg.url;
  if (!raw) {
    throw chromiumError(
      '🌐 Chromium API URL set nahi hai. Admin panel (Telegram /admin → 🔑 Keys, ya website panel) ' +
      'me Chromium base URL + API key dalo, phir try karo. (Is machine par Chromium install nahi ' +
      'hota, wo alag server se API se chalta hai.)',
      'CHROMIUM_API_NOT_SET');
  }
  let u;
  try { u = new URL(raw); } catch (_) {
    throw chromiumError(
      `🌐 Chromium URL sahi nahi hai: "${raw.slice(0, 80)}" — http://, https://, ws:// ya wss:// se ` +
      'shuru hona chahiye. Admin panel me sahi base URL dalo.',
      'CHROMIUM_API_BAD_URL');
  }
  const headers = authHeaders(cfg);
  const timeout = 30000;
  const errors = [];
  const chromium = loadChromium();
  const tryCdp = async (endpoint) => {
    const b = await chromium.connectOverCDP(withKeyQuery(endpoint, cfg), { timeout, headers });
    return { browser: b, kind: 'remote-cdp' };
  };
  const tryPw = async (endpoint) => {
    const b = await chromium.connect(withKeyQuery(endpoint, cfg), { timeout, headers });
    return { browser: b, kind: 'remote-playwright' };
  };

  if (u.protocol === 'ws:' || u.protocol === 'wss:') {
    const order = /\/devtools\/browser\//.test(u.pathname) ? [tryCdp, tryPw] : [tryPw, tryCdp];
    for (const fn of order) {
      try { return await fn(raw); } catch (e) { errors.push(String((e && e.message) || e).split('\n')[0]); }
    }
  } else if (u.protocol === 'http:' || u.protocol === 'https:') {
    // 1) CDP discovery: GET <base>/json/version (headers ke saath)
    const base = raw.replace(/\/+$/, '');
    try {
      const res = await fetch(withKeyQuery(`${base}/json/version`, cfg), {
        headers, signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const j = await res.json().catch(() => null);
        if (j && j.webSocketDebuggerUrl) {
          // Discovery wala ws aksar server ke andar ka host deta hai;
          // bahar se judne ke liye host/port base URL wala rakho.
          let ws = j.webSocketDebuggerUrl;
          try {
            const w = new URL(ws);
            const b2 = new URL(base);
            if (w.hostname !== b2.hostname) {
              w.protocol = b2.protocol === 'https:' ? 'wss:' : 'ws:';
              w.hostname = b2.hostname;
              w.port = b2.port;
              ws = w.toString();
            }
          } catch (_) {}
          try { return await tryCdp(ws); } catch (e) { errors.push(String((e && e.message) || e).split('\n')[0]); }
        }
      } else {
        errors.push(`/json/version HTTP ${res.status}`);
      }
    } catch (e) { errors.push(String((e && e.message) || e).split('\n')[0]); }
    // 2) Playwright server jaisa path ho to ws bana kar connect
    if (/playwright|\/pw(\/|$)/i.test(u.pathname)) {
      const ws = raw.replace(/^http/, 'ws');
      try { return await tryPw(ws); } catch (e) { errors.push(String((e && e.message) || e).split('\n')[0]); }
    }
    // 3) Aakhri try: connectOverCDP seedha http base par
    try { return await tryCdp(base); } catch (e) { errors.push(String((e && e.message) || e).split('\n')[0]); }
  } else {
    throw chromiumError(
      `🌐 Chromium URL ka protocol "${u.protocol}" nahi chalega — http/https/ws/wss wala base URL dalo.`,
      'CHROMIUM_API_BAD_URL');
  }
  throw chromiumError(
    `🌐 Chromium API server se jud nahi paya (${u.protocol}//${u.host}). ` +
    'Base URL aur API key check karo, server chalu hai ya nahi dekho, phir dobara try karo. ' +
    `(${errors[0] || 'connection fail'})`,
    'CHROMIUM_API_CONNECT_FAIL');
}

// Shared browser: ONE browser sab jobs ke liye, har job ko apna isolated
// context (tab). API mode me ye remote server ka browser hai, local mode
// me isi machine ka. Settings (mode/URL/key) badal jayein to purana
// connection band karke naye se judta hai — restart ki zaroorat nahi.
let sharedBrowser = null;
let sharedKind = null;
let connectedConfig = '';
let connecting = null;
let localLaunches = 0;
let remoteConnects = 0;

async function launchOnce(cfg) {
  if (cfg.mode === 'api') {
    const { browser, kind } = await connectRemote(cfg);
    remoteConnects++;
    console.log(`[chromium] API mode: remote server se jud gaya (${kind})`);
    return { browser, kind };
  }
  const launchOpts = { headless: true, args: antiblock.launchArgs() };
  const chromiumProxy = process.env.LOCAL_PROXY_URL || process.env.HTTPS_PROXY || process.env.https_proxy || '';
  if (chromiumProxy) {
    launchOpts.proxy = { server: chromiumProxy, bypass: 'localhost,127.0.0.1' };
  }
  try {
    // Full Chromium (channel) headless-shell se zyada asli lagta hai:
    // plugins=5, pdfViewerEnabled=true, window.chrome.loadTimes/csi.
    // Na mile to purana tareeka (headless shell) chalega.
    let browser;
    try {
      browser = await loadChromium().launch({ ...launchOpts, channel: 'chromium' });
    } catch (_) {
      browser = await loadChromium().launch(launchOpts);
    }
    localLaunches++;
    return { browser, kind: 'local' };
  } catch (e) {
    if (/executable doesn't exist|Failed to launch|ENOENT|Unsupported platform/i.test(String((e && e.message) || e))) {
      throw chromiumError(
        '🌐 Local Chromium is machine par install nahi hai. Ya to admin panel me Browser Mode = API ' +
        'karke Chromium base URL + API key dalo (chhote device ke liye yahi sahi hai), ya installer ' +
        'ko --with-chromium ke saath chalao.',
        'CHROMIUM_LOCAL_MISSING');
    }
    throw e;
  }
}

async function getSharedBrowser() {
  const cfg = chromiumConfig();
  const fp = configFingerprint(cfg);
  if (sharedBrowser && sharedBrowser.isConnected() && connectedConfig === fp) return sharedBrowser;
  if (connecting) return connecting;
  connecting = (async () => {
    if (sharedBrowser && connectedConfig !== fp) {
      const old = sharedBrowser;
      sharedBrowser = null; sharedKind = null; connectedConfig = '';
      await old.close().catch(() => {});
      console.log('[chromium] settings badli, naya connection bana raha hoon');
    }
    // API mode me ek retry (kul 2 try), local me 2 try. URL hi set na
    // ho ya galat ho to retry ka matlab nahi — turant saaf error.
    const maxAttempts = 2;
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const { browser, kind } = await launchOnce(cfg);
        sharedBrowser = browser;
        sharedKind = kind;
        connectedConfig = fp;
        browser.on('disconnected', () => {
          console.log('[chromium] browser disconnect ho gaya, agle job par dobara judega');
          if (sharedBrowser === browser) { sharedBrowser = null; sharedKind = null; connectedConfig = ''; }
        });
        return browser;
      } catch (e) {
        lastErr = e;
        if (e.code === 'CHROMIUM_API_NOT_SET' || e.code === 'CHROMIUM_API_BAD_URL' || e.code === 'CHROMIUM_LOCAL_MISSING') throw e;
        console.log(`[chromium] connect fail (try ${attempt}/${maxAttempts}): ${String((e && e.message) || e).split('\n')[0]}`);
        if (attempt < maxAttempts) await sleep(1500);
      }
    }
    throw lastErr;
  })();
  try { return await connecting; } finally { connecting = null; }
}

// Browser pehle se garam: bot start par launch karke rakho taaki pehle
// account par launch ka samay na lage. Har 5 minute halki jaanch.
let prewarmTimer = null;
async function prewarmBrowser() {
  if (chromiumDisabled()) return false;
  try {
    const b = await getSharedBrowser();
    const ctx = await b.newContext().catch(() => null);
    if (ctx) { const pg = await ctx.newPage().catch(() => null);
      if (pg) await pg.goto('about:blank').catch(() => {});
      await ctx.close().catch(() => {}); }
    if (!prewarmTimer) {
      prewarmTimer = setInterval(() => {
        if (!sharedBrowser || !sharedBrowser.isConnected()) {
          getSharedBrowser().catch(() => {});
        }
      }, 5 * 60 * 1000);
      if (prewarmTimer.unref) prewarmTimer.unref();
    }
    return true;
  } catch (_) { return false; }
}

async function closeSharedBrowser() {
  const old = sharedBrowser;
  sharedBrowser = null; sharedKind = null; connectedConfig = '';
  if (old) await old.close().catch(() => {});
}

// Admin panel ka Test Connection: alag se jud kar version/health batao,
// chal rahe shared browser ko haath mat lagao.
async function testChromiumConnection() {
  const cfg = chromiumConfig();
  const t0 = Date.now();
  let browser = null;
  try {
    let kind;
    if (cfg.mode === 'api') {
      ({ browser, kind } = await connectRemote(cfg));
    } else {
      const launchOpts = { headless: true, args: antiblock.launchArgs() };
      browser = await loadChromium().launch({ ...launchOpts, channel: 'chromium' })
        .catch(() => loadChromium().launch(launchOpts)).catch((e) => {
        throw chromiumError(
          `Local Chromium launch fail: ${String((e && e.message) || e).split('\n')[0]}. ` +
          'Installer --with-chromium se chalao ya Browser Mode = API karo.',
          'CHROMIUM_LOCAL_MISSING');
      });
      kind = 'local';
    }
    const version = browser.version();
    let pageOk = false;
    const ctx = await browser.newContext().catch(() => null);
    if (ctx) {
      const page = await ctx.newPage().catch(() => null);
      if (page) { await page.goto('about:blank').catch(() => {}); pageOk = true; }
      await ctx.close().catch(() => {});
    }
    return { ok: true, mode: cfg.mode, kind, version, pageOk, ms: Date.now() - t0 };
  } catch (e) {
    return {
      ok: false, mode: cfg.mode, ms: Date.now() - t0,
      code: e.code || 'CHROMIUM_ERROR',
      error: String((e && e.message) || e),
    };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

// Admin panel ke liye status (key kabhi poori nahi, masked hi).
function chromiumStatus() {
  const cfg = chromiumConfig();
  return {
    mode: cfg.mode,
    url: cfg.url,
    urlSet: Boolean(cfg.url),
    keyMasked: config.mask(cfg.key),
    keySet: Boolean(cfg.key),
    auth: cfg.auth,
    disabled: chromiumDisabled(),
    connected: Boolean(sharedBrowser && sharedBrowser.isConnected()),
    kind: sharedKind,
    localLaunches,
    remoteConnects,
  };
}

module.exports = {
  browserMode,
  chromiumConfig,
  chromiumDisabled,
  chromiumError,
  connectRemote,
  getSharedBrowser,
  prewarmBrowser,
  closeSharedBrowser,
  testChromiumConnection,
  chromiumStatus,
  loadChromium,
};
