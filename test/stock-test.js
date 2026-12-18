// Ready Account Stock test (2026-12-17):
// mock Telegram + mock Email API + simple site. Admin stock bharta hai
// (bot bana kar + haath se), user stock se turant leta hai.
// Chalao: node test/stock-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stock-test-'));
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
const mockApi = http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const u = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'POST' && u.pathname === '/v1/email/new') {
    return send(200, { ok: true, email: `stock.test.${++emailSeq}@gmail.com` });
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
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body><h1>Account created successfully</h1><p>Welcome to Simple</p></body></html>');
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
  db.addPoints(222, 20);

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
    console.log('— OFF par stock na dikhe —');
    check('Auto Create default OFF', createSites.autoCreateOn() === false);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('OFF par Ready Stock nahi aaya', !/Ready Stock/.test(lastText()) && /band hai/.test(lastText()), lastText().slice(0, 120));
    createSites.setAutoCreateOn(true);

    console.log('— Stock khali: bana kar dun option —');
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('mode choice me Ready Stock (0)', /stock me 0 account hain/.test(lastText()), lastText().slice(0, 200));
    await bot.handleUpdate(cb(222, `cr:stock:${site.id}`));
    check('khali stock par bana-kar-dun option', /stock me abhi koi account nahi/.test(lastText()) && /abhi bana kar dun/.test(lastText()), lastText().slice(0, 200));

    console.log('— Admin stock bharna (bot bana kar 3) —');
    const adminPts = db.getPoints(111);
    await bot.handleUpdate(cb(111, 'cradm:stock'));
    check('admin stock screen: ginti 0', /Ready Stock/.test(lastText()) && /stock me 0 account/.test(lastText()), lastText().slice(0, 200));
    await bot.handleUpdate(cb(111, `cradm:stocksite:${site.id}`));
    check('site stock detail', /Stock me taiyaar: 0/.test(lastText()));
    await bot.handleUpdate(cb(111, `cradm:stockfill:${site.id}`));
    check('kitne bharun poochha', /Kitne account bana kar stock me rakhun/.test(lastText()));
    sent.length = 0;
    await bot.handleUpdate(msg(111, '3'));
    await waitFor(/Stock bhar gaya/);
    await new Promise((r) => setTimeout(r, 500));
    check('3 account stock me gaye', /3 account stock me gaye/.test(texts()) && createSites.stockCount(site.id) === 3, texts().slice(-400));
    check('admin points nahi kate', db.getPoints(111) === adminPts);
    check('bharne ke progress me password nahi', !/Password:/.test(texts()));
    const rawStock = db.getDb().prepare('SELECT * FROM create_stock').all();
    check('DB me password encrypted (plain nahi, v1 format)',
      rawStock.length === 3 && rawStock.every((r) => /^v1:/.test(r.password_enc) && r.password_enc.length > 30));
    check('hisaab me stockfill run, manager report me nahi',
      createSites.listRuns(10).filter((r) => r.mode === 'stockfill').length === 3 &&
      createSites.managerReport().length === 0);

    console.log('— Admin haath se dalna (2 account) —');
    await bot.handleUpdate(cb(111, `cradm:stockadd:${site.id}`));
    check('format bataya', /username \| email \| password/.test(lastText()));
    sent.length = 0;
    await bot.handleUpdate(msg(111,
      'haathwala1 | haath1@example.com | SecretPass1!\nhaathwala2 | haath2@example.com | SecretPass2!'));
    await new Promise((r) => setTimeout(r, 500));
    check('2 account stock me dal diye, kul 5', /2 account stock me dal diye/.test(texts()) && createSites.stockCount(site.id) === 5, texts().slice(-300));
    check('admin jawab me password nahi dikha', !texts().includes('SecretPass'));
    await bot.handleUpdate(cb(111, `cradm:stocklist:${site.id}`));
    check('admin list masked, password nahi', /Password: •+/.test(lastText()) && !lastText().includes('SecretPass'), lastText().slice(0, 300));

    console.log('— User stock se 2 leta hai (manager Rahul) —');
    const ptsBefore = db.getPoints(222);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('mode choice me Ready Stock (5)', /stock me 5 account hain/.test(lastText()));
    await bot.handleUpdate(cb(222, `cr:stock:${site.id}`));
    check('kitne chahiye poochha, stock 5 bataya', /Stock me 5 account/.test(lastText()) && /Kitne account chahiye/.test(lastText()));
    await bot.handleUpdate(msg(222, '2'));
    check('manager naam poochha', /Manager ka naam/.test(lastText()));
    await bot.handleUpdate(msg(222, 'Rahul Manager'));
    check('confirm aaya', /Ready Stock taiyaar/.test(lastText()) && /Rahul Manager/.test(lastText()));
    sent.length = 0;
    const t0 = Date.now();
    await bot.handleUpdate(cb(222, 'cr:stockgo'));
    await new Promise((r) => setTimeout(r, 800));
    const all1 = texts();
    check('turant mila (2 account, list+password)', /Ready Stock se mil gaya/.test(all1) && /2 account diye/.test(all1) && /Password:/.test(all1) && Date.now() - t0 < 5000, all1.slice(-500));
    const docs1 = sent.filter((s) => s.method === 'sendDocument');
    check('txt + csv file gayi', docs1.length === 2 && docs1.some((d) => d.raw.includes('.txt')) && docs1.some((d) => d.raw.includes('.csv')));
    check('points 2 kate', db.getPoints(222) === ptsBefore - 2);
    check('stock 3 bacha', createSites.stockCount(site.id) === 3);
    const given1 = createSites.stockGivenHistory(10);
    check('hisaab: 2 diye, manager Rahul', given1.length === 2 && given1.every((g) => g.given_manager === 'Rahul Manager' && g.given_to === 222));
    check('hisaab/report me password nahi',
      !JSON.stringify(given1).includes('SecretPass') &&
      !JSON.stringify(createSites.listRuns(20)).includes('SecretPass') &&
      !JSON.stringify(createSites.managerReport()).includes('SecretPass'));
    const firstUsernames = given1.map((g) => g.username).sort();

    console.log('— Bache 3 lena: diye hue dobara na milen —');
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    await bot.handleUpdate(cb(222, `cr:stock:${site.id}`));
    await bot.handleUpdate(cb(222, 'cr:stockcount:5'));
    await bot.handleUpdate(msg(222, 'Rahul Manager'));
    check('stock kam: sirf 3 bache bataya + bana-kar-dun option',
      /sirf 3 account bache/.test(lastText()) && /abhi bana kar dun/.test(lastText()), lastText().slice(0, 250));
    sent.length = 0;
    await bot.handleUpdate(cb(222, 'cr:stockfit'));
    await new Promise((r) => setTimeout(r, 800));
    check('stock se 3 mile, stock khali', /3 account diye/.test(texts()) && createSites.stockCount(site.id) === 0, texts().slice(-300));
    const givenAll = createSites.stockGivenHistory(10);
    const allUsernames = givenAll.map((g) => g.username);
    check('koi account dobara nahi mila', new Set(allUsernames).size === 5 &&
      firstUsernames.every((u) => allUsernames.filter((x) => x === u).length === 1),
      JSON.stringify(allUsernames));
    check('haath wale account bhi mile (password sahi)',
      texts().includes('SecretPass1!') || texts().includes('SecretPass2!') ||
      sent.some((s) => s.raw.includes('SecretPass')));
    const mgr = createSites.managerReport();
    check('manager report: Rahul ko 5 mile (stock samet)',
      mgr.some((m) => m.manager === 'Rahul Manager' && m.ok === 5), JSON.stringify(mgr));

    console.log('— Stock kam par abhi bana kar do (Bulk) —');
    createSites.addStock(site.id, { username: 'akela1', email: 'akela@example.com', password: 'AkelaPass1!', source: 'manual', createdBy: 111 });
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    await bot.handleUpdate(cb(222, `cr:stock:${site.id}`));
    await bot.handleUpdate(msg(222, '3'));
    await bot.handleUpdate(msg(222, 'Priya'));
    check('sirf 1 bacha bataya', /sirf 1 account bache/.test(lastText()), lastText().slice(0, 200));
    await bot.handleUpdate(cb(222, 'cr:stockmake'));
    check('bulk confirm aaya wahi count/manager', /Bulk taiyaar/.test(lastText()) && /Priya/.test(lastText()), lastText().slice(0, 200));
    sent.length = 0;
    await bot.handleUpdate(cb(222, 'cr:bulkgo'));
    await waitFor(/Bulk pura ho gaya/);
    check('bana kar 3 diye', /Safal: 3\/3/.test(texts()));
    check('stock wala akela account stock me hi raha', createSites.stockCount(site.id) === 1);

    console.log('— Points kam par stock —');
    createSites.addStock(site.id, { username: 'extra1', email: 'extra1@example.com', password: 'ExtraPass1!', source: 'manual', createdBy: 111 });
    createSites.addStock(site.id, { username: 'extra2', email: 'extra2@example.com', password: 'ExtraPass2!', source: 'manual', createdBy: 111 });
    db.addPoints(222, -(db.getPoints(222) - 1)); // sirf 1 point
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    await bot.handleUpdate(cb(222, `cr:stock:${site.id}`));
    await bot.handleUpdate(msg(222, '3'));
    await bot.handleUpdate(msg(222, 'skip'));
    check('points kam: 1 mil sakta bataya', /1 points hain/.test(lastText()) && /1 account mil sakte/.test(lastText()), lastText().slice(0, 250));
    sent.length = 0;
    await bot.handleUpdate(cb(222, 'cr:stockfit'));
    await new Promise((r) => setTimeout(r, 800));
    check('1 account mila, 1 point kata, stock 2 bacha',
      /1 account diye/.test(texts()) && db.getPoints(222) === 0 && createSites.stockCount(site.id) === 2, texts().slice(-300));

    console.log('— License niyam stock par —');
    db.addPoints(222, 5);
    license.setLicenseRequired(true);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('license ON: bina license stock rukta hai', /license/i.test(lastText()));
    license.setLicenseRequired(false);

    console.log('— Website parity —');
    const { createAdminApp } = require('../admin');
    const app = createAdminApp();
    const srv = app.listen(0, '127.0.0.1');
    await new Promise((r) => srv.on('listening', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    let r = await fetch(`${base}/api/create`);
    check('bina login website 401', r.status === 401);
    r = await fetch(`${base}/api/create/stock/add`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ site_id: site.id, accounts: 'webwala | web@example.com | WebPass1!' }),
    });
    check('bina login stock add 401', r.status === 401);
    r = await fetch(`${base}/api/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'testpass123' }),
    });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    r = await fetch(`${base}/api/create`, { headers: { cookie } });
    let d = await r.json();
    check('website stock ginti + list masked + hisaab',
      d.ok && d.stock && d.stock.counts.some((c) => c.site_id === site.id && c.available === 2) &&
      d.stock.list.length === 2 && d.stock.list.every((x) => x.password_masked && !x.password) &&
      d.stock.given.length >= 5 && !JSON.stringify(d.stock).includes('SecretPass') &&
      !JSON.stringify(d.stock).includes('ExtraPass'),
      JSON.stringify(d.stock && d.stock.counts));
    r = await fetch(`${base}/api/create/stock/add`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ site_id: site.id, accounts: 'webwala | web@example.com | WebPass1!\ngalatline' }),
    });
    d = await r.json();
    check('website se haath se dala (1 added, 1 skipped), password jawab me nahi',
      d.ok && d.added === 1 && d.skipped === 1 && createSites.stockCount(site.id) === 3 &&
      !JSON.stringify(d).includes('WebPass1!'));
    r = await fetch(`${base}/api/create/stock/clear`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ site_id: site.id }),
    });
    d = await r.json();
    check('website se stock saaf (3 mite, hisaab raha)',
      d.ok && d.removed === 3 && createSites.stockCount(site.id) === 0 &&
      createSites.stockGivenHistory(5).length >= 5);
    srv.close();

    console.log('— Telegram se stock saaf —');
    createSites.addStock(site.id, { username: 'saaf1', email: 'saaf@example.com', password: 'SaafPass1!', source: 'manual', createdBy: 111 });
    await bot.handleUpdate(cb(111, `cradm:stockclear:${site.id}`));
    check('saaf confirm aaya', /Stock saaf kar dun/.test(lastText()));
    await bot.handleUpdate(cb(111, `cradm:stockclearok:${site.id}`));
    check('stock saaf ho gaya', createSites.stockCount(site.id) === 0);
    await bot.handleUpdate(cb(111, 'cradm:stockgiven'));
    check('admin stock hisaab dikha, password nahi',
      /Stock Hisaab/.test(lastText()) && /Rahul Manager/.test(lastText()) && !lastText().includes('SecretPass'),
      lastText().slice(0, 300));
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
