// Diagnostic: watch the Turnstile widget + submit button state over time.
// Loads the real form, clicks GET STARTED, fills fields, then polls every
// 5s for 90s: is the submit button still disabled? does the hidden
// cf-turnstile-response input get a value (i.e. did Turnstile auto-pass)?
// Also dumps the Turnstile widget markup + sitekey.
// Usage: node engine/diag-turnstile.js  (loads .env for the proxy chain)
require('dotenv').config();
const { chromium } = require('playwright');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--proxy-server=http://127.0.0.1:18082'],
  });
  const page = await browser.newPage();
  await page.goto('https://golddropgolddhamaka.com/register', { timeout: 120000, waitUntil: 'domcontentloaded' }).catch((e) => console.log('goto:', e.message));
  await sleep(4000);
  // Click GET STARTED via DOM (overlay blocks normal clicks).
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button')];
    const b = btns.find((x) => /get started/i.test(x.innerText || ''));
    if (b) b.click();
  });
  await sleep(4000);
  const state = () => page.evaluate(() => {
    const btn = document.querySelector('button[type="submit"]');
    const resp = document.querySelector('input[name="cf-turnstile-response"]');
    const widget = document.querySelector('.cf-turnstile');
    const iframes = [...document.querySelectorAll('iframe')].map((f) => (f.src || '').slice(0, 80));
    return {
      btnDisabled: btn ? btn.disabled : 'no-btn',
      turnstileValue: resp ? (resp.value || '').slice(0, 20) + ` (len ${(resp.value || '').length})` : 'no-input',
      widget: widget ? { sitekey: widget.getAttribute('data-sitekey'), html: widget.outerHTML.slice(0, 300) } : null,
      turnstileGlobal: typeof window.turnstile,
      iframes,
    };
  });
  console.log('--- at load (before fill) ---');
  console.log(JSON.stringify(await state(), null, 2));
  // Fill the fields like the engine does.
  await page.fill('input[name="name"]', 'Aarav Sharma').catch((e) => console.log('fill name:', e.message));
  await page.fill('input[name="mobile"]', '9876543210').catch((e) => console.log('fill mobile:', e.message));
  await page.fill('input[name="email"]', 'aarav@mail.example.com').catch((e) => console.log('fill email:', e.message));
  await page.fill('input[name="pincode"]', '110001').catch((e) => console.log('fill pin:', e.message));
  await page.fill('input[name="batchCode"]', 'GDAB9JYAYE').catch((e) => console.log('fill batch:', e.message));
  await page.check('input[name="checkbox"]').catch(() => {});
  console.log('--- after fill, polling 90s ---');
  for (let i = 0; i < 18; i++) {
    await sleep(5000);
    const s = await state();
    console.log(`t+${(i + 1) * 5}s btnDisabled=${s.btnDisabled} turnstile=${s.turnstileValue}`);
    if (s.btnDisabled === false) { console.log('BUTTON ENABLED — Turnstile auto-passed'); break; }
  }
  console.log('--- final widget state ---');
  console.log(JSON.stringify(await state(), null, 2));
  await browser.close();
})().catch((e) => { console.error('DIAG ERROR', e); process.exit(1); });
