'use strict';
// Tunnel flap retry test (2026-12-18): flap 30-60s ka hota hai,
// turant retry saari koshish usi me jala deti thi. Ab GET retry ruk
// kar + nayi line/session se, discovery dusra round ruk kar, POST
// kabhi retry nahi (dohra submit ka khatra).
// Chalao: node test/flap-retry-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-flap-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_TELEGRAM_ID = '111';
delete process.env.BOT_TOKEN;
process.env.CREATE_FLAP_RETRY_MS = '100';
process.env.CREATE_FLAP_WAIT_MS = '100';
process.env.CREATE_FLAP_ROUND_MS = '100';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; process.stdout.write(`  ✅ ${name}\n`); }
  else { fail++; process.stdout.write(`  ❌ ${name}${extra ? ' — ' + extra : ''}\n`); }
}

const FORM = '<!doctype html><html><body><form method="post" action="/register">' +
  '<label>Email <input type="email" name="email"></label>' +
  '<label>Password <input type="password" name="password"></label>' +
  '<button type="submit">Create account</button></form></body></html>';

let failNext = 0;
const seen = []; // {method, country, rotate, session}
const sockets = new Set();
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let payload = {};
    try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) {}
    seen.push({ method: payload.method, country: payload.country,
      rotate: payload.rotate, session: payload.session });
    if (failNext > 0) {
      failNext--;
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'tunnel down' }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ body: FORM, status: 200, encoding: 'text',
      headers: { 'content-type': 'text/html' } }));
  });
});
server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const db = require('../src/db');
  const config = require('../src/config');
  db.getDb();
  config.set('ARKOSE_BASE', `http://127.0.0.1:${server.address().port}`);
  config.set('ARKOSE_PROXY_KEY', 'mock-in-key');
  config.set('ARKOSE_US_PROXY_KEY', 'mock-us-key');
  const createProxy = require('../src/create-proxy');
  const { discoverHttpForm } = require('../src/create-engine');

  check('flap delay badhta hai (100/200, script aadha)',
    createProxy.flapDelayMs(2, 'document') === 100 &&
    createProxy.flapDelayMs(3, 'document') === 200 &&
    createProxy.flapDelayMs(2, 'script') === 50);

  // GET: 2 baar tunnel fail, teesri baar ruk-ruk kar nayi line se safal.
  failNext = 2; seen.length = 0;
  let t0 = Date.now();
  const got = await createProxy.fetchViaProxy('us', 'https://example.com/signup',
    { timeoutSec: 5 });
  const ms = Date.now() - t0;
  check('GET flap ke baad safal', Boolean(got) && got.status === 200);
  check(`GET retry ruk kar hua (${ms}ms >= 280)`, ms >= 280, `${ms}ms`);
  check('har GET retry nayi line: rotate + naya session',
    seen.length === 3 && seen[1].rotate === true && seen[2].rotate === true &&
    new Set(seen.map((x) => x.session)).size === 3);

  // POST: fail ho to dobara nahi (dohra account/submit ka khatra).
  failNext = 5; seen.length = 0;
  const post = await createProxy.fetchViaProxy('us', 'https://example.com/register',
    { method: 'POST', body: 'a=1', timeoutSec: 5 });
  check('POST retry nahi, ek hi koshish', post === null && seen.length === 1,
    `seen=${seen.length}`);

  // Discovery: pehla round dono route fail (US 2 + IN 2), ruk kar
  // dusra round nayi line se form laata hai.
  failNext = 4; seen.length = 0;
  t0 = Date.now();
  const disc = await discoverHttpForm('https://example.com/signup');
  const dms = Date.now() - t0;
  check('discovery dusre round me form mila', disc.usable === true && disc.status === 200,
    `usable=${disc.usable} status=${disc.status}`);
  check(`discovery flap rukna shamil (${dms}ms >= 250)`, dms >= 250, `${dms}ms`);
  check('discovery me dono route + dusra round gaya',
    seen.some((x) => x.country === 'US') && seen.some((x) => x.country === 'IN') &&
    seen.length >= 5, `seen=${seen.length}`);

  for (const s of sockets) s.destroy();
  server.close();
  console.log(`\nFlap retry test: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH', e && e.stack || e); process.exit(1); });
