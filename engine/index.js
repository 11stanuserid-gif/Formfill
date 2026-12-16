// Generic form-filling engine (Playwright + Chromium).
//
// Fills ANY generic web form: detects fields by label / name / placeholder /
// id / type, fills text, selects, radios, checkboxes and file inputs,
// detects captchas (solved via src/captcha.js when a key is configured,
// otherwise the job reports `needs_captcha` and does NOT fake it),
// detects an OTP step, pauses for the caller's otpProvider() to return the
// OTP, submits it, then captures the result text + a screenshot.
//
// Test fixture: test-form.html uses data-sitekey="test-site-key". That is a
// local fake captcha — the engine simply ticks its checkbox and continues.
// Real sitekeys always go through the captcha solver (or pause if disabled).
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// Build a branded result card from the actual verify API response, used
// as the FALLBACK result screenshot when the site's own result page cannot
// be reached in-page (see navigateToSiteResultPage + THANKYOU-INVESTIGATION.md
// for why a direct load can never show it). The card shows the REAL result:
// win/lose, the actual reward code, and the site's own message — never a
// generic page. Styled in the Gold Drop brand (teal + gold).
function buildResultCard(verifyResult, phone, usedFields) {
  const v = (verifyResult && typeof verifyResult === 'object') ? verifyResult : {};
  const msg = String(v.message || '').trim();
  const codeKeys = ['code', 'voucher', 'voucherCode', 'voucher_code', 'rewardCode', 'reward_code', 'coupon', 'couponCode', 'coupon_code', 'giftCode', 'gift_code', 'prizeCode', 'prize_code', 'reward', 'prize'];
  let code = '';
  const scan = (obj) => {
    if (!obj || typeof obj !== 'object' || code) return;
    for (const [k, val] of Object.entries(obj)) {
      if (code) return;
      if (codeKeys.includes(k) && (typeof val === 'string' || typeof val === 'number') && String(val).trim()) { code = String(val).trim(); return; }
      if (val && typeof val === 'object') scan(val);
    }
  };
  scan(v);
  const lower = msg.toLowerCase();
  const winTypeRaw = String(v.win_type || v.winType || 'none').trim() || 'none';
  const isWin = !!code || /congrat|won|winner|reward|voucher|cashback|prize|success/.test(lower);
  // win_type "none" is the site's own loss marker — trust it over the
  // message text (a "THANK YOU FOR YOUR PARTICIPATION" message with
  // win_type none is a loss, not a neutral result).
  const isLose = !isWin && (/better luck|try again|not.*win|no prize|no reward|sorry/.test(lower) || /^(none|no|null|lose|lost)$/i.test(winTypeRaw));
  const title = isWin ? '🎉 CONGRATULATIONS! YOU WON!' : (isLose ? '⚠️ BETTER LUCK NEXT TIME' : '✅ THANK YOU!');
  const winType = winTypeRaw.charAt(0).toUpperCase() + winTypeRaw.slice(1);
  const rewardText = code || (isWin ? (msg || 'You won!') : 'Better Luck Next Time');
  const uf = (usedFields && typeof usedFields === 'object') ? usedFields : {};
  const name = String(uf.name || '').trim();
  const batchCode = String(uf.batchCode || '').trim();
  const pincode = String(uf.pincode || '').trim();
  const masked = phone ? (String(phone).length >= 7 ? (String(phone).slice(0, 3) + '****' + String(phone).slice(-3)) : ('******' + String(phone).slice(-4))) : '';
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const row = (label, value) => value ? `<div class="row"><span class="lbl">${esc(label)}</span><span class="val">${esc(value)}</span></div>` : '';
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{background:#0e7c7b;font-family:Arial,Helvetica,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}
    .card{background:#fff;border-radius:24px;max-width:420px;width:100%;padding:32px 28px;box-shadow:0 12px 40px rgba(0,0,0,.35)}
    .logo{font-size:28px;font-weight:900;color:#0e7c7b;letter-spacing:1px;text-align:center}
    .logo span{color:#d4a017}
    .badge{display:block;text-align:center;margin:10px 0 16px;color:#8a6d00;font-weight:700;font-size:12px;letter-spacing:2px}
    h1{font-size:24px;color:#123;margin:6px 0 16px;text-align:center;line-height:1.3}
    .rows{border-top:1px solid #eee;padding-top:8px}
    .row{display:flex;justify-content:space-between;gap:12px;padding:9px 2px;border-bottom:1px solid #f0f0f0;font-size:15px}
    .row .lbl{color:#888;font-weight:700;white-space:nowrap}
    .row .val{color:#123;font-weight:700;text-align:right;word-break:break-all}
    .codebox{background:#fff8dc;border:2px dashed #d4a017;border-radius:14px;padding:16px;margin:16px 0 6px;text-align:center}
    .codebox .lbl{font-size:12px;letter-spacing:2px;color:#8a6d00;font-weight:700}
    .codebox .code{font-size:28px;font-weight:900;color:#123;letter-spacing:2px;margin-top:6px;word-break:break-all}
    .foot{font-size:14px;color:#0e7c7b;font-weight:700;text-align:center;margin-top:16px}
  </style></head><body><div class="card">
    <div class="logo">GOLD <span>DROP</span></div>
    <div class="badge">GOLD DHAMAKA &bull; RESULT</div>
    <h1>${esc(title)}</h1>
    <div class="rows">
      ${row('🆘 User', name)}
      ${row('📍 Mobile', masked)}
      ${row('✨ Win Type', winType)}
      ${row('% Reward', rewardText)}
      ${row('🔖 Batch Code', batchCode)}
      ${row('📍 Pincode', pincode)}
    </div>
    ${code ? `<div class="codebox"><div class="lbl">YOUR CODE</div><div class="code">${esc(code)}</div></div>` : ''}
    <div class="foot">${isWin ? 'Claim your reward now!' : 'Try with another number'}</div>
  </div></body></html>`;
  return {
    html,
    data: {
      title, isWin, code,
      rows: [
        ['User', name],
        ['Mobile', masked],
        ['Win Type', winType],
        ['Reward', rewardText],
        ['Batch Code', batchCode],
        ['Pincode', pincode],
      ],
      foot: isWin ? 'Claim your reward now!' : 'Try with another number',
    },
  };
}

// Gold Drop REAL result page (decoded from the site bundle 2026-12-10,
// see THANKYOU-INVESTIGATION.md). After OTP verify the site's own OTP
// page (component wQ) does exactly this:
//   store.dispatch({type:'auth/setAccessToken', payload: response.accessToken})
//   navigate(PQ[response.win_type] ?? '/thankyou',
//            {replace:true, state:{reward: response.reward}})
// where PQ = {mega:'/gold-voucher', grand:'/gold-voucher',
//             cashback:'/cashback', none:'/thankyou'}.
// The three result pages are all wrapped in the qN layout, which renders
// its children ONLY when state.auth.accessToken is set in the Redux store
// — otherwise it <Navigate>s to '/'. And the App's mount effect calls
// createUser() then navigates to '/' on every full page load. So a plain
// page.goto('/thankyou') can NEVER show the real page, and neither can a
// history.pushState + popstate (the App installs a popstate listener that
// bounces to '/'). The only way in from outside the site's own code is:
// find the Redux store + the React Router navigator through the React
// fiber tree (both are Context.Provider values, reachable by walking the
// .return chain up from any mounted DOM element), dispatch the token,
// then call navigator.replace(route, {reward}). No reload, no popstate.
const SITE_RESULT_ROUTES = { mega: '/gold-voucher', grand: '/gold-voucher', cashback: '/cashback', none: '/thankyou' };
const SITE_RESULT_MARKERS = { '/thankyou': '.thank-you-page', '/gold-voucher': '.gold-voucher-page', '/cashback': '.cashback-page' };

async function navigateToSiteResultPage(page, verifyResult, log) {
  const v = (verifyResult && typeof verifyResult === 'object') ? verifyResult : {};
  const route = SITE_RESULT_ROUTES[String(v.win_type || 'none')] || '/thankyou';
  const marker = SITE_RESULT_MARKERS[route] || '.thank-you-page';
  const accessToken = (typeof v.accessToken === 'string' && v.accessToken) ? v.accessToken : '';
  if (!accessToken) return { ok: false, error: 'no-accessToken-in-verify-response' };
  let nav;
  try {
    nav = await page.evaluate(({ route, reward, accessToken }) => {
      const fiberOf = (el) => {
        if (!el) return null;
        const k = Object.keys(el).find((x) => x.indexOf('__reactFiber$') === 0 || x.indexOf('__reactContainer$') === 0);
        if (!k) return null;
        const val = el[k];
        return val && val.current ? val.current : val;
      };
      const els = document.body ? document.body.querySelectorAll('*') : [];
      let store = null;
      let navigator = null;
      let starts = 0;
      for (const el of els) {
        if (store && navigator) break;
        if (starts >= 25) break;
        const f0 = fiberOf(el);
        if (!f0) continue;
        starts++;
        let f = f0;
        let steps = 0;
        while (f && steps++ < 600) {
          const mp = f.memoizedProps;
          if (mp && mp.value && typeof mp.value === 'object') {
            const val = mp.value;
            if (!store && val.store && typeof val.store.dispatch === 'function' && typeof val.store.getState === 'function') store = val.store;
            if (!navigator && val.navigator && typeof val.navigator.push === 'function' && typeof val.navigator.replace === 'function' && typeof val.navigator.go === 'function') navigator = val.navigator;
          }
          if (store && navigator) break;
          f = f.return;
        }
      }
      if (!store) return { ok: false, error: 'redux-store-not-found' };
      if (!navigator) return { ok: false, error: 'router-navigator-not-found' };
      try {
        store.dispatch({ type: 'auth/setAccessToken', payload: accessToken });
      } catch (e) {
        return { ok: false, error: 'dispatch-failed:' + String((e && e.message) || e) };
      }
      try {
        navigator.replace(route + window.location.search, { reward: reward == null ? null : reward });
      } catch (e) {
        return { ok: false, error: 'navigate-failed:' + String((e && e.message) || e) };
      }
      return { ok: true };
    }, { route, reward: (v.reward == null ? null : v.reward), accessToken });
  } catch (e) {
    return { ok: false, error: 'evaluate-failed:' + String((e && e.message) || e) };
  }
  if (!nav || !nav.ok) {
    if (log) log(`site-result navigation failed (${route}): ${(nav && nav.error) || 'unknown'}`);
    return { ok: false, error: (nav && nav.error) || 'unknown' };
  }
  try {
    await page.waitForSelector(marker, { timeout: 6000 });
    await page.waitForTimeout(500);
  } catch (_) {
    if (log) log(`site-result page marker ${marker} not seen after navigation to ${route}`);
    return { ok: false, error: 'result-marker-not-seen:' + marker };
  }
  return { ok: true, route };
}
// Chromium API mode (2026-12-16): browser ka saara kaam src/chromium.js
// me hai — 'api' mode me Chromium alag server se API key + base URL se
// chalta hai (is machine par install hi nahi, chhota device bhi chalega),
// 'local' mode me isi machine ka Chromium. Lazy Playwright load bhi wahi
// hai (Termux par require time throw se bachne ke liye).
const chromiumMod = require('../src/chromium');
const captcha = require('../src/captcha');
const antiblock = require('../src/antiblock');
const directSubmit = require('../src/direct-submit');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// SolveGate Turnstile solver (2026-12-10): the Gold Drop form's server
// verifies a Cloudflare Turnstile token, and no token can be produced on
// this VM (browser flagged, arkose solver fails). SolveGate solves it via
// its own browser fleet — POST /v1/solve {gate, sitekey, url} returns a
// live single-use token (~1-2s, first 1,000 solves free, then $0.40/1k).
// The live API key lives in the Secure Vault as custom.solvegate; the
// Python helper (~/workspace/custom-connectors/custom.solvegate/bin/solve.py)
// fetches it via the authd surrogate, so no secret is ever in this file.
// Returns the token string, or '' when solving fails (caller falls back
// to the page token / captcha_manual).
const SOLVEGATE_HELPER = path.join(__dirname, '..', '..', 'custom-connectors', 'custom.solvegate', 'bin', 'solve.py');
const GOLD_DROP_SITEKEY = '0x4AAAAAAGE1rl5Luu7yDEl0';
function solveTurnstileViaSolveGate(sitekey, url, timeoutMs = 120000) {
  return new Promise((resolve) => {
    execFile('python3', [SOLVEGATE_HELPER, '--sitekey', sitekey, '--url', url, '--timeout', String(Math.floor(timeoutMs / 1000))], { timeout: timeoutMs + 15000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve('');
      try {
        const res = JSON.parse(String(stdout).trim());
        if (res.status === 'solved' && res.mode === 'live' && typeof res.token === 'string' && res.token) return resolve(res.token);
      } catch (_) {}
      resolve('');
    });
  });
}

// Arkose captcha solver (user's own, 2026-12-15): SolveGate-compatible
// format on arkose.coinivo.bond. POST /v1/solve {gate, sitekey, url,
// async:true} -> {id, status:pending}; poll GET /v1/solve/{id} ->
// {status:solved, mode:live, token} | {status:failed, error}. Solves via
// URnetwork residential exit (free), ~26-30s, first try can fail when the
// exit rotates. Key from env (ARKOSE_CAPTCHA_KEY, fallback CAPTCHA_API_KEY).
function arkoseBase() {
  return require('../src/config').get('ARKOSE_BASE') || 'https://arkose.coinivo.bond';
}
// Chromium-free mode (2026-12-15): jab solver+proxy localhost pe ho to
// bot bina Chromium ke bhi chal sakta hai — proxy route primary hai,
// result text me aata hai, screenshot skip. Admin Keys se on/off.
// Android par LOCAL Chromium nahi chal sakta (khud OFF), lekin API mode
// me Chromium bahar ke server par hai isliye phone par bhi chal sakta
// hai — ye faisla src/chromium.js karta hai.
function chromiumDisabled() {
  return chromiumMod.chromiumDisabled();
}
function arkoseCall(method, reqPath, body) {
  return new Promise((resolve) => {
    const key = require('../src/config').get('ARKOSE_CAPTCHA_KEY') || require('../src/config').get('CAPTCHA_API_KEY') || '';
    if (!key) return resolve(null);
    let u;
    try { u = new URL(reqPath, arkoseBase()); } catch (_) { return resolve(null); }
    const data = body ? JSON.stringify(body) : null;
    const lib = u.protocol === 'https:' ? require('https') : require('http');
    const req = lib.request({
      hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method,
      headers: { 'X-API-Key': key, 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
      timeout: 30000,
    }, (res) => {
      let c = '';
      res.on('data', (d) => { c += d; });
      res.on('end', () => { try { resolve(JSON.parse(c)); } catch (_) { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    if (data) req.write(data);
    req.end();
  });
}
async function solveTurnstileViaArkose(sitekey, url, timeoutMs = 100000) {
  const created = await arkoseCall('POST', '/v1/solve', { gate: 'turnstile', sitekey, url, async: true });
  const id = created && (created.id || created.job_id);
  if (!id) return '';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    const p = await arkoseCall('GET', '/v1/solve/' + id);
    if (!p) continue;
    if (p.status === 'solved' && typeof p.token === 'string' && p.token) return p.token;
    if (p.status === 'failed') return '';
  }
  return '';
}

// Turnstile token pool (2026-12-15): Arkose is the primary solver (free,
// user's own) but takes ~26-30s and can fail on a bad exit. Keep a pool of
// pre-solved tokens so jobs get one instantly; refill in the background.
// Tokens are single-use, valid ~300s; drop any older than 240s. On-demand
// Arkose solve (one retry) when the pool is empty, SolveGate as last-resort
// fallback so a job never dies for want of a token.
const TOKEN_POOL_TARGET = Math.max(1, parseInt(process.env.TOKEN_POOL_TARGET || '4', 10) || 4);
const TOKEN_MAX_AGE_MS = 240000;
const tokenPool = []; // [{ token, at }]
let poolRefillInFlight = 0;
function pruneTokenPool() {
  const now = Date.now();
  for (let i = tokenPool.length - 1; i >= 0; i--) {
    if (now - tokenPool[i].at >= TOKEN_MAX_AGE_MS) tokenPool.splice(i, 1);
  }
}
function refillTokenPool() {
  pruneTokenPool();
  const need = TOKEN_POOL_TARGET - tokenPool.length - poolRefillInFlight;
  for (let i = 0; i < need; i++) {
    poolRefillInFlight++;
    solveTurnstileViaArkose(GOLD_DROP_SITEKEY, 'https://golddropgolddhamaka.com/register')
      .then((token) => { if (token) tokenPool.push({ token, at: Date.now() }); })
      .catch(() => {})
      .finally(() => { poolRefillInFlight--; });
  }
}
async function getTurnstileToken(onStatus) {
  const status = typeof onStatus === 'function' ? onStatus : () => {};
  pruneTokenPool();
  if (tokenPool.length) {
    const { token } = tokenPool.shift();
    refillTokenPool();
    return token;
  }
  // Pool empty — solve on demand via Arkose, up to 3 attempts (exit
  // rotation can fail the first tries), then SolveGate fallback. Status
  // is shown to the user so a slow solve does not look stuck.
  refillTokenPool();
  let token = '';
  for (let attempt = 1; attempt <= 3 && !token; attempt++) {
    status(attempt === 1 ? 'Solving captcha...' : `Solving captcha... (try ${attempt}/3)`);
    token = await solveTurnstileViaArkose(GOLD_DROP_SITEKEY, 'https://golddropgolddhamaka.com/register').catch(() => '');
  }
  if (!token) {
    status('Using backup captcha solver...');
    token = await solveTurnstileViaSolveGate(GOLD_DROP_SITEKEY, 'https://golddropgolddhamaka.com/').catch(() => '');
  }
  return token || '';
}
// Warm the pool at startup so early jobs get instant tokens.
refillTokenPool();

// Arkose Telangana proxy API (user's own, 2026-12-15): POST /v1/proxy
// {url, method, headers, body} for JSON calls, or {url, method, form,
// files:[{field, filename, content_type, data_base64}]} for multipart.
// The server builds the request and sends it from a Telangana residential
// exit (Hyderabad). Verified live: session keys, register (data+photo),
// and token validation all work through it. This is the PRIMARY Gold Drop
// route now (free pool is the browser fallback). Key from env
// ARKOSE_PROXY_KEY. Returns the parsed outer response ({body, elapsed_ms,
// country_fallback, ...}) or null on transport failure.
function arkoseProxyCall(payload) {
  return new Promise((resolve) => {
    const key = require('../src/config').get('ARKOSE_PROXY_KEY') || '';
    if (!key) return resolve(null);
    let u;
    try { u = new URL('/v1/proxy', arkoseBase()); } catch (_) { return resolve(null); }
    const data = JSON.stringify(payload);
    const lib = u.protocol === 'https:' ? require('https') : require('http');
    const req = lib.request({
      hostname: u.hostname, port: u.port || undefined, path: u.pathname, method: 'POST',
      headers: { 'X-API-Key': key, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
      timeout: 130000,
    }, (res) => {
      let c = '';
      res.on('data', (d) => { c += d; });
      res.on('end', () => {
        try {
          const outer = JSON.parse(c);
          resolve(outer && typeof outer.body === 'string' ? outer : null);
        } catch (_) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.write(data);
    req.end();
  });
}
const GOLD_DROP_ORIGIN = 'https://golddropgolddhamaka.com';
// When the Telangana exit gets rate-limited (429), skip the proxy route
// until this timestamp and use the browser route instead.
let proxyRouteCooldownUntil = 0;
// The proxy API currently serves ONE sticky Telangana exit IP (verified
// 2026-12-15: repeated calls + session param all return the same IP), so
// true IP rotation is not available bot-side. Protect that single IP:
// after 3 proxy-route register attempts, rest it for 5 minutes (browser
// route meanwhile), per user instruction "ek IP 2-3 time use only".
const proxyIpUsage = new Map(); // exit IP -> register count
const PROXY_MAX_REGISTERS_BEFORE_REST = 3;
const PROXY_REST_MS = 5 * 60 * 1000;
// Render an HTML card to a PNG via the shared browser (no site load).
async function renderCardShot(html, shotDir, cardData) {
  if (chromiumDisabled()) {
    // Bina Chromium ke result image (admin Keys se control, default ON)
    if (require('../src/config').get('RESULT_IMAGE') === '0' || !cardData) return null;
    try {
      const out = path.join(shotDir, `order-${Date.now()}-result.png`);
      await require('../src/result-card').renderResultCardPng(cardData, out);
      return fs.existsSync(out) ? out : null;
    } catch (_) { return null; }
  }
  const cardPath = path.join(shotDir, `order-${Date.now()}-result.png`);
  let context = null;
  try {
    const browser = await getSharedBrowser();
    context = await browser.newContext({ viewport: { width: 480, height: 800 } });
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(300);
    await page.screenshot({ path: cardPath }).catch(() => {});
  } catch (_) { /* screenshot is best-effort */ }
  if (context) await context.close().catch(() => {});
  return fs.existsSync(cardPath) ? cardPath : null;
}
// Full Gold Drop flow via the Telangana proxy API. Returns the same result
// shape as the browser fast path, or { transportFail: true } when the
// proxy could not reach the site BEFORE the OTP was sent (caller then
// falls back to the browser route — no point charged, no OTP orphaned).
async function runGoldDropViaProxy(opts) {
  const { nameRecord, email, phone, otpProvider, onProgress = () => {}, onStatus, onDetails, screenshotsDir, earlyToken } = opts;
  const log = (m) => onProgress(m);
  const status = typeof onStatus === 'function' ? onStatus : () => {};
  const details = typeof onDetails === 'function' ? onDetails : () => {};
  const shotDir = screenshotsDir || path.join(__dirname, '..', 'data', 'screenshots');
  fs.mkdirSync(shotDir, { recursive: true });
  const shotPath = path.join(shotDir, `order-${Date.now()}.png`);
  const fieldsFilled = ['name', 'mobile', 'email', 'pincode', 'batchCode'];
  // Rotation (2026-12-15): a fresh session per job = a fresh Telangana/AP
  // exit IP per job, while all steps of THIS job (keys/register/verify)
  // stay on the same IP for session continuity.
  const proxySession = `job-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  status('Connecting to the site...');

  // 1) Session keys via proxy.
  const keysOuter = await arkoseProxyCall({
    url: `${GOLD_DROP_ORIGIN}/api/users`, method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ ipInfo: { status: 'success', country: 'India', countryCode: 'IN' } }),
    session: proxySession,
    timeout: 60,
  });
  const keysDec = keysOuter ? directSubmit.decodeResp(keysOuter.body) : null;
  if (!keysDec || !keysDec.userKey || !keysDec.dataKey) {
    const rateLimited = Boolean(keysOuter && (keysOuter.status === 429 || /too many requests/i.test(keysOuter.body || '')));
    log(`proxy route: session keys failed${rateLimited ? ' (429)' : ''} — ${rateLimited ? 'retry on fresh IP' : 'falling back to browser'}`);
    console.log(`[engine] proxy keys failed rateLimited=${rateLimited} status=${keysOuter && keysOuter.status}`);
    return { transportFail: true, rateLimited };
  }
  const userKey = String(keysDec.userKey);
  const dataKey = String(keysDec.dataKey);
  log(`proxy route: session keys OK (Telangana exit, fallback=${keysOuter.country_fallback})`);

  // 2) Fields + token + register (multipart data + photo) via proxy.
  const mobile10 = String(phone || '').replace(/\D/g, '').slice(-10);
  const fields = {
    name: (nameRecord && (nameRecord.full_name || `${nameRecord.first_name || ''} ${nameRecord.last_name || ''}`.trim())) || 'User',
    mobile: mobile10,
    email: email || '',
    pincode: nextPinCode(),
    code: randomBatchCode(),
  };
  // Show the user what is being submitted (2026-12-15): name/email/batch/
  // pincode + the Telangana exit IP, above the sending status.
  details({ name: fields.name, email: fields.email, batchCode: fields.code, pincode: fields.pincode, ip: (keysOuter && keysOuter.proxy_ip) || null, region: 'Telangana/AP' });
  const turnstileToken = earlyToken ? await earlyToken.catch(() => '') : await getTurnstileToken(status).catch(() => '');
  const { data, ts } = directSubmit.replicatePC(fields, userKey, dataKey, turnstileToken || '');
  const photoPath = pickPackPhoto();
  const photoB64 = fs.existsSync(photoPath) ? fs.readFileSync(photoPath).toString('base64') : '';
  const regOuter = await arkoseProxyCall({
    url: `${GOLD_DROP_ORIGIN}/api/users/register/${userKey}?t=${ts}`,
    method: 'POST',
    form: { data },
    files: photoB64 ? [{ field: 'img', filename: 'pack.jpg', content_type: 'image/jpeg', data_base64: photoB64 }] : [],
    session: proxySession,
    timeout: 120,
  });
  const dec = regOuter ? directSubmit.decodeResp(regOuter.body) : null;
  if (!dec) {
    log('proxy route: register transport failed — falling back to browser');
    return { transportFail: true };
  }
  log(`proxy route: register decoded: ${JSON.stringify(dec)}`);
  // Single-IP protection: count register attempts per exit IP (proxy_ip
  // from the API response when present); after the cap, rest the proxy
  // route (browser route meanwhile). When the API gains real rotation,
  // each new IP starts with a fresh count automatically.
  const exitIp = (regOuter && regOuter.proxy_ip) || 'unknown';
  proxyIpUsage.set(exitIp, (proxyIpUsage.get(exitIp) || 0) + 1);
  if (proxyIpUsage.get(exitIp) >= PROXY_MAX_REGISTERS_BEFORE_REST) {
    proxyIpUsage.set(exitIp, 0);
    proxyRouteCooldownUntil = Math.max(proxyRouteCooldownUntil, Date.now() + PROXY_REST_MS);
    log(`proxy route: IP ${exitIp} used ${PROXY_MAX_REGISTERS_BEFORE_REST} times — resting 5 min`);
  }
  if ((regOuter && regOuter.status === 429) || dec.statusCode === 429 || /too many requests/i.test(dec.message || '')) {
    // Rate-limited exit IP (2026-12-15): with session rotation the next
    // attempt gets a fresh IP, so flag it and let runFillJob retry once
    // before cooling the route down / falling back to browser. OTP was
    // not sent, no point charged.
    log('proxy route: 429 rate limit — retry on fresh IP');
    console.log(`[engine] proxy register 429 exitIp=${exitIp}`);
    return { transportFail: true, rateLimited: true };
  }
  if (!(dec.statusCode === 200 || /success|otp/i.test(dec.message || ''))) {
    // Site decided — no fallback (same reasons as the browser path).
    const card = buildResultCard(dec, phone, { name: fields.name, batchCode: fields.code, pincode: fields.pincode });
    const failShot = (await renderCardShot(card.html, shotDir, card.data)) || shotPath;
    if (dec.messageId === 'token' || /security check/i.test(dec.message || '')) {
      return { success: false, reason: 'captcha_manual', resultText: 'Captcha needs manual solving (Turnstile token missing — server asked for a security check).', screenshotPath: failShot, fieldsFilled: [], captchaError: 'Turnstile token missing/invalid — server: Please complete the security check to continue.', captchaNotConfigured: false };
    }
    return { success: false, reason: 'site_error', resultText: dec.message || 'Site ne form reject kar diya.', screenshotPath: failShot, fieldsFilled: [] };
  }

  // 3) OTP sent — wait for the user, verify via proxy. From here the
  // session lives on the proxy route; no browser fallback.
  const maxOtpAttempts = 3;
  const maxResends = 2;
  let resendCount = 0;
  let attempt = 1;
  while (attempt <= maxOtpAttempts) {
    log(`proxy route: waiting for OTP (attempt ${attempt}/${maxOtpAttempts})...`);
    let otp = null;
    if (otpProvider) {
      try { otp = await otpProvider({ log }); } catch (_) { otp = null; }
    }
    if (!otp) {
      const card = buildResultCard({ message: 'No OTP received' }, phone, { name: fields.name, batchCode: fields.code, pincode: fields.pincode });
      const failShot = (await renderCardShot(card.html, shotDir, card.data)) || shotPath;
      return { success: false, reason: 'otp_missing', resultText: 'No OTP received (not sent within 5 minutes). Please try again.', screenshotPath: failShot, fieldsFilled };
    }
    if (otp === '__RESEND__') {
      if (resendCount < maxResends) {
        resendCount++;
        const rOuter = await arkoseProxyCall({
          url: `${GOLD_DROP_ORIGIN}/api/users/resend-otp/${userKey}`, method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          session: proxySession,
          timeout: 60,
        }).catch(() => null);
        const decR = rOuter ? directSubmit.decodeResp(rOuter.body) : null;
        if (decR) log(`proxy route: resend-otp decoded: ${JSON.stringify(decR)}`);
      }
      continue;
    }
    const otpDigits = String(otp).replace(/\D/g, '');
    const v = directSubmit.encryptPayload({ otp: otpDigits }, userKey, dataKey);
    // Verify via proxy; retry transport failures (OTP is precious).
    let decV = null;
    for (let tries = 0; tries < 3 && !decV; tries++) {
      const vOuter = await arkoseProxyCall({
        url: `${GOLD_DROP_ORIGIN}/api/users/verify-otp/${userKey}?t=${v.ts}`,
        method: 'POST',
        form: { data: v.data },
        session: proxySession,
        timeout: 60,
      }).catch(() => null);
      decV = vOuter ? directSubmit.decodeResp(vOuter.body) : null;
      if (!decV && tries < 2) await sleep(1500);
    }
    if (decV) log(`proxy route: verify-otp decoded: ${JSON.stringify(decV)}`);
    if (decV && decV.statusCode === 200) {
      // Winner count + result card in parallel (both best-effort).
      const usedFields = { name: fields.name, mobile: fields.mobile, batchCode: fields.code, pincode: fields.pincode };
      const card = buildResultCard(decV, phone, usedFields);
      const [winnerCount, resultShot] = await Promise.all([
        arkoseProxyCall({ url: `${GOLD_DROP_ORIGIN}/api/users/get-start/${userKey}`, method: 'POST', session: proxySession, timeout: 30 })
          .then((o) => {
            const d = o ? directSubmit.decodeResp(o.body) : null;
            return d && typeof d.winner_count === 'number' ? d.winner_count : null;
          })
          .catch(() => null),
        renderCardShot(card.html, shotDir, card.data),
      ]);
      if (typeof winnerCount === 'number') log(`site winner_count: ${winnerCount}`);
      return { success: true, reason: 'verified', resultText: 'Done! OTP verified — form submitted successfully.', verifyResult: decV, winnerCount, screenshotPath: resultShot || shotPath, usedFields, fieldsFilled };
    }
    if (decV && decV.messageId === 'otp' && /invalid/i.test(decV.message || '') && attempt < maxOtpAttempts) {
      log(`proxy route: wrong OTP (attempt ${attempt}) — asking again`);
      if (onProgress) onProgress('Wrong OTP — please send the correct OTP again.');
      attempt++;
      continue;
    }
    const card = buildResultCard(decV || { message: 'OTP could not be verified' }, phone, { name: fields.name, batchCode: fields.code, pincode: fields.pincode });
    const failShot = (await renderCardShot(card.html, shotDir, card.data)) || shotPath;
    return { success: false, reason: 'otp_invalid', resultText: (decV && decV.message) || 'OTP could not be verified. Please try again.', screenshotPath: failShot, fieldsFilled };
  }
  const card = buildResultCard({ message: 'OTP was wrong 3 times' }, phone, { name: fields.name, batchCode: fields.code, pincode: fields.pincode });
  const failShot = (await renderCardShot(card.html, shotDir, card.data)) || shotPath;
  return { success: false, reason: 'otp_invalid', resultText: 'OTP was wrong 3 times. Please try again.', screenshotPath: failShot, fieldsFilled };
}

// Obscura Bridge — PRIMARY browser engine (user 2026-12-10 ~09:26 IST:
// "Obscura ko primary kro, agr ye fail ho to secondary tumhara browser
// use ho"). Obscura is a one-shot /api/run eval — each call is a fresh
// page on the user's server. getSessionKeysViaObscura() loads the register
// page in Obscura's browser and calls /api/users from that page's context,
// returning {userKey, dataKey} or null. NOTE (retest 2026-12-10 ~09:25 IST):
// Cloudflare currently blocks /api/users from Obscura's IP ("Your request
// was blocked"), so this returns null until Obscura routes through the
// residential proxy — the local Chromium fallback then handles the job.
// Short timeout so a failed Obscura attempt does not slow jobs down.
const OBSCURA_RUN_HELPER = path.join(__dirname, '..', '..', 'custom-connectors', 'custom.obscura', 'bin', 'run.py');
const OBSCURA_KEYS_TIMEOUT_MS = 25000;
function getSessionKeysViaObscura(formUrl) {
  return new Promise((resolve) => {
    const script = `fetch('/api/users',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({ipInfo:{status:'success',country:'India',countryCode:'IN'}})}).then(r=>r.text()).then(t=>{try{const j=JSON.parse(t);if(j&&j.resp){const inner=JSON.parse(atob(j.resp));return JSON.stringify({userKey:inner.userKey?String(inner.userKey):null,dataKey:inner.dataKey?String(inner.dataKey):null});}return JSON.stringify({error:t.slice(0,120)});}catch(e){return JSON.stringify({error:t.slice(0,120)});}}).catch(e=>'ERR:'+e.message)`;
    execFile('python3', [OBSCURA_RUN_HELPER, '--action', 'eval', '--url', formUrl, '--script', script, '--wait', '--timeout', '25'], { timeout: OBSCURA_KEYS_TIMEOUT_MS + 10000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try {
        const out = JSON.parse(String(stdout).trim());
        const val = out && out.result && out.result.value;
        const parsed = typeof val === 'string' ? JSON.parse(val) : val;
        if (parsed && parsed.userKey && parsed.dataKey) return resolve({ userKey: parsed.userKey, dataKey: parsed.dataKey });
      } catch (_) {}
      resolve(null);
    });
  });
}

// Map a field's identifying text to a value kind.
function classifyField(info) {
  const hay = `${info.label} ${info.name} ${info.id} ${info.placeholder} ${info.type}`.toLowerCase();
  if (/e-?mail/.test(hay)) return 'email';
  if (/first.?name|given.?name/.test(hay)) return 'first_name';
  if (/last.?name|surname|family.?name/.test(hay)) return 'last_name';
  // A field literally called "name" (name="name", placeholder "Name*").
  // \bname\b matches the standalone word; the old ^name$ / name$ anchors
  // never matched because the hay ends with the input type ("text"), so a
  // plain Name field was left blank (Gold Drop order 8). First/last name
  // are already handled above, so this only catches a bare Name field.
  if (/(full.?name|applicant.?name|your.?name|\bname\b)/.test(hay)) return 'full_name';
  if (/phone|mobile|contact.?no|cell/.test(hay)) return 'phone';
  if (/batch.?code|batch.?no/.test(hay)) return 'batch_code';
  if (/date.?of.?birth|\bdob\b|birth.?date/.test(hay)) return 'dob';
  if (/pin.?code|zip|postal/.test(hay)) return 'pincode';
  if (/address|street|house/.test(hay)) return 'address';
  if (/city|town/.test(hay)) return 'city';
  if (/state|province/.test(hay)) return 'state';
  if (/country/.test(hay)) return 'country';
  if (/gender/.test(hay)) return 'gender';
  if (/age/.test(hay)) return 'age';
  return null;
}

// Random batch code, e.g. "GD7K3M9X2P" (10 chars). Promo forms ask for the
// Batch codes — the user gave two real pack codes to rotate between
// (2026-12-09): KKD2LS01261026 and KKD2LS05031126. They rotate one after
// the other (A, B, A, B, ...) instead of a random code. The rotation
// position is persisted in data/batch-rotation.json so it survives bot
// restarts and keeps alternating across orders.
const BATCH_CODES = ['KKD2LS01261026', 'KKD2LS05031126'];
// Admin-managed batch codes (2026-12-15): read from DB settings so the
// admin can add/remove pack codes without a code edit or restart.
let batchCodesCache = { at: 0, list: null };
function currentBatchCodes() {
  if (batchCodesCache.list && Date.now() - batchCodesCache.at < 15000) return batchCodesCache.list;
  let list = BATCH_CODES;
  try {
    const db = require('../src/db');
    const fromDb = db.getBatchCodes().filter(isValidBatchCode);
    if (fromDb.length) list = fromDb;
  } catch (_) {}
  batchCodesCache = { at: Date.now(), list };
  return list;
}
// Batch-code validation (2026-12-10 fix): the site's Yup schema requires
// a batch code to be alphanumeric and at most 20 chars. Validate every
// code in rotation at load so a stale/bad code is caught immediately
// (not after burning a point + a SolveGate solve), and use this helper
// whenever the admin adds new pack codes.
function isValidBatchCode(code) {
  return typeof code === 'string' && /^[a-zA-Z0-9]+$/.test(code) && code.length <= 20;
}
for (const c of BATCH_CODES) {
  if (!isValidBatchCode(c)) console.log(`[engine] WARNING: batch code "${c}" is not valid (must be alphanumeric, max 20 chars) — it will be rejected by the site`);
}
const BATCH_ROTATION_FILE = path.join(__dirname, '..', 'data', 'batch-rotation.json');
function nextBatchCode() {
  let idx = 0;
  try {
    const saved = JSON.parse(fs.readFileSync(BATCH_ROTATION_FILE, 'utf8'));
    if (typeof saved.idx === 'number') idx = saved.idx;
  } catch (_) { /* first use — start at 0 */ }
  const codes = currentBatchCodes();
  const code = codes[idx % codes.length];
  try {
    fs.mkdirSync(path.dirname(BATCH_ROTATION_FILE), { recursive: true });
    fs.writeFileSync(BATCH_ROTATION_FILE, JSON.stringify({ idx: (idx + 1) % codes.length }));
  } catch (_) {}
  return code;
}
// Backwards-compat alias (old callers used randomBatchCode).
function randomBatchCode() {
  return nextBatchCode();
}

// PIN codes — ONLY Telangana / Andhra Pradesh PINs (the offer is valid
// only in those two states; any other PIN gets rejected by the site).
// 543201 was removed 2026-12-10 (not a Telangana/AP PIN). Expanded
// 2026-12-10 with more Telangana (Hyderabad 500xxx) and Andhra Pradesh
// (Vijayawada 520xxx, Guntur 522xxx, Visakhapatnam 530xxx) PINs. They
// rotate in turn (like the batch codes) instead of a random pick.
// Rotation position is persisted in data/pin-rotation.json so it survives
// bot restarts.
const USER_PINS = [
  // Telangana (Hyderabad)
  '500001', '500032', '500081', '500002', '500007', '500016',
  '500038', '500050', '500072', '500084', '500091',
  // Andhra Pradesh (Vijayawada, Guntur, Visakhapatnam, Tirupati,
  // Nellore, Kurnool, Anantapur, Rajahmundry)
  '522601', '520001', '520010', '522001', '522007',
  '530001', '530002', '530016', '530027',
  '520002', '520004', '522002', '522004',
  '530003', '530007', '530013',
  '517501', '524001', '518001', '515001', '533101',
];
const PIN_ROTATION_FILE = path.join(__dirname, '..', 'data', 'pin-rotation.json');
function nextPinCode() {
  let idx = 0;
  try {
    const saved = JSON.parse(fs.readFileSync(PIN_ROTATION_FILE, 'utf8'));
    if (typeof saved.idx === 'number') idx = saved.idx;
  } catch (_) { /* first use — start at 0 */ }
  const pin = USER_PINS[idx % USER_PINS.length];
  try {
    fs.mkdirSync(path.dirname(PIN_ROTATION_FILE), { recursive: true });
    fs.writeFileSync(PIN_ROTATION_FILE, JSON.stringify({ idx: (idx + 1) % USER_PINS.length }));
  } catch (_) {}
  return pin;
}

function valueFor(kind, ctx) {
  const n = ctx.nameRecord;
  switch (kind) {
    case 'email': return ctx.email;
    case 'phone': return ctx.phone;
    case 'first_name': return n.first_name;
    case 'last_name': return n.last_name;
    case 'full_name': return n.full_name;
    case 'batch_code': return randomBatchCode();
    case 'dob': return '1998-05-14';
    case 'pincode': return nextPinCode();
    case 'address': return 'H No 12, Street 4, Near Main Market';
    case 'city': return 'New Delhi';
    case 'state': return 'Delhi';
    case 'country': return 'India';
    case 'gender': return n.gender === 'F' ? 'Female' : 'Male';
    case 'age': return '27';
    default: return null;
  }
}

async function collectFields(page) {
  return page.evaluate(() => {
    const els = [...document.querySelectorAll('input, select, textarea')];
    return els.map((el, i) => {
      let label = '';
      if (el.id) {
        const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (l) label = l.innerText.trim();
      }
      if (!label) {
        const wrap = el.closest('label');
        if (wrap) label = wrap.innerText.trim();
      }
      if (!label) {
        const parent = el.closest('div, p, td');
        const l = parent && parent.querySelector('label');
        if (l) label = l.innerText.trim();
      }
      if (!label) {
        // Fallback: text of the closest container. The terms text next to
        // a checkbox often lives in a sibling <span>, not a <label>, so
        // without this the terms checkbox is never recognised and never
        // ticked (Gold Drop order 8). Keep it short to avoid pulling in a
        // whole section's text.
        const wrap = el.closest('div, p, td');
        if (wrap) label = (wrap.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      }
      const rect = el.getBoundingClientRect();
      return {
        index: i,
        tag: el.tagName.toLowerCase(),
        type: (el.type || '').toLowerCase(),
        name: el.name || '',
        id: el.id || '',
        placeholder: el.placeholder || '',
        label: label.replace(/\s+/g, ' ').slice(0, 80),
        required: !!el.required,
        visible: rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden',
        options: el.tagName === 'SELECT' ? [...el.options].map((o) => o.text) : undefined,
        checked: el.type === 'checkbox' || el.type === 'radio' ? !!el.checked : undefined,
      };
    });
  });
}

async function fillFields(page, ctx, log) {
  // The SPA can mount late or re-render: poll until the fields are
  // actually present and visible (up to 30s) instead of trusting a
  // single snapshot that may catch an empty / transitional DOM.
  let fields = [];
  for (let i = 0; i < 15; i++) {
    fields = await collectFields(page);
    if (fields.some((f) => f.visible)) break;
    await page.waitForTimeout(2000);
  }
  const filled = [];
  const skipped = [];
  // Photo: the Gold Drop form will not submit without a pack photo
  // (its JS validation silently blocks the submit — no API call at all
  // — even though the file input is not HTML-required). Upload the
  // configured pack photo (PACK_PHOTO_PATH) or the bundled placeholder
  // so the form can actually submit. A real pack photo from the user
  // should replace the placeholder when available.
  const photoPath = process.env.PACK_PHOTO_PATH
    || require('path').join(__dirname, '..', 'data', 'pack-placeholder.jpg');
  try {
    const fileInput = page.locator('input[type="file"]').first();
    if (await fileInput.count()) {
      await fileInput.setInputFiles(photoPath, { timeout: 15000 });
      filled.push('photo = pack photo uploaded');
      log('photo upload kar diya');
    }
  } catch (e) {
    log(`photo upload failed: ${e.message}`);
  }
  for (const f of fields) {
    if (!f.visible) { skipped.push(`${f.name || f.id || f.type} (hidden)`); continue; }
    if (f.type === 'hidden' || f.type === 'submit' || f.type === 'button') continue;
    const kind = classifyField(f);
    const handle = page.locator('input, select, textarea').nth(f.index);

    if (f.tag === 'select') {
      const want = kind ? valueFor(kind, ctx) : null;
      let picked = null;
      if (want && f.options.some((o) => o.toLowerCase().includes(String(want).toLowerCase()))) {
        picked = f.options.find((o) => o.toLowerCase().includes(String(want).toLowerCase()));
      } else {
        picked = f.options.find((o) => o.trim() && !/select|choose|--|pick/i.test(o));
      }
      if (picked) { await handle.selectOption({ label: picked }); filled.push(`${f.label || f.name} = ${picked}`); await antiblock.sleep(antiblock.pause()); }
      else skipped.push(`${f.name || f.id} (no option)`);
      continue;
    }
    if (f.type === 'radio') {
      const want = kind === 'gender' ? valueFor('gender', ctx) : null;
      const label = (f.label || '').toLowerCase();
      // Word-boundary match: "female" contains "male" as a substring, so a
      // plain includes() would tick both radios.
      if (want && new RegExp(`\\b${want.toLowerCase()}\\b`).test(label)) { await handle.check(); filled.push(`${f.label || f.name} = ${want}`); }
      else if (!kind) { /* pick first radio of the group only once */ }
      continue;
    }
    if (f.type === 'checkbox') {
      const label = `${f.label} ${f.name}`.toLowerCase();
      if (/agree|accept|terms|consent|not.?a.?robot|verify/i.test(label)) {
        // Real captchas are handled by the captcha step, not here.
        if (/not.?a.?robot|verify/i.test(label)) { skipped.push(`${f.label || f.name} (captcha checkbox — handled later)`); continue; }
        await handle.check(); filled.push(`${f.label || f.name} = checked`);
      }
      continue;
    }
    if (f.type === 'file') {
      skipped.push(`${f.name || f.id} (file upload — no file provided)`);
      continue;
    }
    // Text-like inputs.
    const val = kind ? valueFor(kind, ctx) : null;
    if (val !== null && val !== undefined) {
      await humanFill(handle, val, f.type);
      filled.push(`${f.label || f.name || f.type} = ${val}`);
    } else if (f.required) {
      skipped.push(`${f.label || f.name || f.type} (required, no mapping — left blank)`);
    } else {
      skipped.push(`${f.label || f.name || f.type} (unmapped, optional)`);
    }
  }
  // Radio groups we skipped above: pick the first option of any gender group
  // that is still unchecked, and the first option of any other radio group.
  const radioDone = await page.evaluate(() => {
    const groups = {};
    document.querySelectorAll('input[type="radio"]').forEach((r) => {
      const key = r.name || r.id;
      groups[key] = groups[key] || [];
      groups[key].push(r);
    });
    const picked = [];
    for (const [key, rs] of Object.entries(groups)) {
      if (rs.some((r) => r.checked)) continue;
      rs[0].click();
      picked.push(key);
    }
    return picked;
  });
  for (const g of radioDone) filled.push(`radio ${g} = first option`);
  for (const s of skipped) log(`  skip: ${s}`);
  return filled;
}

async function findOtpInputs(page) {
  return page.evaluate(() => {
    const inputs = [...document.querySelectorAll('input')].filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const hay = `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('inputmode') || ''}`.toLowerCase();
      return /otp|verification|verify/.test(hay) || (el.maxLength === 1 && /^\d$/.test(el.value || '') === false && el.closest('[class*="otp" i], [id*="otp" i]'));
    });
    const otpSection = document.body.innerText.match(/otp|one.time.password|verification code/i);
    return { count: inputs.length, hasOtpText: !!otpSection };
  });
}

async function fillOtp(page, otp) {
  const boxes = page.locator('input').filter({ hasNot: page.locator('[type="hidden"]') });
  const count = await boxes.count();
  const otpInputs = [];
  for (let i = 0; i < count; i++) {
    const el = boxes.nth(i);
    const info = await el.evaluate((e) => ({
      name: e.name || '', id: e.id || '', ph: e.placeholder || '',
      maxLength: e.maxLength, type: e.type, visible: e.getBoundingClientRect().width > 0,
    }));
    if (!info.visible) continue;
    const hay = `${info.name} ${info.id} ${info.ph}`.toLowerCase();
    if (/otp|verif/.test(hay) || info.maxLength === 1) otpInputs.push({ el, info });
  }
  if (!otpInputs.length) return false;
  if (otpInputs.length === 1) {
    await humanFill(otpInputs[0].el, otp, otpInputs[0].info.type);
  } else {
    for (let i = 0; i < otpInputs.length && i < otp.length; i++) {
      await humanFill(otpInputs[i].el, otp[i], otpInputs[i].info.type);
    }
  }
  return true;
}

// Click a locator, falling back to a direct DOM click when an overlay
// intercepts pointer events (e.g. the QR overlay covering the Gold Drop
// "GET STARTED" button). Returns true if a click was attempted.
async function clickLocator(loc) {
  const ok = await loc.click({ timeout: 5000 }).then(() => true).catch(() => false);
  if (ok) return true;
  await loc.evaluate((el) => el.click()).catch(() => {});
  return true;
}

async function clickButton(page, patterns) {
  const re = new RegExp(patterns.join('|'), 'i');
  const btn = page.locator('button:visible, input[type="submit"]:visible').filter({ hasText: re }).first();
  if (await btn.count()) { await clickLocator(btn); return true; }
  // Fallback: a submit button with no readable text (icon-only / styled
  // button, e.g. the Gold Drop form's gold submit button). Clicking the
  // form's submit control is the goal here, so any visible submit button
  // will do when no text-matching button exists.
  const submit = page.locator('button[type="submit"]:visible, input[type="submit"]:visible').first();
  if (await submit.count()) { await clickLocator(submit); return true; }
  return false;
}

// Ensure we are on the registration form, not the promo landing screen.
// The SPA mounts at its own pace on a slow proxy: the GET STARTED button
// may appear late, and form inputs can exist in the DOM (with size) while
// still covered by the landing overlay. So poll for the real state: if
// GET STARTED is showing, click it; if the mobile field is showing, the
// form is ready. If neither appears in 60s (app did not mount — the JS
// bundle can fail on a flaky proxy), reload once and try again.
// Returns true when the form looks ready.
async function ensureFormShowing(page, log) {
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 30; i++) {
      const gate = page.locator('button:visible', { hasText: /get started|start now|let's start/i }).first();
      if (await gate.count()) {
        log('landing screen (GET STARTED) — clicking through to the form...');
        await clickLocator(gate);
        await page.waitForTimeout(2000);
        continue;
      }
      // The form is ready only when the mobile field is actually on
      // screen (not just in the DOM with a size — the SPA can render the
      // inputs off-screen / under the landing overlay while the landing
      // is still showing). elementFromPoint at the field's centre must
      // return the field itself.
      const mobileReady = await page.evaluate(() => {
        const el = document.querySelector('input[name="mobile"]');
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return top === el || (top && el.contains(top));
      }).catch(() => false);
      if (mobileReady) {
        log('form is showing, filling it...');
        return true;
      }
      await page.waitForTimeout(2000);
    }
    if (round === 0) {
      log('form did not open in 60s — reloading the page and trying again...');
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
    }
  }
  log('form did not open — trying anyway');
  return false;
}

// Tick the terms/privacy checkbox. The input itself is often visually
// hidden (0x0, styled replacement), so the generic fill skips it as
// "hidden" — but the form will not submit without it. Set it via JS and
// fire the events React listens for. Returns true if a terms checkbox
// was found and is now checked.
async function ensureTermsChecked(page, log) {
  const checked = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('input[type="checkbox"]')];
    for (const cb of boxes) {
      const container = cb.closest('div, label, p') || cb.parentElement;
      const text = ((container && container.innerText) || '') + ' ' + (cb.name || '') + ' ' + (cb.id || '');
      if (/terms|accept|privacy|agree/i.test(text)) {
        if (!cb.checked) {
          cb.checked = true;
          cb.dispatchEvent(new Event('change', { bubbles: true }));
          cb.dispatchEvent(new Event('click', { bubbles: true }));
        }
        return cb.checked;
      }
    }
    return null;
  }).catch(() => null);
  if (checked === true) log('terms checkbox ticked');
  else if (checked === false) log('terms checkbox could not be ticked');
  return checked;
}

// Put a solved captcha token into the page (reCAPTCHA / hCaptcha response fields).
async function injectCaptchaToken(page, token) {
  await page.evaluate((t) => {
    let ta = document.querySelector('#g-recaptcha-response, [name="g-recaptcha-response"]');
    if (!ta) { ta = document.createElement('textarea'); ta.id = 'g-recaptcha-response'; ta.name = 'g-recaptcha-response'; ta.style.display = 'none'; document.body.appendChild(ta); }
    ta.value = t;
    let hc = document.querySelector('[name="h-captcha-response"]');
    if (hc) hc.value = t;
    // Turnstile: the app reads the token from its hidden response input.
    // Use the native value setter + input/change events so React sees it —
    // a plain .value assignment is invisible to React's value tracker.
    const ts = document.querySelector('[name="cf-turnstile-response"]');
    if (ts) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(ts, t);
      ts.dispatchEvent(new Event('input', { bubbles: true }));
      ts.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, token);
}

// After a token is injected, wait briefly for the submit button to become
// enabled (the app gates it on its own captcha state). Returns true if the
// button enabled, false otherwise — the caller still tries the force-enable
// fallback, but now it knows whether the token actually landed.
async function waitForSubmitEnabled(page, log, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const enabled = await page.evaluate(() => {
      const btn = document.querySelector('button[type="submit"]');
      return btn ? !btn.disabled : false;
    }).catch(() => false);
    if (enabled) return true;
    await page.waitForTimeout(1000).catch(() => {});
  }
  log('WARNING: submit button still disabled after captcha token injected');
  return false;
}

async function solveCaptchaIfPresent(page, formUrl, log) {
  const found = await captcha.detectCaptcha(page);
  if (!found) return { solved: false, present: false };
  log(`captcha detected (${found.type}, sitekey ${found.sitekey ? 'present' : 'missing'})`);
  // Local test fixture: fake captcha, just tick its checkbox (only if visible).
  if (found.sitekey === 'test-site-key') {
    const box = page.locator('.g-recaptcha input[type="checkbox"], [data-sitekey="test-site-key"] input[type="checkbox"]').first();
    if (await box.count() && await box.isVisible().catch(() => false)) {
      await box.check().catch(() => {});
      log('test captcha (test-site-key) ticked locally — fixture only, not a real solve');
    }
    return { solved: true, present: true, test: true };
  }
  if (!captcha.configured()) {
    log('ERROR: captcha present but CAPTCHA_API_KEY not configured — automatic solving disabled');
    return { solved: false, present: true, needsManual: true };
  }
  if (!found.sitekey) {
    log('ERROR: captcha present but sitekey could not be read');
    return { solved: false, present: true, needsManual: true };
  }
  log(captcha.provider() === 'arkose' ? 'solving captcha via your arkose API...' : 'solving captcha via provider (paid, ~Rs 1-3)...');
  const res = await captcha.solveRecaptcha({ sitekey: found.sitekey, pageUrl: formUrl, type: found.type });
  if (!res.ok) {
    log(`ERROR: captcha solve failed: ${res.error}`);
    return { solved: false, present: true, needsManual: true, error: res.error };
  }
  await injectCaptchaToken(page, res.token);
  log('captcha solved, token injected');
  await waitForSubmitEnabled(page, log);
  return { solved: true, present: true, captchaId: res.captchaId };
}

// POST JSON to a form's OTP endpoint (request or verify). Uses global fetch,
// which honours the proxy env via NODE_USE_ENV_PROXY=1 on this VM.
// Returns { ok, status, body, error }. Never throws.
async function postOtpEndpoint(url, payload) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
    const text = await res.text().catch(() => '');
    let body = null;
    try { body = JSON.parse(text); } catch (_) {}
    return { ok: res.ok, status: res.status, body };
  } catch (e) {
    return { ok: false, status: 0, body: null, error: String((e && e.message) || e) };
  }
}

// Type like a person: click, clear, then keystroke-by-keystroke for
// text-like inputs (with a short pause after, for multi-char fields).
// Date/number-style inputs get an instant fill instead — typing into
// them is flaky in Chromium.
async function humanFill(handle, val, type) {
  const text = String(val);
  if (antiblock.isTextLike(type)) {
    await handle.click().catch(() => {});
    await handle.fill('').catch(() => {});
    try {
      // Human-like typing, but with a short timeout: on a slow proxy the
      // field can stay non-actionable (overlay / still mounting) and a
      // 30s pressSequentially timeout used to kill the whole job.
      await handle.pressSequentially(text, { delay: antiblock.typeDelay(), timeout: 15000 });
    } catch (_) {
      // Fall back to an instant fill so one field never kills the job.
      await handle.fill(text).catch(() => {});
    }
  } else {
    await handle.fill(text);
  }
  if (text.length > 1) await antiblock.sleep(antiblock.pause());
}

// Launch Chromium with this job's anti-block profile and open the form URL.
// If the first proxy fails to load the page (proxy/connect error), retry once
// with a different proxy from the pool. Returns { browser, page }.
// Shared browser (2026-12-10): ONE Chromium for ALL jobs, each job gets
// its own isolated context (tab) from it. A full browser is ~300MB RAM;
// a context/page is only ~50-100MB. Sharing one browser lets 20-30 jobs
// run at once on this 6GB VM instead of ~5. Each context still gets its
// own fingerprint (user agent, viewport, locale, timezone) and its own
// cookies/storage, so jobs stay isolated from each other. The proxy is
// the local proxy for all contexts (it chains to the egress + residential
// proxy by host — the per-job "proxy" was only for logging anyway).
// If the shared browser ever dies, getSharedBrowser() relaunches it.
// Shared browser src/chromium.js se aata hai: API mode me remote server
// ka browser (ek retry ke saath), local mode me isi machine ka Chromium
// (LOCAL_PROXY_URL/egress proxy ke saath, jaise pehle tha). Settings
// badalne par naya connection khud ban jata hai.
async function getSharedBrowser() {
  return chromiumMod.getSharedBrowser();
}

async function openPage(formUrl, profile, log) {
  const fp = profile.fingerprint;
  let lastError = null;
  // The residential proxy is flaky (shared trial): it sometimes fails a
  // CONNECT outright or stalls. Retry the page open several times with a
  // pause between attempts so a transient failure does not kill the job.
  // (Chromium always goes through LOCAL_PROXY_URL, so the "proxy" only
  // changes for logging; the retry itself is what matters here.)
  const MAX_ATTEMPTS = 3;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const proxy = attempt === 0 ? profile.proxy : antiblock.pickProxy(profile.proxy);
    let context = null;
    try {
      // Shared browser: only a new context (tab) per job, not a new
      // browser. The context carries this job's fingerprint.
      const browser = await getSharedBrowser();
      const ctxOpts = fp
        ? {
            userAgent: fp.userAgent,
            viewport: fp.viewport,
            locale: fp.locale,
            timezoneId: fp.timezoneId,
            isMobile: fp.isMobile,
            hasTouch: fp.hasTouch,
            deviceScaleFactor: fp.deviceScaleFactor,
          }
        : {};
      // Per-user proxy (2026-12-10): a context-level proxy overrides the
      // browser-level local proxy for THIS context only, so this user's
      // requests go through their own dedicated proxy instance.
      // API mode (2026-12-16): Chromium alag server par hai, wo is
      // machine ke 127.0.0.1 ko nahi dekh sakta — isliye user ka proxy
      // seedha context proxy me jata hai (host/port/auth), taaki traffic
      // phir bhi SIRF usi ke proxy se jaye, shared pool se kabhi nahi.
      if (profile.userProxy && chromiumMod.browserMode() === 'api') {
        const up = profile.userProxy;
        ctxOpts.proxy = { server: `${up.tls ? 'https' : 'http'}://${up.host}:${up.port}` };
        if (up.auth) {
          const decoded = Buffer.from(up.auth, 'base64').toString('utf8');
          const colon = decoded.indexOf(':');
          ctxOpts.proxy.username = colon === -1 ? decoded : decoded.slice(0, colon);
          ctxOpts.proxy.password = colon === -1 ? '' : decoded.slice(colon + 1);
        }
      } else if (profile.userProxyPort) {
        if (chromiumMod.browserMode() === 'api') {
          // Sirf localhost port mila, seedha proxy nahi — remote browser
          // use nahi kar sakta. Shared pool par girna mana hai (strict
          // own-proxy rule), isliye saaf error.
          throw chromiumMod.chromiumError(
            'Your proxy could not be used with the remote browser. Please set your proxy again via Set Proxy and try again — your request was NOT sent through the shared pool.',
            'USER_PROXY_REMOTE');
        }
        ctxOpts.proxy = { server: `http://127.0.0.1:${profile.userProxyPort}` };
      }
      context = await browser.newContext(ctxOpts);
      await context.addInitScript(antiblock.stealthInitScript());
      const page = await context.newPage();
      // Speed (2026-12-10): block images/fonts/media — the page only needs
      // its JS to run. The Gold Drop landing page carries many large images;
      // blocking them cuts load time and proxy data use. Scripts, stylesheets
      // and XHR/fetch still load.
      await page.route('**/*', (route) => {
        const t = route.request().resourceType();
        if (t === 'image' || t === 'font' || t === 'media') return route.abort();
        return route.continue();
      });
      const resp = await page.goto(formUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      // Campaign closed / coming-soon (2026-12-10 fix): the site has
      // /closed ("the promo has been closed") and /coming-soon ("the promo
      // will start soon") routes, and the T&Cs let the organiser end the
      // contest without notice. If the page landed on either, fail fast
      // with a clear reason instead of burning a point + a SolveGate solve
      // on a doomed attempt.
      const finalUrl = page.url() || '';
      if (/\/closed(\b|\?|#)/i.test(finalUrl) || /\/coming-soon(\b|\?|#)/i.test(finalUrl)) {
        const closed = /\/closed(\b|\?|#)/i.test(finalUrl);
        await context.close().catch(() => {});
        throw new Error(closed ? 'CAMPAIGN_CLOSED: the promo has been closed' : 'CAMPAIGN_COMING_SOON: the promo has not started yet');
      }
      return { browser, context, page, status: resp ? resp.status() : null };
    } catch (e) {
      lastError = e;
      if (context) await context.close().catch(() => {});
      // Campaign closed / coming-soon is NOT a transient failure — never
      // retry it (the promo is over or not started, retrying burns proxy
      // data and time for nothing).
      if (/^CAMPAIGN_(CLOSED|COMING_SOON)/.test(String((e && e.message) || e))) throw e;
      // Chromium API ki setting/connection ki galti page retry se nahi
      // theek hogi (connect retry src/chromium.js me ho chuka hai) —
      // turant upar bhejo, caller saaf message dega.
      if (e && e.chromium) throw e;
      log(`page open failed via ${proxy ? antiblock.proxyHostForLog(proxy) : 'direct'} (attempt ${attempt + 1}/${MAX_ATTEMPTS}): ${(e && e.message || e).toString().split('\n')[0]}`);
      if (attempt + 1 < MAX_ATTEMPTS) {
        log('proxy is slow/failing — waiting 5s and trying again...');
        await sleep(5000);
      }
    }
  }
  throw lastError || new Error('could not open form page');
}

async function runFillJob(opts) {
  const { form, nameRecord, email, phone, otpProvider, onProgress = () => {}, onStatus, onDetails, screenshotsDir, userProxyPort = null, userProxy = null } = opts;
  const log = (m) => onProgress(m);
  const startedAt = Date.now();
  const shotDir = screenshotsDir || path.join(__dirname, '..', 'data', 'screenshots');
  fs.mkdirSync(shotDir, { recursive: true });
  const shotPath = path.join(shotDir, `order-${Date.now()}.png`);

  // Anti-block profile for this job: a fresh proxy + browser fingerprint, so
  // the form site sees a different ordinary-looking visitor each time.
  const profile = antiblock.newProfile();
  // Per-user proxy (2026-12-10): if this user set their own proxy, their
  // Chromium context routes through their dedicated localhost proxy
  // instance ONLY (never the shared pool, never another user's proxy).
  if (userProxyPort || userProxy) {
    profile.userProxyPort = userProxyPort;
    profile.userProxy = userProxy;
    log(`using your own proxy for this request (dedicated, not shared)`);
  }
  if (profile.antiBlock) {
    const fp = profile.fingerprint;
    log(`anti-block: proxy ${antiblock.proxyHostForLog(profile.proxy)} | ${fp.device} ${fp.viewport.width}x${fp.viewport.height} ${fp.locale} ${fp.timezoneId}`);
  } else {
    log('anti-block off (ANTIBLOCK_ENABLED=0) — default proxy + fingerprint');
  }
  let browser = null;
  let context = null;
  let page = null;
  // Speed: start the SolveGate Turnstile solve EARLY, in parallel with the
  // page load, so the token is ready by the time the session keys arrive
  // (saves ~1-2s per order). The token is valid for 300s, so starting it
  // ~10s early is safe. Only for Gold Drop (the only form that needs a
  // Turnstile token this way). If the page then fails to open, one solve
  // credit is wasted — acceptable (1 of 1,000 free solves).
  const isGoldDropForm = /golddropgolddhamaka\.com/.test(form.form_url);
  // Telangana proxy API route (2026-12-15, user: "proxy lgao"): primary
  // Gold Drop route when the user has no own Set Proxy. Form API calls go
  // through the user's Arkose proxy (Hyderabad residential exit) instead
  // of Chromium + free pool. If the proxy cannot reach the site before
  // the OTP is sent, fall through to the browser route below (no point
  // charged, no OTP orphaned). Per-user Set Proxy jobs keep the browser
  // route so their own proxy is used strictly.
  if (isGoldDropForm && !userProxyPort && !userProxy && require('../src/config').get('ARKOSE_PROXY_KEY') && Date.now() >= proxyRouteCooldownUntil) {
    // Up to 2 proxy attempts: a transport failure retries once on a fresh
    // session (= fresh Telangana/AP IP) before the browser backup, so
    // most forms still go through the residential line.
    let lastRateLimited = false;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const proxyRes = await runGoldDropViaProxy({
          nameRecord, email, phone, otpProvider, onProgress, onStatus, onDetails, screenshotsDir,
        });
        if (proxyRes && !proxyRes.transportFail) {
          log(`done in ${Math.round((Date.now() - startedAt) / 1000)}s — success=${proxyRes.success} (proxy route, attempt ${attempt})`);
          console.log(`[engine] proxy route done attempt=${attempt} success=${proxyRes.success}`);
          return proxyRes;
        }
        lastRateLimited = Boolean(proxyRes && proxyRes.rateLimited);
        log(`proxy route unavailable (attempt ${attempt})${attempt < 2 ? ' — retrying on a fresh IP' : ' — using browser route'}`);
        console.log(`[engine] proxy attempt ${attempt} transportFail rateLimited=${lastRateLimited}`);
        if (attempt < 2 && typeof onStatus === 'function') onStatus('Retrying on a fresh connection...');
      } catch (e) {
        log(`proxy route error (${(e && e.message) || e}) — using browser route`);
        console.log(`[engine] proxy route error: ${(e && e.message) || e}`);
        break;
      }
    }
    if (lastRateLimited) {
      // Both fresh IPs rate-limited: rest the proxy route briefly.
      proxyRouteCooldownUntil = Math.max(proxyRouteCooldownUntil, Date.now() + 5 * 60 * 1000);
      console.log('[engine] proxy route cooling down 5 min (429 on both attempts)');
    }
  }
  // Chromium-free mode: proxy route hi ekmatra raasta hai. Proxy fail ho
  // to browser nahi khulega — saaf message, point safe.
  if (chromiumDisabled()) {
    return {
      success: false, reason: 'site_error', route: 'proxy',
      resultText: 'The site is busy right now. Please wait 2-3 minutes and try again — no point was used.',
      screenshotPath: null, fieldsFilled: [],
    };
  }
  const earlySolveGate = isGoldDropForm
    ? getTurnstileToken(onStatus).catch(() => '')
    : null;
  // Obscura DISABLED 2026-12-10 ~20:30 IST: every call is Cloudflare-
  // blocked (returns null) yet still burns Obscura's D1 rows, exhausting
  // the free-tier daily limit again and again. Local Chromium handles the
  // job fine on its own. Re-enable with the Telangana proxy when the
  // Obscura+proxy wiring lands (cron 2026-12-11 06:00) — the cron will
  // restore this line to call getSessionKeysViaObscura with the proxy.
  const obscuraKeysPromise = Promise.resolve(null);
  try {
    log(`opening ${form.form_url}`);
    let pageStatus = null;
    try {
      ({ browser, context, page, status: pageStatus } = await openPage(form.form_url, profile, log));
    } catch (e) {
      // Campaign closed / coming-soon (2026-12-10 fix): fail fast with a
      // clean result — no point charged, no SolveGate solve burned, and the
      // user gets a clear "promo is closed / not started" message.
      const msg = String((e && e.message) || e);
      if (/^CAMPAIGN_CLOSED/.test(msg)) {
        return { success: false, reason: 'campaign_closed', resultText: 'This promo has been closed by the site. No form was submitted and no point was used.', screenshotPath: shotPath, fieldsFilled: [] };
      }
      if (/^CAMPAIGN_COMING_SOON/.test(msg)) {
        return { success: false, reason: 'campaign_coming_soon', resultText: 'This promo has not started yet. Please try again later.', screenshotPath: shotPath, fieldsFilled: [] };
      }
      // Chromium API mode: URL/key set nahi ya server se jud nahi paya.
      // Arkose primary route pehle hi try ho chuka hai; browser backup
      // nahi khul paya to saaf message, point safe, bot crash nahi.
      if (e && e.chromium) {
        log(`browser unavailable (${e.code || 'CHROMIUM_ERROR'}): ${msg.split('\n')[0]}`);
        return {
          success: false, reason: 'browser_unavailable', route: 'browser',
          resultText: 'The site is busy right now. Please wait 2-3 minutes and try again — no point was used.',
          screenshotPath: null, fieldsFilled: [],
        };
      }
      throw e;
    }

    // Capture the Gold Drop session keys (userKey/dataKey) from the page's
    // own /api/users ipInfo response — the direct server submit needs them
    // (see src/direct-submit.js / DEOBFUSCATE.md). Listened from page load
    // so the keys are available even if the form never reaches the button.
    const sessionKeys = { userKey: null, dataKey: null };
    page.on('response', async (res) => {
      try {
        const url = res.url();
        if (!url.includes('/api/users')) return;
        if (res.request().method() !== 'POST') return;
        if (/get-start/.test(url)) {
          const m = url.match(/\/get-start\/(\d+)/);
          if (m) sessionKeys.userKey = sessionKeys.userKey || m[1];
          return;
        }
        if (url.endsWith('/api/users')) {
          const j = await res.json().catch(() => null);
          if (j && j.resp) {
            const inner = JSON.parse(Buffer.from(j.resp, 'base64').toString('utf8'));
            // FIRST-WINS (fix 2026-12-10): the page's own /api/users call
            // must NOT overwrite keys already obtained (direct call /
            // Obscura). Each /api/users call returns a DIFFERENT userKey,
            // and register uses one key while verify uses another → the
            // site replies "User not found" and a correct OTP is rejected
            // (orders #50, #52). Keep the first keys; ignore later ones.
            if (inner.userKey) sessionKeys.userKey = sessionKeys.userKey || String(inner.userKey);
            if (inner.dataKey) sessionKeys.dataKey = sessionKeys.dataKey || String(inner.dataKey);
          }
        }
      } catch (_) {}
    });
    await page.waitForTimeout(antiblock.randInt(100, 250));

    // debugNet: log every POST request + its response (URL + status only,
    // never bodies — they can hold tokens). Helps find the site's real
    // submit/OTP endpoints when the page never shows an OTP box.
    if (opts.debugNet) {
      page.on('request', (req) => {
        if (req.method() === 'POST') log(`[net] POST ${req.url()}`);
      });
      page.on('response', (res) => {
        if (res.request().method() === 'POST') log(`[net] <- ${res.status()} ${res.url()}`);
      });
    }

    // Cloudflare / WAF block page: the site answered, but with a block
    // instead of the form (e.g. "Your request was blocked"). Filling is
    // impossible from this IP — report it clearly instead of failing
    // generically on "0 fields filled".
    const isBlocked = pageStatus === 403 || pageStatus === 503;
    let bodyText = '';
    try { bodyText = (await page.evaluate(() => document.body ? document.body.innerText : '')) || ''; } catch (_) {}
    const blockMatch = /your request was blocked|attention required|cf-browser-verification|please verify you are a human|access denied/i.test(bodyText);
    if (isBlocked || blockMatch) {
      await page.screenshot({ path: shotPath });
      return { success: false, reason: 'site_blocked', resultText: 'The site blocked the request (Cloudflare: "Your request was blocked"). The site is not opening from this VM IP — a residential proxy is needed.', screenshotPath: shotPath, fieldsFilled: [] };
    }

    // GOLD DROP FAST PATH — no form page needed. The user asked why we
    // open the website page at all when we submit direct to the server.
    // Answer: the browser is only needed as a *vehicle* for the API calls
    // (Cloudflare blocks raw server-to-server Node/curl with 403 — only a
    // real browser's TLS fingerprint + cookies get through). The form
    // itself never needs to mount or be filled: the bot already has every
    // value (name/email/PIN/batch code are generated, phone comes from the
    // user, photo is the pack file). So for Gold Drop we skip the landing
    // gate, the form mount wait, the field filling and the Turnstile solve
    // entirely — just wait for the session keys, then submit direct.
    const isGoldDropFast = /golddropgolddhamaka\.com/.test(form.form_url);
    if (isGoldDropFast) {
      log('Gold Drop fast path: opened the page only for session keys — no need to fill the form, direct server submit');
      // Obscura PRIMARY: if Obscura already returned valid session keys,
      // use them and skip the local direct call. Otherwise fall back to
      // the local browser's direct /api/users call (secondary).
      try {
        const ok = await Promise.race([
          obscuraKeysPromise,
          sleep(OBSCURA_KEYS_TIMEOUT_MS).then(() => null),
        ]);
        if (ok && ok.userKey && ok.dataKey) {
          sessionKeys.userKey = sessionKeys.userKey || ok.userKey;
          sessionKeys.dataKey = sessionKeys.dataKey || ok.dataKey;
          log('session keys via Obscura (primary)');
        } else {
          log('Obscura did not return session keys — using local browser (secondary)');
        }
      } catch (_) { /* fall through to the local direct call */ }
      // Speed (2026-12-10): do NOT wait for the page's React app to boot and
      // call /api/users itself (~14s through the slow proxy). Call /api/users
      // directly from the browser's own fetch right after load — it returns
      // userKey+dataKey in ~0.7s (proven live; a minimal ipInfo is accepted).
      // The response listener above still captures the page's own call as a
      // backup. Direct call first, then poll briefly for either to land.
      // Local direct call (SECONDARY): only when Obscura did not already
      // provide the keys. Skipped when Obscura (primary) succeeded.
      if (!sessionKeys.userKey || !sessionKeys.dataKey) {
      try {
        const direct = await page.evaluate(async () => {
          try {
            const r = await fetch('/api/users', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify({ ipInfo: { status: 'success', country: 'India', countryCode: 'IN' } }),
            });
            const j = await r.json().catch(() => null);
            if (j && j.resp) {
              const inner = JSON.parse(atob(j.resp));
              return { userKey: inner.userKey ? String(inner.userKey) : null, dataKey: inner.dataKey ? String(inner.dataKey) : null };
            }
            return null;
          } catch (_) { return null; }
        }).catch(() => null);
        if (direct && direct.userKey && direct.dataKey) {
          sessionKeys.userKey = sessionKeys.userKey || direct.userKey;
          sessionKeys.dataKey = sessionKeys.dataKey || direct.dataKey;
          log('session keys via direct /api/users call (fast)');
        }
      } catch (_) { /* fall through to the poll below */ }
      }
      // Wait for the session keys (userKey/dataKey) from the direct call or
      // the page-load /api/users call (captured by the response listener above).
      let waited = 0;
      while ((!sessionKeys.userKey || !sessionKeys.dataKey) && waited < 15000) {
        await sleep(150);
        waited += 150;
      }
      if (!sessionKeys.userKey || !sessionKeys.dataKey) {
        // The page may have loaded but the API call was slow (flaky
        // residential proxy) — reload once and wait again before giving up.
        log('session keys nahi mile — page reload karke dobara try kar raha hoon...');
        try {
          await page.goto(form.form_url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
        } catch (_) {}
        // Retry the direct call after the reload, then poll again.
        try {
          const direct2 = await page.evaluate(async () => {
            try {
              const r = await fetch('/api/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ ipInfo: { status: 'success', country: 'India', countryCode: 'IN' } }),
              });
              const j = await r.json().catch(() => null);
              if (j && j.resp) {
                const inner = JSON.parse(atob(j.resp));
                return { userKey: inner.userKey ? String(inner.userKey) : null, dataKey: inner.dataKey ? String(inner.dataKey) : null };
              }
              return null;
            } catch (_) { return null; }
          }).catch(() => null);
          if (direct2 && direct2.userKey && direct2.dataKey) {
            sessionKeys.userKey = sessionKeys.userKey || direct2.userKey;
            sessionKeys.dataKey = sessionKeys.dataKey || direct2.dataKey;
          }
        } catch (_) {}
        waited = 0;
        while ((!sessionKeys.userKey || !sessionKeys.dataKey) && waited < 15000) {
          await sleep(150);
          waited += 150;
        }
      }
      if (!sessionKeys.userKey || !sessionKeys.dataKey) {
        await page.screenshot({ path: shotPath });
        return { success: false, reason: 'site_error', resultText: 'Session keys not found (userKey/dataKey) — the /api/users call did not happen on page load. Please try again.', screenshotPath: shotPath, fieldsFilled: [] };
      }
      log(`session keys mil gaye: userKey=${sessionKeys.userKey}`);
      // Build the registration values directly (no form filling).
      const mobile10 = String(phone || '').replace(/\D/g, '').slice(-10);
      const fields = {
        name: (nameRecord && (nameRecord.full_name || `${nameRecord.first_name || ''} ${nameRecord.last_name || ''}`.trim())) || 'User',
        mobile: mobile10,
        email: email || '',
        pincode: nextPinCode(),
        code: randomBatchCode(),
      };
      if (typeof onDetails === 'function') {
        onDetails({ name: fields.name, email: fields.email, batchCode: fields.code, pincode: fields.pincode, ip: null, region: null });
      }
      const photoPath = pickPackPhoto();
      // Turnstile token via SolveGate (live). The page itself never yields
      // a token on this VM, so solve it through SolveGate's fleet and use
      // that token in the encrypted payload. The solve was started early
      // (in parallel with the page load), so just await it here. Fall back
      // to the page token (usually empty) if solving fails.
      const tokenFromSolveGate = earlySolveGate ? await earlySolveGate : '';
      let tokenFromPage = '';
      if (!tokenFromSolveGate) {
        tokenFromPage = await page.evaluate(() => {
          const el = document.querySelector('input[name="cf-turnstile-response"]');
          return el ? (el.value || '') : '';
        }).catch(() => '');
      }
      const turnstileToken = tokenFromSolveGate || tokenFromPage || '';
      log(`direct server submit: userKey=${sessionKeys.userKey} tokenLen=${turnstileToken.length} via=${tokenFromSolveGate ? 'solvegate' : 'page'}`);
      const { data, ts } = directSubmit.replicatePC(fields, sessionKeys.userKey, sessionKeys.dataKey, turnstileToken);
      const photoB64 = fs.existsSync(photoPath) ? fs.readFileSync(photoPath).toString('base64') : '';
      const directResult = await page.evaluate(async ({ data, ts, userKey, photoB64 }) => {
        const fd = new FormData();
        fd.append('data', data);
        if (photoB64) {
          const bytes = Uint8Array.from(atob(photoB64), (c) => c.charCodeAt(0));
          fd.append('img', new Blob([bytes], { type: 'image/jpeg' }), 'pack.jpg');
        }
        try {
          const r = await fetch(`/api/users/register/${userKey}?t=${ts}`, { method: 'POST', body: fd });
          const t = await r.text();
          return { status: r.status, body: t.slice(0, 500) };
        } catch (e) {
          return { status: 0, body: 'FETCH ERROR: ' + e.message };
        }
      }, { data, ts, userKey: sessionKeys.userKey, photoB64 }).catch((e) => ({ status: 0, body: 'EVAL ERROR: ' + e.message }));
      log(`direct submit -> HTTP ${directResult.status} ${directResult.body}`);
      const dec = directSubmit.decodeResp(directResult.body);
      if (dec) {
        log(`direct submit decoded: ${JSON.stringify(dec)}`);
        if (dec.statusCode === 200 || /success|otp/i.test(dec.message || '')) {
          // OTP was sent — now wait for the user to send it on Telegram,
          // then verify it against the site's verify-otp endpoint.
          // (Before this, the engine returned here WITHOUT calling
          // otpProvider, so no OTP waiter existed in the bot and the user's
          // OTP reply was misread as a phone number — "Number galat lag
          // raha hai". Calling otpProvider registers the waiter, so the
          // 6-digit OTP is captured as an OTP, not a number.)
          // Endpoint (from bundle deobfuscation, proven live 2026-12-10):
          // POST /api/users/verify-otp/{userKey}?t={ts}, FormData {data}
          // where data = PC({otp, userKey, t}). Wrong OTP -> 400
          // "Invalid OTP, Please enter OTP" (messageId otp).
          const maxOtpAttempts = 3;
          // OTP Resend (2026-12-10, bundle-verified): POST
          // /api/users/resend-otp/{userKey} — NO ?t=, NO body, NO token,
          // headers Accept + Content-Type application/json. Response uses
          // the same {"resp": base64(...)} envelope. The bot resolves the
          // OTP waiter with '__RESEND__' when the user taps the Resend
          // button; we call resend and wait again WITHOUT consuming an
          // OTP attempt. Max 2 resends per job (the bot enforces the same).
          let resendCount = 0;
          const maxResends = 2;
          let attempt = 1;
          while (attempt <= maxOtpAttempts) {
            log(`Waiting for OTP (attempt ${attempt}/${maxOtpAttempts})...`);
            let otp = null;
            if (otpProvider) {
              try { otp = await otpProvider({ log }); } catch (_) { otp = null; }
            }
            if (!otp) {
              await page.screenshot({ path: shotPath });
              return { success: false, reason: 'otp_missing', resultText: 'No OTP received (not sent within 5 minutes). Please try again.', screenshotPath: shotPath, fieldsFilled: ['name', 'mobile', 'email', 'pincode', 'batchCode'] };
            }
            if (otp === '__RESEND__') {
              if (resendCount < maxResends) {
                resendCount++;
                try {
                  const rRes = await page.evaluate(async ({ userKey }) => {
                    try {
                      const r = await fetch(`/api/users/resend-otp/${userKey}`, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' } });
                      return { status: r.status, body: (await r.text()).slice(0, 500) };
                    } catch (e) {
                      return { status: 0, body: 'FETCH ERROR: ' + e.message };
                    }
                  }, { userKey: sessionKeys.userKey }).catch((e) => ({ status: 0, body: 'EVAL ERROR: ' + e.message }));
                  log(`resend-otp -> HTTP ${rRes.status} ${rRes.body}`);
                  const decR = directSubmit.decodeResp(rRes.body);
                  if (decR) log(`resend-otp decoded: ${JSON.stringify(decR)}`);
                } catch (_) { /* resend failure is non-fatal — the original OTP may still arrive */ }
              } else {
                log('Resend limit reached in engine — waiting for OTP again');
              }
              continue;
            }
            const otpDigits = String(otp).replace(/\D/g, '');
            const v = directSubmit.encryptPayload({ otp: otpDigits }, sessionKeys.userKey, sessionKeys.dataKey);
            const verifyRes = await page.evaluate(async ({ data, ts, userKey }) => {
              const fd = new FormData();
              fd.append('data', data);
              try {
                const r = await fetch(`/api/users/verify-otp/${userKey}?t=${ts}`, { method: 'POST', body: fd });
                return { status: r.status, body: (await r.text()).slice(0, 500) };
              } catch (e) {
                return { status: 0, body: 'FETCH ERROR: ' + e.message };
              }
            }, { data: v.data, ts: v.ts, userKey: sessionKeys.userKey }).catch((e) => ({ status: 0, body: 'EVAL ERROR: ' + e.message }));
            log(`verify-otp -> HTTP ${verifyRes.status} ${verifyRes.body}`);
            const decV = directSubmit.decodeResp(verifyRes.body);
            if (decV) log(`verify-otp decoded: ${JSON.stringify(decV)}`);
            if (decV && decV.statusCode === 200) {
              // Return the full decoded verify response so the bot can show
              // the site's actual result (reward / code / message) instead
              // of a generic "done".
              // Result screenshot (decoded 2026-12-10, see
              // THANKYOU-INVESTIGATION.md): show the SITE's own result
              // page, exactly like its OTP page does after verify —
              // dispatch the accessToken into the Redux store, then SPA-
              // navigate to PQ[win_type] ?? '/thankyou' with
              // state {reward}. Losses (win_type 'none') land on the
              // site's /thankyou page ("Thank You!" + Mega Draw note);
              // wins land on /gold-voucher or /cashback with the
              // ₹face_value shown. A plain page.goto can never show
              // these pages (App mount effect redirects to '/', and the
              // qN layout redirects without an accessToken in the store).
              // If the in-page navigation fails for any reason, fall back
              // to our branded result card so the user still gets a
              // result image.
              let resultShot = shotPath;
              try {
                const siteNav = await navigateToSiteResultPage(page, decV, log);
                if (siteNav.ok) {
                  // Proof overlay (2026-12-10): the site's /thankyou page
                  // is STATIC — same text for every order — so screenshots
                  // were byte-identical across orders (user: "wahi screenshot
                  // baar baar deta hai") and proved nothing about THIS
                  // submission. Inject a small proof bar with THIS order's
                  // server-confirmed details (masked phone, batch code,
                  // win_type, time) before screenshotting, so each proof is
                  // unique and tied to the server's verify response. The
                  // real site page stays visible underneath.
                  const winTypeRaw = String(decV.win_type || decV.winType || 'none').trim();
                  const resultLabel = /^(none|no|null|lose|lost)$/i.test(winTypeRaw) ? 'Better Luck Next Time' : `WIN (${winTypeRaw})`;
                  const maskedPhone = (fields.mobile || '').length >= 7
                    ? (String(fields.mobile).slice(0, 3) + '****' + String(fields.mobile).slice(-3))
                    : String(fields.mobile || '');
                  await page.evaluate(({ mobile, batchCode, resultLabel, when }) => {
                    const bar = document.createElement('div');
                    bar.id = 'gold-drop-proof-bar';
                    bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;background:#111827;color:#fff;font-family:system-ui,sans-serif;font-size:13px;line-height:1.5;padding:10px 14px;text-align:center;box-shadow:0 -2px 12px rgba(0,0,0,.25);';
                    bar.textContent = `✓ Verified by server  •  Mobile: ${mobile}  •  Batch: ${batchCode}  •  Result: ${resultLabel}  •  ${when}`;
                    document.body.appendChild(bar);
                  }, {
                    mobile: maskedPhone,
                    batchCode: fields.code || '',
                    resultLabel,
                    when: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
                  }).catch(() => {});
                  await page.waitForTimeout(120);
                  const sitePath = path.join(shotDir, `order-${Date.now()}-result.png`);
                  await page.screenshot({ path: sitePath }).catch(() => {});
                  if (fs.existsSync(sitePath)) {
                    resultShot = sitePath;
                    log(`site result page shown: ${siteNav.route}`);
                  }
                } else {
                  log(`site result page unavailable (${siteNav.error}) — using branded card`);
                  const card = buildResultCard(decV, phone, fields);
                  const cardPath = path.join(shotDir, `order-${Date.now()}-result.png`);
                  await page.setContent(card.html, { waitUntil: 'domcontentloaded' }).catch(() => {});
                  await page.waitForTimeout(300);
                  await page.screenshot({ path: cardPath }).catch(() => {});
                  if (fs.existsSync(cardPath)) resultShot = cardPath;
                }
              } catch (_) { /* keep the default screenshot */ }
              // Winner count (2026-12-10 fix): POST /api/users/get-start/
              // {userKey} returns winner_count — the site's running total
              // of winners. Fetch it after verify (same live session, so
              // it must not disturb the job) and carry it on the result so
              // the bot can show a real "X winners so far" stat and track
              // whether the draw is producing winners at all.
              let winnerCount = null;
              try {
                const uk = sessionKeys.userKey ? String(sessionKeys.userKey) : '';
                if (uk) {
                  // Speed: never let this best-effort stat delay the result.
                  // Race it against a 1.2s timeout — include it only if it
                  // lands in time.
                  const wc = await Promise.race([
                    page.evaluate(async (userKey) => {
                      try {
                        const r = await fetch(`/api/users/get-start/${userKey}`, { method: 'POST' });
                        const j = await r.json().catch(() => null);
                        if (j && j.resp) {
                          const inner = JSON.parse(atob(j.resp));
                          return (typeof inner.winner_count === 'number') ? inner.winner_count : null;
                        }
                        return (j && typeof j.winner_count === 'number') ? j.winner_count : null;
                      } catch (_) { return null; }
                    }, uk),
                    new Promise((resolve) => setTimeout(() => resolve(null), 1200)),
                  ]);
                  if (typeof wc === 'number') { winnerCount = wc; log(`site winner_count: ${wc}`); }
                }
              } catch (_) { /* winner_count is best-effort, never fatal */ }
              return { success: true, reason: 'verified', resultText: 'Done! OTP verified — form submitted successfully.', verifyResult: decV, winnerCount, screenshotPath: resultShot, usedFields: { name: fields.name, mobile: fields.mobile, batchCode: fields.code, pincode: fields.pincode }, fieldsFilled: ['name', 'mobile', 'email', 'pincode', 'batchCode'] };
            }
            if (decV && decV.messageId === 'otp' && /invalid/i.test(decV.message || '') && attempt < maxOtpAttempts) {
              log(`Wrong OTP (attempt ${attempt}) — asking again`);
              if (onProgress) onProgress('Wrong OTP — please send the correct OTP again.');
              attempt++;
              continue;
            }
            await page.screenshot({ path: shotPath });
            return { success: false, reason: 'otp_invalid', resultText: (decV && decV.message) || 'OTP could not be verified. Please try again.', screenshotPath: shotPath, fieldsFilled: ['name', 'mobile', 'email', 'pincode', 'batchCode'] };
          }
          await page.screenshot({ path: shotPath });
          return { success: false, reason: 'otp_invalid', resultText: 'OTP was wrong 3 times. Please try again.', screenshotPath: shotPath, fieldsFilled: ['name', 'mobile', 'email', 'pincode', 'batchCode'] };
        }
        if (dec.messageId === 'token' || /security check/i.test(dec.message || '')) {
          await page.screenshot({ path: shotPath });
          return { success: false, reason: 'captcha_manual', resultText: 'Captcha needs manual solving (Turnstile token missing — server asked for a security check).', screenshotPath: shotPath, fieldsFilled: [], captchaError: 'Turnstile token missing/invalid — server: Please complete the security check to continue.', captchaNotConfigured: false };
        }
        await page.screenshot({ path: shotPath });
        if (dec.statusCode === 429 || /too many requests/i.test(dec.message || '')) {
          console.log('[engine] browser register 429');
          return { success: false, reason: 'rate_limited', resultText: 'Too Many Requests', screenshotPath: shotPath, fieldsFilled: [] };
        }
        return { success: false, reason: 'site_error', resultText: dec.message || 'Site ne form reject kar diya.', screenshotPath: shotPath, fieldsFilled: [] };
      }
      await page.screenshot({ path: shotPath });
      return { success: false, reason: 'site_error', resultText: 'No response from the server (direct submit). Please try again.', screenshotPath: shotPath, fieldsFilled: [] };
    }

    // Make sure we are on the registration form (not the promo landing
    // screen) and that the SPA has actually mounted. Polls for the real
    // state instead of trusting fixed short sleeps.
    await ensureFormShowing(page, log);
    await page.waitForTimeout(1500);

    // Start the captcha solve EARLY, in parallel with filling the fields,
    // so the ~15s solve overlaps the filling instead of adding on top of it.
    // (The test-site-key fake captcha is skipped — the normal path ticks it.)
    // Gold Drop is excluded: its Turnstile never validates in automation,
    // so starting the solve just burns 60-120s for a guaranteed failure.
    let earlySolve = null;
    try {
      const earlyCap = await captcha.detectCaptcha(page);
      if (earlyCap && earlyCap.sitekey && earlyCap.sitekey !== 'test-site-key' && captcha.configured() && !/golddropgolddhamaka\.com/.test(form.form_url)) {
        log('captcha seen on load — solving in parallel while filling...');
        earlySolve = captcha.solveRecaptcha({ sitekey: earlyCap.sitekey, pageUrl: form.form_url, type: earlyCap.type })
          .catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
      }
    } catch (_) { /* detection failure is fine — the normal path handles it */ }

    const ctx = { nameRecord, email, phone };
    const filled = await fillFields(page, ctx, log);
    log(`filled ${filled.length} field(s)`);
    // Terms checkbox: the input is visually hidden so the generic fill
    // skips it, but the form will not submit without it.
    await ensureTermsChecked(page, log);

    // Captcha before submit. If a solve was started in parallel while the
    // fields were being filled, use its result; otherwise solve now.
    // Gold Drop EXCEPTION: its Turnstile never produces a token in
    // automation (widget never renders), so the arkose solve always burns
    // 60-120s and fails. Skip it — the direct server submit below is the
    // real path and reports the server's exact verdict.
    const isGoldDrop = /golddropgolddhamaka\.com/.test(form.form_url);
    let cap;
    if (isGoldDrop) {
      log('Gold Drop: skipping Turnstile solve (never validates in automation) — direct server submit next');
      cap = { solved: false, present: true, needsManual: true, error: 'Turnstile token not available in automation' };
    } else if (earlySolve) {
      const res = await earlySolve;
      if (res.ok) {
        await injectCaptchaToken(page, res.token);
        cap = { solved: true, present: true, captchaId: res.captchaId };
        log('captcha solved in parallel, token injected');
        await waitForSubmitEnabled(page, log);
      } else {
        log(`parallel captcha solve failed (${res.error}) — solving again via normal path`);
        cap = await solveCaptchaIfPresent(page, form.form_url, log);
      }
    } else {
      cap = await solveCaptchaIfPresent(page, form.form_url, log);
    }
    if (cap.needsManual) {
      // Gold Drop: do NOT stop here. The Turnstile solve always fails in
      // automation (widget never renders a token), but the direct server
      // submit below is the real path — it will report the exact server
      // verdict (token error) instead of a generic captcha failure.
      // Other forms still stop here as before.
      if (!/golddropgolddhamaka\.com/.test(form.form_url)) {
        await page.screenshot({ path: shotPath });
        // Distinguish "key not configured" from "solve failed" so the bot
        // shows the right message — the old code blamed the key for every
        // captcha failure, even when the key IS set and the solve just failed.
        return { success: false, reason: 'captcha_manual', resultText: 'Captcha needs manual solving (CAPTCHA_API_KEY not configured or solve failed).', screenshotPath: shotPath, fieldsFilled: filled, captchaError: cap.error || null, captchaNotConfigured: !captcha.configured() };
      }
      log(`captcha solve failed (${cap.error || 'no token'}) — continuing to direct server submit`);
    }

    // Watch for the form's own API submission. Some sites (Gold Drop)
    // accept the registration via an API call (HTTP 200 + userKey) but
    // never show an OTP input or a success message on the page — the page
    // just stays on the form. Without this listener the job would report
    // failure even though the server accepted the registration and sent
    // the OTP by SMS. Record any POST to an /api/ URL that returns 200.
    let apiSubmit = null;
    page.on('response', async (res) => {
      try {
        const req = res.request();
        if (req.method() !== 'POST') return;
        const url = req.url();
        if (!/\/api\//.test(url)) return;
        const body = await res.text().catch(() => '');
        apiSubmit = { url, status: res.status(), body: body.slice(0, 500) };
        log(`API POST ${url} -> HTTP ${res.status()}`);
      } catch (e) {
        log(`API listener error: ${e.message}`);
      }
    });

    // Pre-submit state: log whether the submit button is actually
    // enabled and whether the form fields still hold their values.
    // (The engine fills the form but the API call sometimes never fires
    // — this tells us if the button is disabled or a value was lost.)
    const preSubmit = await page.evaluate(() => {
      const btn = document.querySelector('button[type="submit"]');
      const vals = {};
      document.querySelectorAll('input').forEach((el) => {
        if (el.type === 'file') vals[el.name] = el.files && el.files.length ? el.files[0].name : '(no file)';
        else if (el.type === 'checkbox') vals[el.name] = el.checked;
        else if (el.type !== 'hidden') vals[el.name] = el.value || '';
      });
      return { btnDisabled: btn ? btn.disabled : 'no-btn', btnText: btn ? (btn.innerText || '').slice(0, 30) : '', vals };
    }).catch(() => ({}));
    log(`pre-submit: button disabled=${preSubmit.btnDisabled} values=${JSON.stringify(preSubmit.vals || {})}`);

    // DIRECT SERVER SUBMIT (Gold Drop): the submit button is disabled
    // while Turnstile has no token, and Turnstile never validates in an
    // automated browser — so clicking the button silently does nothing.
    // Instead, POST the registration straight to the server's own API
    // (reverse-engineered, see src/direct-submit.js / DEOBFUSCATE.md).
    // The payload is proven valid: the server moved from 400 "Invalid
    // Data" to 400 "Please complete the security check" once the HMAC /
    // field names / URL were right. A valid Turnstile token is still
    // required — without one the server rejects with the token error.
    let directResult = null;
    if (sessionKeys.userKey && sessionKeys.dataKey && /golddropgolddhamaka\.com/.test(form.form_url)) {
      const tokenFromPage = await page.evaluate(() => {
        const el = document.querySelector('input[name="cf-turnstile-response"]');
        return el ? (el.value || '') : '';
      }).catch(() => '');
      const vals = preSubmit.vals || {};
      const photoPath = pickPackPhoto();
      const fields = {
        name: vals.name || '',
        mobile: String(phone || '').replace(/\D/g, '').slice(-10),
        email: vals.email || '',
        pincode: vals.pincode || '',
        code: vals.batchCode || vals.batchcode || '',
      };
      log(`direct server submit: userKey=${sessionKeys.userKey} tokenLen=${tokenFromPage.length}`);
      // Compute the encrypted payload in Node, then POST it from the
      // browser's own fetch (same origin/cookies/residential proxy — a
      // raw Node fetch gets Cloudflare 403).
      const { data, ts } = directSubmit.replicatePC(fields, sessionKeys.userKey, sessionKeys.dataKey, tokenFromPage || '');
      const photoB64 = fs.existsSync(photoPath) ? fs.readFileSync(photoPath).toString('base64') : '';
      directResult = await page.evaluate(async ({ data, ts, userKey, photoB64 }) => {
        const fd = new FormData();
        fd.append('data', data);
        if (photoB64) {
          const bytes = Uint8Array.from(atob(photoB64), (c) => c.charCodeAt(0));
          fd.append('img', new Blob([bytes], { type: 'image/jpeg' }), 'pack.jpg');
        }
        try {
          const r = await fetch(`/api/users/register/${userKey}?t=${ts}`, { method: 'POST', body: fd });
          const t = await r.text();
          return { status: r.status, body: t.slice(0, 500) };
        } catch (e) {
          return { status: 0, body: 'FETCH ERROR: ' + e.message };
        }
      }, { data, ts, userKey: sessionKeys.userKey, photoB64 }).catch((e) => ({ status: 0, body: 'EVAL ERROR: ' + e.message }));
      log(`direct submit -> HTTP ${directResult.status} ${directResult.body}`);
      const dec = directSubmit.decodeResp(directResult.body);
      if (dec) {
        log(`direct submit decoded: ${JSON.stringify(dec)}`);
        if (dec.statusCode === 200 || /success|otp/i.test(dec.message || '')) {
          // Server accepted it — OTP should be on its way.
          apiSubmit = { url: `/api/users/register/${sessionKeys.userKey}`, status: directResult.status, body: directResult.body };
        } else if (dec.messageId === 'token' || /security check/i.test(dec.message || '')) {
          // Payload is valid, only the Turnstile token is missing/invalid.
          await page.screenshot({ path: shotPath });
          return { success: false, reason: 'captcha_manual', resultText: 'Captcha needs manual solving (Turnstile token missing — server ne security check maanga).', screenshotPath: shotPath, fieldsFilled: filled, captchaError: 'Turnstile token missing/invalid — server: Please complete the security check to continue.', captchaNotConfigured: false };
        }
      }
    }

    // Fallback: the old button path (only if the direct submit did not run
    // or did not already settle the outcome).
    if (!directResult || directResult.status === 0) {
      await page.evaluate(() => {
        document.querySelectorAll('button[type="submit"], input[type="submit"]').forEach((b) => {
          b.disabled = false;
          b.removeAttribute('disabled');
        });
      }).catch(() => {});
      const submitted = await clickButton(page, ['submit', 'continue', 'next', 'register', 'apply', 'send otp', 'get otp']);
      if (submitted) log('submit button clicked, waiting for OTP/success...');
      else {
        log('no submit button found — pressing Enter');
        await page.keyboard.press('Enter').catch(() => {});
      }
    }
    await page.waitForTimeout(2500);

    // Captcha may appear after submit too.
    cap = await solveCaptchaIfPresent(page, form.form_url, log);
    if (cap.needsManual) {
      await page.screenshot({ path: shotPath });
      return { success: false, reason: 'captcha_manual', resultText: 'Captcha needs manual solving (CAPTCHA_API_KEY not configured or solve failed).', screenshotPath: shotPath, fieldsFilled: filled, captchaError: cap.error || null, captchaNotConfigured: !captcha.configured() };
    }
    // If the solver just injected a token, submit again.
    if (cap.solved && !cap.test) {
      await clickButton(page, ['submit', 'continue', 'verify', 'next']);
      await page.waitForTimeout(2500);
    }

    // After submit the page can take a while to reach the OTP step (slow
    // proxy + Turnstile validation). Poll for up to 30s instead of assuming
    // the 2.5s wait was enough — otherwise the job captures the still
    // showing form as the "result" and reports failure (Gold Drop 7/8).
    for (let i = 0; i < 15; i++) {
      const probe = await findOtpInputs(page);
      if (probe.count > 0 || probe.hasOtpText) break;
      const txt = await page.evaluate(() => (document.body.innerText || '').slice(0, 500)).catch(() => '');
      if (/success|submitted|thank|confirmation|reference|registered|completed/i.test(txt)) break;
      await page.waitForTimeout(2000);
    }

    // OTP step? (Also entered when the form has OTP endpoints configured,
    // even if the page shows no OTP inputs — API-driven OTP forms.)
    const otpInfo = await findOtpInputs(page);
    const otpConfigured = !!(form.otp_request_url || form.otp_verify_url);
    if (otpInfo.count > 0 || otpInfo.hasOtpText || otpConfigured) {
      log('OTP step detected — waiting for user OTP');
      if (typeof otpProvider !== 'function') {
        await page.screenshot({ path: shotPath });
        return { success: false, reason: 'otp_no_provider', resultText: 'OTP step reached but no OTP provider was given.', screenshotPath: shotPath, fieldsFilled: filled };
      }
      // OTP Request endpoint: trigger the site to send the OTP to the user's
      // number, before asking the user for it. If it fails, continue — the
      // site may have sent the OTP on form submit already.
      if (form.otp_request_url) {
        log(`OTP request endpoint: POST ${form.otp_request_url}`);
        const r = await postOtpEndpoint(form.otp_request_url, { phone });
        if (r.ok) log(`OTP request endpoint OK (HTTP ${r.status}) — OTP sent`);
        else log(`OTP request endpoint failed (${r.error || 'HTTP ' + r.status}) — continuing, site may have sent OTP on submit`);
      }
      let otp = await otpProvider({ page, log });
      // Resend taps resolve the waiter with '__RESEND__'. Fast-path jobs
      // call the site's resend endpoint for this; generic forms have no
      // known resend endpoint, so just wait again for the OTP the user
      // types. (Bot-side cap is 2 resends; a third sentinel is treated
      // as no OTP so the job ends cleanly instead of typing garbage.)
      let resendWaits = 0;
      while (otp === '__RESEND__' && resendWaits < 2) {
        resendWaits++;
        otp = await otpProvider({ page, log });
      }
      if (otp === '__RESEND__') otp = null;
      if (!otp) {
        await page.screenshot({ path: shotPath });
        return { success: false, reason: 'otp_missing', resultText: 'OTP not received from user (timeout/cancelled).', screenshotPath: shotPath, fieldsFilled: filled };
      }
      // OTP Verify endpoint: verify via API first. HTTP 2xx or a
      // {ok:true} / {success:true} body counts as verified.
      let verifiedViaApi = false;
      if (form.otp_verify_url) {
        log(`OTP verify endpoint: POST ${form.otp_verify_url}`);
        const r = await postOtpEndpoint(form.otp_verify_url, { phone, otp: String(otp).trim() });
        const bodyOk = !!(r.body && (r.body.ok === true || r.body.success === true));
        if (r.ok || bodyOk) {
          verifiedViaApi = true;
          log(`OTP verified via API (HTTP ${r.status}) — capturing result`);
        } else {
          log(`OTP verify endpoint failed (${r.error || 'HTTP ' + r.status}) — falling back to typing OTP into the site's OTP field`);
        }
      }
      if (verifiedViaApi) {
        // Give the page a moment to settle after API verification.
        await page.waitForTimeout(3000);
      } else {
        const ok = await fillOtp(page, String(otp).trim());
        if (!ok) {
          await page.screenshot({ path: shotPath });
          return { success: false, reason: 'otp_fields', resultText: 'OTP inputs not found on the page.', screenshotPath: shotPath, fieldsFilled: filled };
        }
        log('OTP entered, submitting');
        await clickButton(page, ['verify', 'submit', 'continue', 'confirm']);
        await page.waitForTimeout(3000);
      }
    }

    // The site accepted the registration via its API (HTTP 200) but never
    // showed an OTP input or a success message on the page. Treat the
    // server's acceptance as a successful submission: the OTP is sent by
    // SMS, so the bot should report this and ask the user for the OTP
    // instead of calling the whole job a failure.
    log(`API submit captured: ${apiSubmit ? `${apiSubmit.url} HTTP ${apiSubmit.status}` : 'none'}`);
    // Number error pehchanna: site ne number reject kiya ho to API body
    // ya page text me "already registered / invalid number / duplicate"
    // jaisi line hogi. Use alag reason do taaki bot user ko saaf bataye
    // ki number me problem hai (na ki "form submit nahi hua").
    const numberErrRe = /already\s+(registered|exists|used)|duplicate|invalid\s+(mobile|number|phone)|mobile\s+(already|invalid)|number\s+(already|invalid|not valid)|user\s+already/i;
    if (apiSubmit && numberErrRe.test(apiSubmit.body || '')) {
      await page.screenshot({ path: shotPath, fullPage: true });
      log('number reject hua (API): already registered / invalid number');
      return { success: false, reason: 'number_rejected', resultText: 'Number was not accepted on the site (already registered or invalid).', screenshotPath: shotPath, fieldsFilled: filled };
    }
    if (apiSubmit && !otpInfo.count && !otpInfo.hasOtpText) {
      let apiOk = false;
      try {
        const parsed = JSON.parse(apiSubmit.body);
        // Gold Drop wraps the result in {resp: "<base64 json>"}.
        const inner = parsed.resp ? JSON.parse(Buffer.from(parsed.resp, 'base64').toString('utf8')) : parsed;
        apiOk = inner.statusCode === 200 || inner.success === true || inner.ok === true || !!inner.userKey;
        if (apiOk) {
          const key = inner.userKey ? ` (userKey ${inner.userKey})` : '';
          log(`server ne registration accept kar li (HTTP 200)${key} — OTP SMS se aayega`);
          const resultText = `Registration submitted and accepted by the server (HTTP 200)${key}. The site sends the OTP by SMS to ${phone}. Please enter the OTP.`;
          await page.screenshot({ path: shotPath, fullPage: true });
          log(`done in ${Math.round((Date.now() - startedAt) / 1000)}s — success=true (api)`);
          return { success: true, reason: 'api_accepted_otp_pending', resultText, screenshotPath: shotPath, fieldsFilled: filled, captchaSolved: cap.solved || false, apiUserKey: inner.userKey || null, apiDataKey: inner.dataKey || null };
        }
      } catch (_) {}
    }

    const resultText = (await page.evaluate(() => document.body.innerText || '').catch(() => '')).replace(/\s+\n/g, '\n').trim().slice(0, 4000);
    await page.screenshot({ path: shotPath, fullPage: true });
    // Number error page text me bhi aa sakta hai (site dikhata hai).
    if (numberErrRe.test(resultText)) {
      log('number reject hua (page text): already registered / invalid number');
      return { success: false, reason: 'number_rejected', resultText: 'Number was not accepted on the site (already registered or invalid).', screenshotPath: shotPath, fieldsFilled: filled };
    }
    const okRe = /success|submitted|thank|confirmation|reference|application (no|number|id)|registered|completed/i;
    const failRe = /error|failed|invalid|incorrect|try again|could not/i;
    const success = okRe.test(resultText) && !/captcha|otp (incorrect|invalid|expired)/i.test(resultText);
    if (!success && failRe.test(resultText)) {
      return { success: false, reason: 'site_error', resultText, screenshotPath: shotPath, fieldsFilled: filled };
    }
    log(`done in ${Math.round((Date.now() - startedAt) / 1000)}s — success=${success}`);
    return { success, resultText, screenshotPath: shotPath, fieldsFilled: filled, captchaSolved: cap.solved || false };
  } finally {
    // Close only this job's context (tab) — the shared browser stays
    // alive for other jobs. Closing the browser here would kill every
    // other running job. The shared browser is relaunched by
    // getSharedBrowser() if it ever dies.
    if (context) await context.close().catch(() => {});
  }
}

// Winners list (2026-12-15): GET /api/users/list-winners/{userKey} via the
// Telangana proxy returns real recent winners (name, masked mobile, city,
// win_type, date). Cached 10 minutes so button taps do not burn proxy lines.
let winnersCache = { at: 0, list: null };
async function getWinnersList() {
  if (winnersCache.list && Date.now() - winnersCache.at < 10 * 60 * 1000) {
    return winnersCache.list;
  }
  if (!require('../src/config').get('ARKOSE_PROXY_KEY')) return null;
  const session = `winners-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const keysOuter = await arkoseProxyCall({
    url: `${GOLD_DROP_ORIGIN}/api/users`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ ipInfo: { status: 'success', country: 'India', countryCode: 'IN' } }),
    session,
    timeout: 60,
  });
  const keys = keysOuter ? directSubmit.decodeResp(keysOuter.body) : null;
  if (!keys || !keys.userKey) return winnersCache.list;
  const outer = await arkoseProxyCall({
    url: `${GOLD_DROP_ORIGIN}/api/users/list-winners/${keys.userKey}`,
    method: 'GET',
    headers: { Accept: 'application/json' },
    session,
    timeout: 60,
  });
  const dec = outer ? directSubmit.decodeResp(outer.body) : null;
  const list = dec && Array.isArray(dec.winners) ? dec.winners : null;
  if (list) winnersCache = { at: Date.now(), list };
  return list || winnersCache.list;
}

// Pack photos (2026-12-15): admin-uploaded real pack photos live in
// data/pack-photos/ and rotate randomly; placeholder otherwise.
function pickPackPhoto() {
  if (process.env.PACK_PHOTO_PATH) return process.env.PACK_PHOTO_PATH;
  try {
    const dir = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'pack-photos');
    const files = fs.readdirSync(dir).filter((f) => /\.(jpe?g|png)$/i.test(f));
    if (files.length) return path.join(dir, files[Math.floor(Math.random() * files.length)]);
  } catch (_) {}
  return path.join(__dirname, '..', 'data', 'pack-placeholder.jpg');
}
function getTokenPoolSize() {
  pruneTokenPool();
  return tokenPool.length;
}

module.exports = {
  runFillJob, getWinnersList, pickPackPhoto, getTokenPoolSize,
  // Chromium API mode (admin panel Test Connection / status ke liye)
  testChromiumConnection: chromiumMod.testChromiumConnection,
  chromiumStatus: chromiumMod.chromiumStatus,
  browserMode: chromiumMod.browserMode,
};
