// Per-user proxy manager (2026-12-10): lets every user set their OWN
// proxy via the "Set Proxy" button. A user's proxy is used ONLY for that
// user's own requests — never for any other user, and never shared.
//
// BULK (2026-12-10): a user can paste MANY proxies at once (one per
// line, or comma/space separated). They are stored newline-separated in
// users.proxy. Each proxy gets its own dedicated localhost instance
// (ports 18100+), and the user's jobs rotate through them round-robin
// so no single proxy is hammered and a dead one is skipped.
//
// How it works:
// - The user's proxy string(s) are stored in users.proxy (DB), one per
//   line: "host:port" or "host:port:username:password" (optionally with
//   an http:// or https:// scheme; https:// means the proxy itself is
//   TLS).
// - For each user proxy, a dedicated localhost CONNECT proxy instance
//   runs (src/local-proxy.js, fixed upstream = that proxy). The engine
//   routes that user's Chromium context through one of their instances
//   (per-context proxy), so their traffic goes: Chromium -> their
//   localhost proxy -> egress proxy -> THEIR proxy -> site. Other users
//   keep using the shared pool / AeonProxy via the main local proxy
//   (18082).
// - Instances are (re)started on demand and on bot boot
//   (startAllUserProxies reads users.proxy from the DB).
const net = require('net');
const tls = require('tls');
const db = require('./db');
const localProxy = require('./local-proxy');

const SITE_HOST = 'golddropgolddhamaka.com';
const BASE_PORT = 18100;
const MAX_PORT = 18999;

// instances: telegramId -> { byKey: Map(proxyStr -> {port, server, proxyStr}), rr: number }
// rr is the round-robin index shared by getUserProxyPort /
// getUserProxyPortForJob so a user's jobs rotate across their proxies.
const instances = new Map();
function userEntry(telegramId) {
  let e = instances.get(telegramId);
  if (!e) { e = { byKey: new Map(), rr: 0 }; instances.set(telegramId, e); }
  return e;
}

// Parse a user-supplied proxy string into { host, port, auth, tls }.
// Accepts: host:port | host:port:user:pass | http://... | https://...
// (https:// = the proxy connection itself is TLS). Auth can also be
// given URL-style: https://user:pass@host:port. Returns null if the
// format is invalid.
function parseUserProxy(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  let tlsProxy = false;
  if (/^https:\/\//i.test(s)) { tlsProxy = true; s = s.replace(/^https:\/\//i, ''); }
  else if (/^http:\/\//i.test(s)) { s = s.replace(/^http:\/\//i, ''); }
  // Strip a trailing slash/path if the user pasted a URL.
  s = s.split('/')[0];
  // URL-style auth: user:pass@host:port
  let auth = null;
  const atIdx = s.lastIndexOf('@');
  if (atIdx !== -1) {
    const authPart = s.slice(0, atIdx);
    s = s.slice(atIdx + 1);
    const colon = authPart.indexOf(':');
    const user = decodeURIComponent(colon === -1 ? authPart : authPart.slice(0, colon));
    const pass = decodeURIComponent(colon === -1 ? '' : authPart.slice(colon + 1));
    if (!user) return null;
    auth = Buffer.from(user + ':' + pass).toString('base64');
  }
  const parts = s.split(':');
  if (parts.length !== 2 && !(parts.length === 4 && !auth)) return null;
  const host = parts[0].trim();
  const port = parseInt(parts[1], 10);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (parts.length === 4 && !auth) {
    const user = decodeURIComponent(parts[2] || '');
    const pass = decodeURIComponent(parts[3] || '');
    if (!user) return null;
    auth = Buffer.from(user + ':' + pass).toString('base64');
  }
  return { host, port, auth, tls: tlsProxy };
}

// Mask a proxy string for logs / user-facing text (never show the password).
function maskProxyForLog(raw) {
  if (!raw) return 'none';
  const p = parseUserProxy(raw);
  if (!p) return 'invalid';
  return p.auth ? `${p.host}:${p.port} (with auth)` : `${p.host}:${p.port}`;
}

// Parse a BULK paste: many proxies at once, separated by newlines,
// commas or spaces (one proxy per line is the normal case). Dedupes.
// Returns { valid: [{ raw, parsed }], invalid: [raw] }.
function parseBulkProxies(text) {
  if (!text || typeof text !== 'string') return { valid: [], invalid: [] };
  const tokens = text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const valid = [];
  const invalid = [];
  const seen = new Set();
  for (const t of tokens) {
    if (seen.has(t)) continue;
    seen.add(t);
    const p = parseUserProxy(t);
    if (p) valid.push({ raw: t, parsed: p });
    else invalid.push(t);
  }
  return { valid, invalid };
}

// Read a user's saved proxy list from the DB (newline-separated).
// Returns an array of proxy strings (possibly empty).
function getUserProxyList(telegramId) {
  try {
    const row = db.getDb().prepare('SELECT proxy FROM users WHERE telegram_id = ?').get(telegramId);
    if (!row || !row.proxy) return [];
    return String(row.proxy).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch (_) {
    return [];
  }
}

// --- proxy test (same chaining as the pool check) ------------------------
// Chain: VM -> egress proxy -> user's proxy -> site. Verifies the proxy
// reaches the real site (GET / 200 + real content) AND returns session
// keys (POST /api/users). Returns { ok: true } or { ok: false, error }.
function egressProxy() {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || '';
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return { host: u.hostname, port: parseInt(u.port || '3128', 10), auth: u.username ? Buffer.from(decodeURIComponent(u.username) + ':' + decodeURIComponent(u.password || '')).toString('base64') : null };
  } catch (_) { return null; }
}
function recvHeaders(sock) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      cleanup();
      resolve(buf.slice(0, idx).toString('utf8'));
    };
    const onErr = (e) => { cleanup(); reject(e); };
    const onClose = () => { cleanup(); reject(new Error('socket closed')); };
    const cleanup = () => { sock.removeListener('data', onData); sock.removeListener('error', onErr); sock.removeListener('close', onClose); };
    sock.on('data', onData);
    sock.once('error', onErr);
    sock.once('close', onClose);
  });
}
async function issueConnect(sock, host, port, auth) {
  let c = `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\nProxy-Connection: Keep-Alive\r\n`;
  if (auth) c += `Proxy-Authorization: Basic ${auth}\r\n`;
  c += '\r\n';
  sock.write(c);
  const head = await recvHeaders(sock);
  if (!/^HTTP\/[\d.]+ 200/.test(head)) throw new Error('CONNECT failed: ' + head.split('\r\n')[0]);
}
async function openSiteConn(proxy) {
  const eg = egressProxy();
  let sock = eg ? net.connect(eg.port, eg.host) : net.connect(proxy.port, proxy.host);
  await new Promise((resolve, reject) => { sock.once('connect', resolve); sock.once('error', reject); });
  if (eg) await issueConnect(sock, proxy.host, proxy.port, eg.auth);
  let tun = sock;
  if (proxy.tls) {
    tun = await new Promise((resolve, reject) => {
      const opts = { socket: sock, rejectUnauthorized: false };
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(proxy.host || '')) opts.servername = proxy.host;
      const ts = tls.connect(opts);
      ts.once('secureConnect', () => resolve(ts));
      ts.once('error', reject);
    });
  }
  await issueConnect(tun, SITE_HOST, 443, proxy.auth);
  const ctx = tls.createContext ? tls.createSecureContext() : null;
  const ts = tls.connect({ socket: tun, servername: SITE_HOST, rejectUnauthorized: true });
  await new Promise((resolve, reject) => { ts.once('secureConnect', resolve); ts.once('error', reject); });
  return ts;
}
function httpReq(ts, method, path, body) {
  return new Promise((resolve) => {
    let h = `${method} ${path} HTTP/1.1\r\nHost: ${SITE_HOST}\r\nUser-Agent: Mozilla/5.0\r\nAccept: text/html,application/json\r\nConnection: close\r\n`;
    if (body) h += `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n`;
    h += '\r\n';
    ts.write(h + (body || ''));
    let data = Buffer.alloc(0);
    ts.on('data', (c) => { data = Buffer.concat([data, c]); if (data.length > 200000) ts.destroy(); });
    ts.on('close', () => resolve(data.toString('utf8')));
    ts.on('error', () => resolve(data.toString('utf8')));
  });
}
async function testUserProxy(proxy) {
  try {
    const ts = await openSiteConn(proxy);
    const raw = await httpReq(ts, 'GET', '/');
    const head = raw.split('\r\n')[0] || '';
    const okGet = / 200/.test(head) && (/gold drop/i.test(raw) || /golddrop/i.test(raw) || /get started/i.test(raw));
    try { ts.destroy(); } catch (_) {}
    if (!okGet) return { ok: false, error: 'Proxy reached the internet but not the real site (' + (head || 'no response') + ')' };
    const ts2 = await openSiteConn(proxy);
    const body = JSON.stringify({ ipInfo: { status: 'success', country: 'India', countryCode: 'IN' } });
    const raw2 = await httpReq(ts2, 'POST', '/api/users', body);
    const head2 = raw2.split('\r\n')[0] || '';
    const okApi = / 200/.test(head2) && raw2.includes('resp');
    try { ts2.destroy(); } catch (_) {}
    if (!okApi) return { ok: false, error: 'Proxy reaches the site but session keys were not returned (' + (head2 || 'no response') + ')' };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

// --- instance management (multi-proxy per user) -------------------------
function allocPort() {
  const used = new Set();
  for (const e of instances.values()) {
    for (const i of e.byKey.values()) used.add(i.port);
  }
  for (let p = BASE_PORT; p <= MAX_PORT; p++) {
    if (!used.has(p)) return p;
  }
  return null;
}
// Round-robin port across this user's RUNNING instances (null if none).
function getUserProxyPort(telegramId) {
  const e = instances.get(telegramId);
  if (!e || e.byKey.size === 0) return null;
  const arr = [...e.byKey.values()].filter((i) => i.server && i.server.listening);
  if (arr.length === 0) return null;
  const inst = arr[e.rr % arr.length];
  e.rr = (e.rr + 1) % arr.length;
  return inst.port;
}
// Pick the next proxy from this user's saved list (round-robin), make
// sure its instance is running, and return its port. This is what a
// fill job calls, so a user's jobs rotate across their proxies.
function getUserProxyPortForJob(telegramId) {
  const list = getUserProxyList(telegramId);
  if (list.length === 0) return null;
  const e = userEntry(telegramId);
  const proxyStr = list[e.rr % list.length];
  e.rr = (e.rr + 1) % list.length;
  return ensureUserProxy(telegramId, proxyStr);
}
// Chromium API mode (2026-12-16): remote browser is machine ke
// 127.0.0.1 ko nahi dekh sakta, isliye job ko localhost port ke saath
// user ka proxy seedha (parsed host/port/auth) bhi do — engine API mode
// me use context proxy me dalega, traffic phir bhi SIRF user ke proxy
// se jayega. Round-robin wahi hai jo getUserProxyPortForJob ka hai.
function getUserProxyForJob(telegramId) {
  const list = getUserProxyList(telegramId);
  if (list.length === 0) return null;
  const e = userEntry(telegramId);
  const proxyStr = list[e.rr % list.length];
  e.rr = (e.rr + 1) % list.length;
  const port = ensureUserProxy(telegramId, proxyStr);
  if (!port) return null;
  return { port, parsed: parseUserProxy(proxyStr) };
}

// Start (or restart, if the proxy changed) the dedicated localhost proxy
// instance for THIS proxy of this user. Returns the port, or null.
function ensureUserProxy(telegramId, proxyStr) {
  const proxy = parseUserProxy(proxyStr);
  if (!proxy) return null;
  const e = userEntry(telegramId);
  const cur = e.byKey.get(proxyStr);
  if (cur && cur.server && cur.server.listening) return cur.port;
  if (cur && cur.server) { try { cur.server.close(); } catch (_) {} e.byKey.delete(proxyStr); }
  const port = allocPort();
  if (!port) return null;
  try {
    const server = localProxy.start(
      (m) => console.log(`[user-proxy:${telegramId}] ${m}`),
      { port, upstream: proxy, autoRefresh: false }
    );
    e.byKey.set(proxyStr, { port, server, proxyStr });
    return port;
  } catch (err) {
    console.log(`[user-proxy:${telegramId}] failed to start instance: ${(err && err.message) || err}`);
    return null;
  }
}
// Remove one proxy's instance (proxyStr given) or ALL of this user's
// instances (proxyStr omitted — used when the user clears their proxy).
function removeUserProxy(telegramId, proxyStr) {
  const e = instances.get(telegramId);
  if (!e) return;
  if (proxyStr) {
    const cur = e.byKey.get(proxyStr);
    if (cur && cur.server) { try { cur.server.close(); } catch (_) {} }
    e.byKey.delete(proxyStr);
    if (e.byKey.size === 0) instances.delete(telegramId);
  } else {
    for (const cur of e.byKey.values()) {
      if (cur.server) { try { cur.server.close(); } catch (_) {} }
    }
    instances.delete(telegramId);
  }
}
// On boot: (re)start an instance for every saved proxy of every user.
function startAllUserProxies() {
  let started = 0;
  try {
    const rows = db.getDb().prepare("SELECT telegram_id, proxy FROM users WHERE proxy IS NOT NULL AND TRIM(proxy) <> ''").all();
    for (const r of rows) {
      for (const p of String(r.proxy).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
        const port = ensureUserProxy(r.telegram_id, p);
        if (port) started++;
      }
    }
  } catch (e) {
    console.log(`[user-proxy] startAll failed: ${(e && e.message) || e}`);
  }
  if (started) console.log(`[user-proxy] started ${started} per-user proxy instance(s)`);
  return started;
}

module.exports = {
  parseUserProxy, parseBulkProxies, maskProxyForLog, testUserProxy,
  getUserProxyList, ensureUserProxy, getUserProxyPort,
  getUserProxyPortForJob, getUserProxyForJob, removeUserProxy, startAllUserProxies,
};
