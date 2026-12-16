// Chromium API mode test (2026-12-16).
//
// Mock remote Chromium alag child process me chalata hai (Playwright
// server ws endpoint + CDP http endpoint dono), aur bot engine ko API
// mode me usse jod kar mock form bharwata hai. Saboot: localLaunches 0
// rehta hai — is process ne local Chromium launch hi nahi kiya.
// Asli Gold Drop par koi order nahi jata; form local mock site hai.
//
// Chalao: node test/chromium-api-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

// Isolated DB (production data ko haath nahi)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-chromium-test-'));
process.env.DATA_DIR = tmp;
delete process.env.BROWSER_MODE;
delete process.env.CHROMIUM_URL;
delete process.env.CHROMIUM_KEY;
delete process.env.ARKOSE_PROXY_KEY;
delete process.env.ARKOSE_CAPTCHA_KEY;

const config = require('../src/config');
const chromiumMod = require('../src/chromium');
const engine = require('../engine');

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.log(`  ❌ ${name} ${extra}`); }
}

function startMockFormSite() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<html><body><h1>Thank you! Form submitted successfully.</h1></body></html>');
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<html><body><form method="POST" action="/">
        <label>Full Name <input name="name" type="text"></label>
        <label>Mobile Number <input name="mobile" type="tel"></label>
        <label>Email <input name="email" type="email"></label>
        <button type="submit">Submit</button></form></body></html>`);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/` }));
  });
}

// Mock remote Chromium: alag process, Playwright server + CDP dono.
function startMockRemoteChromium() {
  return new Promise((resolve, reject) => {
    const code = `
      const { chromium } = require('playwright');
      (async () => {
        const pw = await chromium.launchServer({ port: 0, host: '127.0.0.1' });
        const cdpPort = 20000 + Math.floor(Math.random() * 20000);
        await chromium.launch({
          headless: true,
          args: ['--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-port=' + cdpPort, '--remote-debugging-address=127.0.0.1'],
        });
        console.log(JSON.stringify({ pwWs: pw.wsEndpoint(), cdpPort }));
      })().catch((e) => { console.error(e); process.exit(1); });
    `;
    const child = spawn(process.execPath, ['-e', code], {
      cwd: path.join(__dirname, '..'),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      const line = out.split('\n').find((l) => l.trim().startsWith('{'));
      if (line) {
        try { resolve({ child, ...JSON.parse(line) }); } catch (e) { reject(e); }
      }
    });
    child.stderr.on('data', (d) => process.stderr.write(`[mock-chromium] ${d}`));
    child.on('exit', (c) => reject(new Error(`mock chromium exited ${c}`)));
    setTimeout(() => reject(new Error('mock chromium start timeout')), 60000);
  });
}

(async () => {
  console.log('Chromium API mode test');
  const site = await startMockFormSite();
  let mock = null;
  try {
    // 1) API mode, URL set nahi -> saaf error, crash nahi
    config.set('BROWSER_MODE', 'api');
    config.set('CHROMIUM_URL', '');
    config.set('CHROMIUM_KEY', '');
    let r = await chromiumMod.testChromiumConnection();
    check('URL missing: test connection saaf fail', !r.ok && r.code === 'CHROMIUM_API_NOT_SET', JSON.stringify(r));
    let job = await engine.runFillJob({
      form: { form_url: site.url },
      nameRecord: { first_name: 'Test', last_name: 'User', full_name: 'Test User' },
      email: 'test@example.com', phone: '9876543210',
      otpProvider: async () => null,
      screenshotsDir: tmp,
    });
    check('URL missing: job saaf fail (browser_unavailable), crash nahi',
      !job.success && job.reason === 'browser_unavailable', JSON.stringify(job).slice(0, 200));

    // 2) Galat URL -> saaf error
    config.set('CHROMIUM_URL', 'ftp://galat-url');
    r = await chromiumMod.testChromiumConnection();
    check('Galat URL: saaf fail', !r.ok && r.code === 'CHROMIUM_API_BAD_URL', JSON.stringify(r));

    // 3) Band server -> connect fail saaf error
    config.set('CHROMIUM_URL', 'http://127.0.0.1:9');
    config.set('CHROMIUM_KEY', 'testkey123456');
    r = await chromiumMod.testChromiumConnection();
    check('Band server: connect fail saaf error', !r.ok && r.code === 'CHROMIUM_API_CONNECT_FAIL', JSON.stringify(r).slice(0, 200));

    // Mock remote Chromium chalu karo
    mock = await startMockRemoteChromium();
    console.log(`  mock remote: pw=${mock.pwWs} cdpPort=${mock.cdpPort}`);

    // 4) Playwright ws endpoint se Test Connection
    config.set('CHROMIUM_URL', mock.pwWs);
    config.set('CHROMIUM_AUTH', 'x-api-key');
    r = await chromiumMod.testChromiumConnection();
    check('Playwright ws endpoint: jud gaya', r.ok && r.kind === 'remote-playwright' && r.pageOk, JSON.stringify(r));

    // 5) API mode me pura form fill (mock site), local launch 0
    job = await engine.runFillJob({
      form: { form_url: site.url },
      nameRecord: { first_name: 'Test', last_name: 'User', full_name: 'Test User' },
      email: 'test@example.com', phone: '9876543210',
      otpProvider: async () => null,
      screenshotsDir: tmp,
    });
    check('API mode form fill success', job.success === true, JSON.stringify(job).slice(0, 300));
    check('Screenshot bana', Boolean(job.screenshotPath && fs.existsSync(job.screenshotPath)));
    let st = chromiumMod.chromiumStatus();
    check('Local Chromium launch 0 (saboot)', st.localLaunches === 0, `localLaunches=${st.localLaunches}`);
    check('Remote connects hue', st.remoteConnects >= 1, `remoteConnects=${st.remoteConnects}`);
    check('Key masked dikhti hai', !st.keyMasked.includes('testkey123456') && st.keySet);

    // 6) CDP http base URL (discovery) se judna + API key header saboot
    if (mock.cdpPort) {
      const cdpBase = `http://127.0.0.1:${mock.cdpPort}`;
      let seenKey = null;
      const wrapper = http.createServer(async (req, res) => {
        if (req.url.startsWith('/json/version')) {
          seenKey = req.headers['x-api-key'] || null;
          const upstream = await fetch(`${cdpBase}/json/version`);
          const body = await upstream.text();
          res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
          res.end(body);
          return;
        }
        res.writeHead(404); res.end();
      });
      await new Promise((res2) => wrapper.listen(0, '127.0.0.1', res2));
      config.set('CHROMIUM_URL', `http://127.0.0.1:${wrapper.address().port}`);
      await chromiumMod.closeSharedBrowser();
      r = await chromiumMod.testChromiumConnection();
      check('CDP http base URL: discovery se jud gaya', r.ok && r.kind === 'remote-cdp', JSON.stringify(r));
      check('API key X-API-Key header me gayi', seenKey === 'testkey123456', `seen=${seenKey ? 'set' : 'nahi'}`);
      wrapper.close();
    } else {
      check('CDP port mila', false, 'mock se cdpPort nahi aaya');
    }

    // 7) Per-user proxy API mode me seedha context proxy se jaye
    config.set('CHROMIUM_URL', mock.pwWs);
    await chromiumMod.closeSharedBrowser();
    let proxyHits = 0;
    const proxyServer = http.createServer(async (req, res) => {
      proxyHits++;
      try {
        const target = req.url.startsWith('http') ? req.url : site.url;
        const upstream = await fetch(target, { method: req.method });
        const body = await upstream.text();
        res.writeHead(upstream.status, { 'Content-Type': 'text/html' });
        res.end(body);
      } catch (e) {
        res.writeHead(502); res.end(String(e.message));
      }
    });
    await new Promise((res2) => proxyServer.listen(0, '127.0.0.1', res2));
    job = await engine.runFillJob({
      form: { form_url: site.url },
      nameRecord: { first_name: 'Proxy', last_name: 'User', full_name: 'Proxy User' },
      email: 'proxy@example.com', phone: '9876543211',
      otpProvider: async () => null,
      screenshotsDir: tmp,
      userProxyPort: 18100,
      userProxy: { host: '127.0.0.1', port: proxyServer.address().port, auth: null, tls: false },
    });
    check('Per-user proxy API mode me chala (proxy hits > 0)', proxyHits > 0, `hits=${proxyHits} job=${JSON.stringify(job).slice(0, 200)}`);
    proxyServer.close();

    // 8) Local mode ab bhi chalta hai (production regression)
    config.set('BROWSER_MODE', 'local');
    await chromiumMod.closeSharedBrowser();
    r = await chromiumMod.testChromiumConnection();
    check('Local mode test connection OK', r.ok && r.kind === 'local', JSON.stringify(r));

    st = chromiumMod.chromiumStatus();
    console.log(`  counters: localLaunches=${st.localLaunches} remoteConnects=${st.remoteConnects}`);
  } finally {
    await chromiumMod.closeSharedBrowser().catch(() => {});
    if (mock && mock.child) mock.child.kill('SIGKILL');
    site.server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\nResult: ${passed} PASS, ${failed} FAIL`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('TEST CRASH:', e);
  process.exit(1);
});
