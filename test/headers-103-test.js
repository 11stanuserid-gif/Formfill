'use strict';
// Headers/103-shell test (2026-12-18): bot ke pure browser headers par
// proxy 103 raw shell deta tha (muse.ai 0 script), seedhi request par
// 200 pura page. Fix: halke headers, 103/502 par rotate retry.
// Chalao: node test/headers-103-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-headers103-'));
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

const FORM = `<!doctype html><html><body><h1>Welcome</h1>
  <form method="POST" action="/signup">
  <label>Email <input type="email" name="email"></label>
  <button type="submit">Sign up</button></form></body></html>`;
const SUCCESS = '<!doctype html><html><body><h1>Account created successfully</h1></body></html>';
const RAW103 = 'HTTP/1.1 103 Early Hints\r\nlink: </app.js>; rel=preload\r\n' +
  'link: </style.css>; rel=preload\r\n\r\n<html><head></head><body></body></html>';

const sockets = new Set();
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/signup') {
    req.resume(); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(SUCCESS); });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(FORM);
});
server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = require('../src/db');
  const config = require('../src/config');
  db.getDb();
  config.set('BROWSER_MODE', 'local');
  let docHits = 0;
  const mockProxy = await require('./mock-proxy').startMockProxy(config, {
    onProxy: async (payload) => {
      if (/\/form$/.test(payload.url)) {
        docHits++;
        // Pehli document request par 103 shell, dusri par asal form.
        if (docHits === 1) {
          return { body: RAW103, status: 103, headers: { 'content-type': 'text/html' } };
        }
      }
      return null;
    },
  });
  config.set('ARKOSE_US_PROXY_KEY', 'mock-us-key');
  const createProxy = require('../src/create-proxy');
  const { runCreate } = require('../src/create-engine');

  // Unit: halke headers
  const docH = createProxy.sanitizeProxyHeaders({
    'user-agent': 'UA', accept: 'text/html', 'accept-language': 'en-US',
    'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate',
    'accept-encoding': 'identity', 'sec-ch-ua': '"Chrome"',
    cookie: 'a=b', referer: 'https://x.example/', priority: 'u=0',
  }, 'document');
  check('document headers halke (sec-fetch/accept-encoding/sec-ch-ua nahi)',
    !Object.keys(docH).some((k) => /sec-fetch|accept-encoding|sec-ch-ua|priority/i.test(k)) &&
    docH['user-agent'] === 'UA' && docH.cookie === 'a=b');
  const xhrH = createProxy.sanitizeProxyHeaders({
    'content-type': 'application/json', 'x-csrf': 't',
    'sec-fetch-mode': 'cors', 'accept-encoding': 'gzip',
  }, 'xhr');
  check('xhr headers me sec-fetch/accept-encoding nahi, csrf bacha',
    xhrH['x-csrf'] === 't' && !('sec-fetch-mode' in xhrH) && !('accept-encoding' in xhrH));
  check('103 shell pehchana',
    createProxy.isEarlyHintsShell({ status: 103, body: RAW103 }) === true &&
    createProxy.isEarlyHintsShell({ status: 200, body: FORM }) === false);

  const r = await runCreate({
    site: { id: 1, name: 'TestSite', url: `${base}/form`, flow: null },
    mode: 'setup',
    progress: async () => {},
    askButton: async (buttons) => buttons.find((b) => /Sign up/.test(b.text)) || buttons[0] || null,
    ask: async (prompt, field) => (field.kind === 'email' ? 'h103.test@example.com' : 'test'),
  });
  check('103 shell ke baad retry se setup pura', r.ok === true, r.summary);
  check('document do baar manga gaya (103 + asal)', docHits >= 2, `docHits=${docHits}`);
  const docPayloads = mockProxy.payloads.filter((p) => /\/form$/.test(p.url));
  check('retry par rotate=true (nayi line)',
    docPayloads.length >= 2 && docPayloads[1].rotate === true);
  check('proxy ko gaye headers me sec-fetch/accept-encoding kabhi nahi',
    mockProxy.payloads.every((p) => !(p.headerNames || []).some(
      (k) => k.startsWith('sec-fetch-') || k === 'accept-encoding')));

  mockProxy.close();
  for (const s of sockets) s.destroy();
  server.close();
  console.log(`\nHeaders-103 test: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH', e && e.stack || e); process.exit(1); });
