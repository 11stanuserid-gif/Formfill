// Bulk Auto Create + Manager list test (2026-12-17):
// mock Telegram + mock Email API + simple site (dusra account fail).
// Chalao: node test/bulk-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-bulk-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_TELEGRAM_ID = '111';
process.env.ADMIN_PASSWORD = 'testpass123';
delete process.env.BOT_TOKEN;
process.env.CREATE_GOTO_TIMEOUT_MS = process.env.CREATE_GOTO_TIMEOUT_MS || '8000';
process.env.CREATE_SETTLE_MS = process.env.CREATE_SETTLE_MS || '1500';
process.env.CREATE_RETRY_DELAY_MS = '200';
process.env.CREATE_FLAP_RETRY_MS = '100';
process.env.CREATE_FLAP_WAIT_MS = '100';
process.env.CREATE_FLAP_ROUND_MS = '100';
process.env.CREATE_FORM_WAIT_MS = '4000';
process.env.CREATE_PROXY_ATTEMPTS = '2';
process.env.CREATE_REDIRECT_WAIT_MS = process.env.CREATE_REDIRECT_WAIT_MS || '12000';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
}

const sent = [];
const tgMock = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const method = req.url.split('/').pop();
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch (_) {}
    sent.push({ method, body, raw });
    let result = true;
    if (method === 'getMe') result = { id: 999, is_bot: true, first_name: 'TestBot', username: 'TestFormFillBot' };
    else if (method === 'getUpdates') result = [];
    else if (method === 'getChatMember') result = { status: 'member', user: { id: body.user_id } };
    else if (['sendMessage', 'editMessageText', 'sendPhoto', 'sendDocument'].includes(method)) {
      result = { message_id: sent.length, chat: { id: body.chat_id }, text: body.text || body.caption || '' };
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true, result }));
  });
});

let emailSeq = 0;
let postSeq = 0;
let slowMode = false;
const mockApi = http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const u = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'POST' && u.pathname === '/v1/email/new') {
    return send(200, { ok: true, email: `bulk.test.${++emailSeq}@gmail.com` });
  }
  if (req.method === 'GET' && u.pathname === '/v1/email/code') {
    return send(200, { ok: true, messages: [{ subject: 'code 654321', body: 'OTP 654321' }] });
  }
  if (u.pathname === '/simple' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(`<html><body><h1>Simple Signup</h1>
      <form method="POST" action="/simple">
        <label>Email <input type="email" name="email" placeholder="Email"></label>
        <label>Username <input type="text" name="username" placeholder="Username"></label>
        <label>Password <input type="password" name="password" placeholder="Password"></label>
        <button type="submit">Sign up</button>
      </form></body></html>`);
  }
  if (u.pathname === '/simple' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      postSeq++;
      const respond = () => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        if (postSeq === 2) {
          res.end('<html><body><h1>Error</h1><p>Something went wrong, try again later.</p></body></html>');
        } else {
          res.end('<html><body><h1>Account created successfully</h1><p>Welcome to Simple</p></body></html>');
        }
      };
      if (slowMode) setTimeout(respond, 2500); else respond();
    });
    return;
  }
  send(404, {});
});

async function main() {
  await new Promise((r) => tgMock.listen(0, '127.0.0.1', r));
  await new Promise((r) => mockApi.listen(0, '127.0.0.1', r));
  const apiPort = mockApi.address().port;
  process.env.TELEGRAM_API_ROOT = `http://127.0.0.1:${tgMock.address().port}`;

  const db = require('../src/db');
  const config = require('../src/config');
  const createSites = require('../src/create-sites');
  const license = require('../src/license');
  db.getDb();
  db.setSetting('required_channels', '[]');
  config.set('BROWSER_MODE', 'local');
  await require('./mock-proxy').startMockProxy(config);
  config.set('EMAIL_API_BASE', `http://127.0.0.1:${apiPort}`);
  config.set('EMAIL_API_KEY', 'mock-email-key');
  db.upsertUser({ telegram_id: 111, username: 'admin', first_name: 'Admin' });
  db.upsertUser({ telegram_id: 222, username: 'user2', first_name: 'User' });
  db.getDb().prepare('UPDATE users SET gate_passed = 1').run();
  db.addPoints(222, 10);

  const site = createSites.addSite({ name: 'Simple', url: `http://127.0.0.1:${apiPort}/simple`, createdBy: 111 });
  createSites.saveFlow(site.id, {
    steps: [{
      fields: [
        { kind: 'email', name: 'email', label: 'Email', source: 'auto_email' },
        { kind: 'username', name: 'username', label: 'Username', source: 'auto_username' },
        { kind: 'password', name: 'password', label: 'Password', source: 'auto_password' },
      ],
      button: 'Sign up', captcha: null, grid: false,
    }],
    savedAt: new Date().toISOString(),
  });

  const { createBot } = require('../bot');
  const bot = createBot('999:TESTTOKEN');
  await new Promise((r) => setTimeout(r, 800));
  let updId = 1;
  const msg = (fromId, text) => ({
    update_id: updId++,
    message: {
      message_id: updId, date: Math.floor(Date.now() / 1000), text,
      from: { id: fromId, is_bot: false, first_name: fromId === 111 ? 'Admin' : 'User', username: 'u' + fromId },
      chat: { id: fromId, type: 'private' },
      ...(text.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(/\s/)[0].length }] } : {}),
    },
  });
  const cb = (fromId, data) => ({
    update_id: updId++,
    callback_query: {
      id: String(updId), from: { id: fromId, is_bot: false, first_name: 'User', username: 'u' + fromId },
      message: { message_id: 5, date: Math.floor(Date.now() / 1000), chat: { id: fromId, type: 'private' }, text: 'panel' },
      data,
    },
  });
  const texts = () => sent.map((s) => String(s.body.text || s.body.caption || '')).join('\n---\n');
  const waitFor = async (re, ms = 120000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (re.test(texts())) return true;
      await new Promise((r) => setTimeout(r, 400));
    }
    return false;
  };
  const lastText = () => {
    const m = [...sent].reverse().find((s) => ['sendMessage', 'editMessageText', 'sendPhoto'].includes(s.method));
    return m ? String(m.body.text || m.body.caption || '') : '';
  };

  try {
    console.log('— Bulk OFF par na dikhe —');
    check('Auto Create default OFF', createSites.autoCreateOn() === false);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('OFF par bulk/mode choice nahi aaya', !/Bulk Account Banao/.test(lastText()) && /band hai/.test(lastText()), lastText().slice(0, 120));
    createSites.setAutoCreateOn(true);

    console.log('— Bulk 3 (beech me 1 fail) —');
    const ptsBefore = db.getPoints(222);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('mode choice: Ek + Bulk', /Ek Account/.test(lastText()) && /Bulk Account/.test(lastText()));
    await bot.handleUpdate(cb(222, `cr:bulk:${site.id}`));
    check('count poochha (5/10/20/50)', /Kitne account/.test(lastText()));
    await bot.handleUpdate(msg(222, '3'));
    check('manager naam poochha', /Manager ka naam/.test(lastText()));
    await bot.handleUpdate(msg(222, 'Rahul Manager'));
    check('confirm aaya manager ke saath', /Bulk taiyaar/.test(lastText()) && /Rahul Manager/.test(lastText()), lastText().slice(0, 200));
    sent.length = 0;
    await bot.handleUpdate(cb(222, 'cr:bulkgo'));
    await waitFor(/Bulk pura ho gaya/);
    await new Promise((r) => setTimeout(r, 800));
    const all = texts();
    check('progress dikha (x/3 ho gaya)', /\/3 ho gaya/.test(all));
    check('bulk pura: safal 2/3, fail 1', /Safal: 2\/3/.test(all) && /Fail: 1/.test(all), all.slice(-600));
    check('list message me username/email/password', /Account list/.test(all) && /@gmail\.com/.test(all) && /Password:/.test(all));
    const docs = sent.filter((s) => s.method === 'sendDocument');
    check('txt + csv file gayi', docs.length === 2 && docs.some((d) => d.raw.includes('.txt')) && docs.some((d) => d.raw.includes('.csv')),
      `docs=${docs.length}`);
    check('file me manager + account list', docs.some((d) => d.raw.includes('Rahul Manager') && d.raw.includes('@gmail.com')));
    check('points sirf safal par kate (2)', db.getPoints(222) === ptsBefore - 2, `${ptsBefore} -> ${db.getPoints(222)}`);
    const runs = createSites.listRuns(10);
    check('hisaab: 3 run, manager tag ke saath',
      runs.length === 3 && runs.every((r) => r.manager === 'Rahul Manager' && r.bulk_id),
      JSON.stringify(runs.map((r) => [r.status, r.manager])));
    check('hisaab me password nahi', !JSON.stringify(runs).includes('Password'));
    const mgr = createSites.managerReport();
    check('manager report: Rahul ko 2 mile',
      mgr.length === 1 && mgr[0].manager === 'Rahul Manager' && mgr[0].ok === 2 && mgr[0].failed === 1 && /Simple/.test(mgr[0].sites),
      JSON.stringify(mgr));

    console.log('— Admin manager report (Telegram) —');
    await bot.handleUpdate(cb(111, 'cradm:managers'));
    check('admin ko manager report dikha', /Manager Report/.test(lastText()) && /Rahul Manager/.test(lastText()) && /2 account mile/.test(lastText()),
      lastText().slice(0, 250));
    await bot.handleUpdate(cb(111, 'cradm:runs'));
    check('hisaab me manager tag dikha', /Rahul Manager/.test(lastText()));

    console.log('— Points kam: pehle bata de kitne ban sakte hain —');
    db.addPoints(222, -(db.getPoints(222) - 2)); // sirf 2 points bache
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    await bot.handleUpdate(cb(222, `cr:bulk:${site.id}`));
    await bot.handleUpdate(cb(222, 'cr:bulkcount:5'));
    await bot.handleUpdate(msg(222, 'Priya'));
    check('points kam par saaf bataya 2 ban sakte hain', /2 points hain/.test(lastText()) && /2 account ban sakte/.test(lastText()),
      lastText().slice(0, 200));
    const pts2 = db.getPoints(222);
    await bot.handleUpdate(cb(222, 'cr:bulkfit'));
    await waitFor(/Safal: 2\/2/);
    await new Promise((r) => setTimeout(r, 500));
    check('fit bulk: 2 bane, 2 point kate', /Safal: 2\/2/.test(texts()) && db.getPoints(222) === pts2 - 2);

    console.log('— License niyam bulk par —');
    db.addPoints(222, 5);
    license.setLicenseRequired(true);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('license ON: bina license bulk rukta hai', /license/i.test(lastText()));
    license.setLicenseRequired(false);

    console.log('— Bulk rokna —');
    slowMode = true;
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    await bot.handleUpdate(cb(222, `cr:bulk:${site.id}`));
    await bot.handleUpdate(msg(222, '5'));
    await bot.handleUpdate(msg(222, 'StopTest'));
    await bot.handleUpdate(cb(222, 'cr:bulkgo'));
    await new Promise((r) => setTimeout(r, 1200));
    // dusra bulk usi user ka na chale
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    await bot.handleUpdate(cb(222, `cr:bulk:${site.id}`));
    check('chal rahe bulk ke beech dusra bulk nahi chala', /pehle se chal raha/.test(lastText()), lastText().slice(0, 150));
    await bot.handleUpdate(cb(222, 'cr:bulkstop'));
    await waitFor(/Bulk roka gaya/);
    await new Promise((r) => setTimeout(r, 500));
    slowMode = false;
    check('bulk roka gaya, bani list mili', /Bulk roka gaya/.test(texts()) && /Safal: 1\/5/.test(texts()), texts().slice(-500));

    console.log('— Website manager report —');
    const { createAdminApp } = require('../admin');
    const app = createAdminApp();
    const srv = app.listen(0, '127.0.0.1');
    await new Promise((r) => srv.on('listening', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    let r = await fetch(`${base}/api/create`);
    check('bina login website 401', r.status === 401);
    r = await fetch(`${base}/api/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'testpass123' }),
    });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    r = await fetch(`${base}/api/create`, { headers: { cookie } });
    const d = await r.json();
    check('website par manager report + hisaab me manager',
      d.ok && Array.isArray(d.managers) && d.managers.some((m) => m.manager === 'Rahul Manager' && m.ok === 2) &&
      d.runs.some((x) => x.manager === 'Rahul Manager'),
      JSON.stringify(d.managers));
    srv.close();
    bot.stop('test done');
  } finally {
    tgMock.close();
    mockApi.close();
    try { await require('../src/chromium').closeSharedBrowser(); } catch (_) {}
  }

  console.log(`\n${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH:', e); process.exit(1); });
