// Redirect wait speed test (2026-12-17): redirect-only page (elements
// kam, form/button/link 0, JS error) par bot 75s cap pura karke user ko
// 4 minute ek hi line dikhata tha. Ab: jaldi naya proxy, har koshish
// progress update (koshish x/y), kul budget cap. Asli slow redirect ke
// baad form phir bhi mile. Log/summary me site text/host/IP kabhi nahi.
// Chalao: node test/redirect-speed-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-redir-speed-'));
process.env.DATA_DIR = tmp;
// Ye browser-raaste ka test hai; HTTP-first alag http-setup-test me hai.
process.env.CREATE_HTTP_FIRST = '0';
process.env.ADMIN_TELEGRAM_ID = '111';
delete process.env.BOT_TOKEN;
process.env.CREATE_GOTO_TIMEOUT_MS = '6000';
process.env.CREATE_SETTLE_MS = '1000';
process.env.CREATE_RETRY_DELAY_MS = '100';
process.env.CREATE_FLAP_RETRY_MS = '100';
process.env.CREATE_FLAP_WAIT_MS = '100';
process.env.CREATE_FLAP_ROUND_MS = '100';
process.env.CREATE_FORM_WAIT_MS = '2000';
process.env.CREATE_PROXY_ATTEMPTS = '2';
process.env.CREATE_REDIRECT_WAIT_MS = '20000';
// JS-error redirect-only jaldi chhodo, bina error wala slow redirect
// isse zyada wait karke form pakde.
process.env.CREATE_REDIRECT_ONLY_MS = '6000';
process.env.CREATE_REDIRECT_ONLY_JSERR_MS = '2500';
process.env.CREATE_NAV_BUDGET_MS = '30000';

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

let directHits = 0;
const sockets = new Set();
const server = http.createServer((req, res) => {
  if (req.headers['x-mock-proxy'] !== '1') directHits++;
  const u = new URL(req.url, 'http://127.0.0.1');
  const html = (body) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(body); };
  if (u.pathname === '/signup') {
    req.resume();
    req.on('end', () => html(SUCCESS));
    return;
  }
  if (u.pathname === '/redir-stuck') {
    // Redirecting text, JS error, form kabhi nahi — asal ghatna jaisa
    // (elements=3, inputs/buttons/links=0, jsErr>0).
    return html(`<!doctype html><html><body><h1>Redirecting secret-site-text...</h1>
      <script>throw new Error('boom secret-site-text');</script></body></html>`);
  }
  if (u.pathname === '/redir-slow') {
    // Asli slow redirect: 4s baad form wala page (JS error nahi).
    return html(`<!doctype html><html><body><h1>Redirecting secret-site-text...</h1>
      <script>setTimeout(()=>{location.href='/form';},4000);</script></body></html>`);
  }
  if (u.pathname === '/form') {
    return html(`<!doctype html><html><body><h1>Welcome secret-site-text</h1>${FORM}</body></html>`);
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
  const mockProxy = await require('./mock-proxy').startMockProxy(config, {});
  const { runCreate } = require('../src/create-engine');

  const logs = [];
  const origLog = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };

  const runSetup = (url, progressTexts) => runCreate({
    site: { id: 1, name: 'TestSite', url, flow: null },
    mode: 'setup',
    progress: async (t) => { progressTexts.push(t); },
    askButton: async (buttons) =>
      buttons.find((b) => /Sign up/.test(b.text)) || buttons[0] || null,
    ask: async (prompt, field) => (field.kind === 'email' ? 'speed.test@example.com' : 'test'),
  });

  // 1) Redirect-only JS-error page: jaldi agli koshish, FORM-404,
  //    har koshish progress update, kul samay cap ke andar.
  const stuckProgress = [];
  const t0 = Date.now();
  const stuck = await runSetup(`${base}/redir-stuck`, stuckProgress);
  const stuckMs = Date.now() - t0;
  check('redirect-only par FORM-404 aaya', /FORM-404/.test(stuck.summary), stuck.summary);
  check('4 koshish hui (2 route x 2 naye proxy)', stuck.attempts === 4,
    `attempts=${stuck.attempts}`);
  check(`jaldi khatm hua, cap pura nahi kiya (${Math.round(stuckMs / 1000)}s < 20s)`,
    stuckMs < 20000, `${stuckMs}ms`);
  check('har koshish par progress update (koshish x/4)',
    [1, 2, 3, 4].every((n) => stuckProgress.some((t) => t.includes(`koshish ${n}/4`) || t.includes(`Koshish ${n}/4`))),
    stuckProgress.join(' | '));
  check('naya proxy lene ki khabar progress me aayi',
    stuckProgress.filter((t) => /naya .*proxy.* liya/.test(t)).length >= 3,
    stuckProgress.join(' | '));
  check('redirect wait line koshish ke saath aayi (dedup nahi hui)',
    stuckProgress.filter((t) => /redirect\/load ho raha hai \(koshish \d\/4\)/.test(t)).length >= 3,
    stuckProgress.join(' | '));

  // 2) Asli slow redirect (4s, JS error nahi): wait karke form mile.
  const slowProgress = [];
  const slow = await runSetup(`${base}/redir-slow`, slowProgress);
  check('slow redirect ke baad form mila, setup pura', slow.ok === true, slow.summary);

  console.log = origLog;
  check('site par direct request ek bhi nahi gayi', directHits === 0, `directHits=${directHits}`);
  check('har koshish naya proxy session',
    new Set(mockProxy.sessions).size === mockProxy.sessions.length,
    `sessions=${mockProxy.sessions.length}`);
  const allText = [stuck.summary, slow.summary, ...stuckProgress, ...slowProgress, ...logs].join('\n');
  check('log/summary/progress me site text nahi gaya', !allText.includes('secret-site-text'));
  check('log/summary/progress me site host nahi gaya', !allText.includes('127.0.0.1'));
  check('log/summary/progress me proxy IP nahi gaya', !allText.includes('203.0.113'));

  mockProxy.close();
  for (const s of sockets) s.destroy();
  server.close();
  console.log(`\nRedirect speed test: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH', e && e.stack || e); process.exit(1); });
