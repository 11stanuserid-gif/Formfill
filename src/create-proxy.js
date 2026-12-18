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
const zlib = require('zlib');
const config = require('./config');
const fingerprint = require('./fingerprint');

// kind 'us' = US-only proxy key (Auto Create ka main rasta, Arbaz
// 2026-12-17), kind 'in' = Telangana/AP key (backup; Form Fill me yahi).
// Key kabhi log/repo me nahi — sirf config se aati hai, masked dikhti hai.
function proxyConfig(kind) {
  const base = String(config.get('ARKOSE_BASE') || 'https://arkose.coinivo.bond').replace(/\/+$/, '');
  const key = String(config.get(kind === 'us' ? 'ARKOSE_US_PROXY_KEY' : 'ARKOSE_PROXY_KEY') || '').trim();
  return { base, key, configured: Boolean(base && key), kind: kind === 'us' ? 'us' : 'in' };
}

function newSessionId() {
  return `create-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
// Tunnel flap retry (2026-12-18, Arbaz/server: flap 30-60s ka hota
// hai): turant-turant retry saari koshish flap ke andar hi jala deti
// thi (0.4s me PAGE-408 x5). Ab retry se pehle ruk kar, nayi line
// (rotate + jahan session bandha na ho wahan naya session) se try.
// Samay cap caller ke budget ke andar rehta hai; POST kabhi retry
// nahi (dohra submit/account ka khatra). Test env se chhota hota hai.
const FLAP_BASE_MS = Number(process.env.CREATE_FLAP_RETRY_MS) || 4000;
function flapDelayMs(retryNo, rtype) {
  // retryNo 2 = pehli retry. Document/fetch: 4s, 8s; script: 2s.
  const base = rtype === 'script' || rtype === 'stylesheet'
    ? FLAP_BASE_MS / 2 : FLAP_BASE_MS;
  return Math.min(12000, base * Math.max(1, retryNo - 1));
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

const STRIP_HEADERS = new Set(['host', 'content-length', 'connection', 'proxy-connection']);

// 2026-12-18 naapa gaya farak (muse.ai, baari-baari probe):
// seedhi proxy request {url, rotate} -> 200, 89KB, 64 script, 1.7-5.3s.
// Bot ke pure browser headers ke saath wahi request -> status 103,
// 5KB raw-HTTP shell, 0 script, 20-32s (3/3 baar). Ek-ek field
// ablation: session/timeout/fallback/country/compress/method sab
// theek, UA/accept akele theek — gadbad headers ke set se hai
// (sec-fetch-*/accept-encoding identity sabse bade shak). Isliye
// proxy ko halke headers bhejo: document par sirf UA/accept/bhasha/
// cookie/referer, baaki request par bhi sec-fetch-*/accept-encoding
// kabhi nahi (server apna default lagayega, jaise seedhi request me).
const DOC_KEEP_HEADERS = new Set([
  'user-agent', 'accept', 'accept-language', 'cookie', 'referer',
  'referrer', 'content-type', 'authorization', 'origin',
]);
function sanitizeProxyHeaders(headers, rtype) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const lk = k.toLowerCase();
    if (STRIP_HEADERS.has(lk)) continue;
    if (lk.startsWith('sec-fetch-') || lk === 'accept-encoding' ||
        lk === 'priority' || lk === 'upgrade-insecure-requests') continue;
    if (rtype === 'document' && !DOC_KEEP_HEADERS.has(lk)) continue;
    out[k] = v;
  }
  return out;
}

// 103 Early Hints wala kachcha shell pehchano: status 1xx ya raw HTTP
// 1xx, body me script nahi. Ye asal page nahi hai — fulfill karne par
// browser khali shell dekhta hai (FORM-404 ki jad). Aisa jawab mile
// to naya proxy lekar dobara mango, shell kabhi fulfill mat karo.
function isEarlyHintsShell(outer) {
  if (!outer || typeof outer.body !== 'string') return false;
  const raw = parseRawHttpResponse(outer.encoding === 'base64' ? '' : outer.body);
  const status = raw ? raw.status : Number(outer.status) || 0;
  if (status < 100 || status >= 200) return false;
  const body = raw ? raw.body : outer.body;
  // 103 ke saath asal form aa jaye to wo shell nahi hai.
  return !/<script[\s>]/i.test(body) && !/<(input|form|button)[\s>]/i.test(body);
}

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

// Set-Cookie ko poori details ke saath context me lagao: domain/path/
// expires/secure/samesite gayab ho to checking wali site cookie ko
// pehchanti nahi aur har baar checking par atki rehti hai.
function parseSetCookie(sc, reqUrl) {
  const parts = String(sc).split(';').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const i = parts[0].indexOf('=');
  if (i < 1) return null;
  const cookie = {
    name: parts[0].slice(0, i).trim(),
    value: parts[0].slice(i + 1).trim(),
  };
  let domain = null, path = null;
  for (const attr of parts.slice(1)) {
    const j = attr.indexOf('=');
    const k = (j < 0 ? attr : attr.slice(0, j)).trim().toLowerCase();
    const v = j < 0 ? '' : attr.slice(j + 1).trim();
    if (k === 'domain' && v) domain = v.replace(/^\./, '');
    else if (k === 'path' && v) path = v;
    else if (k === 'expires' && v) {
      const t = Date.parse(v);
      if (!Number.isNaN(t)) cookie.expires = Math.floor(t / 1000);
    } else if (k === 'max-age' && v) {
      const n = Number(v);
      if (Number.isFinite(n)) cookie.expires = Math.floor(Date.now() / 1000) + n;
    } else if (k === 'secure') cookie.secure = true;
    else if (k === 'httponly') cookie.httpOnly = true;
    else if (k === 'samesite' && v) {
      const s = v.toLowerCase();
      cookie.sameSite = s === 'strict' ? 'Strict' : s === 'none' ? 'None' : 'Lax';
    }
  }
  try {
    const u = new URL(reqUrl);
    if (domain) {
      cookie.domain = domain;
      cookie.path = path || '/';
    } else {
      cookie.url = u.origin + (path || '/');
    }
    if (u.protocol === 'https:' && cookie.sameSite === 'None') cookie.secure = true;
  } catch (_) {
    return null;
  }
  return cookie;
}

// Kachcha HTTP jawab ("HTTP/1.1 307 ...\r\nheader: value\r\n\r\nbody")
// pehchano. Asli page ka text aisa nahi hota — pehli line status line
// aur uske baad header jaisi linein honi chahiye, tabhi maano.
function parseRawHttpResponse(body) {
  const text = String(body || '');
  const m = text.match(/^\s*HTTP\/1\.[01] (\d{3})[^\r\n]*(\r\n|\n)/);
  if (!m) return null;
  const rest = text.slice(m[0].length);
  const sep = rest.match(/\r\n\r\n|\n\n/);
  const head = sep ? rest.slice(0, sep.index) : rest;
  const lines = head.split(/\r\n|\n/).filter((l) => l.trim());
  if (!lines.length) return null;
  const headers = {};
  let headerLines = 0;
  for (const line of lines) {
    const i = line.indexOf(':');
    if (i < 1 || /\s/.test(line.slice(0, i))) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    const v = line.slice(i + 1).trim();
    headerLines++;
    if (k === 'set-cookie') {
      if (!Array.isArray(headers[k])) headers[k] = [];
      headers[k].push(v);
    } else if (headers[k]) headers[k] += ', ' + v;
    else headers[k] = v;
  }
  // Header jaisi linein kam hon to ye asal page text ho sakta hai.
  if (headerLines < 2) return null;
  return {
    status: Number(m[1]),
    headers,
    body: sep ? rest.slice(sep.index + sep[0].length) : '',
  };
}

/**
 * Ek run ka proxy session. handle(route, context) -> true matlab request
 * sambhal li (fulfill/abort), false matlab caller direct continue kare
 * (sirf non-http request par). Document/xhr/fetch proxy se fail ho to
 * abort + session failed — caller agla rasta try karega.
 */
// ---- Speed: static cache + junk band (2026-12-17) ----
// Proxy API par har request 5-15s leta hai. Ek hi script/css dobara
// mangne par wahi samay phir lagta tha. Sirf surakshit static GET
// cache hota hai: script/stylesheet, 200, cookie/auth bina, jawab me
// set-cookie nahi, cache-control public/immutable ya lamba max-age.
// URL sirf memory me rehta hai, log kabhi nahi. Cap ~24MB, TTL <=1h.
const staticCache = new Map(); // url -> {at, ttl, outer, bytes}
const inflight = new Map();    // url -> Promise<outer|null>
let cacheBytes = 0;
const CACHE_MAX_BYTES = 24 * 1024 * 1024;
const cacheStats = { hits: 0, stores: 0, deduped: 0 };
function cacheableRequest(req, headers) {
  if (req.method() !== 'GET') return false;
  if (!['script', 'stylesheet'].includes(req.resourceType())) return false;
  const h = {};
  for (const [k, v] of Object.entries(headers || {})) h[k.toLowerCase()] = v;
  if (h.authorization) return false;
  // Hashed static asset (_next/static, chunk-abc123.js) cookie ke
  // saath bhi cache: jawab set-cookie/private ho to cacheTtl rokega.
  if (/_next\/static\/|[-.][a-f0-9]{8,}\.(js|css)/i.test(req.url())) return true;
  return !h.cookie;
}
function cacheTtlMs(outer) {
  if (!outer || Number(outer.status) !== 200) return 0;
  const h = {};
  for (const [k, v] of Object.entries(outer.headers || {})) h[k.toLowerCase()] = v;
  if (h['set-cookie']) return 0;
  const cc = String(h['cache-control'] || '').toLowerCase();
  if (/no-store|no-cache|private/.test(cc)) return 0;
  const m = /max-age=(\d+)/.exec(cc);
  const maxAge = m ? Number(m[1]) : 0;
  if (!/immutable/.test(cc) && maxAge < 60) return 0;
  return Math.min(Math.max(maxAge, 300), 3600) * 1000;
}
function cacheGet(url) {
  const hit = staticCache.get(url);
  if (!hit) return null;
  if (Date.now() - hit.at > hit.ttl) {
    staticCache.delete(url); cacheBytes -= hit.bytes; return null;
  }
  cacheStats.hits++;
  return hit.outer;
}
function cachePut(url, outer) {
  const ttl = cacheTtlMs(outer);
  if (!ttl) return;
  const bytes = Buffer.byteLength(String(outer.body || ''));
  if (bytes > 2 * 1024 * 1024) return;
  while (cacheBytes + bytes > CACHE_MAX_BYTES && staticCache.size) {
    const oldest = staticCache.keys().next().value;
    cacheBytes -= staticCache.get(oldest).bytes;
    staticCache.delete(oldest);
  }
  const prev = staticCache.get(url);
  if (prev) cacheBytes -= prev.bytes;
  staticCache.set(url, { at: Date.now(), ttl, outer, bytes });
  cacheBytes += bytes;
  cacheStats.stores++;
}

// Bekaar heavy cheez: photo/video/font/analytics/chat widget form ke
// liye zaroori nahi, proxy par har ek 5-15s khata hai. Captcha wale
// host hamesha chalu — unki script/photo kabhi band nahi.
const CAPTCHA_HOST_RE = /recaptcha|hcaptcha|challenges\.cloudflare\.com|turnstile|arkose|funcaptcha/i;
const JUNK_HOST_RE = /google-analytics|googletagmanager|doubleclick|connect\.facebook|hotjar|mixpanel|segment\.(io|com)|amplitude|clarity\.ms|intercom|drift\.com|crisp\.chat|tawk\.to|fullstory|newrelic|datadoghq|sentry\.io|mouseflow|inspectlet|quantserve|scorecardresearch|adservice|adsystem/i;
function isJunkRequest(url, type) {
  if (CAPTCHA_HOST_RE.test(url)) return false;
  if (type === 'media' || type === 'font' || type === 'manifest') return true;
  if (type === 'image') {
    // Grid/challenge wali photo chalu, baaki photo band.
    return !/captcha|challenge|grid|verify/i.test(url);
  }
  if (['script', 'xhr', 'fetch', 'ping', 'other'].includes(type) && JUNK_HOST_RE.test(url)) return true;
  // Preload/prefetch (type other) wahi script/css pehle mangta hai,
  // phir asal script request dobara — proxy par har ek 2-8s, form
  // 100s late. Preload band, asal request ek hi baar jayegi.
  if (type === 'other' && /\.(js|mjs|css|woff2?|ttf|png|jpe?g|webp|svg|ico)(\?|$)/i.test(url)) return true;
  return false;
}

// Aadha kata response pehchano (tunnel girne par bade jawab kat jaate
// hain): content-length se body bahut chhoti, ya document HTML bina
// band hue. Aisa jawab page ko bigaadta hai aur lamba wait karata hai —
// jaldi retry hi dawa hai.
function isTruncated(outer, rtype) {
  if (!outer || typeof outer.body !== 'string') return true;
  const h = {};
  for (const [k, v] of Object.entries(outer.headers || {})) h[k.toLowerCase()] = v;
  const declared = Number(h['content-length']);
  if (declared > 0 && outer.encoding !== 'base64') {
    const got = Buffer.byteLength(outer.body, 'utf8');
    if (got < declared * 0.9) return true;
  }
  if (rtype === 'document' && Number(outer.status) === 200 &&
      outer.encoding !== 'base64' && outer.body.length > 200 &&
      /<html[\s>]/i.test(outer.body) && !/<\/html>/i.test(outer.body)) return true;
  return false;
}

function createProxySession(profile, kind) {
  const cfg = proxyConfig(kind);
  const sessionId = newSessionId();
  let failed = false;
  let firstRequest = true;
  // Masked ginti (debug): request/script safal-fail, document size.
  // URL/host/text/IP kabhi nahi, sirf number.
  // Ek saath zyada request proxy/tunnel ko jam kar deti hain
  // (muse.ai: 52 script ek saath, 66s me ek bhi pura nahi;
  // 6 ek saath probe me 8.3s me pure). Hadd 6, baaki kataar me.
  let inFlight = 0;
  const waiters = [];
  const acquire = () => new Promise((resolve) => {
    if (inFlight < 6) { inFlight++; resolve(); }
    else waiters.push(resolve);
  });
  const release = () => {
    const next = waiters.shift();
    if (next) next();
    else inFlight--;
  };
  const stats = { req: 0, scriptOk: 0, scriptFail: 0, scriptTrunc: 0,
    docBytes: 0, docScripts: 0, docIntegrity: 0, junk: 0, truncRetry: 0,
    outerFail: 0, docRetry: 0, shell103: 0, flapRetry: 0, types: {} };

  async function handle(route, context) {
    const req = route.request();
    const url = req.url();
    if (!/^https?:\/\//i.test(url)) return false; // data:/blob:/about:
    const rtype = req.resourceType();
    stats.req++; stats.types[rtype] = (stats.types[rtype] || 0) + 1;
    if (failed) {
      if (rtype === 'script') stats.scriptFail++;
      await route.abort('failed').catch(() => {});
      return true;
    }

    let headers = { ...req.headers() };
    // Client hints profile se match karo: browser ka apna sec-ch-ua
    // "HeadlessChrome" bolta tha, sakht site wahi pakad kar 403 deti thi.
    headers = fingerprint.fixRequestHeaders(headers, profile, rtype);
    // Lekin proxy ko pure browser headers mat bhejo (upar naapa gaya
    // 103-shell farak): halke headers hi bhejo, sec-fetch-* bilkul nahi.
    headers = sanitizeProxyHeaders(headers, rtype);
    // Per-request timeout 30s pakka (Arbaz 2026-12-17): koi koshish
    // 50s atki na rahe. Server bhi timeout:30 par apna fallback
    // (US 2 attempt -> Telangana) isi hadd ke andar chalata hai.
    const reqTimeoutMs = rtype === 'document' ? 30000
      : ['script', 'stylesheet'].includes(rtype) ? 20000 : 15000;
    const payload = {
      url, method: req.method(), headers,
      session: sessionId, timeout: 30,
    };
    if (cfg.kind === 'us') {
      // US-only key: pehli request par rotate=true = naya US IP, phir
      // session wahi IP rakhta hai poore run me. Naya run = naya session
      // = naya IP. Har request rotate karne se IP badalta rahega, isliye
      // sirf pehli baar.
      payload.country = 'US';
      // Server-side fallback (Arbaz 2026-12-17): pehle 2 attempt US
      // lines, dono fail to baaki Telangana apne aap — ek hi request
      // me, bot ko dusri request nahi bhejni padti.
      payload.fallback_country = 'in';
      payload.fallback_after = 2;
      if (firstRequest) payload.rotate = true;
    } else {
      // India/Telangana exit mango: timezone/locale/geolocation se mel
      // khaye. API ye field samajhta hai (na samjhe to ignore karega).
      payload.country = 'IN';
      payload.state = 'Telangana';
    }
    firstRequest = false;
    // accept-encoding bilkul mat bhejo (identity bhi nahi): seedhi
    // safal request me ye header hota hi nahi, server apna default
    // lagata hai aur saaf text deta hai. Compression bhi mat mango —
    // gzip mangne par base64 gzip aata tha jo khali shell ban jata tha.
    payload.compress = false;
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

    // Static cache: wahi script/css dobara proxy se mat mango.
    const canCache = cacheableRequest(req, headers);
    let outer = canCache ? cacheGet(url) : null;
    if (!outer) {
      const fetchOnce = async () => {
        await acquire();
        try {
          const res = await fetch(`${cfg.base}/v1/proxy`, {
            method: 'POST',
            headers: { 'X-API-Key': cfg.key, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(reqTimeoutMs + 5000),
          });
          const text = await res.text();
          if (!res.ok) { stats.outerFail++; return null; }
          let o = null;
          try { o = JSON.parse(text); } catch (_) { o = null; }
          if (o && typeof o.body !== 'string') o = null;
          if (!o) stats.outerFail++;
          return o;
        } catch (_) { stats.outerFail++; return null; } finally { release(); }
      };
      // Tunnel/line flap par ek hi request haar manna galat hai: seedhi
      // request dobara karne par aksar 1-5s me khul jati hai (naapa
      // gaya). Document GET 3 baar, script/xhr GET 2 baar — har retry
      // rotate=true se nayi tez line. POST kabhi retry nahi (dohra
      // submit ka khatra). 103 shell / kata jawab bhi retry ki wajah.
      const fetchOuter = async () => {
        const maxTry = req.method() !== 'GET' ? 1
          : rtype === 'document' ? 3
          : ['script', 'stylesheet', 'xhr', 'fetch'].includes(rtype) ? 2 : 1;
        let o = null;
        for (let t = 1; t <= maxTry; t++) {
          if (t > 1) {
            payload.rotate = true;
            stats.flapRetry++;
            if (rtype === 'document') stats.docRetry++;
            await sleepMs(flapDelayMs(t, rtype));
          }
          o = await fetchOnce();
          if (o && isEarlyHintsShell(o)) { stats.shell103++; o = null; }
          if (o && isTruncated(o, rtype)) {
            stats.truncRetry++;
            if (rtype === 'script') stats.scriptTrunc++;
            o = null;
          }
          if (o) return o;
        }
        return null;
      };
      if (canCache && inflight.has(url)) {
        cacheStats.deduped++;
        outer = await inflight.get(url).catch(() => null);
      } else if (canCache) {
        const p = fetchOuter();
        inflight.set(url, p);
        try { outer = await p; } finally { inflight.delete(url); }
        if (outer) cachePut(url, outer);
      } else {
        outer = await fetchOuter();
      }
    }

    if (!outer) {
      if (rtype === 'script') stats.scriptFail++;
      if (!['document', 'xhr', 'fetch'].includes(rtype)) {
        await route.abort('failed').catch(() => {});
        return true;
      }
      failed = true;
      await route.abort('failed').catch(() => {});
      return true;
    }

    // Proxy API redirect wale jawab ko kabhi-kabhi kachcha HTTP text
    // bana kar body me de deta hai ("HTTP/1.1 307 Temporary Redirect
    // location: ..." — muse.ai root par naapa gaya, status 103 ke
    // saath). Use pehchan kar asal status/headers/body alag karo,
    // taaki browser redirect follow kare, kachcha text na dikhe.
    const raw = parseRawHttpResponse(outer.encoding === 'base64' ? '' : outer.body);
    if (raw) {
      outer = { ...outer, status: raw.status, body: raw.body,
        headers: { ...(outer.headers || {}), ...raw.headers } };
    }
    let status = Number(outer.status) || 200;
    // Proxy API kabhi 103 (Early Hints) ko final status bata deta hai
    // jabki body asal page ki hoti hai (muse.ai par dekha). 1xx ko
    // 200 samjho, warna browser page ko aadha samajhta hai.
    if (status >= 100 && status < 200) status = 200;
    const respHeaders = {};
    if (outer.headers && typeof outer.headers === 'object') {
      for (const [k, v] of Object.entries(outer.headers)) {
        const lk = k.toLowerCase();
        if (['content-length', 'content-encoding', 'transfer-encoding', 'connection'].includes(lk)) continue;
        if (lk === 'set-cookie') {
          try {
            const list = Array.isArray(v) ? v : [String(v)];
            const cookies = list.map((sc) => parseSetCookie(sc, url)).filter(Boolean);
            if (cookies.length && context) await context.addCookies(cookies).catch(() => {});
          } catch (_) {}
          continue;
        }
        respHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v);
      }
    }
    // Redirect ko 307 fulfill mat karo: browser use follow karte waqt
    // route se bahar nikal jata hai aur request DIRECT chali jati hai
    // (proxy-only niyam toot-ta hai, test me pakda gaya). Document GET
    // par meta/JS redirect wala page do — agli request phir proxy se
    // hi jayegi, cookie bhi saath rahegi.
    const location = respHeaders.location || respHeaders.Location;
    if (rtype === 'document' && req.method() === 'GET' &&
        status >= 300 && status < 400 && location) {
      let target = location;
      try { target = new URL(location, url).toString(); } catch (_) {}
      delete respHeaders.location;
      delete respHeaders.Location;
      const esc = target.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
      const body = '<!doctype html><html><head><meta charset="utf-8">' +
        `<meta http-equiv="refresh" content="0;url=${esc}"></head><body>` +
        `<script>location.replace(${JSON.stringify(target)});</script>` +
        `<a href="${esc}">Continue</a></body></html>`;
      try {
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', headers: respHeaders, body });
      } catch (_) {
        await route.abort('failed').catch(() => {});
        failed = true;
      }
      return true;
    }
    // Binary (photo/font) body base64 me aati hai — pehle utf8 samajh
    // kar bigaad dete the, isliye font/photo band karne pade the.
    // Base64 body gzip/brotli ho sakti hai (purani cache/compress
    // jawab): pehle decode karo, warna browser khali shell dekhega.
    if (outer.encoding === 'base64') {
      try {
        const rawBuf = Buffer.from(outer.body, 'base64');
        let decoded = null;
        if (rawBuf.length > 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b) {
          decoded = zlib.gunzipSync(rawBuf);
        } else if (/br/i.test(String(respHeaders['content-encoding'] || ''))) {
          decoded = zlib.brotliDecompressSync(rawBuf);
        }
        if (decoded) outer = { ...outer, body: decoded.toString('utf8'), encoding: 'text' };
      } catch (_) {}
    }
    if (rtype === 'document' && outer.encoding !== 'base64') {
      stats.docBytes = Buffer.byteLength(outer.body, 'utf8');
      stats.docScripts = (outer.body.match(/<script[\s>]/gi) || []).length;
      stats.docIntegrity = (outer.body.match(/\sintegrity=/gi) || []).length;
      // Proxy se aayi script ka byte badal sakta hai (compression/
      // re-encode), SRI integrity use rok deti hai aur page khali
      // shell reh jata hai. Apne proxy route par integrity hatao.
      if (stats.docIntegrity) {
        outer = { ...outer, body: outer.body.replace(/\sintegrity="[^"]*"/gi, '')
          .replace(/\sintegrity='[^']*'/gi, '') };
      }
    }
    if (rtype === 'script' && status < 400) stats.scriptOk++;
    else if (rtype === 'script') stats.scriptFail++;
    const bodyBuf = outer.encoding === 'base64'
      ? Buffer.from(outer.body, 'base64')
      : Buffer.from(outer.body, 'utf8');
    try {
      await route.fulfill({
        status,
        contentType: guessContentType(req, outer, outer.encoding === 'base64' ? '' : outer.body),
        headers: respHeaders,
        body: bodyBuf,
      });
    } catch (_) {
      await route.abort('failed').catch(() => {});
      if (rtype === 'document') failed = true;
    }
    return true;
  }

  return { sessionId, handle, stats, get failed() { return failed; } };
}

// Browser ke bina seedha request proxy se (direct form submit fast path).
// Wahi niyam: proxy-only, naya session = naya IP, US main + server
// fallback, timeout 30. Jawab {status, body, headers} ya null.
async function fetchViaProxy(kind, url, { method = 'GET', headers = {}, body = null, session = null, timeoutSec = 15, maxTry = null } = {}) {
  const cfg = proxyConfig(kind);
  if (!cfg.configured) return null;
  const payload = {
    url, method, headers: sanitizeProxyHeaders(headers, 'document'),
    session: session || newSessionId(), timeout: timeoutSec, compress: false,
  };
  if (cfg.kind === 'us') {
    payload.country = 'US'; payload.rotate = !session;
    payload.fallback_country = 'in'; payload.fallback_after = 2;
  } else { payload.country = 'IN'; payload.state = 'Telangana'; }
  if (body != null) payload.body = body;
  // GET par aam taur par 3 koshish, har retry rotate se nayi line
  // (tunnel flap par seedhi request dobara karne se aksar khul jati
  // hai). POST ek hi baar. Speed wale raaste (discovery/replay page)
  // maxTry kam dete hain: kharab line par 30-30s ki 3 koshish hi
  // 85s wali atkan thi (2026-12-18 muse.ai pehli try).
  const tries = Math.max(1, Math.min(3,
    maxTry == null ? (method === 'GET' ? 3 : 1) : maxTry));
  for (let t = 1; t <= tries; t++) {
    if (t > 1) {
      payload.rotate = true;
      // Session bandha na ho (discovery/fresh page) to naya session =
      // pakki nayi line. Bandha session (cookie/CSRF) wahi rahega,
      // sirf rotate se line badlegi.
      if (!session) payload.session = newSessionId();
      await sleepMs(flapDelayMs(t, 'document'));
    }
    const out = await fetchViaProxyOnce(cfg, payload, timeoutSec).catch(() => null);
    if (out) return out;
  }
  return null;
}

async function fetchViaProxyOnce(cfg, payload, timeoutSec) {
  try {
    const res = await fetch(`${cfg.base}/v1/proxy`, {
      method: 'POST',
      headers: { 'X-API-Key': cfg.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout((timeoutSec + 5) * 1000),
    });
    if (!res.ok) return null;
    let o = await res.json().catch(() => null);
    if (!o || typeof o.body !== 'string') return null;
    if (isEarlyHintsShell(o)) return null; // 103 shell, asal page nahi
    // Browser raaste wali hi safai: base64/gzip body decode, kachcha
    // HTTP jawab (redirect) alag karo, 1xx ko 200 samjho. Warna HTTP
    // form-discovery ko khali/kata page milta hai.
    if (o.encoding === 'base64') {
      try {
        const rawBuf = Buffer.from(o.body, 'base64');
        let decoded = null;
        if (rawBuf.length > 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b) {
          decoded = zlib.gunzipSync(rawBuf);
        } else if (/br/i.test(String((o.headers || {})['content-encoding'] || ''))) {
          decoded = zlib.brotliDecompressSync(rawBuf);
        }
        o = { ...o, body: (decoded || rawBuf).toString('utf8'), encoding: 'text' };
      } catch (_) { return null; }
    }
    const raw = parseRawHttpResponse(o.body);
    if (raw) {
      o = { ...o, status: raw.status, body: raw.body,
        headers: { ...(o.headers || {}), ...raw.headers } };
    }
    let status = Number(o.status) || 200;
    if (status >= 100 && status < 200) status = 200;
    return { status, body: o.body, headers: o.headers || {}, session: payload.session };
  } catch (_) { return null; }
}

module.exports = { proxyConfig, createProxySession, fetchViaProxy, flapDelayMs, parseMultipart, parseSetCookie, parseRawHttpResponse, isJunkRequest, isTruncated, sanitizeProxyHeaders, isEarlyHintsShell, cacheStats };
