'use strict';
// Mock Arkose proxy API test helper (2026-12-17, proxy-only niyam):
// Auto Create ab page DIRECT kabhi nahi kholta, sirf proxy se, har
// koshish naya session (naya IP). Tests is mock se verify karte hain:
// kaun se session aaye, har retry par naya session manga gaya ya nahi,
// aur site ko har request proxy header ke saath gayi (direct kabhi nahi).
const http = require('http');

/**
 * startMockProxy(config, opts) -> { sessions, requests, close }
 * opts.onProxy(payload, sessionIdx) -> {body,status,headers} | null
 *   sessionIdx = session pehli baar dikhne ka number (0,1,2...) —
 *   "pehle 2 IP par khali page, teesre par form" jaisi haalat ke liye.
 * opts.fallbackBase — /v1/proxy ke alawa request wahan bhej do
 *   (captcha/email mock API ek hi ARKOSE_BASE par ho to).
 */
async function startMockProxy(config, opts = {}) {
  const sessions = []; // pehli baar dikhne ke kram me session id
  const payloads = []; // {url,country,rotate,session,key} test ke liye
  const sessionIdx = new Map();
  let requests = 0;
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks);
      const sendJson = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (req.method !== 'POST' || !req.url.startsWith('/v1/proxy')) {
        if (opts.fallbackBase) {
          try {
            const r = await fetch(opts.fallbackBase + req.url, {
              method: req.method,
              headers: { 'content-type': req.headers['content-type'] || 'application/json' },
              body: ['GET', 'HEAD'].includes(req.method) ? undefined : raw,
            });
            const text = await r.text();
            res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json' });
            return res.end(text);
          } catch (_) { return sendJson(502, { error: 'mock fallback fail' }); }
        }
        return sendJson(404, { error: 'mock proxy: sirf /v1/proxy' });
      }
      requests++;
      let payload = {};
      try { payload = JSON.parse(raw.toString('utf8') || '{}'); } catch (_) {}
      payloads.push({ url: payload.url, country: payload.country, state: payload.state,
        rotate: payload.rotate, session: payload.session, timeout: payload.timeout,
        fallback_country: payload.fallback_country, fallback_after: payload.fallback_after,
        headerNames: Object.keys(payload.headers || {}).map((k) => k.toLowerCase()),
        key: req.headers['x-api-key'] || '' });
      const sid = payload.session || '(no-session)';
      if (!sessionIdx.has(sid)) {
        sessionIdx.set(sid, sessions.length);
        sessions.push(sid);
      }
      const idx = sessionIdx.get(sid);
      try {
        if (opts.onProxy) {
          const over = await opts.onProxy(payload, idx);
          if (over) {
            return sendJson(200, {
              body: over.body, status: over.status || 200,
              encoding: over.encoding || 'text',
              headers: over.headers || { 'content-type': 'text/html' },
              proxy_ip: `203.0.113.${10 + idx}`, country_fallback: false,
            });
          }
        }
        const headers = { ...(payload.headers || {}), 'x-mock-proxy': '1' };
        delete headers.host; delete headers['content-length'];
        let body;
        if (payload.files && payload.files.length) {
          const fd = new FormData();
          for (const [k, v] of Object.entries(payload.form || {})) fd.append(k, v);
          for (const f of payload.files) {
            fd.append(f.field,
              new Blob([Buffer.from(f.data_base64, 'base64')], { type: f.content_type }),
              f.filename);
          }
          body = fd;
          delete headers['content-type']; delete headers['Content-Type'];
        } else if (payload.form) {
          body = new URLSearchParams(payload.form).toString();
          headers['content-type'] = 'application/x-www-form-urlencoded';
        } else if (payload.body !== undefined) {
          body = payload.body;
        }
        const r = await fetch(payload.url, {
          method: payload.method || 'GET', headers,
          body: ['GET', 'HEAD'].includes(payload.method || 'GET') ? undefined : body,
          redirect: 'manual',
        });
        const text = await r.text();
        const respHeaders = {};
        r.headers.forEach((v, k) => {
          if (!['content-length', 'content-encoding', 'transfer-encoding', 'connection'].includes(k)) {
            respHeaders[k] = v;
          }
        });
        return sendJson(200, {
          body: text, status: r.status, headers: respHeaders,
          proxy_ip: `203.0.113.${10 + idx}`, country_fallback: false,
        });
      } catch (_) {
        return sendJson(502, { error: 'mock proxy fail' });
      }
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  config.set('ARKOSE_BASE', `http://127.0.0.1:${server.address().port}`);
  config.set('ARKOSE_PROXY_KEY', 'mock-proxy-key');
  return {
    sessions, payloads,
    get requests() { return requests; },
    close() {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}

module.exports = { startMockProxy };
