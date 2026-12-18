// HTTP-first setup test (2026-12-18): proxy se seedha HTML form
// discovery, wahi sawaal, wahi saved-flow, direct-submit replay.
// SPA par browser fallback, HTTP reject par browser fallback,
// US fail par Telangana backup, privacy (log me site text/host/key
// nahi, saved flow me CSRF value nahi).
// Chalao: node test/http-setup-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-http-setup-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_TELEGRAM_ID = '111';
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

// --- Parser unit ---
const httpForm = require('../src/http-form');
const parsed = httpForm.parsePage(`<html><body>
  <form action="/search"><input name="q" placeholder="Search"><button>Search</button></form>
  <form method="post" action="/register">
    <input type="hidden" name="_csrf" value="tok123">
    <label for="em">Email address</label><input id="em" type="email" name="email">
    <label>Full name <input type="text" name="fullname"></label>
    <select name="country"><option value="">Choose</option><option value="IN">India</option></select>
    <textarea name="bio" placeholder="Bio"></textarea>
    <input type="checkbox" name="terms" value="yes"><label>Accept terms</label>
    <div class="g-recaptcha" data-sitekey="KEY123"></div>
    <button type="submit" name="go" value="1">Create account</button>
  </form></body></html>`, 'https://example.com/signup');
check('parser: signup form chuna, search nahi', parsed.form && /\/register$/.test(parsed.form.action));
check('parser: hidden/CSRF mila', parsed.form.hidden[0].name === '_csrf');
check('parser: label/placeholder/select/textarea/checkbox',
  parsed.fields.length === 5 &&
  parsed.fields[0].label === 'Email address' &&
  parsed.fields[2].options.length === 1 &&
  parsed.fields[3].tag === 'textarea' &&
  parsed.fields[4].label === 'Accept terms');
check('parser: captcha sitekey mila', parsed.captcha && parsed.captcha.sitekey === 'KEY123');
check('parser: directForm me hidden sirf naam', parsed.directForm.hidden.join() === '_csrf');
const spaParsed = httpForm.parsePage(
  '<html><body><div id="app"></div><script src="/app.js"></script></body></html>',
  'https://example.com/');
check('parser: SPA me form nahi, usable nahi',
  spaParsed.form === null && !httpForm.formUsableForHttp(spaParsed) && spaParsed.diag.forms === 0);
const loginParsed = httpForm.parsePage(
  '<form method="post" action="/login"><input name="email" type="email">' +
  '<input name="password" type="password"><button>Log in</button></form>',
  'https://example.com/');
check('parser: login-only form HTTP setup ke liye nahi',
  !httpForm.formUsableForHttp(loginParsed));

// --- Mock site + email/captcha API ---
let csrfSeq = 0;
let signupPosts = 0;
let plainGets = 0;
let emailSeq = 0;
const sockets = new Set();
const SUCCESS = '<!doctype html><html><body><h1>Account created successfully</h1></body></html>';
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const html = (body, headers = {}) => {
    res.writeHead(200, { 'Content-Type': 'text/html', ...headers }); res.end(body);
  };
  const readBody = (cb) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => cb(new URLSearchParams(b)));
  };
  if (u.pathname === '/v1/email/new') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, email: `http.test.${++emailSeq}@gmail.com` }));
  }
  if (u.pathname === '/v1/solve') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ token: 'mock-captcha-token' }));
  }
  if (u.pathname === '/signup' && req.method === 'GET') {
    return html(`<!doctype html><html><head><script src="/app.js"></script></head><body>
      <h1>Welcome secret-site-text</h1>
      <form action="/search"><input name="q" placeholder="Search"><button>Search</button></form>
      <form method="POST" action="/signup">
        <input type="hidden" name="_csrf" value="csrf-${++csrfSeq}">
        <label>Full name <input type="text" name="fullname"></label>
        <label>Email <input type="email" name="email"></label>
        <label>Username <input type="text" name="username"></label>
        <label>Password <input type="password" name="password"></label>
        <label>Country <select name="country"><option value="">Choose</option>
          <option value="IN">India</option><option value="US">USA</option></select></label>
        <input type="checkbox" name="terms" value="yes"><label>Accept terms</label>
        <button type="submit">Create account</button>
      </form></body></html>`, { 'Set-Cookie': 'sess=abc; Path=/; HttpOnly' });
  }
  if (u.pathname === '/signup' && req.method === 'POST') {
    return readBody((p) => {
      signupPosts++;
      const ok = /^csrf-\d+$/.test(p.get('_csrf') || '') &&
        /sess=abc/.test(req.headers.cookie || '') &&
        p.get('terms') === 'yes' && p.get('country') === 'IN' &&
        /@/.test(p.get('email') || '') && (p.get('fullname') || '').length > 2;
      return html(ok ? SUCCESS : '<html><body>Invalid details, try again</body></html>');
    });
  }
  if (u.pathname === '/plain' && req.method === 'GET') {
    plainGets++;
    return html(`<!doctype html><html><body>
      <form method="POST" action="/plain-post">
        <label>Username <input type="text" name="username"></label>
        <label>Password <input type="password" name="password"></label>
        <button type="submit">Sign up</button>
      </form></body></html>`);
  }
  if (u.pathname === '/plain-post') return readBody(() => html(SUCCESS));
  if (u.pathname === '/captcha' && req.method === 'GET') {
    return html(`<!doctype html><html><body>
      <form method="POST" action="/captcha">
        <label>Email <input type="email" name="email"></label>
        <label>Password <input type="password" name="password"></label>
        <div class="g-recaptcha" data-sitekey="mock-sitekey-123"></div>
        <button type="submit">Sign up</button>
      </form></body></html>`);
  }
  if (u.pathname === '/captcha' && req.method === 'POST') {
    return readBody((p) => html(p.get('g-recaptcha-response') === 'mock-captcha-token'
      ? SUCCESS : '<html><body>Captcha invalid</body></html>'));
  }
  if (u.pathname === '/spa' && req.method === 'GET') {
    return html(`<!doctype html><html><body><div id="app"></div>
      <script>document.getElementById('app').innerHTML =
        '<form method="POST" action="/spa-signup">' +
        '<label>Email <input type="email" name="email"></label>' +
        '<button type="submit">Sign up</button></form>';</script>
      </body></html>`);
  }
  if (u.pathname === '/spa-signup') return readBody(() => html(SUCCESS));
  if (u.pathname === '/reject' && req.method === 'GET') {
    return html(`<!doctype html><html><body>
      <form id="f" method="POST" action="/reject-post">
        <label>Email <input type="email" name="email"></label>
        <label>Password <input type="password" name="password"></label>
        <button type="submit">Sign up</button>
      </form>
      <script>document.getElementById('f').action = '/spa-signup';</script>
      </body></html>`);
  }
  if (u.pathname === '/reject-post') {
    return readBody(() => html('<html><body>Invalid details, try again</body></html>'));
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
    fallbackBase: base,
    onProxy: async (payload) => {
      if (usFails && payload.country === 'US') {
        return { body: '<html><body>blocked</body></html>', status: 403,
          headers: { 'content-type': 'text/html' } };
      }
      return null;
    },
  });
  config.set('ARKOSE_US_PROXY_KEY', 'mock-us-key');
  config.set('ARKOSE_CAPTCHA_KEY', 'mock-captcha-key');
  config.set('EMAIL_API_BASE', config.get('ARKOSE_BASE'));
  config.set('EMAIL_API_KEY', 'mock-email-key');
  const { runCreate, discoverHttpForm } = require('../src/create-engine');

  const logs = [];
  const origLog = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };
  const progressTexts = [];
  const ask = async (prompt, field) => {
    if (field.kind === 'checkbox') return 'YES';
    if (field.tag === 'select') return '1';
    return 'auto';
  };
  const askButton = async (buttons) =>
    buttons.find((b) => /create account|sign up/i.test(b.text)) || buttons[0] || null;
  const runSetup = (url) => runCreate({
    site: { id: 1, name: 'TestSite', url, flow: null },
    mode: 'setup',
    progress: async (t) => { progressTexts.push(t); },
    ask, askButton,
  });

  // 1) HTTP-first setup: CSRF + cookie + select + checkbox, script
  //    proxy tak gaya hi nahi, saved flow wahi structure.
  const t0 = Date.now();
  const r1 = await runSetup(`${base}/signup`);
  const ms1 = Date.now() - t0;
  check('HTTP setup pura hua (US route)', r1.ok === true && r1.route === 'us-desktop',
    `${r1.route} ${r1.summary}`);
  check('setup me script proxy tak nahi gaya',
    !mockProxy.payloads.some((p) => /app\.js/.test(p.url || '')));
  const usPayloads = mockProxy.payloads.filter((p) => p.country === 'US');
  check('rotate sirf pehli US request par, ek hi session',
    usPayloads[0].rotate === true && usPayloads.slice(1).every((p) => !p.rotate) &&
    new Set(usPayloads.map((p) => p.session)).size === 1);
  check('discovery/fresh-page timeout:12, submit timeout:30, sab par server fallback',
    usPayloads[0].timeout === 12 &&
    usPayloads.every((p) => [12, 30].includes(p.timeout) &&
      p.fallback_country === 'in' && p.fallback_after === 2) &&
    usPayloads.some((p) => p.timeout === 30));
  const step1 = (r1.steps || [])[0] || {};
  check('saved flow: directForm + hidden sirf naam, CSRF value nahi',
    step1.directForm && step1.directForm.hidden.join() === '_csrf' &&
    !JSON.stringify(r1.steps).includes('csrf-'));
  check('saved flow: fields source wahi (auto/fixed/checkbox)',
    step1.fields.some((f) => f.kind === 'email' && f.source === 'auto_email') &&
    step1.fields.some((f) => f.kind === 'select' && f.fixedValue === 'IN') &&
    step1.fields.some((f) => f.kind === 'checkbox' && f.source === 'checkbox_yes') &&
    step1.button === 'Create account');
  check(`HTTP setup tez (${ms1}ms < 20s)`, ms1 < 20000, `${ms1}ms`);

  // 2) Direct-submit replay saved flow se: taaza CSRF, success.
  const postsBefore = signupPosts;
  const replay = await runCreate({
    site: { id: 1, name: 'TestSite', url: `${base}/signup`, flow: { steps: r1.steps } },
    mode: 'replay',
    progress: async () => {},
    ask: async () => { throw new Error('replay me poochhna nahi chahiye'); },
    askButton: async () => { throw new Error('replay me button nahi poochhna chahiye'); },
  });
  check('direct-submit replay pura, bina poochhe',
    replay.ok === true && replay.direct === true && signupPosts === postsBefore + 1,
    replay.summary);
  check('direct timing hisaab (page/form/kul)',
    replay.timing && replay.timing.total >= replay.timing.form && replay.timing.page >= 0);

  // 3) Bina hidden wala form: replay me page fetch skip, sirf submit.
  const rPlain = await runSetup(`${base}/plain`);
  const plainGetsAfterSetup = plainGets;
  const replayPlain = await runCreate({
    site: { id: 2, name: 'TestSite', url: `${base}/plain`, flow: { steps: rPlain.steps } },
    mode: 'replay', progress: async () => {},
    ask: async () => 'auto', askButton: async (b) => b[0] || null,
  });
  check('bina hidden: direct replay page fetch bina',
    rPlain.ok === true && replayPlain.ok === true && replayPlain.direct === true &&
    plainGets === plainGetsAfterSetup && replayPlain.timing.page === 0);

  // 4) Captcha wala form: token Arkose API se, setup + direct replay.
  const rCap = await runSetup(`${base}/captcha`);
  check('captcha HTTP setup pura (token API se)', rCap.ok === true, rCap.summary);
  const replayCap = await runCreate({
    site: { id: 3, name: 'TestSite', url: `${base}/captcha`, flow: { steps: rCap.steps } },
    mode: 'replay', progress: async () => {},
    ask: async () => 'auto', askButton: async (b) => b[0] || null,
  });
  check('captcha direct replay pura', replayCap.ok === true && replayCap.direct === true,
    replayCap.summary);

  // 5) SPA: discovery usable nahi, browser fallback se setup pura.
  const disc = await discoverHttpForm(`${base}/spa`);
  check('SPA discovery usable nahi (form 0)', disc.usable === false && disc.diag.forms === 0);
  const rSpa = await runSetup(`${base}/spa`);
  check('SPA setup browser fallback se pura', rSpa.ok === true, rSpa.summary);

  // 6) HTTP submit saaf reject -> browser fallback se setup pura.
  const rReject = await runSetup(`${base}/reject`);
  check('HTTP reject par browser fallback pura', rReject.ok === true, rReject.summary);

  // 7) US fail -> Telangana HTTP backup.
  usFails = true;
  const rIn = await runSetup(`${base}/plain`);
  check('US fail par Telangana backup se HTTP setup',
    rIn.ok === true && rIn.route === 'proxy-desktop', `${rIn.route} ${rIn.summary}`);
  usFails = false;

  console.log = origLog;
  const allText = [...logs, ...progressTexts,
    r1.summary, replay.summary, rSpa.summary].join('\n');
  check('log/progress/summary me site text/host/key nahi',
    !allText.includes('secret-site-text') && !allText.includes('127.0.0.1') &&
    !allText.includes('mock-us-key') && !allText.includes('mock-email-key') &&
    !allText.includes('csrf-'));

  mockProxy.close();
  for (const s of sockets) s.destroy();
  server.close();
  console.log(`\nHTTP setup test: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH', e && e.stack || e); process.exit(1); });
