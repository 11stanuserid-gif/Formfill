// Fingerprint test (2026-12-17, x.com/muse.ai): sakht site bot ko
// HeadlessChrome client-hints, plugins=0, SwiftShader WebGL se pakadti
// thi. Ye test verify karta hai: sec-ch-ua me HeadlessChrome nahi,
// JS fingerprint asli jaisa, checking interstitial ka ek link follow
// hota hai, 103 status par form milta hai, binary base64 sahi aata hai.
// Chalao: node test/fingerprint-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-fp-'));
process.env.DATA_DIR = tmp;
// Ye browser-raaste ka test hai; HTTP-first alag http-setup-test me hai.
process.env.CREATE_HTTP_FIRST = '0';
process.env.ADMIN_TELEGRAM_ID = '111';
delete process.env.BOT_TOKEN;
process.env.CREATE_GOTO_TIMEOUT_MS = '8000';
process.env.CREATE_SETTLE_MS = '1000';
process.env.CREATE_RETRY_DELAY_MS = '100';
process.env.CREATE_FLAP_RETRY_MS = '100';
process.env.CREATE_FLAP_WAIT_MS = '100';
process.env.CREATE_FLAP_ROUND_MS = '100';
process.env.CREATE_FORM_WAIT_MS = '2000';
process.env.CREATE_PROXY_ATTEMPTS = '2';
process.env.CREATE_REDIRECT_WAIT_MS = '20000';
process.env.CREATE_REDIRECT_ONLY_MS = '3000';
process.env.CREATE_NAV_BUDGET_MS = '60000';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; process.stdout.write(`  ✅ ${name}\n`); }
  else { fail++; process.stdout.write(`  ❌ ${name}${extra ? ' — ' + extra : ''}\n`); }
}

const FORM = `
  <form method="POST" action="/signup">
    <label>Email <input type="email" name="email"></label>
    <button type="submit">Sign up</button>
  </form>`;
const SUCCESS = '<!doctype html><html><body><h1>Account created successfully</h1></body></html>';
// 1x1 PNG
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

let directHits = 0;
const seenHeaders = [];
const sockets = new Set();
const server = http.createServer((req, res) => {
  if (req.headers['x-mock-proxy'] !== '1') { directHits++; process.stdout.write('DIRECT ' + req.url + '\n'); }
  const u = new URL(req.url, 'http://127.0.0.1');
  const html = (body) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(body); };
  if (u.pathname === '/signup') {
    req.resume();
    req.on('end', () => html(SUCCESS));
    return;
  }
  if (u.pathname === '/form') {
    return html(`<!doctype html><html><body><h1>Welcome</h1>${FORM}<img src="/img.png"></body></html>`);
  }
  res.writeHead(404, { 'Content-Type': 'text/html' });
  res.end('<!doctype html><html><body>Not here</body></html>');
});
server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const db = require('../src/db');
  const config = require('../src/config');
  db.getDb();
  config.set('BROWSER_MODE', 'local');
  const mockProxy = await require('./mock-proxy').startMockProxy(config, {
    onProxy: async (payload) => {
      const u = new URL(payload.url);
      if (u.pathname === '/form' || u.pathname === '/interstitial' || u.pathname === '/status103') {
        seenHeaders.push(payload.headers || {});
      }
      if (u.pathname === '/interstitial') {
        // Checking page: form/button nahi, sirf ek link, text zyada.
        return {
          body: `<!doctype html><html><body><h1>Security check</h1>
            <p>${'Please wait while we verify your browser. '.repeat(8)}</p>
            <a href="${base}/form">Continue</a></body></html>`,
          status: 200,
        };
      }
      if (u.pathname === '/status103') {
        // Proxy API 103 ko final status batata hai, body asal page ki.
        return { body: `<!doctype html><html><body><h1>Welcome</h1>${FORM}</body></html>`, status: 103 };
      }
      if (u.pathname === '/raw-redirect') {
        // Proxy API redirect ko kachcha HTTP text bana kar deta hai
        // (muse.ai root jaisa): status 103, body me status line+headers.
        return {
          body: `HTTP/1.1 307 Temporary Redirect\r\nlocation: ${base}/form\r\n` +
            `cache-control: public, max-age=0\r\ncontent-type: text/html\r\n\r\n` +
            `<a href="${base}/form">Redirecting</a>`,
          status: 103,
        };
      }
      if (u.pathname === '/img.png') {
        return { body: PNG_B64, status: 200, encoding: 'base64',
          headers: { 'content-type': 'image/png' } };
      }
      return null;
    },
  });
  const { runCreate } = require('../src/create-engine');
  const fingerprint = require('../src/fingerprint');
  const chromiumMod = require('../src/chromium');
  const createProxy = require('../src/create-proxy');

  const logs = [];
  const origLog = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };

  const runSetup = (url) => runCreate({
    site: { id: 1, name: 'TestSite', url, flow: null },
    mode: 'setup',
    progress: async () => {},
    askButton: async (buttons) =>
      buttons.find((b) => /Sign up/.test(b.text)) || buttons[0] || null,
    ask: async (prompt, field) => (field.kind === 'email' ? 'fp.test@example.com' : 'test'),
  });

  // 1) Aam form setup + header check
  const plain = await runSetup(`${base}/form`);
  check('aam form setup pura hua', plain.ok === true, plain.summary);
  const docHeaders = seenHeaders[0] || {};
  const hLower = {};
  for (const [k, v] of Object.entries(docHeaders)) hLower[k.toLowerCase()] = v;
  // 2026-12-18: proxy ko halke headers hi jate hain (pure browser
  // headers par 103 shell milta tha). HeadlessChrome kahin nahi.
  check('proxy headers me HeadlessChrome kahin nahi',
    !/Headless/.test(JSON.stringify(hLower)));
  check('UA me Headless nahi', !/Headless/.test(hLower['user-agent'] || ''), hLower['user-agent']);
  check('accept-language gaya', /en-(IN|US)/.test(hLower['accept-language'] || ''));
  check('sec-fetch/accept-encoding proxy ko nahi gaye',
    !hLower['sec-fetch-dest'] && !hLower['sec-fetch-mode'] && !hLower['accept-encoding']);

  // 2) Checking interstitial: ek link follow karke form
  const inter = await runSetup(`${base}/interstitial`);
  check('checking page ka link follow karke setup pura', inter.ok === true, inter.summary);

  // 3) 103 status par form
  const s103 = await runSetup(`${base}/status103`);
  check('103 status par bhi form mila, setup pura', s103.ok === true, s103.summary);

  // 3b) Kachcha HTTP redirect text: browser follow karke form par jaye
  const rawRedir = await runSetup(`${base}/raw-redirect`);
  check('kachcha HTTP 307 text follow karke setup pura', rawRedir.ok === true, rawRedir.summary);

  console.log = origLog;

  // 4) JS fingerprint seedha naapo (desktop + mobile)
  const browser = await chromiumMod.getSharedBrowser();
  for (const mobile of [false, true]) {
    const profile = fingerprint.makeProfile(mobile, String(browser.version()).split('.')[0]);
    const ctx = await browser.newContext(fingerprint.contextOptions(profile));
    await ctx.addInitScript(fingerprint.initScript(profile), profile);
    const page = await ctx.newPage();
    await fingerprint.applyToPage(page, profile);
    await page.goto('about:blank');
    const fp = await page.evaluate(async () => {
      const gl = document.createElement('canvas').getContext('webgl');
      const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
      return {
        webdriver: navigator.webdriver,
        plugins: navigator.plugins.length,
        pdf: navigator.pdfViewerEnabled,
        deviceMemory: navigator.deviceMemory || null,
        hardwareConcurrency: navigator.hardwareConcurrency,
        maxTouchPoints: navigator.maxTouchPoints,
        platform: navigator.platform,
        languages: navigator.languages.join(','),
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
        brands: navigator.userAgentData
          ? navigator.userAgentData.brands.map((b) => b.brand).join(',') : null,
        availH: screen.availHeight, screenH: screen.height,
        outerH: window.outerHeight, innerH: window.innerHeight,
      };
    });
    const tag = mobile ? 'mobile' : 'desktop';
    check(`${tag}: webdriver undefined/false`, fp.webdriver === undefined || fp.webdriver === false);
    check(`${tag}: plugins > 0 aur pdf true`, fp.plugins > 0 && fp.pdf === true, JSON.stringify(fp));
    check(`${tag}: deviceMemory/hardware sahi`, fp.deviceMemory === 8 && fp.hardwareConcurrency >= 4);
    check(`${tag}: WebGL SwiftShader nahi`, !/SwiftShader/i.test(fp.renderer || ''), fp.renderer);
    check(`${tag}: brands me Headless nahi`, !/Headless/.test(fp.brands || ''), fp.brands);
    check(`${tag}: timezone Kolkata, language en-IN`,
      /Kolkata|Calcutta/.test(fp.tz) && /en-IN/.test(fp.languages), `${fp.tz} ${fp.languages}`);
    if (mobile) check('mobile: touch points 5', fp.maxTouchPoints === 5, String(fp.maxTouchPoints));
    else check('desktop: availHeight screen se kam, outer inner se bada',
      fp.availH < fp.screenH && fp.outerH > fp.innerH, JSON.stringify(fp));
    await ctx.close();
  }
  await chromiumMod.closeSharedBrowser();

  // 5) Set-Cookie parse: domain/path/expires/samesite bache
  const cookie = createProxy.parseSetCookie(
    'sess=abc123; Domain=.example.com; Path=/app; Max-Age=3600; Secure; HttpOnly; SameSite=Lax',
    'https://www.example.com/app/login');
  check('cookie domain/path/secure/samesite sahi parse',
    cookie && cookie.domain === 'example.com' && cookie.path === '/app' &&
    cookie.secure === true && cookie.httpOnly === true && cookie.sameSite === 'Lax' &&
    cookie.expires > Math.floor(Date.now() / 1000));

  check('site par direct request ek bhi nahi gayi', directHits === 0, `directHits=${directHits}`);
  const allText = logs.join('\n');
  check('log me proxy IP nahi gaya', !allText.includes('203.0.113'));

  mockProxy.close();
  for (const s of sockets) s.destroy();
  server.close();
  console.log(`\nFingerprint test: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH', e && e.stack || e); process.exit(1); });
