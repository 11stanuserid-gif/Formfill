'use strict';
// Auto Create proxy rasta (2026-12-17, PAGE-408 dobara aaya):
// kuch site server/datacenter IP se page load hi nahi karti, phone par
// khul jati hai. Aisi site ke liye browser ki har request Arkose proxy
// API (Telangana/AP exit, Form Fill wala hi rasta) se bheji jati hai:
//   POST {ARKOSE_BASE}/v1/proxy {url, method, headers, body|form+files,
//   session, timeout}  header X-API-Key = ARKOSE_PROXY_KEY
// Outer jawab {body (string), status, headers?, proxy_ip, ...}.
// Ek run = ek session = ek hi exit IP poore run me, agla run naya IP.
//
// Privacy: site ka naam/URL/IP log ya message me kabhi nahi jata —
// yahan log hi nahi hota, caller sirf route + issue code log karta hai.
// Proxy API fail ho to document request abort hoti hai (direct par chupke
// se nahi girta, kyunki direct pehle hi try ho chuka hota hai) — caller
// agla rasta (mobile pehchan) try karta hai. Chhoti subresource fail ho
// to sirf wahi abort, poora run nahi rukta.
// Jani hui seema: jawab body string me aata hai, binary (photo) bigad
// sakta hai; Set-Cookie header aaye to context me seedha set hota hai.
const config = require('./config');

function proxyConfig() {
  const base = String(config.get('ARKOSE_BASE') || 'https://arkose.coinivo.bond').replace(/\/+$/, '');
  const key = String(config.get('ARKOSE_PROXY_KEY') || '').trim();
  return { base, key, configured: Boolean(base && key) };
}

function newSessionId() {
  return `create-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// Multipart body ko API ke {form, files} shape me todo (photo upload).
function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType || '');
  if (!m) return null;
  const boundary = Buffer.from('--' + (m[1] || m[2]).trim());
  const form = {};
  const files = [];
  let pos = buf.indexOf(boundary);
  if (pos < 0) return null;
  pos += boundary.length;
  while (pos < buf.length) {
    if (buf[pos] === 45 && buf[pos + 1] === 45) break;
    if (buf[pos] === 13 && buf[pos + 1] === 10) pos += 2;
    const headEnd = buf.indexOf('\r\n\r\n', pos);
    if (headEnd < 0) return null;
    const head = buf.slice(pos, headEnd).toString('utf8');
    const dataStart = headEnd + 4;
    const next = buf.indexOf(boundary, dataStart);
    if (next < 0) return null;
    let dataEnd = next;
    if (buf[dataEnd - 2] === 13 && buf[dataEnd - 1] === 10) dataEnd -= 2;
    const data = buf.slice(dataStart, dataEnd);
    const nameM = /name="([^"]+)"/.exec(head);
    const fileM = /filename="([^"]*)"/.exec(head);
    const typeM = /content-type:\s*([^\r\n]+)/i.exec(head);
    if (nameM && fileM && fileM[1]) {
      files.push({
        field: nameM[1], filename: fileM[1],
        content_type: typeM ? typeM[1].trim() : 'application/octet-stream',
        data_base64: data.toString('base64'),
      });
    } else if (nameM) {
      form[nameM[1]] = data.toString('utf8');
    }
    pos = next + boundary.length;
  }
  return { form, files };
}

const STRIP_HEADERS = new Set(['host', 'content-length', 'connection', 'accept-encoding', 'proxy-connection']);

function guessContentType(req, outer, bodyText) {
  const h = outer.headers || {};
  const ct = h['content-type'] || h['Content-Type'] || outer.content_type;
  if (ct) return ct;
  const type = req.resourceType();
  if (type === 'document') return 'text/html; charset=utf-8';
  if (type === 'stylesheet') return 'text/css; charset=utf-8';
  if (type === 'script') return 'application/javascript; charset=utf-8';
  const t = (bodyText || '').trimStart();
  if (t.startsWith('{') || t.startsWith('[')) return 'application/json; charset=utf-8';
  if (t.startsWith('<')) return 'text/html; charset=utf-8';
  return 'text/plain; charset=utf-8';
}

/**
 * Ek run ka proxy session. handle(route, context) -> true matlab request
 * sambhal li (fulfill/abort), false matlab caller direct continue kare
 * (sirf non-http request par). Document/xhr/fetch proxy se fail ho to
 * abort + session failed — caller agla rasta try karega.
 */
function createProxySession() {
  const cfg = proxyConfig();
  const sessionId = newSessionId();
  let failed = false;

  async function handle(route, context) {
    const req = route.request();
    const url = req.url();
    if (!/^https?:\/\//i.test(url)) return false; // data:/blob:/about:
    const rtype = req.resourceType();
    if (failed) {
      await route.abort('failed').catch(() => {});
      return true;
    }

    const headers = {};
    for (const [k, v] of Object.entries(req.headers())) {
      if (!STRIP_HEADERS.has(k.toLowerCase())) headers[k] = v;
    }
    // Playwright route headers me sec-fetch-* nahi aate; asli Chrome har
    // request me bhejta hai, kami strict site ko bot signal lagti hai.
    if (!headers['sec-fetch-dest']) {
      headers['sec-fetch-dest'] = rtype === 'document' ? 'document'
        : ['xhr', 'fetch'].includes(rtype) ? 'empty' : rtype;
      headers['sec-fetch-mode'] = rtype === 'document' ? 'navigate'
        : ['xhr', 'fetch'].includes(rtype) ? 'cors' : 'no-cors';
      let sameSite = 'cross-site';
      try {
        const ref = headers.referer || headers.referrer;
        if (!ref) sameSite = rtype === 'document' ? 'none' : 'same-origin';
        else if (new URL(ref).origin === new URL(url).origin) sameSite = 'same-origin';
      } catch (_) {}
      headers['sec-fetch-site'] = sameSite;
      if (rtype === 'document') headers['sec-fetch-user'] = '?1';
    }
    const reqTimeoutMs = rtype === 'document' ? 50000 : 20000;
    const payload = {
      url, method: req.method(), headers,
      session: sessionId, timeout: Math.ceil(reqTimeoutMs / 1000),
    };
    const postBuf = req.postDataBuffer();
    if (postBuf && postBuf.length) {
      const ct = headers['content-type'] || headers['Content-Type'] || '';
      const mp = /multipart\/form-data/i.test(ct) ? parseMultipart(postBuf, ct) : null;
      if (mp) {
        payload.form = mp.form;
        if (mp.files.length) payload.files = mp.files;
        delete payload.headers['content-type'];
        delete payload.headers['Content-Type'];
      } else {
        payload.body = postBuf.toString('utf8');
      }
    }

    let outer = null;
    try {
      const res = await fetch(`${cfg.base}/v1/proxy`, {
        method: 'POST',
        headers: { 'X-API-Key': cfg.key, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(reqTimeoutMs + 10000),
      });
      const text = await res.text();
      if (res.ok) {
        try { outer = JSON.parse(text); } catch (_) { outer = null; }
        if (outer && typeof outer.body !== 'string') outer = null;
      }
    } catch (_) { outer = null; }

    if (!outer) {
      if (!['document', 'xhr', 'fetch'].includes(rtype)) {
        await route.abort('failed').catch(() => {});
        return true;
      }
      failed = true;
      await route.abort('failed').catch(() => {});
      return true;
    }

    const status = Number(outer.status) || 200;
    const respHeaders = {};
    if (outer.headers && typeof outer.headers === 'object') {
      for (const [k, v] of Object.entries(outer.headers)) {
        const lk = k.toLowerCase();
        if (['content-length', 'content-encoding', 'transfer-encoding', 'connection'].includes(lk)) continue;
        if (lk === 'set-cookie') {
          try {
            const list = Array.isArray(v) ? v : [String(v)];
            const cookies = list.map((sc) => {
              const [pair] = String(sc).split(';');
              const i = pair.indexOf('=');
              if (i < 1) return null;
              return { name: pair.slice(0, i).trim(), value: pair.slice(i + 1).trim(), url: new URL(url).origin };
            }).filter(Boolean);
            if (cookies.length && context) await context.addCookies(cookies).catch(() => {});
          } catch (_) {}
          continue;
        }
        respHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v);
      }
    }
    try {
      await route.fulfill({
        status,
        contentType: guessContentType(req, outer, outer.body),
        headers: respHeaders,
        body: Buffer.from(outer.body, 'utf8'),
      });
    } catch (_) {
      await route.abort('failed').catch(() => {});
      if (rtype === 'document') failed = true;
    }
    return true;
  }

  return { sessionId, handle, get failed() { return failed; } };
}

module.exports = { proxyConfig, createProxySession, parseMultipart };
