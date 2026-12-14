// Local CONNECT proxy: lets Chromium reach the internet through this VM's
// egress proxy, and (for selected hosts) through a residential proxy on top.
//
// Why it exists: Chromium cannot talk to the egress proxy directly — its
// CONNECT is rejected (ERR_TUNNEL_CONNECTION_FAILED / empty response),
// while curl and Node fetch work fine through the same proxy. So Chromium
// talks to this tiny proxy on localhost (which always works), and this
// proxy chains the connection through the egress proxy using plain Node
// sockets (which work).
//
// Chains:
//   normal host:     Chromium -> 127.0.0.1:PORT -> egress proxy -> internet
//   residential host: Chromium -> 127.0.0.1:PORT -> egress proxy
//                      -> residential proxy (RESIDENTIAL_PROXY_URL) -> site
//
// The residential hop is only used for hosts listed in RESIDENTIAL_HOSTS
// (comma-separated, e.g. golddropgolddhamaka.com) so the trial traffic
// (200 MB) is spent only where the egress IP is blocked (Cloudflare).
// Everything else keeps using the egress proxy directly.
//
// AUTO PROXY POOL (2026-12-10): for residential hosts the local proxy
// first tries a working free India proxy from src/proxy-pool.js (refreshed
// every 10 min, TLS-validated against the real site). If the pool is empty
// or every pool proxy fails, it falls back to the AeonProxy residential
// proxy (RESIDENTIAL_PROXY_URL). A pool proxy that fails mid-request is
// marked dead so the next job does not retry it.
const http = require('http');
const net = require('net');
const tls = require('tls');
const proxyPool = require('./proxy-pool');

const LISTEN_PORT = parseInt(process.env.LOCAL_PROXY_PORT || '18082', 10);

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

function residentialProxy() {
  return parseProxyUrl(process.env.RESIDENTIAL_PROXY_URL || '', 8080);
}

function residentialHosts() {
  return (process.env.RESIDENTIAL_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function hostMatchesResidential(host) {
  const h = (host || '').toLowerCase();
  return residentialHosts().some((suffix) => h === suffix || h.endsWith('.' + suffix));
}

// Wait for a socket to connect. Rejects on error.
function onceConnected(socket) {
  return new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
}

// Issue a CONNECT request on an already-open socket to a proxy.
// Resolves with any bytes that arrived after the proxy's response headers
// (usually empty). Rejects if the proxy refuses or the socket fails.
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
    const onErr = (e) => {
      if (done) return;
      done = true;
      cleanup();
      reject(e);
    };
    const onClose = () => {
      if (done) return;
      done = true;
      cleanup();
      reject(new Error('socket closed before CONNECT response'));
    };
    socket.on('data', onData);
    socket.once('error', onErr);
    socket.once('close', onClose);
  });
}

// Connect to the target through ONE proxy hop: egress -> hop -> target.
// hop: {host, port, auth, tls}. For a TLS proxy the socket to the hop is
// TLS-wrapped (the hop's own cert is NOT validated — it is an untrusted
// public proxy; the site's TLS inside the tunnel still is, by Chromium).
// Returns {socket, leftover}. Throws on any failure.
async function connectViaHop(eg, hop, targetHost, targetPort, onSocketError) {
  let sock = eg ? net.connect(eg.port, eg.host) : net.connect(hop.port, hop.host);
  if (onSocketError) sock.on('error', onSocketError);
  await onceConnected(sock);
  let rest = Buffer.alloc(0);
  if (eg) rest = await issueConnect(sock, hop.host, hop.port, eg.auth);
  let tun = sock;
  if (hop.tls) {
    if (rest && rest.length) throw new Error('unexpected bytes before TLS proxy handshake');
    tun = await new Promise((resolve, reject) => {
      // No SNI for IP hosts (Node warns DEP0123 otherwise).
      const opts = { socket: sock, rejectUnauthorized: false };
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(hop.host || '')) opts.servername = hop.host;
      const ts = tls.connect(opts);
      ts.once('secureConnect', () => resolve(ts));
      ts.once('error', reject);
    });
    if (onSocketError) tun.on('error', onSocketError);
  }
  const leftover = await issueConnect(tun, targetHost, targetPort, hop.auth);
  return { socket: tun, leftover };
}

// Start the proxy. Returns the server. Safe to call once at boot; if the
// port is already taken (another instance), the error is logged and the
// existing proxy is used.
// opts: { port, upstream, autoRefresh }
//  - port: listen port (default LISTEN_PORT / 18082).
//  - upstream: a FIXED upstream proxy {host, port, auth, tls} for this
//    instance (per-user proxy, 2026-12-10). When set, residential-host
//    traffic goes through that upstream only (via the egress proxy) —
//    the pool / AeonProxy fallback is skipped. The instance then serves
//    exactly one user's traffic.
//  - autoRefresh: false skips the pool auto-refresh (per-user instances
//    do not own the pool).
function start(log, opts) {
  const say = log || (() => {});
  const listenPort = (opts && opts.port) || LISTEN_PORT;
  const fixedUpstream = opts && opts.upstream;
  // Auto proxy pool refresh (every 10 min + once now). Opt out with
  // { autoRefresh: false } (used by one-off test harnesses that refresh
  // the pool themselves and must not fight the live bot over the file).
  if (!opts || opts.autoRefresh !== false) {
    try { proxyPool.startAutoRefresh(say); } catch (e) { say(`proxy pool auto-refresh failed to start: ${(e && e.message) || e}`); }
  }
  const server = http.createServer();
  // Plain HTTP (non-CONNECT) is not used by the engine (forms are https);
  // answer 501 rather than hanging.
  server.on('request', (_req, res) => { res.writeHead(501); res.end(); });
  server.on('connect', async (req, clientSocket, head) => {
    const [host, portStr] = (req.url || '').split(':');
    const targetPort = parseInt(portStr || '443', 10);
    if (!host) { clientSocket.end(); return; }
    const eg = egressProxy();
    const res = residentialProxy();
    const useRes = !!(res && hostMatchesResidential(host));
    clientSocket.on('error', () => {});
    let up = null;
    try {
      let leftover = Buffer.alloc(0);
      const onUpError = () => { try { clientSocket.destroy(); } catch (_) {} };
      if (useRes) {
        if (fixedUpstream) {
          // Per-user instance: this user's own proxy ONLY (never the
          // shared pool / AeonProxy, never another user's proxy).
          const r = await connectViaHop(eg, fixedUpstream, host, targetPort, onUpError);
          up = r.socket; leftover = r.leftover;
          say(`CONNECT ${host}:${targetPort} via user proxy ${fixedUpstream.host}:${fixedUpstream.port}`);
        } else {
        // AeonProxy FIRST (2026-12-10, user: "Aeonproxy lgao sabke liye"):
        // the 72-hour AeonProxy free tier (taken yesterday) is the real
        // proxy for everyone. Try it first for the form host; only if it
        // fails, fall back to free pool proxies. (Pool proxies can be
        // fake/MITM, so AeonProxy is the primary, not the fallback.)
        let connected = false;
        try {
          const r = await connectViaHop(eg, { host: res.host, port: res.port, auth: res.auth, tls: false }, host, targetPort, onUpError);
          up = r.socket; leftover = r.leftover; connected = true;
          say(`CONNECT ${host}:${targetPort} via AeonProxy ${res.host}:${res.port}`);
        } catch (e) {
          say(`AeonProxy failed (${(e && e.message || e).toString().split('\n')[0]}) — trying pool proxies`);
          if (up) { try { up.destroy(); } catch (_) {} up = null; }
        }
        if (!connected) {
          const poolTries = proxyPool.getWorkingProxies(3);
          for (const p of poolTries) {
            try {
              const r = await connectViaHop(eg, { host: p.host, port: p.port, auth: null, tls: !!p.tls }, host, targetPort, onUpError);
              up = r.socket; leftover = r.leftover; connected = true;
              say(`CONNECT ${host}:${targetPort} via pool proxy ${p.host}:${p.port}${p.tls ? ' (TLS)' : ''}`);
              break;
            } catch (e) {
              proxyPool.markDead(p);
              say(`pool proxy ${p.host}:${p.port} failed (${(e && e.message || e).toString().split('\n')[0]}) — marked dead, trying next`);
              if (up) { try { up.destroy(); } catch (_) {} up = null; }
            }
          }
        }
        if (!connected) {
          throw new Error('AeonProxy and all pool proxies failed for the form host');
        }
        }
      } else if (eg) {
        up = net.connect(eg.port, eg.host);
        up.on('error', onUpError);
        await onceConnected(up);
        leftover = await issueConnect(up, host, targetPort, eg.auth);
      } else {
        up = net.connect(targetPort, host);
        up.on('error', onUpError);
        await onceConnected(up);
      }
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) up.write(head);
      if (leftover && leftover.length) clientSocket.write(leftover);
      clientSocket.pipe(up);
      up.pipe(clientSocket);
      clientSocket.on('close', () => { try { up.destroy(); } catch (_) {} });
    } catch (e) {
      say(`CONNECT ${host}:${targetPort} failed (${useRes ? 'via residential proxy' : 'via egress proxy'}): ${(e && e.message) || e}`);
      try { clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch (_) {}
      if (up) { try { up.destroy(); } catch (_) {} }
    }
  });
  server.on('error', (e) => {
    if (e && e.code === 'EADDRINUSE') say(`local proxy port ${listenPort} already in use — using the existing one`);
    else say(`local proxy error: ${e && e.message}`);
  });
  server.listen(listenPort, '127.0.0.1', () => say(`local proxy listening on 127.0.0.1:${listenPort}`));
  return server;
}

module.exports = { start, LISTEN_PORT };
