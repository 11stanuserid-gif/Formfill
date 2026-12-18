// Speed + US route test (2026-12-17): account creation me US proxy
// main, Telangana backup. Bekaar heavy (photo/font/tracker/video) band,
// captcha host chalu, static script cache, form dikhte hi aage.
// Chalao: node test/speed-us-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-speed-us-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_TELEGRAM_ID = '111';
// Ye browser-raaste ka test hai; HTTP-first alag http-setup-test me hai.
process.env.CREATE_HTTP_FIRST = '0';
delete process.env.BOT_TOKEN;
process.env.CREATE_GOTO_TIMEOUT_MS = '8000';
process.env.CREATE_SETTLE_MS = '1000';
process.env.CREATE_RETRY_DELAY_MS = '100';
process.env.CREATE_FLAP_RETRY_MS = '100';
process.env.CREATE_FLAP_WAIT_MS = '100';
process.env.CREATE_FLAP_ROUND_MS = '100';
process.env.CREATE_FORM_WAIT_MS = '3000';
process.env.CREATE_PROXY_ATTEMPTS = '1';
process.env.CREATE_NAV_BUDGET_MS = '60000';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; process.stdout.write(`  ✅ ${name}\n`); }
  else { fail++; process.stdout.write(`  ❌ ${name}${extra ? ' — ' + extra : ''}\n`); }
}

const FORM = `<form method="POST" action="/signup">
  <label>Email <input type="email" name="email"></label>
  <button type="submit">Sign up</button></form>`;
const SUCCESS = '<!doctype html><html><body><h1>Account created successfully</h1></body></html>';

let directHits = 0;
const sockets = new Set();
const server = http.createServer((req, res) => {
  if (req.headers['x-mock-proxy'] !== '1') directHits++;
  const u = new URL(req.url, 'http://127.0.0.1');
  const html = (body) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(body); };
  if (u.pathname === '/signup') { req.resume(); req.on('end', () => html(SUCCESS)); return; }
  if (u.pathname === '/form') {
    return html(`<!doctype html><html><head>
      <script src="/static.js"></script>
      <script src="https://www.google-analytics.com/analytics.js"></script>
      <script src="https://www.google.com/recaptcha/api.js"></script>
      <link rel="stylesheet" href="/font.css">
      </head><body><h1>Welcome secret-site-text</h1>
      <img src="/pic.png"><video src="/movie.mp4"></video>
      ${FORM}</body></html>`);
  }
  res.writeHead(404, { 'Content-Type': 'text/html' });
  res.end('<!doctype html><html><body>Not here</body></html>');
});
server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

let usFails = false;
async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = require('../src/db');
  const config = require('../src/config');
  db.getDb();
  config.set('BROWSER_MODE', 'local');
  const mockProxy = await require('./mock-proxy').startMockProxy(config, {
    onProxy: async (payload) => {
      if (usFails && payload.country === 'US') {
        return { body: '<html><body>blocked</body></html>', status: 403,
          headers: { 'content-type': 'text/html' } };
      }
      if (/\/static\.js$/.test(payload.url)) {
        return { body: 'window.__static=1;', status: 200,
          headers: { 'content-type': 'application/javascript',
            'cache-control': 'public, max-age=3600, immutable' } };
      }
      if (/recaptcha/.test(payload.url)) {
        return { body: 'window.__cap=1;', status: 200,
          headers: { 'content-type': 'application/javascript' } };
      }
      return null;
    },
  });
  config.set('ARKOSE_US_PROXY_KEY', 'mock-us-key');
  const { runCreate } = require('../src/create-engine');
  const createProxy = require('../src/create-proxy');

  // Junk pehchan unit check
  check('photo junk hai', createProxy.isJunkRequest('https://x.example/pic.png', 'image'));
  check('captcha photo junk nahi', !createProxy.isJunkRequest('https://www.google.com/recaptcha/pic.png', 'image'));
  check('tracker junk hai', createProxy.isJunkRequest('https://www.google-analytics.com/analytics.js', 'script'));
  check('aam script junk nahi', !createProxy.isJunkRequest('https://x.example/app.js', 'script'));
  check('font/video junk hai',
    createProxy.isJunkRequest('https://x.example/f.woff2', 'font') &&
    createProxy.isJunkRequest('https://x.example/v.mp4', 'media'));

  const logs = [];
  const origLog = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };
  const runSetup = (progressTexts) => runCreate({
    site: { id: 1, name: 'TestSite', url: `${base}/form`, flow: null },
    mode: 'setup',
    progress: async (t) => { progressTexts.push(t); },
    askButton: async (buttons) =>
      buttons.find((b) => /Sign up/.test(b.text)) || buttons[0] || null,
    ask: async (prompt, field) => (field.kind === 'email' ? 'speed.test@example.com' : 'test'),
  });

  // 1) US main route: pehli koshish US, rotate pehli request par,
  //    session ek hi, junk proxy tak gaya hi nahi, captcha script gaya.
  const p1 = [];
  const t0 = Date.now();
  const r1 = await runSetup(p1);
  const ms1 = Date.now() - t0;
  const usPayloads = mockProxy.payloads.filter((p) => p.country === 'US');
  check('setup US route se pura hua', r1.ok === true && r1.route === 'us-desktop',
    `${r1.route} ${r1.summary}`);
  check('US key use hui, Telangana key nahi',
    usPayloads.length > 0 && usPayloads.every((p) => p.key === 'mock-us-key') &&
    !mockProxy.payloads.some((p) => p.country === 'IN'));
  check('rotate sirf pehli US request par',
    usPayloads[0].rotate === true && usPayloads.slice(1).every((p) => !p.rotate));
  check('har US request me timeout:30 + server fallback (in, after 2)',
    usPayloads.every((p) => p.timeout === 30 && p.fallback_country === 'in' && p.fallback_after === 2));
  check('ek run me ek hi US session (wahi IP)',
    new Set(usPayloads.map((p) => p.session)).size === 1);
  const urls = mockProxy.payloads.map((p) => p.url).join(' ');
  check('photo/tracker/video proxy tak gaye hi nahi',
    !/pic\.png|google-analytics|movie\.mp4/.test(urls), urls);
  check('captcha script chalu raha', /recaptcha/.test(urls));
  check(`form jaldi mila (${Math.round(ms1 / 1000)}s < 20s)`, ms1 < 20000, `${ms1}ms`);

  // 2) Dusra run: static script cache se, proxy par dobara nahi gaya.
  const staticBefore = mockProxy.payloads.filter((p) => /static\.js/.test(p.url)).length;
  const r2 = await runSetup([]);
  const staticAfter = mockProxy.payloads.filter((p) => /static\.js/.test(p.url)).length;
  check('dusra run bhi US se pura', r2.ok === true && r2.route === 'us-desktop', r2.summary);
  check('static script cache se aaya (proxy par dobara nahi)',
    staticBefore === 1 && staticAfter === 1 && createProxy.cacheStats.hits >= 1,
    `before=${staticBefore} after=${staticAfter} hits=${createProxy.cacheStats.hits}`);
  check('naya run = naya US session (naya IP)',
    new Set(mockProxy.payloads.filter((p) => p.country === 'US').map((p) => p.session)).size >= 2);

  // 3) US fail ho to Telangana backup khole.
  usFails = true;
  const r3 = await runSetup([]);
  check('US fail par Telangana backup se pura',
    r3.ok === true && r3.route === 'proxy-desktop', `${r3.route} ${r3.summary}`);
  check('backup me Telangana country/state gaya',
    mockProxy.payloads.some((p) => p.country === 'IN' && p.state === 'Telangana' && p.key === 'mock-proxy-key'));

  console.log = origLog;
  check('direct request ek bhi nahi', directHits === 0, `directHits=${directHits}`);
  const allText = [r1.summary, r2.summary, r3.summary, ...p1, ...logs].join('\n');
  check('log/summary me site text/host/IP/key nahi',
    !allText.includes('secret-site-text') && !allText.includes('127.0.0.1') &&
    !allText.includes('203.0.113') && !allText.includes('mock-us-key'));

  mockProxy.close();
  for (const s of sockets) s.destroy();
  server.close();
  console.log(`\nSpeed+US test: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH', e && e.stack || e); process.exit(1); });
