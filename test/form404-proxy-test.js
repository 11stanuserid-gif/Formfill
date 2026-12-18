// FORM-404 gehra fix + proxy-only test (2026-12-17):
// Arbaz ka niyam — page DIRECT (normal) kabhi mat kholo, sirf proxy se,
// har koshish naya proxy/naya IP, Form Fill ki tarah. Form na mile to
// scroll/lazy/cross-origin iframe/consent gate sab check karke naya
// proxy badlo; aakhir me FORM-404 masked wajah (sirf ginti) ke saath.
// Log/summary me site naam/URL/text/IP kabhi nahi.
// Chalao: node test/form404-proxy-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-form404-'));
process.env.DATA_DIR = tmp;
// Ye browser-raaste ka test hai; HTTP-first alag http-setup-test me hai.
process.env.CREATE_HTTP_FIRST = '0';
process.env.ADMIN_TELEGRAM_ID = '111';
delete process.env.BOT_TOKEN;
process.env.CREATE_GOTO_TIMEOUT_MS = '6000';
process.env.CREATE_SETTLE_MS = '1000';
process.env.CREATE_RETRY_DELAY_MS = '150';
process.env.CREATE_FLAP_RETRY_MS = '100';
process.env.CREATE_FLAP_WAIT_MS = '100';
process.env.CREATE_FLAP_ROUND_MS = '100';
process.env.CREATE_FORM_WAIT_MS = '2200';
process.env.CREATE_PROXY_ATTEMPTS = '2';
process.env.CREATE_REDIRECT_WAIT_MS = '15000';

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
function track(server) {
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  return server;
}

// Dusra origin (alag port) — cross-origin iframe ke liye.
const innerServer = track(http.createServer((req, res) => {
  if (req.headers['x-mock-proxy'] !== '1') directHits++;
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/signup') {
    req.resume();
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(SUCCESS); });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(`<!doctype html><html><body><h1>Inner secret-site-text</h1>${FORM}</body></html>`);
}));

const server = track(http.createServer((req, res) => {
  if (req.headers['x-mock-proxy'] !== '1') directHits++;
  const u = new URL(req.url, 'http://127.0.0.1');
  const html = (body) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(body); };
  if (u.pathname === '/signup') {
    req.resume();
    req.on('end', () => html(SUCCESS));
    return;
  }
  if (u.pathname === '/redir') {
    return html(`<!doctype html><html><body><h1>Redirecting secret-site-text...</h1>
      <script>setTimeout(()=>{location.href='/form';},1500);</script></body></html>`);
  }
  if (u.pathname === '/form') {
    return html(`<!doctype html><html><body><h1>Welcome secret-site-text</h1>${FORM}</body></html>`);
  }
  if (u.pathname === '/cross-iframe') {
    return html(`<!doctype html><html><body><h1>Welcome secret-site-text</h1>
      <iframe src="http://127.0.0.1:${innerServer.address().port}/inner" width="600" height="300"></iframe>
      </body></html>`);
  }
  if (u.pathname === '/scroll-form') {
    // Form tabhi aata hai jab neeche scroll ho (lazy-load).
    return html(`<!doctype html><html><body>
      <h1>Welcome secret-site-text</h1>
      <div style="height:3000px"></div><div id="slot"></div>
      <script>
        let done = false;
        addEventListener('scroll', () => {
          if (!done && scrollY > 1200) {
            done = true;
            document.getElementById('slot').innerHTML = ${JSON.stringify(FORM)};
          }
        });
      </script></body></html>`);
  }
  if (u.pathname === '/age-gate') {
    return html(`<!doctype html><html><body>
      <div class="age-gate" style="position:fixed;inset:0;background:#fff;z-index:99">
        <p>Age check secret-site-text</p>
        <button style="width:220px;height:52px"
          onclick="document.querySelector('.age-gate').remove()">I am 18+</button>
      </div>
      <h1>Welcome</h1>${FORM}</body></html>`);
  }
  if (u.pathname === '/canvas') {
    return html(`<!doctype html><html><body>
      <canvas width="800" height="600"></canvas>
      <script>const c=document.querySelector('canvas').getContext('2d');
        c.fillStyle='#333'; c.fillRect(0,0,800,600);</script>
      </body></html>`);
  }
  if (u.pathname === '/never') {
    return html('<!doctype html><html><body><h1>Sirf text hai secret-site-text</h1></body></html>');
  }
  res.writeHead(404, { 'Content-Type': 'text/html' });
  res.end('<!doctype html><html><body>Not here</body></html>');
}));

async function main() {
  await new Promise((r) => innerServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const db = require('../src/db');
  const config = require('../src/config');
  db.getDb();
  config.set('BROWSER_MODE', 'local');
  const { runCreate } = require('../src/create-engine');

  const logs = [];
  const origLog = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };

  const runSetup = (url) => runCreate({
    site: { id: 1, name: 'TestSite', url, flow: null },
    mode: 'setup',
    progress: async () => {},
    askButton: async (buttons) =>
      buttons.find((b) => /Sign up/.test(b.text)) || buttons[0] || null,
    ask: async (prompt, field) => (field.kind === 'email' ? 'form404.test@example.com' : 'test'),
  });

  // 1) Proxy set na ho: direct kholne ke bajaye PROXY-503, site par
  //    ek bhi request nahi.
  config.set('ARKOSE_PROXY_KEY', '');
  const noProxy = await runSetup(`${base}/form`);
  check('proxy set na ho to PROXY-503 aaya', /PROXY-503/.test(noProxy.summary), noProxy.summary);
  check('proxy bina site direct nahi khuli', directHits === 0, `directHits=${directHits}`);

  // Ab mock proxy: pehle 2 session (IP) par khali/text page, teesre par
  // asal form — naya IP badal-badal kar form milna chahiye.
  let blankSessions = 2;
  const mockProxy = await require('./mock-proxy').startMockProxy(config, {
    onProxy: async (payload, sessionIdx) => {
      const u = new URL(payload.url);
      if (u.pathname === '/ip-form' && sessionIdx < blankSessions) {
        return { body: '<!doctype html><html><body><h1>Khali secret-site-text</h1></body></html>', status: 200 };
      }
      if (u.pathname === '/ip-form') {
        payload.url = `${base}/form`;
        return null; // asal form proxy se aayega
      }
      return null;
    },
  });

  const ipForm = await runSetup(`${base}/ip-form`);
  check('naya proxy badal-badal kar form mila, setup pura', ipForm.ok === true, ipForm.summary);
  // HTTP-first ke baad khali IP discovery me hi badal jata hai,
  // isliye koshish ginti 2+ hoti hai, pakki 3 nahi.
  check('khali IP badal kar koshish hui (2+)', ipForm.attempts >= 2, `attempts=${ipForm.attempts}`);
  check('har koshish par naya proxy session manga gaya',
    mockProxy.sessions.length >= 3 &&
    new Set(mockProxy.sessions).size === mockProxy.sessions.length,
    `sessions=${mockProxy.sessions.length}`);
  blankSessions = 0;

  // 2) Redirect ke baad form.
  const redir = await runSetup(`${base}/redir`);
  check('redirect ke baad form mila', redir.ok === true, redir.summary);

  // 3) Cross-origin iframe ke andar form.
  const cross = await runSetup(`${base}/cross-iframe`);
  check('cross-origin iframe form par setup pura', cross.ok === true, cross.summary);

  // 4) Scroll par lazy form.
  const scroll = await runSetup(`${base}/scroll-form`);
  check('scroll par lazy form mila', scroll.ok === true, scroll.summary);

  // 5) Age/consent gate khud band karke form.
  const gate = await runSetup(`${base}/age-gate`);
  check('age gate band karke setup pura', gate.ok === true, gate.summary);

  // 6) Canvas-only page: FORM-404 + diag me canvas ginti.
  const canvas = await runSetup(`${base}/canvas`);
  check('canvas-only par FORM-404', /FORM-404/.test(canvas.summary), canvas.summary);
  check('canvas wajah ginti summary me hai', /canvas=1/.test(canvas.summary), canvas.summary);

  // 7) Sach me khali page: saari koshish ke baad FORM-404 wajah ke saath.
  const never = await runSetup(`${base}/never`);
  check('khali page par FORM-404', /FORM-404/.test(never.summary), never.summary);
  check('masked wajah: 4 koshish, har baar naya proxy',
    /form nahi mila — 4 koshish, har baar naya proxy/.test(never.summary), never.summary);
  check('routes sirf proxy wale try hue',
    JSON.stringify(never.routesTried) === JSON.stringify(['proxy', 'proxy + mobile pehchan']),
    JSON.stringify(never.routesTried));

  console.log = origLog;
  check('site par direct request ek bhi nahi gayi', directHits === 0, `directHits=${directHits}`);
  const diagLines = logs.filter((l) => l.includes('[create] diag'));
  check('masked diagnostics log me ginti aayi', diagLines.length >= 4 &&
    diagLines.every((l) => /elements=\d+ inputs=\d+/.test(l) && /iframes=\d+\(same=\d+,cross=\d+\)/.test(l)),
    diagLines[0] || 'koi diag line nahi');
  check('diag me cross-origin iframe ginti dikhi',
    diagLines.some((l) => /cross=[1-9]/.test(l)), diagLines.join(' | '));
  const allText = [noProxy.summary, ipForm.summary, redir.summary, cross.summary,
    scroll.summary, gate.summary, canvas.summary, never.summary, ...logs].join('\n');
  check('log/summary me site text nahi gaya', !allText.includes('secret-site-text'));
  check('log/summary me site host nahi gaya', !allText.includes('127.0.0.1'));
  check('log/summary me proxy IP nahi gaya', !allText.includes('203.0.113'));

  mockProxy.close();
  for (const s of sockets) s.destroy();
  server.close();
  innerServer.close();
  console.log(`\nFORM-404 proxy test: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH', e && e.stack || e); process.exit(1); });
