// Auto proxy pool — free INDIA public proxies for the FormFill bot.
//
// Why: the AeonProxy residential trial (200 MB) ends 2026-12-12 and free
// public proxies are the only no-cost fallback. They die within minutes
// (tested 2026-12-10: 20 general proxies -> 0 reliable; 20 India proxies
// -> 2 worked and survived re-tests), so this module does NOT pretend they
// are reliable. It keeps a pool (target: up to 1000) of proxies that
// recently passed a live check against the real site, refreshes it
// every 10 minutes, and drops anything that fails. Honest ceiling: the
// India-only lists hold ~950 candidates total and only a fraction pass
// the strict check, so the pool realistically tops out at a few hundred
// — 1000 India-only is not reachable from these lists alone. The local proxy (src/local-proxy.js) tries
// pool proxies first for the form host and falls back to AeonProxy when
// the pool is empty or all pool proxies fail.
//
// Safety: a proxy is only accepted if the TLS handshake to
// golddropgolddhamaka.com validates (rejectUnauthorized: true). Proxies
// that present a self-signed / MITM certificate (seen 2026-12-10:
// 139.59.1.14) are rejected — the site's TLS is validated end to end,
// so a public proxy cannot read or alter the form traffic. Never send
// credentials through these proxies (none are needed — public proxies
// have no auth).
//
// Sources (India only, per user instruction):
//   - hproxy-com/free-proxy-list by-country/IN.txt (plain HTTP, ~900)
//   - solproxy.net free-proxy-list api.json?country=IN (http + https)
//   - seomods.com free-proxy-list/india (backup, HTML table; HTTP/HTTPS
//     rows only, SOCKS rows skipped — our chain speaks HTTP CONNECT only)
//
// STATE RULE — REMOVED 2026-12-10 ~18:00 IST (user decision): the
// Telangana/AP-only pool collapsed (3 consecutive order failures
// #79/#80/#81; 40.192.70.191 MITM, 18.61.230.250 closing connections).
// The pool is now ALL Indian states again (sources are India-only
// lists, so the pool stays Indian). Previously the pool was 30
// Maharashtra / 3 Karnataka / 3 Telangana / 2 UP / 1 Gujarat /
// 1 Tamil Nadu; the state rule had cut it to 3 Telangana IPs.
//
// Pool file: data/proxy-pool.json — { updatedAt, proxies: [{host, port,
// tls, ms, lastChecked, source}] }. Read from disk on every access so a
// refresh in one process is visible to the local proxy immediately.
const fs = require('fs');
const path = require('path');
const net = require('net');
const tls = require('tls');
const { execFile } = require('child_process');

const POOL_FILE = path.join(__dirname, '..', 'data', 'proxy-pool.json');
const TARGET_HOST = 'golddropgolddhamaka.com';
const TARGET_PORT = 443;
const CHECK_TIMEOUT_MS = 12000;      // plain-CONNECT attempt budget
const CHECK_TLS_RETRY_MS = 8000;     // TLS-proxy retry budget
const FETCH_TIMEOUT_MS = 30000;
const REFRESH_INTERVAL_MS = 10 * 60 * 1000;
const MAX_CHECK_PER_ROUND = 150;   // per-round budget for the in-service refresh
const CHECK_CONCURRENCY = 10;      // parallel checks (rate-limited by design: ~1-2 checks/sec)
const POOL_MAX_SIZE = 1000;        // user target: pool cap
const POOL_MAX_AGE_MS = 60 * 60 * 1000; // pool entries older than this are dropped on refresh
const GEO_CACHE_FILE = path.join(__dirname, '..', 'data', 'proxy-geo-cache.json');
// Seeds: proxies PROVEN to work against the real site (2026-12-10 India
// test — both survived multiple re-tests). They are only a candidate
// priority: a seed still has to pass the live check this round to enter
// the pool. Free proxies die fast, so a seed that fails is just dropped.
const SEED_PROXIES = [
  { host: '20.235.56.94', port: 8080, tls: false, source: 'seed' },
  { host: '40.192.70.191', port: 819, tls: false, source: 'seed' },
];

const SOURCES = [
  { name: 'hproxy', url: 'https://raw.githubusercontent.com/hproxy-com/free-proxy-list/main/by-country/IN.txt', kind: 'text' },
  { name: 'solproxy-http', url: 'https://solproxy.net/free-proxy-list/api.json?country=IN&protocol=http', kind: 'soljson' },
  { name: 'solproxy-https', url: 'https://solproxy.net/free-proxy-list/api.json?country=IN&protocol=https', kind: 'soljson' },
  { name: 'seomods', url: 'https://seomods.com/free-proxy-list/india', kind: 'seomods' },
];

// The site's real landing page contains one of these; a Cloudflare block
// page contains the negative markers instead.
const POSITIVE_MARKERS = ['gold drop', 'golddrop', 'get started', 'gold-voucher', '<div id="root"', 'index-'];
const NEGATIVE_MARKERS = ['attention required', 'cf-browser-verification', 'please verify you are a human'];

function parseProxyUrl(raw, defaultPort) {
  if (!raw) return null;
  const u = new URL(raw);
  return {
    host: u.hostname,
    port: parseInt(u.port || String(defaultPort), 10),
    auth: u.username
      ? Buffer.from(decodeURIComponent(u.username) + ':' + decodeURIComponent(u.password || '')).toString('base64')
      : null,
  };
}

function egressProxy() {
  return parseProxyUrl(process.env.HTTPS_PROXY || process.env.https_proxy || '', 3128);
}

function onceConnected(socket) {
  return new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
}

// Issue a CONNECT request on an already-open socket. Resolves with any
// bytes that arrived after the response headers. Rejects on refusal.
function issueConnect(socket, targetHost, targetPort, auth) {
  return new Promise((resolve, reject) => {
    let c = `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\nProxy-Connection: Keep-Alive\r\n`;
    if (auth) c += `Proxy-Authorization: Basic ${auth}\r\n`;
    c += '\r\n';
    socket.write(c);
    let buf = Buffer.alloc(0);
    let done = false;
    const cleanup = () => {
      socket.removeListener('data', onData);
      socket.removeListener('error', onErr);
      socket.removeListener('close', onClose);
    };
    const onData = (d) => {
      if (done) return;
      buf = Buffer.concat([buf, d]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      const header = buf.slice(0, idx).toString('utf8');
      const rest = buf.slice(idx + 4);
      done = true;
      cleanup();
      if (/^HTTP\/[\d.]+ 200/.test(header)) resolve(rest);
      else reject(new Error('CONNECT failed: ' + header.split('\r\n')[0]));
    };
    const onErr = (e) => { if (done) return; done = true; cleanup(); reject(e); };
    const onClose = () => { if (done) return; done = true; cleanup(); reject(new Error('socket closed before CONNECT response')); };
    socket.on('data', onData);
    socket.once('error', onErr);
    socket.once('close', onClose);
  });
}

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout: ' + label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fetchText(url) {
  // Fetch a list URL. PRIMARY: curl (subprocess) — it is reliable in this
  // environment: it honours the proxy env vars and the system CA bundle.
  // Node's global fetch is NOT reliable inside the service process: it
  // fails fast ("fetch failed" / TLS "wrong version number") when the
  // proxy vars reach it via dotenv after startup, and it hangs past the
  // timeout at service startup (verified 2026-12-10 — same env works
  // from a shell, aborts in the service). So curl first, node fetch only
  // as a fallback if curl itself is unavailable.
  const curlErr = await new Promise((resolve) => {
    execFile('curl', ['-sS', '-f', '-m', String(Math.ceil(FETCH_TIMEOUT_MS / 1000)), '-A', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', url], { timeout: FETCH_TIMEOUT_MS + 5000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(err);
      resolve({ body: String(stdout || '') });
    });
  });
  if (curlErr && curlErr.body !== undefined) return curlErr.body;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// Fetch all India proxy lists. Returns deduped [{host, port, tls, source}].
// A failed source is skipped (logged by the caller via the returned counts).
async function fetchIndiaProxies() {
  const out = [];
  const seen = new Set();
  const add = (host, port, tls, source, uptime) => {
    const h = String(host || '').trim();
    const p = parseInt(port, 10);
    if (!h || !p || p < 1 || p > 65535) return;
    const key = `${h}:${p}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ host: h, port: p, tls: !!tls, source, uptime: typeof uptime === 'number' ? uptime : null });
  };
  const results = await Promise.allSettled(SOURCES.map(async (s) => {
    const body = await fetchText(s.url);
    if (s.kind === 'text') {
      for (const line of body.split('\n')) {
        const m = line.trim().match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/);
        if (m) add(m[1], m[2], false, s.name);
      }
    } else if (s.kind === 'soljson') {
      const j = JSON.parse(body);
      for (const p of (j && j.proxies) || []) {
        add(p.ip, p.port, p.protocol === 'https', s.name, p.uptime);
      }
    } else if (s.kind === 'seomods') {
      const rows = body.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
      for (const row of rows) {
        const m = row.match(/(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})/);
        const proto = row.match(/\b(HTTPS?|SOCKS[45])\b/);
        if (m && proto && /^HTTPS?$/.test(proto[1])) add(m[1], m[2], proto[1] === 'HTTPS', s.name);
      }
    }
    return s.name;
  }));
  const failed = results
    .map((r, i) => ({ r, name: SOURCES[i].name }))
    .filter(({ r }) => r.status === 'rejected')
    .map(({ r, name }) => name + ': ' + (r.reason && r.reason.message));
  return { proxies: out, failed };
}

// Read an HTTP response off a TLS socket: resolve once a positive marker
// is seen, 64 KB is collected, or the read budget expires.
function readHttpResponse(sock, budgetMs) {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0);
    let done = false;
    const timer = setTimeout(() => finish(), budgetMs);
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.removeListener('data', onData);
      sock.removeListener('end', onEnd);
      sock.removeListener('error', onErr);
      resolve(buf.toString('utf8', 0, buf.length));
    };
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length > 65536) return finish();
      const text = buf.toString('utf8').toLowerCase();
      if (POSITIVE_MARKERS.some((m) => text.includes(m))) return finish();
    };
    const onEnd = () => finish();
    const onErr = () => finish();
    sock.on('data', onData);
    sock.once('end', onEnd);
    sock.once('error', onErr);
  });
}

function looksLikeSite(raw) {
  const head = raw.split('\r\n')[0] || '';
  if (!/^HTTP\/[\d.]+ 200/.test(head)) return false;
  const body = (raw.split('\r\n\r\n').slice(1).join('\r\n\r\n') || '').toLowerCase();
  if (NEGATIVE_MARKERS.some((m) => body.includes(m))) return false;
  return POSITIVE_MARKERS.some((m) => body.includes(m));
}

// TLS-wrap a socket to the *proxy itself* (HTTPS proxies present
// self-signed certs — the proxy is untrusted by design, so its cert is
// NOT validated; the site's TLS inside the tunnel still is).
function tlsWrapProxy(socket, servername) {
  return new Promise((resolve, reject) => {
    // No SNI for IP hosts (Node warns DEP0123 "Setting the TLS
    // ServerName to an IP address is not permitted" otherwise).
    const opts = { socket, rejectUnauthorized: false };
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(servername || '')) opts.servername = servername;
    const ts = tls.connect(opts);
    ts.once('secureConnect', () => resolve(ts));
    ts.once('error', reject);
  });
}

function tlsToSite(socket) {
  return new Promise((resolve, reject) => {
    const ts = tls.connect({ socket, servername: TARGET_HOST, rejectUnauthorized: true });
    ts.once('secureConnect', () => resolve(ts));
    ts.once('error', reject);
  });
}

// One check attempt in the given mode ('http' = plain CONNECT to the
// proxy, 'tls' = TLS-wrapped CONNECT). Opens a TLS tunnel to the site
// (cert validated) and returns the socket. Throws on any failure (dead
// proxy, refused CONNECT, bad cert).
async function tunnelToSite(candidate, mode) {
  const eg = egressProxy();
  let sock = null;
  let tun = null;
  try {
    sock = eg ? net.connect(eg.port, eg.host) : net.connect(candidate.port, candidate.host);
    sock.on('error', () => {});
    await withTimeout(onceConnected(sock), CHECK_TIMEOUT_MS, 'egress connect');
    let rest = Buffer.alloc(0);
    if (eg) rest = await withTimeout(issueConnect(sock, candidate.host, candidate.port, eg.auth), CHECK_TIMEOUT_MS, 'egress CONNECT to proxy');
    tun = sock;
    if (mode === 'tls') {
      if (rest && rest.length) throw new Error('unexpected bytes before TLS proxy handshake');
      tun = await withTimeout(tlsWrapProxy(sock, candidate.host), CHECK_TLS_RETRY_MS, 'TLS to proxy');
    }
    await withTimeout(issueConnect(tun, TARGET_HOST, TARGET_PORT, null), mode === 'tls' ? CHECK_TLS_RETRY_MS : CHECK_TIMEOUT_MS, 'proxy CONNECT to site');
    const site = await withTimeout(tlsToSite(tun), CHECK_TIMEOUT_MS, 'TLS to site');
    return { site, sock, tun };
  } catch (e) {
    try { if (tun && tun !== sock) tun.destroy(); } catch (_) {}
    try { if (sock) sock.destroy(); } catch (_) {}
    throw e;
  }
}

function destroyTunnel(t) {
  try { if (t && t.site) t.site.destroy(); } catch (_) {}
  try { if (t && t.tun && t.tun !== t.sock) t.tun.destroy(); } catch (_) {}
  try { if (t && t.sock) t.sock.destroy(); } catch (_) {}
}

// GET / must return the real landing page (200 + markers, no block page).
async function checkLandingPage(candidate, mode) {
  const t = await tunnelToSite(candidate, mode);
  try {
    t.site.write(`GET / HTTP/1.1\r\nHost: ${TARGET_HOST}\r\nUser-Agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36\r\nAccept: text/html\r\nConnection: close\r\n\r\n`);
    const raw = await readHttpResponse(t.site, 5000);
    if (!looksLikeSite(raw)) throw new Error('not the real site (status/content mismatch)');
  } finally {
    destroyTunnel(t);
  }
}

// Decode a chunked HTTP body (the site answers Transfer-Encoding:
// chunked — a raw JSON.parse on it fails on the hex size prefix, which
// is why the first version of this check rejected every proxy).
// Returns the decoded body, or the input unchanged if it is not chunked.
function dechunk(body) {
  if (!/^[0-9a-fA-F]+\r\n/.test(body)) return body;
  let out = '';
  let rest = body;
  for (let i = 0; i < 50; i++) {
    const m = rest.match(/^([0-9a-fA-F]+)(?:;[^\r]*)?\r\n/);
    if (!m) break;
    const size = parseInt(m[1], 16);
    const chunk = rest.slice(m[0].length, m[0].length + size);
    out += chunk;
    rest = rest.slice(m[0].length + size);
    if (rest.startsWith('\r\n')) rest = rest.slice(2);
    if (size === 0) break;
  }
  return out || body;
}
// needs first, and Cloudflare guards the API path more strictly than the
// landing page — a proxy can serve GET / yet be blocked/rate-limited on
// the API, so checking only GET / is not enough. (Note: even this does
// not predict the register endpoint — POST /api/users/register can still
// 429 on a shared public IP while /api/users works. A register 429 is a
// job-level retry-through-another-proxy case, not a pool-check case.)
async function checkApiUsers(candidate, mode) {
  const t = await tunnelToSite(candidate, mode);
  try {
    const body = JSON.stringify({ ipInfo: { status: 'success', country: 'India', countryCode: 'IN' } });
    t.site.write(`POST /api/users HTTP/1.1\r\nHost: ${TARGET_HOST}\r\nContent-Type: application/json\r\nAccept: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    const raw = await readHttpResponse(t.site, 5000);
    const head = raw.split('\r\n')[0] || '';
    if (!/^HTTP\/[\d.]+ 200/.test(head)) throw new Error('POST /api/users status: ' + head);
    const respBody = dechunk((raw.split('\r\n\r\n').slice(1).join('\r\n\r\n') || '').trim());
    let j = null;
    try { j = JSON.parse(respBody); } catch (_) { /* garbled */ }
    if (!j || !j.resp) throw new Error('POST /api/users: no resp envelope');
    const inner = JSON.parse(Buffer.from(j.resp, 'base64').toString('utf8'));
    if (!inner.userKey || !inner.dataKey) throw new Error('POST /api/users: no session keys');
  } finally {
    destroyTunnel(t);
  }
}

// One check attempt in the given mode: landing page AND session-keys API
// must both work. Returns {ms} on success, throws on any failure.
async function checkOnce(candidate, mode) {
  const started = Date.now();
  await checkLandingPage(candidate, mode);
  await checkApiUsers(candidate, mode);
  return { ms: Date.now() - started };
}

// Check one proxy: plain HTTP CONNECT first (most lists mislabel the
// protocol — e.g. 20.235.56.94:8080 is listed HTTPS but works plain). If
// plain fails and the source hinted TLS (or plain failed fast), retry
// TLS-wrapped. Returns {host, port, tls, ms, source} or null.
async function checkProxy(candidate) {
  const started = Date.now();
  try {
    const r = await checkOnce(candidate, 'http');
    return { host: candidate.host, port: candidate.port, tls: false, ms: r.ms, source: candidate.source || 'list' };
  } catch (e) {
    const plainFailedFast = Date.now() - started < 4000;
    if (!candidate.tls && !plainFailedFast) return null;
    try {
      const r = await checkOnce(candidate, 'tls');
      return { host: candidate.host, port: candidate.port, tls: true, ms: r.ms, source: candidate.source || 'list' };
    } catch (_) {
      return null;
    }
  }
}

// ---- geo lookup (diagnostics only; no state filter) ----
// Geo-lookup via ip-api.com, cached on disk by IP so each IP is looked
// up once. Used only for logging/diagnostics — the state filter was
// removed 2026-12-10 ~18:00 IST (user decision: all Indian states).
let geoCache = null;
function loadGeoCache() {
  if (geoCache) return geoCache;
  try {
    const j = JSON.parse(fs.readFileSync(GEO_CACHE_FILE, 'utf8'));
    geoCache = (j && typeof j === 'object') ? j : {};
  } catch (_) { geoCache = {}; }
  return geoCache;
}
function saveGeoCache() {
  try {
    fs.mkdirSync(path.dirname(GEO_CACHE_FILE), { recursive: true });
    fs.writeFileSync(GEO_CACHE_FILE, JSON.stringify(geoCache || {}, null, 2));
  } catch (_) {}
}
async function getProxyState(host) {
  const cache = loadGeoCache();
  if (cache[host] && cache[host].state) return cache[host].state;
  try {
    const body = await fetchText(`http://ip-api.com/json/${encodeURIComponent(host)}?fields=status,regionName`);
    const j = JSON.parse(body);
    const state = (j && j.status === 'success') ? (j.regionName || '') : '';
    cache[host] = { state, ts: Date.now() };
    saveGeoCache();
    return state;
  } catch (_) {
    return '';
  }
}
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---- pool file ----
function loadPool() {
  try {
    const j = JSON.parse(fs.readFileSync(POOL_FILE, 'utf8'));
    if (j && Array.isArray(j.proxies)) return { updatedAt: j.updatedAt || 0, proxies: j.proxies.filter((p) => p && p.host && p.port) };
  } catch (_) {}
  return { updatedAt: 0, proxies: [] };
}

function savePool(pool) {
  try {
    fs.mkdirSync(path.dirname(POOL_FILE), { recursive: true });
    fs.writeFileSync(POOL_FILE, JSON.stringify({ updatedAt: Date.now(), proxies: pool.proxies }, null, 2));
  } catch (_) {}
}

// Refresh: drop stale entries, fetch fresh candidates, check up to 20
// new ones (concurrency 5), merge the working ones into the pool.
let refreshing = false;
async function refreshPool(opts = {}) {
  if (refreshing) return { skipped: true };
  refreshing = true;
  try {
    const maxCheck = opts.maxCheck || MAX_CHECK_PER_ROUND;
    const now = Date.now();
    const pool = loadPool();
    pool.proxies = pool.proxies.filter((p) => now - (p.lastChecked || 0) < POOL_MAX_AGE_MS);
    const inPool = new Set(pool.proxies.map((p) => `${p.host}:${p.port}`));
    const { proxies: candidates, failed } = await fetchIndiaProxies();
    // Order matters: seeds first (proven before), then high-uptime
    // candidates (solproxy reports uptime), then a random sample — so a
    // round spends its check budget where working proxies are likeliest.
    const freshPool = candidates.filter((c) => !inPool.has(`${c.host}:${c.port}`));
    const seeds = SEED_PROXIES.filter((s) => !inPool.has(`${s.host}:${s.port}`));
    const rest = freshPool.filter((c) => !seeds.some((s) => s.host === c.host && s.port === c.port));
    const highUptime = rest.filter((c) => (c.uptime || 0) >= 90).sort((a, b) => (b.uptime || 0) - (a.uptime || 0));
    const others = shuffle(rest.filter((c) => (c.uptime || 0) < 90));
    // checkAll (CLI --all): check every fresh candidate this round — the
    // full India list (~950) — instead of the per-round sample budget.
    const ordered = [...seeds, ...highUptime, ...others];
    const fresh = opts.checkAll ? ordered : ordered.slice(0, maxCheck);
    // Check with limited concurrency.
    const working = [];
    let idx = 0;
    const workers = Array.from({ length: Math.min(CHECK_CONCURRENCY, fresh.length) }, async () => {
      while (idx < fresh.length) {
        const cand = fresh[idx++];
        const ok = await checkProxy(cand).catch(() => null);
        if (!ok) continue;
        working.push({ ...ok, lastChecked: Date.now() });
      }
    });
    await Promise.all(workers);
    for (const w of working) pool.proxies.push(w);
    // Merge with whatever is on disk NOW (another process — e.g. the live
    // bot's own auto-refresh — may have saved while we were checking).
    // Without this, the last writer silently drops the other's additions.
    const disk = loadPool();
    const merged = new Map();
    for (const p of [...disk.proxies, ...pool.proxies]) {
      const k = `${p.host}:${p.port}`;
      const cur = merged.get(k);
      if (!cur || (p.lastChecked || 0) > (cur.lastChecked || 0)) merged.set(k, p);
    }
    pool.proxies = [...merged.values()]
      .filter((p) => now - (p.lastChecked || 0) < POOL_MAX_AGE_MS)
      .sort((a, b) => (b.lastChecked || 0) - (a.lastChecked || 0))
      .slice(0, POOL_MAX_SIZE);
    savePool(pool);
    return {
      checked: fresh.length, working: working.length, added: working.length,
      poolSize: pool.proxies.length, candidates: candidates.length,
      failedSources: failed, pool: pool.proxies,
    };
  } finally {
    refreshing = false;
  }
}

// Round-robin pick (in-memory index; pool is read from disk each call).
let rrIndex = 0;
function getWorkingProxies(n) {
  const pool = loadPool();
  if (!pool.proxies.length) return [];
  const out = [];
  for (let i = 0; i < Math.min(n, pool.proxies.length); i++) {
    out.push(pool.proxies[(rrIndex + i) % pool.proxies.length]);
  }
  rrIndex = (rrIndex + out.length) % pool.proxies.length;
  return out;
}

function getWorkingProxy() {
  return getWorkingProxies(1)[0] || null;
}

// Remove a dead proxy from the pool immediately (called by the local
// proxy when a pool proxy fails mid-job).
function markDead(proxy) {
  if (!proxy || !proxy.host) return;
  const pool = loadPool();
  const before = pool.proxies.length;
  pool.proxies = pool.proxies.filter((p) => !(p.host === proxy.host && p.port === proxy.port));
  if (pool.proxies.length !== before) savePool(pool);
}

function getPoolStatus() {
  const pool = loadPool();
  return { count: pool.proxies.length, updatedAt: pool.updatedAt, proxies: pool.proxies };
}

let refreshTimer = null;
function startAutoRefresh(log) {
  const say = log || (() => {});
  const run = async () => {
    try {
      const s = await refreshPool();
      if (!s.skipped) {
        const failed = (s.failedSources && s.failedSources.length) ? ` failedSources=[${s.failedSources.join('; ')}]` : '';
        say(`proxy pool refresh: ${s.working}/${s.checked} new proxies work, pool size ${s.poolSize}${failed}`);
      }
    } catch (e) {
      say(`proxy pool refresh failed: ${(e && e.message) || e}`);
    }
  };
  run();
  if (!refreshTimer) {
    refreshTimer = setInterval(run, REFRESH_INTERVAL_MS);
    if (refreshTimer.unref) refreshTimer.unref();
  }
}

module.exports = {
  fetchIndiaProxies, checkProxy, refreshPool, getWorkingProxy,
  getWorkingProxies, markDead, getPoolStatus, startAutoRefresh,
  POOL_FILE, TARGET_HOST,
};

// CLI: node src/proxy-pool.js [--all] — refresh the pool and print the
// result. --all checks every fresh candidate from the India lists
// (full ~950) instead of the per-round sample budget.
if (require.main === module) {
  (async () => {
    const checkAll = process.argv.includes('--all');
    const s = await refreshPool({ checkAll });
    console.log(JSON.stringify(s, null, 2));
    process.exit(0);
  })().catch((e) => { console.error(e); process.exit(1); });
}
