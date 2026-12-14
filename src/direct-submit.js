// Direct server registration for Gold Drop — bypasses the submit button
// entirely. Reverse-engineered 2026-12-09 (see DEOBFUSCATE.md).
//
// Endpoint: POST /api/users/register/{userKey}?t={timestamp}
// Body: multipart/form-data with exactly two fields:
//   data = PC(inner)  (encrypted inner JSON, see below)
//   img  = pack photo file
// Inner JSON (exact key order):
//   {name, mobile, email, pincode, code, terms_accepted:"1",
//    token:<Turnstile token>, userKey:String(userKey), t:String(timestamp)}
// The server verifies the Turnstile token — without a valid token it
// replies 400 "Please complete the security check to continue."
// A structurally valid payload (correct HMAC/fields/URL) is what moved the
// server from 400 "Invalid Data" to the token error, so this is proven.

const crypto = require('crypto');
const fs = require('fs');

// PC(): replicate the site's encryption exactly (Node built-in crypto).
function replicatePC(inner, userKey, dataKey, tokenValue) {
  const t = { ...inner };
  // terms_accepted is part of the site's inner payload (see DEOBFUSCATE.md).
  // It must be present or the server rejects with "Please accept the terms
  // and conditions" (messageId terms_accepted) — the engine's fast path
  // builds `inner` without it, so default it here.
  if (t.terms_accepted === undefined) t.terms_accepted = '1';
  if (tokenValue !== undefined) t.token = tokenValue;
  t.userKey = String(userKey);
  const ts = Date.now();
  t.t = String(ts);
  const s = Buffer.from(JSON.stringify(t), 'utf8').toString('base64');
  const u = Buffer.from(String(ts), 'utf8').toString('base64');
  const hmacKey = dataKey.substr(4, 14);
  const W = crypto.createHmac('sha256', hmacKey).update(u + '.' + s).digest('hex');
  const f = Buffer.from(W, 'utf8').toString('base64');
  const k = Math.floor(6 * Math.random()) + 1;
  const m = Math.floor(Math.random() * 7) + 2;
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let h = '';
  for (let i = 0; i < m; i++) h += charset.charAt(Math.floor(Math.random() * charset.length));
  const S = String(m) + String(k) + f.slice(0, k) + h + f.slice(k);
  return { data: u + '.' + s + '.' + S, ts };
}

// Decode the server's base64 "resp" field.
function decodeResp(body) {
  try {
    const j = typeof body === 'string' ? JSON.parse(body) : body;
    if (j && j.resp) return JSON.parse(Buffer.from(j.resp, 'base64').toString('utf8'));
    return j;
  } catch (_) {
    return null;
  }
}

// Submit registration directly to the server. `fields` = {name, mobile,
// email, pincode, code(batch code)}; `photoPath` = pack photo file;
// `token` = Turnstile token (may be '' — server will reject with the token
// error, which proves the payload is valid but the token is missing).
// Returns {ok, status, decoded, error}.
async function submitDirect({ fields, photoPath, token, userKey, dataKey, referer }) {
  const inner = {
    name: fields.name,
    mobile: fields.mobile,
    email: fields.email,
    pincode: fields.pincode,
    code: fields.code,
    terms_accepted: '1',
  };
  const { data, ts } = replicatePC(inner, userKey, dataKey, token || '');
  const fd = new FormData();
  fd.append('data', data);
  if (photoPath && fs.existsSync(photoPath)) {
    const buf = fs.readFileSync(photoPath);
    fd.append('img', new Blob([buf], { type: 'image/jpeg' }), 'pack.jpg');
  }
  const url = `https://golddropgolddhamaka.com/api/users/register/${userKey}?t=${ts}`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { Referer: referer || 'https://golddropgolddhamaka.com/register', 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36' },
      body: fd,
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    return { ok: false, status: 0, decoded: null, error: `register request failed: ${e.message}` };
  }
  const text = await res.text().catch(() => '');
  const decoded = decodeResp(text);
  return { ok: res.ok, status: res.status, decoded, raw: text.slice(0, 300) };
}

// Generic PC encrypt for a non-register payload (e.g. OTP verify).
// Inner gets userKey + t added; NO terms_accepted / token fields.
// Used by the verify-otp endpoint: POST /api/users/verify-otp/{userKey}?t={ts}
// with multipart/form-data {data}. Proven live 2026-12-10: a wrong OTP
// returns 400 {"statusCode":400,"message":"Invalid OTP, Please enter OTP","messageId":"otp"}
// (not "Invalid Data"), so the endpoint + encryption + field shape are right.
function encryptPayload(inner, userKey, dataKey) {
  const t = { ...inner };
  t.userKey = String(userKey);
  const ts = Date.now();
  t.t = String(ts);
  const s = Buffer.from(JSON.stringify(t), 'utf8').toString('base64');
  const u = Buffer.from(String(ts), 'utf8').toString('base64');
  const hmacKey = dataKey.substr(4, 14);
  const W = crypto.createHmac('sha256', hmacKey).update(u + '.' + s).digest('hex');
  const f = Buffer.from(W, 'utf8').toString('base64');
  const k = Math.floor(6 * Math.random()) + 1;
  const m = Math.floor(Math.random() * 7) + 2;
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let h = '';
  for (let i = 0; i < m; i++) h += charset.charAt(Math.floor(Math.random() * charset.length));
  const S = String(m) + String(k) + f.slice(0, k) + h + f.slice(k);
  return { data: u + '.' + s + '.' + S, ts };
}

module.exports = { replicatePC, submitDirect, decodeResp, encryptPayload };
