// Email API (2026-12-16, Arbaz ki khud ki API, Arkose ki tarah).
//
// Account creation me jahan email mange, bot yahan se khud email leta hai
// aur us par aaya OTP/code bhi yahi se padh kar bharta hai. Admin panel
// (Telegram /admin → 🆕 Auto Create, ya website Auto Create tab) me
// base URL + API key dalti hai. Key kabhi print/log nahi hoti.
//
// API ka exact shape abhi pakka nahi hai, isliye aam shape rakha hai aur
// endpoint admin panel se badle ja sakte hain:
//   Email lena : POST {base}{EMAIL_API_NEW_PATH=/v1/email/new}
//                header X-API-Key: <key>
//                jawab me email/address/inbox me se koi ek field
//   Code padhna: GET  {base}{EMAIL_API_CODE_PATH=/v1/email/code}?email=<email>
//                header X-API-Key: <key>
//                jawab me code/otp, ya messages[] jinke subject/body me code
// Jab Arbaz asli URL/key dalega, Test button se shape check ho jayega —
// alag shape nikla to yahi file mila leni padegi.
const config = require('./config');
const privacy = require('./privacy');

function emailApiConfig() {
  return {
    base: String(config.get('EMAIL_API_BASE') || '').trim().replace(/\/+$/, ''),
    key: String(config.get('EMAIL_API_KEY') || '').trim(),
    newPath: String(config.get('EMAIL_API_NEW_PATH') || '/v1/email/new').trim(),
    codePath: String(config.get('EMAIL_API_CODE_PATH') || '/v1/email/code').trim(),
    auth: String(config.get('EMAIL_API_AUTH') || 'x-api-key').trim().toLowerCase(),
  };
}

function configured() {
  const c = emailApiConfig();
  return Boolean(c.base && c.key);
}

function authHeaders(c) {
  if (!c.key) return {};
  if (c.auth === 'bearer') return { Authorization: `Bearer ${c.key}` };
  if (c.auth === 'none') return {};
  return { 'X-API-Key': c.key };
}

function joinUrl(base, p) {
  if (/^https?:\/\//i.test(p)) return p;
  return base + (p.startsWith('/') ? p : '/' + p);
}

// Jawab ke kisi bhi hisse se email dhundho (aam shapes: {email},
// {address}, {inbox}, {data:{email}}, {result:{address}}...).
function findEmail(obj, depth = 0) {
  if (!obj || depth > 3) return null;
  if (typeof obj === 'string') {
    const m = obj.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    return m ? m[0] : null;
  }
  if (typeof obj !== 'object') return null;
  for (const k of ['email', 'address', 'inbox', 'mail', 'email_address']) {
    if (typeof obj[k] === 'string' && /@/.test(obj[k])) return obj[k].trim();
  }
  for (const v of Object.values(obj)) {
    const found = findEmail(v, depth + 1);
    if (found) return found;
  }
  return null;
}

// Jawab se OTP/code dhundho: {code}, {otp}, {verification_code}, ya
// messages[] ke subject/body/text me 4-8 digit ka code.
function findCode(obj, depth = 0) {
  if (!obj || depth > 4) return null;
  if (typeof obj === 'string') {
    const m = obj.match(/\b(\d{4,8})\b/);
    return m ? m[1] : null;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findCode(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof obj !== 'object') return null;
  for (const k of ['code', 'otp', 'verification_code', 'verificationCode', 'pin']) {
    if (obj[k] !== undefined && obj[k] !== null && /^\d{4,8}$/.test(String(obj[k]).trim())) {
      return String(obj[k]).trim();
    }
  }
  // Messages pehle (naya code wahi hoga), phir baaki fields.
  for (const k of ['messages', 'message', 'subject', 'body', 'text', 'html', 'data', 'result']) {
    if (obj[k] !== undefined) {
      const found = findCode(obj[k], depth + 1);
      if (found) return found;
    }
  }
  return null;
}

async function apiCall(method, url, body) {
  const c = emailApiConfig();
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...authHeaders(c) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text().catch(() => '');
  let json = null;
  try { json = JSON.parse(text); } catch (_) { json = null; }
  return { status: res.status, ok: res.ok, json, text: text.slice(0, 300) };
}

// Naya email lo. Return { ok, email } ya { ok:false, error }.
async function getNewEmail() {
  const c = emailApiConfig();
  if (!c.base || !c.key) {
    return { ok: false, error: 'Email API set nahi hai — admin panel me Email API base URL + API key dalo.' };
  }
  try {
    const r = await apiCall('POST', joinUrl(c.base, c.newPath), {});
    const email = findEmail(r.json) || findEmail(r.text);
    if (email) return { ok: true, email };
    return { ok: false, error: `Issue: Email API se email nahi mila (code: EMAIL-${r.status || 503})` };
  } catch (e) {
    return { ok: false, error: 'Issue: Email API se jud nahi paya (code: EMAIL-503)' };
  }
}

// Ek baar code padhne ki koshish. Return code string ya null.
async function fetchCodeOnce(email) {
  const c = emailApiConfig();
  if (!c.base || !c.key) return null;
  const sep = c.codePath.includes('?') ? '&' : '?';
  const url = joinUrl(c.base, c.codePath) + sep + 'email=' + encodeURIComponent(email);
  try {
    const r = await apiCall('GET', url);
    return findCode(r.json) || findCode(r.text);
  } catch (_) {
    return null;
  }
}

// Code aane tak wait karo (poll). progress(text) optional.
async function waitForCode(email, { timeoutMs = 120000, progress = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  const startedAt = Date.now();
  let first = true; let lastTell = 0;
  while (Date.now() < deadline) {
    // Tez polling: OTP 1s me aata hai to 5s wait bekaar hai.
    // Pehle 15s har 400ms, phir har 1s.
    if (!first) await new Promise((r) => setTimeout(r,
      Date.now() - startedAt < 15000 ? 400 : 1000));
    first = false;
    const code = await fetchCodeOnce(email);
    if (code) return code;
    if (progress && Date.now() - lastTell >= 5000) {
      lastTell = Date.now();
      try { await progress('📧 Email par code ka wait kar raha hoon...'); } catch (_) {}
    }
  }
  return null;
}

// Admin panel ka Test button: email lekar dikhao (code test ke liye
// asli mail chahiye, wo setup run me hi pata chalega).
async function testEmailApi() {
  const t0 = Date.now();
  const c = emailApiConfig();
  if (!c.base || !c.key) {
    return { ok: false, ms: 0, error: 'Email API base URL + API key set nahi hai. Pehle dono dalo.' };
  }
  const r = await getNewEmail();
  if (r.ok) return { ok: true, ms: Date.now() - t0, email: privacy.maskEmail(r.email), emailMasked: privacy.maskEmail(r.email) };
  return { ok: false, ms: Date.now() - t0, error: r.error };
}

function emailApiStatus() {
  const c = emailApiConfig();
  return {
    base: c.base,
    baseSet: Boolean(c.base),
    keyMasked: config.mask(c.key),
    keySet: Boolean(c.key),
    newPath: c.newPath,
    codePath: c.codePath,
    auth: c.auth,
    configured: configured(),
  };
}

module.exports = {
  emailApiConfig, configured, getNewEmail, fetchCodeOnce, waitForCode,
  testEmailApi, emailApiStatus, findEmail, findCode,
};
