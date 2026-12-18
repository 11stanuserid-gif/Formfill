// Bot mara na rahe test (2026-12-18): lambe setup handler par Telegraf ka
// 90s handlerTimeout polling band kar deta tha. Ye test pakka karta hai:
// 1) handlerTimeout Infinity hai, 2) handler error polling nahi maarta aur
// log me link nahi jata, 3) launch fail ho to khud dobara judta hai.
// Chalao: node test/bot-alive-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-alive-test-'));
process.env.ADMIN_TELEGRAM_ID = '111';
process.env.BOT_LAUNCH_RETRY_MS = '100';
delete process.env.BOT_TOKEN;

let getMeCalls = 0;
let getUpdatesCalls = 0;
const sent = [];
const tgMock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const method = req.url.split('/').pop();
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch (_) {}
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (method === 'getMe') {
      getMeCalls++;
      // Pehli 2 baar launch fail — bot ko khud dobara judna chahiye.
      if (getMeCalls <= 2) return send(500, { ok: false, error_code: 500, description: 'mock down' });
      return send(200, { ok: true, result: { id: 999, is_bot: true, first_name: 'TestBot', username: 'TestAliveBot' } });
    }
    if (method === 'getUpdates') {
      getUpdatesCalls++;
      // Thoda ruk kar jawab do taaki polling loop test ko ghumaye nahi.
      return setTimeout(() => send(200, { ok: true, result: [] }), 50);
    }
    if (method === 'sendMessage') sent.push(body);
    return send(200, { ok: true, result: true });
  });
});

(async () => {
  let n = 0;
  const ok = (c, m) => { assert(c, m); n++; console.log('ok', m); };
  await new Promise((r) => tgMock.listen(0, '127.0.0.1', r));
  process.env.TELEGRAM_API_ROOT = `http://127.0.0.1:${tgMock.address().port}`;
  const { createBot } = require('../bot');
  const bot = createBot('999:TESTTOKEN');

  ok(bot.options.handlerTimeout === Infinity, 'handlerTimeout Infinity (90s wala cap nahi)');

  // Handler error: handleError resolve kare, user ko message jaye, link log me na jaye.
  const logs = [];
  const origLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  let replied = '';
  try {
    await bot.handleError(
      new Error('boom https://secret.example/x fail'),
      { chat: { id: 111 }, reply: async (t) => { replied = t; } }
    );
  } finally { console.log = origLog; }
  ok(replied.includes('bot chalu hai'), 'handler error par user ko message');
  ok(!logs.join(' ').includes('secret.example'), 'error log me link nahi');

  // Launch retry: 2 fail ke baad khud juda, polling chalu.
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !(getMeCalls >= 3 && getUpdatesCalls >= 1)) {
    await new Promise((r) => setTimeout(r, 50));
  }
  ok(getMeCalls >= 3, `launch fail par dobara juda (getMe ${getMeCalls} baar)`);
  ok(getUpdatesCalls >= 1, 'polling chalu (getUpdates ho raha)');

  try { bot.stop('test done'); } catch (_) {}
  tgMock.close();
  console.log(`bot-alive ${n}/${n} PASS`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
