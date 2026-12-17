// Anti-block for the form filler (option 6): proxy rotation + browser
// fingerprint rotation + human-like behaviour, so the form site sees a
// different, ordinary-looking visitor on each job instead of the same
// headless bot every time.
//
// Proxy pool: PROXY_LIST (comma-separated, user-supplied working proxies)
// PLUS this VM's own egress proxy (HTTPS_PROXY / https_proxy). The egress
// proxy is ALWAYS in the pool — it is the only known-good route out of this
// VM (direct egress fails TLS), so a job never gets stranded with only dead
// proxies. Extra proxies only help if the user adds working ones.
// NEVER log a full proxy URL — it may contain credentials. Log only host.
//
// Fingerprint: a realistic Chrome user-agent (desktop Windows/macOS or
// Android mobile) with a matching viewport, locale and timezone, picked
// fresh per job. Timezone stays India-plausible (mostly Asia/Kolkata).
//
// Human-like: random pauses between actions and keystroke-by-keystroke
// typing instead of instant fills.
const { URL } = require('url');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function enabled() {
  const v = String(process.env.ANTIBLOCK_ENABLED || '1').trim().toLowerCase();
  return v !== '0' && v !== 'false' && v !== 'no' && v !== 'off';
}

function randInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

// --- Proxy pool ------------------------------------------------------------
function getProxyPool() {
  const pool = [];
  const add = (u) => {
    const s = String(u || '').trim();
    if (!s || pool.includes(s)) return;
    try { new URL(s); pool.push(s); } catch (_) { /* ignore bad entry */ }
  };
  String(process.env.PROXY_LIST || '').split(',').forEach(add);
  add(process.env.HTTPS_PROXY || process.env.https_proxy || '');
  return pool;
}

// Host (no credentials) for safe logging, e.g. "proxy.example.com:8080".
function proxyHostForLog(proxyUrl) {
  try {
    const u = new URL(proxyUrl);
    return u.host || proxyUrl;
  } catch (_) {
    return String(proxyUrl || '').replace(/\/\/[^@]*@/, '//').replace(/^https?:\/\//, '');
  }
}

function pickProxy(exclude) {
  const pool = getProxyPool().filter((p) => p !== exclude);
  return pool.length ? pick(pool) : null;
}

// --- Fingerprint -----------------------------------------------------------
const DESKTOP_UAS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
];
const MOBILE_UAS = [
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
];
const DESKTOP_VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1366, height: 768 },
  { width: 1536, height: 864 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
];
const MOBILE_VIEWPORTS = [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
  { width: 412, height: 915 },
  { width: 360, height: 780 },
];

function pickFingerprint() {
  const mobile = Math.random() < 0.35; // ~1 in 3 jobs looks like a phone
  const userAgent = mobile ? pick(MOBILE_UAS) : pick(DESKTOP_UAS);
  const viewport = mobile ? pick(MOBILE_VIEWPORTS) : pick(DESKTOP_VIEWPORTS);
  return {
    userAgent,
    viewport,
    locale: pick(['en-IN', 'en-IN', 'en-US', 'hi-IN']),
    // Mostly Kolkata; a couple of nearby zones for variety.
    timezoneId: pick(['Asia/Kolkata', 'Asia/Kolkata', 'Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore']),
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1,
    device: mobile ? 'mobile' : 'desktop',
  };
}

// One fresh profile per job: proxy + fingerprint. When anti-block is off,
// returns the plain defaults (single egress proxy, default fingerprint).
function newProfile() {
  if (!enabled()) {
    return {
      proxy: process.env.HTTPS_PROXY || process.env.https_proxy || '',
      fingerprint: null,
      antiBlock: false,
    };
  }
  return {
    proxy: pickProxy(),
    fingerprint: pickFingerprint(),
    antiBlock: true,
  };
}

// Chromium launch flags that drop the most obvious automation marker.
function launchArgs() {
  return [
    '--disable-blink-features=AutomationControlled',
    '--disable-dev-shm-usage',
    '--lang=en-IN',
    '--no-first-run',
    '--disable-default-apps',
    '--disable-component-update',
    '--mute-audio',
  ];
}

// Minimal init script: hide the webdriver flag and present a normal
// window.chrome. Runs before the page's own scripts.
function stealthInitScript() {
  return () => {
    try {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
    } catch (_) {}
    try {
      if (!window.chrome) window.chrome = { runtime: {} };
    } catch (_) {}
  };
}

// --- Human-like behaviour --------------------------------------------------
// Pause between two actions (ms): a short, human-feeling gap.
function pause() {
  return randInt(250, 900);
}

// Per-keystroke delay for typing (ms).
function typeDelay() {
  return randInt(40, 120);
}

// Input types where keystroke typing behaves like a real user. Date/number
// and similar inputs get an instant fill instead (typing into them is flaky).
const TEXT_LIKE_TYPES = new Set([
  'text', 'search', 'tel', 'email', 'password', 'url', 'textarea', '',
]);

function isTextLike(type) {
  return TEXT_LIKE_TYPES.has(String(type || '').toLowerCase());
}

module.exports = {
  sleep,
  enabled,
  randInt,
  getProxyPool,
  proxyHostForLog,
  pickProxy,
  pickFingerprint,
  newProfile,
  launchArgs,
  stealthInitScript,
  pause,
  typeDelay,
  isTextLike,
};
