// Stuck-run test (2026-12-17): page khul gaya lekin form kabhi nahi
// aaya (fields=[] lagatar) — pehle run atka rehta tha aur user lock
// ("Ek account pehle se ban raha hai") restart tak phasa rehta tha.
// Ab: replay me raasta saaf na ho to turant FORM-404, khali-fields
// streak cap, har run par overall timeout (RUN-408) + lock finally me
// release + purana lock khud khule. Log/summary me site details nahi.
// Chalao: node test/stuck-run-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stuck-run-'));
process.env.DATA_DIR = tmp;
// Ye browser-raaste ka test hai; HTTP-first alag http-setup-test me hai.
process.env.CREATE_HTTP_FIRST = '0';
process.env.ADMIN_TELEGRAM_ID = '111';
delete process.env.BOT_TOKEN;
process.env.CREATE_GOTO_TIMEOUT_MS = '4000';
process.env.CREATE_SETTLE_MS = '800';
process.env.CREATE_RETRY_DELAY_MS = '200';
process.env.CREATE_FLAP_RETRY_MS = '100';
process.env.CREATE_FLAP_WAIT_MS = '100';
process.env.CREATE_FLAP_ROUND_MS = '100';
process.env.CREATE_FORM_WAIT_MS = '4000';
process.env.CREATE_PROXY_ATTEMPTS = '2';
process.env.CREATE_RECHECK_MS = '300';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; process.stdout.write(`  ✅ ${name}\n`); }
  else { fail++; process.stdout.write(`  ❌ ${name}${extra ? ' — ' + extra : ''}\n`); }
}

const sockets = new Set();
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const html = (body) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(body); };
  if (u.pathname === '/loop') {
    // Button dabane par wahi khali page phir — form kabhi nahi aata.
    return html(`<!doctype html><html><body>
      <h1>Welcome secret-site-text</h1>
      <a href="/loop">Continue SecretBtn</a>
      </body></html>`);
  }
  if (u.pathname === '/dead') {
    // Sirf text, koi button/form nahi.
    return html('<!doctype html><html><body><h1>Sirf text secret-site-text</h1></body></html>');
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
  const privacy = require('../src/privacy');
  db.getDb();
  config.set('BROWSER_MODE', 'local');
  await require('./mock-proxy').startMockProxy(config);
  const { runCreate } = require('../src/create-engine');

  // Issue codes saaf hain, site details nahi.
  check('FORM-404 code banta hai', /code: FORM-404/.test(privacy.issueMessage('form nahi mila (empty-fields)')));
  check('RUN-408 code banta hai', /code: RUN-408/.test(privacy.issueMessage('run-timeout')));
  check('RUN-408 generic timeout se alag hai', !/PAGE-408/.test(privacy.issueMessage('run-timeout')));

  const logs = [];
  const origLog = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };

  // 1) Replay loop: button dabta rahe, form na aaye — streak cap par ruke.
  let generalAsks = 0;
  const t0 = Date.now();
  const loop = await runCreate({
    site: { id: 1, name: 'TestSite', url: `${base}/loop`, flow: { steps: [] } },
    mode: 'replay',
    progress: async () => {},
    askButton: async () => null,
    ask: async (prompt, field) => {
      if (field && field.kind === 'general') generalAsks++;
      return 'test';
    },
  });
  const loopMs = Date.now() - t0;
  check('replay loop FORM-404 par ruka', loop.ok === false && /code: FORM-404/.test(loop.summary || ''), loop.summary);
  check('replay me user se general sawal nahi poochha', generalAsks === 0, `generalAsks=${generalAsks}`);
  check('replay loop jaldi ruka (atka nahi)', loopMs < 60000, `${loopMs}ms`);
  check('screenshot creator ko milne ke liye hai', !!loop.screenshot);

  // 2) Replay dead page: koi button/form nahi — FORM-404, ask nahi.
  generalAsks = 0;
  const dead = await runCreate({
    site: { id: 2, name: 'TestSite', url: `${base}/dead`, flow: { steps: [] } },
    mode: 'replay',
    progress: async () => {},
    askButton: async () => null,
    ask: async (prompt, field) => {
      if (field && field.kind === 'general') generalAsks++;
      return 'test';
    },
  });
  check('dead page FORM-404 par ruka', dead.ok === false && /code: FORM-404/.test(dead.summary || ''), dead.summary);
  check('dead page par bhi general sawal nahi', generalAsks === 0, `generalAsks=${generalAsks}`);

  // 3) Manual loop: user jawab deta rahe tab bhi streak cap ruke.
  const manual = await runCreate({
    site: { id: 3, name: 'TestSite', url: `${base}/loop`, flow: { steps: [] } },
    mode: 'manual',
    progress: async () => {},
    askButton: async () => null,
    ask: async () => 'dobara',
  });
  check('manual loop bhi FORM-404 par ruka', manual.ok === false && /code: FORM-404/.test(manual.summary || ''), manual.summary);

  console.log = origLog;
  const allText = [loop.summary, dead.summary, manual.summary, ...logs].join('\n');
  check('log/summary me button text nahi gaya', !allText.includes('SecretBtn'));
  check('log/summary me site text nahi gaya', !allText.includes('secret-site-text'));
  check('log/summary me site host nahi gaya', !allText.includes('127.0.0.1'));

  // 4) Bot taraf: overall timeout + lock finally + purana lock khud khule.
  const botSrc = fs.readFileSync(path.join(__dirname, '..', 'bot', 'create.js'), 'utf8');
  check('runCreateTimed timeout wrapper hai', /runCreateTimed/.test(botSrc) && /Promise\.race/.test(botSrc));
  check('timeout par RUN-408 result banta hai', /run-timeout/.test(botSrc));
  check('teeno run (single/manual/setup, bulk, stock) timed hain',
    (botSrc.match(/await runCreateTimed\(/g) || []).length === 3);
  check('bulk overall deadline hai', /bulkDeadline/.test(botSrc));
  check('lock finally me release hota hai',
    (botSrc.match(/finally \{[^}]*activeCreateUsers\.delete\(userId\)/g) || []).length >= 3);
  check('purana phasa lock khud khulta hai', /createLockActive/.test(botSrc));

  process.stdout.write(`\nStuck-run test: ${pass} pass, ${fail} fail\n`);
  server.close();
  sockets.forEach((s) => s.destroy());
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH', e && e.message); process.exit(1); });
