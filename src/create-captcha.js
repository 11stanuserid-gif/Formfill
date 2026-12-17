// Auto Create captcha (2026-12-16, Smart Bot se liya, FormFill config par).
//
// Asli captcha (reCAPTCHA/Turnstile/hCaptcha) bot KHUD solve nahi karta —
// checkbox/iframe click bilkul nahi. Sirf Arbaz ki Arkose API se token
// laakar page me inject karta hai:
//   POST {ARKOSE_BASE}/v1/solve {gate, sitekey, url, async:true}
//   GET  {ARKOSE_BASE}/v1/solve/:id  -> {status:'solved', token}
// Key admin Keys wali hi hai (ARKOSE_CAPTCHA_KEY).
const config = require('./config');
const privacy = require('./privacy');

function solverConfig() {
  return {
    base: String(config.get('ARKOSE_BASE') || 'https://arkose.coinivo.bond').replace(/\/+$/, ''),
    key: String(config.get('ARKOSE_CAPTCHA_KEY') || config.get('CAPTCHA_API_KEY') || '').trim(),
  };
}

async function solveWith(base, key, kind, sitekey, url) {
  const gate = kind === 'recaptcha' ? 'recaptcha' : kind; // turnstile | hcaptcha | recaptcha
  const res = await fetch(`${base}/v1/solve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
    body: JSON.stringify({ gate, sitekey, url, async: true }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (data.token) return data.token;
  const id = data.id || data.job_id;
  if (!id) throw new Error(`solver rejected (${res.status})${data.error ? ': ' + data.error : ''}`);
  const deadline = Date.now() + 120000;
  let pollWait = 500;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollWait)); // pehle 500ms, phir 1s poll
    pollWait = 1000;
    const poll = await fetch(`${base}/v1/solve/${id}`, {
      headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(30000),
    });
    const p = await poll.json().catch(() => ({}));
    if (p.status === 'solved' && p.token) return p.token;
    if (p.status === 'failed') throw new Error(`solver failed${p.error ? ': ' + p.error : ''}`);
  }
  throw new Error('solver timeout');
}

async function solveCaptcha(kind, sitekey, url) {
  const { base, key } = solverConfig();
  if (!key) {
    console.log('[create-captcha] Arkose captcha key set nahi hai, token nahi milega');
    return null;
  }
  try {
    return await solveWith(base, key, kind, sitekey, url);
  } catch (e) {
    console.log(`[create-captcha] solve fail: ${privacy.issueMessage(e && e.message, 'CAP-403')}`);
    return null;
  }
}

async function injectToken(page, kind, token) {
  const dbg = await page.evaluate(({ kind, token }) => {
    const names = kind === 'turnstile'
      ? ['cf-turnstile-response']
      : kind === 'hcaptcha'
        ? ['h-captcha-response', 'g-recaptcha-response']
        : ['g-recaptcha-response'];
    const visible = (el) => {
      let p = el;
      while (p) {
        const s = getComputedStyle(p);
        if (s.display === 'none' || s.visibility === 'hidden') return false;
        p = p.parentElement;
      }
      return el.getBoundingClientRect().width > 0;
    };
    for (const name of names) {
      // Do widget hon (Step 5 + checkpoint) to sirf DIKH rahe widget ka
      // textarea bharo — purana token dusre widget me gaya to Google
      // use reused (timeout-or-duplicate) bol kar reject karega.
      const all = [...document.querySelectorAll(`[name="${name}"]`)];
      let el = all.find((e) => {
        const w = e.closest('.g-recaptcha, .h-captcha, .cf-turnstile');
        return w ? visible(w) : visible(e);
      });
      if (!el) {
        // Dikh rahe widget ke andar textarea hi nahi hai (captcha script
        // late/blocked, ya dusra widget checkpoint par hai) — naya
        // textarea USI widget me banao. Chhupe hue purane widget ka
        // textarea bharne se page ko token milega hi nahi.
        const host = [...document.querySelectorAll('.g-recaptcha, .h-captcha, .cf-turnstile')]
          .find(visible);
        el = document.createElement('textarea');
        el.name = name; el.style.display = 'none';
        (host || document.body).appendChild(el);
        if (!host && all[0]) el = all[0];
      }
      el.value = token;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const widgetSel = kind === 'recaptcha' ? '.g-recaptcha[data-callback]'
      : kind === 'hcaptcha' ? '.h-captcha[data-callback]'
      : '.cf-turnstile[data-callback]';
    const widget = [...document.querySelectorAll(widgetSel)].find(visible) ||
      document.querySelector(widgetSel);
    const cbName = widget && widget.getAttribute('data-callback');
    if (cbName && typeof window[cbName] === 'function') {
      try { window[cbName](token); } catch {}
    }
    return [...document.querySelectorAll('[name="g-recaptcha-response"],[name="h-captcha-response"],[name="cf-turnstile-response"]')]
      .map((e) => {
        const w = e.closest('.g-recaptcha, .h-captcha, .cf-turnstile');
        return `${(w && (w.id || w.className)) || 'body'}:${e.value ? 'token' : 'khaali'}:vis=${w ? visible(w) : visible(e)}`;
      }).join(' | ');
  }, { kind, token });
  if (process.env.CREATE_DEBUG) console.log('[create] token inject:', dbg);
}

// reCAPTCHA token ~2 minute valid hota hai, single-use. Prefetch token
// 75s se purana ho to use mat karo.
const TOKEN_MAX_AGE_MS = 75000;
function isTokenFresh(solvedAt, now = Date.now(), maxAgeMs = TOKEN_MAX_AGE_MS) {
  return !!solvedAt && now - solvedAt <= maxAgeMs;
}

function startCaptchaPrefetch(kind, sitekey, url) {
  const startedAt = Date.now();
  let solvedAt = null;
  let used = false;
  const promise = solveCaptcha(kind, sitekey, url)
    .then((t) => { if (t) solvedAt = Date.now(); return t; })
    .catch(() => null);
  return {
    startedAt,
    get solvedAt() { return solvedAt; },
    promise,
    async take(maxAgeMs = TOKEN_MAX_AGE_MS) {
      if (used) return null;
      used = true;
      const token = await promise;
      if (!token) return null;
      return isTokenFresh(solvedAt, Date.now(), maxAgeMs) ? token : null;
    },
  };
}

module.exports = { solveCaptcha, injectToken, startCaptchaPrefetch, isTokenFresh, TOKEN_MAX_AGE_MS };
