// Turnstile fix test (2026-12-18): Auto Create solver ko Arkose ka
// asal shape {type,pageurl,sitekey,sync} jaye (purana {gate,url,async}
// reject hota tha, token aata hi nahi tha), token cf-turnstile-response
// me jaye + callback chale, aur token fail par submit na ho (engine
// source check). Mock solver + mock page, asli site/key nahi.
// Chalao: node test/turnstile-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-turnstile-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_TELEGRAM_ID = '111';
delete process.env.BOT_TOKEN;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; process.stdout.write(`  ✅ ${name}\n`); }
  else { fail++; process.stdout.write(`  ❌ ${name}${extra ? ' — ' + extra : ''}\n`); }
}

async function main() {
  // Mock Arkose solver: sirf asal shape par token deta hai.
  let seen = null;
  const solver = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen = JSON.parse(body || '{}');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (seen.type === 'turnstile' && seen.pageurl && seen.sitekey && seen.sync === true) {
        res.end(JSON.stringify({ status: 'done', token: 'mock-token-123' }));
      } else {
        res.end(JSON.stringify({ status: 'failed', error: 'pageurl required' }));
      }
    });
  });
  await new Promise((r) => solver.listen(0, '127.0.0.1', r));
  process.env.ARKOSE_BASE = `http://127.0.0.1:${solver.address().port}`;
  process.env.ARKOSE_CAPTCHA_KEY = 'mock-key';

  const cap = require('../src/create-captcha');
  const payload = cap.buildSolvePayload('turnstile', '0x4AAAAmock', 'https://example.com/signup');
  check('payload: type=turnstile', payload.type === 'turnstile');
  check('payload: pageurl gaya (url nahi)', payload.pageurl === 'https://example.com/signup' && !payload.url);
  check('payload: sync=true, gate nahi', payload.sync === true && !payload.gate);
  check('payload: recaptcha -> recaptcha_v2',
    cap.buildSolvePayload('recaptcha', 'k', 'https://example.com/').type === 'recaptcha_v2');

  const token = await cap.solveCaptcha('turnstile', '0x4AAAAmock', 'https://example.com/signup');
  check('solver: asal shape par token mila', token === 'mock-token-123');
  check('solver: server ko pageurl/type mila', seen && seen.type === 'turnstile' && !!seen.pageurl);

  // Mock Turnstile page: widget + hidden response input + callback.
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true }).catch(() => null);
  if (browser) {
    const page = await browser.newPage();
    await page.setContent(`<html><body><form>
      <input type="email" name="email">
      <div class="cf-turnstile" data-sitekey="0x4AAAAmock" data-callback="onTs" style="width:300px;height:65px">
        <input type="hidden" name="cf-turnstile-response" value="">
      </div>
      <button type="submit">Sign up</button></form>
      <script>window.__cb=''; function onTs(t){ window.__cb=t; }</script>
      </body></html>`);
    await cap.injectToken(page, 'turnstile', token);
    const got = await page.evaluate(() => ({
      field: document.querySelector('[name="cf-turnstile-response"]').value,
      cb: window.__cb,
    }));
    check('inject: cf-turnstile-response me token', got.field === 'mock-token-123');
    check('inject: callback chala', got.cb === 'mock-token-123');
    await browser.close();
  } else {
    check('inject: browser uplabdh (skip nahi, fail ginna)', false, 'chromium launch fail');
  }

  // Engine: token fail par kisi bhi captcha kind par submit nahi.
  const engine = fs.readFileSync(path.join(__dirname, '..', 'src', 'create-engine.js'), 'utf8');
  check('engine: turnstile fail par bhi rukta hai',
    !/failed.*kind === 'recaptcha'/.test(engine) &&
    engine.includes("if (solved === 'failed' || solved === 'limit')") &&
    engine.includes("if (captchaResult === 'failed' || captchaResult === 'limit')"));
  check('engine: submit se pehle fresh token refresh',
    engine.includes('refreshCaptchaIfStale') &&
    engine.includes('Captcha token fresh solve kar raha hoon'));
  check('engine: direct reject par nayi line fresh token retry',
    engine.includes('nayi line se fresh token lekar dobara'));

  solver.close();
  console.log(`\nturnstile-test: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
