// Captcha solver for formfill-bot. Two providers:
//
// 1. 'arkose' (default for this bot) — the user's own captcha API at
//    arkose.coinivo.bond (v3.0.0, live). POST /v1/solve with an X-API-Key
//    header and JSON {type, pageurl, sitekey, sync:true}; the call waits
//    (~15-20s) and returns {status:"done"|"failed", token, error, job_id}.
//    Live types: recaptcha_v2, recaptcha_v3, turnstile, geetest_v4, lemin,
//    arcaptcha, arkose. hCaptcha is still 'planned' on this API, so it
//    cannot be solved yet — the caller must pause for manual handling.
//    The engine detects reCAPTCHA, hCaptcha and Turnstile widgets; a
//    Turnstile solve is requested with type 'turnstile' and injected into
//    the page's cf-turnstile-response input.
//    (e.g. Google withholds the audio challenge for this IP); the error
//    text is returned, never a fake token.
// 2. '2captcha' — 2Captcha-compatible in.php/res.php flow (~Rs 1-3 per
//    captcha). Supports reCAPTCHA v2 and hCaptcha.
//
// Provider is CAPTCHA_PROVIDER ('arkose' or '2captcha'); when unset it is
// auto-detected from CAPTCHA_API_BASE (contains 'arkose' => arkose).
// If no CAPTCHA_API_KEY is configured, solving is DISABLED and the caller
// must pause the job for manual captcha handling — never fake a solve.

const API_BASE = () => (process.env.CAPTCHA_API_BASE || 'https://2captcha.com').replace(/\/$/, '');

function provider() {
  const p = String(process.env.CAPTCHA_PROVIDER || '').trim().toLowerCase();
  if (p) return p;
  return (process.env.CAPTCHA_API_BASE || '').toLowerCase().includes('arkose') ? 'arkose' : '2captcha';
}

function configured() {
  return Boolean((process.env.CAPTCHA_API_KEY || '').trim());
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- Arkose provider (user's own API) --------------------------------------
// Solves with 1 automatic retry: Google sometimes withholds the audio
// challenge for the solver's IP on the first try, and a retry usually
// solves it (seen 2026-12-09: 1st attempt failed, 2nd solved in ~18s).
//
// Node fetch to the arkose API is FLAKY from this VM (intermittent
// "fetch failed" even though the service is up — the bot hit it repeatedly
// on 2026-12-09 while a direct node test worked). curl reaches the same
// endpoint reliably, so on a fetch network error we fall back to curl.
const { execFile } = require('child_process');
function curlPostJson(url, headers, bodyObj, timeoutMs) {
  return new Promise((resolve) => {
    const args = ['-sS', '--max-time', String(Math.ceil(timeoutMs / 1000)), '-X', 'POST', url];
    for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
    args.push('--data', JSON.stringify(bodyObj));
    execFile('curl', args, { timeout: timeoutMs + 5000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return resolve({ ok: false, error: `curl failed: ${String((stderr || err.message || err)).trim().slice(0, 200)}` });
      try {
        resolve({ ok: true, json: JSON.parse(stdout) });
      } catch (_) {
        resolve({ ok: false, error: `curl returned non-JSON: ${String(stdout).slice(0, 200)}` });
      }
    });
  });
}
async function solveArkose({ sitekey, pageUrl, type }) {
  const key = (process.env.CAPTCHA_API_KEY || '').trim();
  // hCaptcha is 'planned' on the arkose API (not live yet).
  if (type === 'hcaptcha') {
    return { ok: false, error: 'hCaptcha not yet supported by the arkose captcha API (status: planned)' };
  }
  const payload = { type: type === 'turnstile' ? 'turnstile' : 'recaptcha_v2', pageurl: pageUrl, sitekey, sync: true };
  let lastError = 'unknown';
  for (let attempt = 1; attempt <= 2; attempt++) {
    let j = null;
    try {
      const res = await fetch(`${API_BASE()}/v1/solve`, {
        method: 'POST',
        headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
        // Pass the real type through: the API solves turnstile too, but
        // only when type is 'turnstile' (it used to hardcode recaptcha_v2,
        // so a Turnstile job was never actually solved).
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(180000),
      });
      j = await res.json().catch(() => ({}));
    } catch (e) {
      // Node fetch failed at the network level — retry via curl, which
      // reaches this endpoint reliably from this VM.
      const via = await curlPostJson(`${API_BASE()}/v1/solve`, { 'X-API-Key': key, 'Content-Type': 'application/json' }, payload, 180000);
      if (via.ok) {
        j = via.json;
      } else {
        lastError = `captcha service unreachable: ${e.message} (curl fallback also failed: ${via.error})`;
        if (attempt === 1) { await sleep(5000); continue; }
        return { ok: false, error: lastError };
      }
    }
    if (!j) j = {};
    if (j.status === 'done' && j.token) {
      return { ok: true, token: j.token, captchaId: j.job_id, costNote: 'solved by your arkose captcha API' };
    }
    lastError = `captcha failed: ${j.error || j.status || 'unknown'}`;
    if (attempt === 1) await sleep(5000); // brief pause, then one retry
  }
  return { ok: false, error: lastError };
}

// --- 2Captcha-compatible provider ------------------------------------------
async function solve2Captcha({ sitekey, pageUrl, type }) {
  const key = (process.env.CAPTCHA_API_KEY || '').trim();
  const method = type === 'hcaptcha' ? 'hcaptcha' : 'userrecaptcha';
  const inUrl = `${API_BASE()}/in.php?key=${encodeURIComponent(key)}&method=${method}&googlekey=${encodeURIComponent(sitekey)}&pageurl=${encodeURIComponent(pageUrl)}&json=1`;
  let inRes;
  try {
    inRes = await fetch(inUrl);
  } catch (e) {
    return { ok: false, error: `captcha service unreachable: ${e.message}` };
  }
  const inJson = await inRes.json().catch(() => ({}));
  if (inJson.status !== 1) {
    return { ok: false, error: `captcha submit failed: ${inJson.request || inJson.error_text || 'unknown'}` };
  }
  const captchaId = inJson.request;
  // Poll for the token. reCAPTCHA usually takes 10-60s.
  const deadline = Date.now() + 180000;
  let wait = 15000;
  while (Date.now() < deadline) {
    await sleep(wait);
    wait = 5000;
    let resJson = {};
    try {
      const res = await fetch(`${API_BASE()}/res.php?key=${encodeURIComponent(key)}&action=get&id=${encodeURIComponent(captchaId)}&json=1`);
      resJson = await res.json().catch(() => ({}));
    } catch (e) {
      return { ok: false, error: `captcha poll failed: ${e.message}` };
    }
    if (resJson.status === 1) {
      return { ok: true, token: resJson.request, captchaId, costNote: 'billed by your captcha provider' };
    }
    if (resJson.request && resJson.request !== 'CAPCHA_NOT_READY') {
      return { ok: false, error: `captcha failed: ${resJson.request}` };
    }
  }
  return { ok: false, error: 'captcha solving timed out (180s)' };
}

async function solveRecaptcha({ sitekey, pageUrl, type = 'recaptcha' }) {
  const key = (process.env.CAPTCHA_API_KEY || '').trim();
  if (!key) return { ok: false, disabled: true, error: 'CAPTCHA_API_KEY not configured — automatic solving disabled' };
  if (!sitekey || !pageUrl) return { ok: false, error: 'sitekey/pageUrl missing' };
  if (type === 'turnstile' && provider() !== 'arkose') {
    return { ok: false, error: 'Turnstile solving needs the arkose captcha API (current provider does not support it)' };
  }
  if (provider() === 'arkose') return solveArkose({ sitekey, pageUrl, type });
  return solve2Captcha({ sitekey, pageUrl, type });
}

// Detect captcha widgets on a Playwright page. Returns null or {type, sitekey}.
async function detectCaptcha(page) {
  const found = await page.evaluate(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    };
    const out = [];
    // Turnstile (Cloudflare): hidden response input, widget container, or
    // the challenge iframe. Gold Drop uses Turnstile, not reCAPTCHA — the
    // old detector missed it entirely, so the button stayed disabled and
    // the submit never fired.
    const tsInput = document.querySelector('input[name="cf-turnstile-response"]');
    const tsWidget = document.querySelector('[id*="turnstile" i], [class*="cf-turnstile"]');
    let tsIframe = false;
    document.querySelectorAll('iframe').forEach((f) => {
      if ((f.src || '').includes('challenges.cloudflare.com')) tsIframe = true;
    });
    if (tsInput || tsWidget || tsIframe) {
      const skEl = document.querySelector('[data-sitekey]');
      out.push({ type: 'turnstile', sitekey: skEl ? skEl.getAttribute('data-sitekey') : null });
    }
    document.querySelectorAll('.g-recaptcha, [data-sitekey]').forEach((el) => {
      if (!visible(el)) return;
      out.push({ type: el.className.includes('h-captcha') || el.dataset.sitekey && el.className.includes('h-captcha') ? 'hcaptcha' : 'recaptcha', sitekey: el.getAttribute('data-sitekey') });
    });
    document.querySelectorAll('iframe').forEach((f) => {
      if (!visible(f)) return;
      const src = f.src || '';
      if (src.includes('recaptcha')) out.push({ type: 'recaptcha', sitekey: null, iframe: true });
      if (src.includes('hcaptcha')) out.push({ type: 'hcaptcha', sitekey: null, iframe: true });
    });
    return out;
  }).catch(() => []);
  if (!found.length) return null;
  let sitekey = found.find((f) => f.sitekey)?.sitekey || null;
  if (!sitekey) {
    // Try to read the sitekey from the page source (recaptcha script / k= param).
    const html = await page.content().catch(() => '');
    const m = html.match(/recaptcha\/api2\/anchor\?[^"']*k=([A-Za-z0-9_-]+)/)
      || html.match(/data-sitekey="([^"]+)"/)
      || html.match(/hcaptcha\.com\/1\/[^"']*sitekey=([A-Za-z0-9-]+)/)
      || html.match(/(0x4AAAA[A-Za-z0-9_-]+)/); // Turnstile sitekeys start 0x4AAAA…
    if (m) sitekey = m[1];
  }
  if (!sitekey && found[0].type === 'turnstile') {
    // Turnstile sitekeys live in the app's JS bundle, not the DOM. Fetch
    // the page's own scripts and grep for the 0x4AAAA… key (public value,
    // visible to every visitor — not a secret).
    sitekey = await page.evaluate(async () => {
      const urls = [...document.querySelectorAll('script[src]')]
        .map((s) => s.src)
        .filter((u) => u.startsWith(location.origin));
      for (const u of urls) {
        try {
          const t = await fetch(u).then((r) => r.text());
          const m = t.match(/0x4AAAA[A-Za-z0-9_-]+/);
          if (m) return m[0];
        } catch (_) { /* next script */ }
      }
      return null;
    }).catch(() => null);
  }
  return { type: found[0].type || 'recaptcha', sitekey };
}

module.exports = { configured, solveRecaptcha, detectCaptcha, provider };
