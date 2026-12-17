// Page load majboot test (2026-12-17, PAGE-408 fix):
// dheemi site (form pehle, baaki load atka), pehli koshish fail hone
// par retry, khali page, site block, galat link aur band site —
// har haal me setup ya to pura ho ya saaf issue code aaye, aur site
// naam/URL/text kabhi summary/log me na jaye.
// Chalao: node test/page-load-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-pageload-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_TELEGRAM_ID = '111';
delete process.env.BOT_TOKEN;
// Test me timeout chhote rakho taaki test jaldi ho; production default
// 60s goto / 30s settle / 2s retry delay hai.
process.env.CREATE_GOTO_TIMEOUT_MS = '4000';
process.env.CREATE_SETTLE_MS = '1500';
process.env.CREATE_RETRY_DELAY_MS = '200';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  // stdout seedha, taaki log-capture wale hisse me bhi result dikhe.
  if (cond) { pass++; process.stdout.write(`  ✅ ${name}\n`); }
  else { fail++; process.stdout.write(`  ❌ ${name}${extra ? ' — ' + extra : ''}\n`); }
}

const FORM = `<!doctype html><html><body>
  <h1>Signup</h1>
  <form method="POST" action="/signup">
    <label>Email <input type="email" name="email"></label>
    <button type="submit">Sign up</button>
  </form></body></html>`;
const SUCCESS = '<!doctype html><html><body><h1>Account created successfully</h1></body></html>';

let flakyHits = 0;
const sockets = new Set();
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/signup') {
    req.resume();
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(SUCCESS); });
    return;
  }
  if (u.pathname === '/slow') {
    // Form turant, lekin page ka baaki load 15s atka + hang script/photo.
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.write(FORM.replace('</body>',
      '<script src="/hang.js"></script><img src="/hang.png"></body>'));
    setTimeout(() => { try { res.end('<!--done-->'); } catch (_) {} }, 15000);
    return;
  }
  if (u.pathname === '/hang.js' || u.pathname === '/hang.png') {
    setTimeout(() => { try { res.end(''); } catch (_) {} }, 15000);
    return;
  }
  if (u.pathname === '/flaky') {
    flakyHits++;
    if (flakyHits <= 2) {
      // Pehli do koshish: jawab goto timeout se der se — retry hona chahiye.
      setTimeout(() => {
        try { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(FORM); } catch (_) {}
      }, 6000);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(FORM);
  }
  if (u.pathname === '/blank') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<!doctype html><html><body></body></html>');
  }
  if (u.pathname === '/proxy-only') {
    // Direct (server IP) par band, proxy exit par khula — asal masla.
    if (req.headers['x-mock-proxy'] !== '1') {
      res.writeHead(403, { 'Content-Type': 'text/html' });
      return res.end('<!doctype html><html><body>Access denied secret-site-text</body></html>');
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(FORM);
  }
  if (u.pathname === '/mobile-only') {
    // Sirf mobile pehchan + proxy par khula (phone par khulti hai).
    const mobile = /Mobile/.test(req.headers['user-agent'] || '');
    if (req.headers['x-mock-proxy'] !== '1' || !mobile) {
      res.writeHead(403, { 'Content-Type': 'text/html' });
      return res.end('<!doctype html><html><body>Access denied secret-site-text</body></html>');
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(FORM);
  }
  if (u.pathname === '/checking') {
    // Checking wala page, phir khud form par bhejta hai.
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<!doctype html><html><head><meta http-equiv="refresh" content="2;url=/form-page"></head><body>Checking your browser before accessing secret-site-text</body></html>');
  }
  if (u.pathname === '/form-page') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(FORM);
  }
  if (u.pathname === '/blocked') {
    res.writeHead(403, { 'Content-Type': 'text/html' });
    return res.end('<!doctype html><html><body>Access denied secret-site-text</body></html>');
  }
  res.writeHead(404, { 'Content-Type': 'text/html' });
  res.end('<!doctype html><html><body>Not here secret-site-text</body></html>');
});
server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

// Mock Arkose proxy API: payload.url ko apni taraf se (proxy exit jaisa)
// x-mock-proxy header ke saath kholta hai, outer {body,status,headers} deta hai.
const proxyServer = http.createServer((req, res) => {
  let data = '';
  req.on('data', (d) => { data += d; });
  req.on('end', async () => {
    try {
      const payload = JSON.parse(data || '{}');
      const headers = { ...(payload.headers || {}), 'x-mock-proxy': '1' };
      delete headers.host; delete headers['content-length'];
      let body = payload.body;
      if (payload.form) {
        body = new URLSearchParams(payload.form).toString();
        headers['content-type'] = 'application/x-www-form-urlencoded';
      }
      const r = await fetch(payload.url, {
        method: payload.method || 'GET', headers,
        body: ['GET', 'HEAD'].includes(payload.method || 'GET') ? undefined : body,
        redirect: 'manual',
      });
      const text = await r.text();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        body: text, status: r.status,
        headers: { 'content-type': r.headers.get('content-type') || 'text/html' },
        proxy_ip: '203.0.113.9', country_fallback: false,
      }));
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'mock proxy fail' }));
    }
  });
});
proxyServer.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const db = require('../src/db');
  const config = require('../src/config');
  db.getDb();
  config.set('BROWSER_MODE', 'local');
  const { runCreate } = require('../src/create-engine');
  const { normalizeUrl, looksLikeUrl } = require('../src/create-url');
  const privacy = require('../src/privacy');

  console.log('— Link ki chhoti galti khud theek —');
  check('https:// na ho to jud jata hai', normalizeUrl('example.com/signup') === 'https://example.com/signup');
  check('aage-peeche space hat jata hai', normalizeUrl('  https://example.com/signup  ') === 'https://example.com/signup');
  check('https:/ wali galti theek hoti hai', normalizeUrl('https:/example.com/signup') === 'https://example.com/signup');
  check('// wala link theek hota hai', normalizeUrl('//example.com/signup') === 'https://example.com/signup');
  check('sahi link waisa hi rehta hai', normalizeUrl('http://127.0.0.1:8899/') === 'http://127.0.0.1:8899/');
  check('bina https wala link sahi mana jata hai', looksLikeUrl('example.com/signup') === true);
  check('bakwaas text link nahi mana jata', looksLikeUrl('hello') === false);

  console.log('— Issue code alag-alag wajah ke —');
  check('block par BLOCK-403', privacy.issueFor('site-blocked-403').code === 'BLOCK-403');
  check('khali page par PAGE-204', privacy.issueFor('blank-page').code === 'PAGE-204');
  check('galat link par LINK-404', privacy.issueFor('net::ERR_NAME_NOT_RESOLVED').code === 'LINK-404');
  check('timeout par PAGE-408', privacy.issueFor('page.goto: Timeout 60000ms exceeded').code === 'PAGE-408');

  const runSetup = (url) => runCreate({
    site: { id: 1, name: 'TestSite', url, flow: null },
    mode: 'setup',
    progress: async () => {},
    askButton: async (buttons) => buttons[0] || null,
    ask: async (prompt, field) => {
      if (field.kind === 'email') return 'pageload.test@example.com';
      if (field.kind === 'general') return 'dobara';
      return 'test';
    },
  });

  console.log('— Dheemi site: form pehle, baaki load atka —');
  let t0 = Date.now();
  const slow = await runSetup(`${base}/slow`);
  const slowMs = Date.now() - t0;
  check('dheemi site par setup pura hua', slow.ok === true, slow.summary);
  check('poori site load ka intezaar nahi kiya', slowMs < 12000, `${slowMs}ms`);

  console.log('— Pehli koshish fail, retry se setup —');
  t0 = Date.now();
  const flaky = await runSetup(`${base}/flaky`);
  check('retry ke baad setup pura hua', flaky.ok === true, flaky.summary);
  check('kul 3 koshish hui', flakyHits >= 3, `hits=${flakyHits}`);

  // Log capture: site host/text kahin nahi jana chahiye.
  const logs = [];
  const origLog = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };

  console.log('— Khali page —');
  const blank = await runSetup(`${base}/blank`);
  check('khali page par PAGE-204 code', /code: PAGE-204/.test(blank.summary || ''), blank.summary);
  check('khali page par flow save layak nahi (ok=false)', blank.ok === false);

  console.log('— Site ne roka —');
  const blocked = await runSetup(`${base}/blocked`);
  check('block par BLOCK-403 code', /code: BLOCK-403/.test(blocked.summary || ''), blocked.summary);

  console.log('— Galat link —');
  const notFound = await runSetup(`${base}/no-such-page`);
  check('galat link par LINK-404 code', /code: LINK-404/.test(notFound.summary || ''), notFound.summary);

  console.log('— Bilkul band site —');
  const dead = await runSetup('http://127.0.0.1:9/signup');
  check('band site par PAGE-408 code', /code: PAGE-408/.test(dead.summary || ''), dead.summary);

  console.log('— Checking page ke baad form —');
  const checking = await runSetup(`${base}/checking`);
  check('checking page ke baad setup pura hua', checking.ok === true, checking.summary);

  // Ab proxy rasta chalu karo (mock Arkose).
  await new Promise((r) => proxyServer.listen(0, '127.0.0.1', r));
  config.set('ARKOSE_BASE', `http://127.0.0.1:${proxyServer.address().port}`);
  config.set('ARKOSE_PROXY_KEY', 'mock-proxy-key');

  console.log('— Direct band, proxy par khula —');
  const viaProxy = await runSetup(`${base}/proxy-only`);
  check('proxy raste se setup pura hua', viaProxy.ok === true, viaProxy.summary);
  check('kaam wala rasta proxy-desktop hai', viaProxy.route === 'proxy-desktop', viaProxy.route);
  check('try hue raste me direct phir proxy hai',
    JSON.stringify(viaProxy.routesTried) === JSON.stringify(['direct', 'proxy']),
    JSON.stringify(viaProxy.routesTried));

  console.log('— Sirf proxy + mobile pehchan par khula —');
  const viaMobile = await runSetup(`${base}/mobile-only`);
  check('proxy+mobile se setup pura hua', viaMobile.ok === true, viaMobile.summary);
  check('kaam wala rasta proxy-mobile hai', viaMobile.route === 'proxy-mobile', viaMobile.route);

  console.log('— Saved rasta seedha pehle —');
  const savedRun = await runCreate({
    site: { id: 2, name: 'TestSite', url: `${base}/proxy-only`, flow: null, route: 'proxy-desktop' },
    mode: 'setup', progress: async () => {},
    askButton: async (buttons) => buttons[0] || null,
    ask: async (prompt, field) => (field.kind === 'email' ? 'route.test@example.com' : 'test'),
  });
  check('saved raste se setup pura hua', savedRun.ok === true, savedRun.summary);
  check('direct try hi nahi hua', JSON.stringify(savedRun.routesTried) === JSON.stringify(['proxy']),
    JSON.stringify(savedRun.routesTried));

  console.log('— Rasta site ke saath encrypted save —');
  const createSites = require('../src/create-sites');
  const row = createSites.addSite({ name: 'RouteSecretSite', url: `${base}/proxy-only`, createdBy: 111 });
  createSites.saveFlow(row.id, { steps: [{ fields: [], button: 'Sign up' }], route: 'proxy-desktop' });
  check('saved rasta wapas mila', createSites.getSite(row.id).route === 'proxy-desktop');
  createSites.saveRoute(row.id, 'proxy-mobile');
  check('rasta badal kar save hua', createSites.getSite(row.id).route === 'proxy-mobile');
  const dbBytes = Buffer.concat([
    fs.readFileSync(path.join(tmp, 'formfill.db')),
    fs.existsSync(path.join(tmp, 'formfill.db-wal')) ? fs.readFileSync(path.join(tmp, 'formfill.db-wal')) : Buffer.alloc(0),
  ]).toString('latin1');
  check('DB file me rasta plain nahi hai', !dbBytes.includes('proxy-mobile'));
  check('DB file me site naam plain nahi hai', !dbBytes.includes('RouteSecretSite'));

  console.log = origLog;
  const allText = [blank.summary, blocked.summary, notFound.summary, dead.summary, checking.summary, viaProxy.summary, viaMobile.summary, ...logs].join('\n');
  check('summary/log me site host nahi gaya', !allText.includes('127.0.0.1'));
  check('summary/log me site ka text nahi gaya', !allText.includes('secret-site-text'));
  check('summary/log me URL nahi gaya', !/https?:\/\//.test(allText));

  for (const s of sockets) s.destroy();
  server.close();
  proxyServer.close();
  console.log(`\nPage-load test: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH', e && e.stack || e); process.exit(1); });
