// Polling-batch jad test (2026-12-18: setup me email bheja, koi
// response nahi — mock pass, asal fail).
// Jad: Telegraf polling ek batch ke saare handler khatm hone par hi
// agla getUpdates karta hai. Setup run handler me await hota tha,
// isliye email wala update Telegram par hi atka raha (pending=2),
// bot tak pahuncha hi nahi, run STOP-499 par mara.
// Fix: lambe run handler se alag (detached) chalte hain.
// Ye test asal Telegraf polling + mock Telegram API se napta hai:
// pehla update ask shuru kare (detached, jaise siteurl handler ab
// karta hai), dusra update email ho — ack aana chahiye. Saath me
// static guard: bot/create.js me `await runAndReport` kabhi na ho.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { Telegraf } = require('telegraf');
const { setupCreate } = require('../bot/create');

let n = 0;
const ok = (c, m) => { assert(c, m); n++; console.log('ok', m); };

// Static guard: handler me run await = polling band = jawab gayab
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'bot', 'create.js'), 'utf8');
  ok(!/await runAndReport/.test(src), 'bot/create.js me await runAndReport nahi hai');
  ok(!/await runBulk|await runStockFill/.test(src), 'bulk/stock run bhi handler me await nahi');
}

const sent = [];
let updateQueue = [];
let nextUpdateId = 1;
function textUpdate(id, text) {
  return { update_id: nextUpdateId++,
    message: { message_id: nextUpdateId, date: 0,
      from: { id, is_bot: false, first_name: 'T' },
      chat: { id, type: 'private' }, text } };
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const method = req.url.split('/').pop();
    let params = {};
    try { params = JSON.parse(body || '{}'); } catch (_) {}
    const reply = (result) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result }));
    };
    if (method === 'getMe') return reply({ id: 999, is_bot: true, first_name: 'Mock', username: 'mockbot' });
    if (method === 'deleteWebhook') return reply(true);
    if (method === 'getUpdates') {
      const batch = updateQueue; updateQueue = [];
      if (batch.length) return reply(batch);
      // khali batch thoda ruk kar, taaki loop garam na ho
      return setTimeout(() => reply([]), 50);
    }
    if (method === 'sendMessage') {
      sent.push(String(params.text || ''));
      return reply({ message_id: sent.length, date: 0,
        chat: { id: params.chat_id, type: 'private' }, text: params.text });
    }
    if (method === 'deleteMessage') return reply(true);
    return reply(true);
  });
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const bot = new Telegraf('123456:mock-token-for-test-only', {
    telegram: { apiRoot: `http://127.0.0.1:${port}` },
    handlerTimeout: Infinity,
  });
  bot.catch((e) => console.log('handler error:', e && e.message));
  const api = setupCreate(bot, {
    mainMenuKeyboard: () => ({}), isAdminUser: () => true,
  });
  // Setup shuru karne wala handler — asal siteurl handler jaisa:
  // run/ask detached, handler turant khatm.
  let answerP = null;
  bot.on('text', async (ctx, next) => {
    if ((ctx.message.text || '') !== '/go') return next();
    answerP = api.makeAsk(ctx)('Email bhejo:', { kind: 'email_or_mobile' });
    answerP.catch(() => {});
  });

  const launchP = bot.launch({ dropPendingUpdates: true }).catch(() => {});
  await new Promise((r) => setTimeout(r, 300));

  updateQueue.push(textUpdate(111, '/go'));
  // Sawaal jaane do
  for (let i = 0; i < 50 && !sent.some((t) => t.includes('Email bhejo')); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  ok(sent.some((t) => t.includes('Email bhejo')), 'polling se sawaal gaya, waiter laga');

  const t0 = Date.now();
  updateQueue.push(textUpdate(111, 'mock@example.com'));
  for (let i = 0; i < 50 && !sent.some((t) => t.includes('mil gaya')); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  const ackMs = Date.now() - t0;
  ok(sent.some((t) => t.includes('Email/number mil gaya')),
    `email update polling se aaya aur ack gaya (${ackMs}ms)`);
  const answer = await Promise.race([
    answerP, new Promise((_, rej) => setTimeout(() => rej(new Error('jawab atka')), 2000)),
  ]);
  ok(answer === 'mock@example.com', 'email engine tak pahuncha');
  ok(!sent.join(' ').includes('mock@example.com'), 'ack/sawaal me email value nahi');

  bot.stop('test done');
  server.close();
  await Promise.race([launchP, new Promise((r) => setTimeout(r, 1000))]);
  console.log(`polling-ask ${n}/${n} PASS`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e && e.message); process.exit(1); });
