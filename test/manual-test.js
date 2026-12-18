// Manual Account test (2026-12-17):
// mock Telegram + mock site (email -> OTP -> details), Email API set hai
// lekin manual me use NAHI hona chahiye. Galat email format aur galat
// OTP par dobara mauka milna chahiye, points sirf safal par katna chahiye.
// Manual privacy: details wale message chat se hatein, hisaab/admin
// khabar/website me email/username masked, DB me encrypted, password/
// OTP plain kahin nahi, issue message me sirf qisam + code.
// Chalao: node test/manual-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-manual-test-'));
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

let emailApiCalls = 0;
const received = {};
const page = (inner) => `<html><body>${inner}</body></html>`;
const otpPage = (email, err) => page(
  `<h1>Verify OTP</h1>${err ? `<div class="err">${err}</div>` : ''}` +
  `<p>Demo OTP: 123456</p>` +
  `<form method="POST" action="/manual/otp">` +
  `<input type="hidden" name="email" value="${email}">` +
  `<label>OTP <input type="text" name="otp" placeholder="OTP"></label>` +
  `<button type="submit">Verify</button></form>`);
const mockApi = http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const html = (body) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(body); };
  const u = new URL(req.url, 'http://127.0.0.1');
  const readForm = (cb) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => cb(Object.fromEntries(new URLSearchParams(body))));
  };
  if (req.method === 'POST' && u.pathname === '/v1/email/new') {
    emailApiCalls++;
    return send(200, { ok: true, email: 'api.wala@gmail.com' });
  }
  if (req.method === 'GET' && u.pathname === '/v1/email/code') {
    emailApiCalls++;
    return send(200, { ok: true, messages: [{ subject: 'code 123456', body: 'OTP 123456' }] });
  }
  if (u.pathname === '/manual' && req.method === 'GET') {
    return html(page(`<h1>Manual Signup</h1>
      <form method="POST" action="/manual/start">
        <label>Email <input type="email" name="email" placeholder="Email"></label>
        <button type="submit">Continue</button>
      </form>`));
  }
  if (u.pathname === '/manual/start' && req.method === 'POST') {
    return readForm((f) => { received.email = f.email; html(otpPage(f.email || '')); });
  }
  if (u.pathname === '/manual/otp' && req.method === 'POST') {
    return readForm((f) => {
      if (f.otp !== '123456') return html(otpPage(f.email || '', 'Galat OTP hai, dobara try karo'));
      received.otp = f.otp;
      html(page(`<h1>Your Details</h1>
        <form method="POST" action="/manual/finish">
          <input type="hidden" name="email" value="${f.email || ''}">
          <label>First Name <input type="text" name="first_name" placeholder="First Name"></label>
          <label>Last Name <input type="text" name="last_name" placeholder="Last Name"></label>
          <label>Username <input type="text" name="username" placeholder="Username"></label>
          <label>Password <input type="password" name="password" placeholder="Password"></label>
          <button type="submit">Sign up</button>
        </form>`));
    });
  }
  if (u.pathname === '/manual/finish' && req.method === 'POST') {
    return readForm((f) => {
      Object.assign(received, f);
      html(page('<h1>Account created successfully</h1><p>Welcome to Manual</p>'));
    });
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
  // Email API set hai — manual me phir bhi use nahi hona chahiye.
  config.set('EMAIL_API_BASE', `http://127.0.0.1:${apiPort}`);
  config.set('EMAIL_API_KEY', 'mock-email-key');
  db.upsertUser({ telegram_id: 111, username: 'admin', first_name: 'Admin' });
  db.upsertUser({ telegram_id: 222, username: 'user2', first_name: 'User' });
  db.getDb().prepare('UPDATE users SET gate_passed = 1').run();
  db.addPoints(222, 5);

  const site = createSites.addSite({ name: 'ManualSite', url: `http://127.0.0.1:${apiPort}/manual`, createdBy: 111 });
  createSites.saveFlow(site.id, {
    steps: [
      { fields: [{ kind: 'email', name: 'email', label: 'Email', source: 'auto_email' }], button: 'Continue', captcha: null, grid: false },
      { fields: [{ kind: 'otp', name: 'otp', label: 'OTP', source: 'email_code' }], button: 'Verify', captcha: null, grid: false },
      {
        fields: [
          { kind: 'name_first', name: 'first_name', label: 'First Name', source: 'auto_name' },
          { kind: 'name_last', name: 'last_name', label: 'Last Name', source: 'auto_name' },
          { kind: 'username', name: 'username', label: 'Username', source: 'auto_username' },
          { kind: 'password', name: 'password', label: 'Password', source: 'auto_password' },
        ],
        button: 'Sign up', captcha: null, grid: false,
      },
    ],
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
  const textsFrom = (i) => sent.slice(i).map((s) => String(s.body.text || s.body.caption || '') + '\n' + String(s.raw || '')).join('\n---\n');
  const waitNew = async (re, fromIdx, ms = 60000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (re.test(textsFrom(fromIdx))) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    return false;
  };
  const lastText = () => {
    const m = [...sent].reverse().find((s) => ['sendMessage', 'editMessageText', 'sendPhoto'].includes(s.method));
    return m ? String(m.body.text || m.body.caption || '') : '';
  };

  try {
    console.log('— Manual OFF par na dikhe —');
    check('Auto Create default OFF', createSites.autoCreateOn() === false);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('OFF par manual/mode choice nahi aaya', !/Manual Account Banao/.test(lastText()) && /band hai/.test(lastText()), lastText().slice(0, 120));
    createSites.setAutoCreateOn(true);

    console.log('— Manual pura flow (galat email + galat OTP par dobara) —');
    const ptsBefore = db.getPoints(222);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('mode choice: Ek + Bulk + Manual',
      /Ek Account/.test(lastText()) && /Bulk Account/.test(lastText()) && /Manual Account/.test(lastText()),
      lastText().slice(0, 250));
    await bot.handleUpdate(cb(222, `cr:manual:${site.id}`));
    check('manager tag poochha (skip bhi)', /Manager ka naam/.test(lastText()) && /skip/.test(lastText()));
    let mark = sent.length;
    await bot.handleUpdate(msg(222, 'Sita Manager'));
    check('email user se poochha', await waitNew(/Apna email bhejo/, mark));
    mark = sent.length;
    await bot.handleUpdate(msg(222, 'galat-email'));
    check('galat email format par dobara manga', await waitNew(/sahi email nahi/, mark));
    mark = sent.length;
    await bot.handleUpdate(msg(222, 'meri.apni@gmail.com'));
    check('OTP user se poochha', await waitNew(/OTP bhejo/, mark));
    mark = sent.length;
    await bot.handleUpdate(msg(222, '000000'));
    check('galat OTP par issue code aaya, site text nahi', await waitNew(/Issue: OTP galat ya expire ho gaya \(code: OTP-401\)/, mark), textsFrom(mark).slice(0, 500));
    const issueText = textsFrom(mark);
    check('issue message me site/URL/email/OTP plain nahi',
      !issueText.includes('ManualSite') && !issueText.includes('127.0.0.1') &&
      !issueText.includes('meri.apni@gmail.com') && !issueText.includes('000000') &&
      !issueText.includes('Galat OTP hai'), issueText.slice(0, 300));
    check('galat OTP ke baad OTP dobara manga', await waitNew(/OTP bhejo/, mark));
    mark = sent.length;
    await bot.handleUpdate(msg(222, '123456'));
    check('first name poochha', await waitNew(/first name bhejo/i, mark));
    mark = sent.length;
    await bot.handleUpdate(msg(222, 'Arbaz'));
    check('last name poochha', await waitNew(/last name bhejo/i, mark));
    mark = sent.length;
    await bot.handleUpdate(msg(222, 'Khan'));
    check('username poochha', await waitNew(/Apna username bhejo/, mark));
    mark = sent.length;
    await bot.handleUpdate(msg(222, 'arbaz.manual1'));
    check('password poochha', await waitNew(/Password bhejo/, mark));
    mark = sent.length;
    await bot.handleUpdate(msg(222, 'MeraPass123'));
    check('account ban gaya (Manual)', await waitNew(/Account ban gaya! \(✍️ Manual\)/, mark));
    await new Promise((r) => setTimeout(r, 600));
    const result = textsFrom(mark);
    check('result me site/naam/username/email',
      /ManualSite/.test(result) && /Arbaz Khan/.test(result) &&
      /arbaz\.manual1/.test(result) && /meri\.apni@gmail\.com/.test(result),
      result.slice(0, 400));
    check('result me password nahi dikha', !result.includes('MeraPass123'));
    check('site ko user ki hi details gayi (auto nahi)',
      received.email === 'meri.apni@gmail.com' && received.first_name === 'Arbaz' &&
      received.last_name === 'Khan' && received.username === 'arbaz.manual1' &&
      received.password === 'MeraPass123',
      JSON.stringify(received));
    check('Email API manual me use nahi hui', emailApiCalls === 0, `calls=${emailApiCalls}`);
    check('1 point kata safal par', db.getPoints(222) === ptsBefore - 1, `${ptsBefore} -> ${db.getPoints(222)}`);
    const runs = createSites.listRuns(10);
    check('hisaab: manual tag + manager + success, email/username masked',
      runs.length === 1 && runs[0].mode === 'manual' && runs[0].manager === 'Sita Manager' &&
      runs[0].status === 'success' && runs[0].username === 'a•••' &&
      runs[0].email === 'm•••@•••.com' && !('details_enc' in runs[0]),
      JSON.stringify(runs.map((r) => [r.mode, r.manager, r.status, r.username, r.email])));
    check('hisaab/DB me password nahi', !JSON.stringify(runs).includes('MeraPass123'));
    const rawRun = db.getDb().prepare('SELECT * FROM create_runs WHERE id = ?').get(runs[0].id);
    check('DB columns masked, details AES encrypted',
      rawRun.username === 'a•••' && rawRun.email === 'm•••@•••.com' &&
      /^v1:/.test(rawRun.details_enc || '') &&
      !rawRun.details_enc.includes('arbaz.manual1') &&
      !rawRun.details_enc.includes('meri.apni@gmail.com'));
    const mine = createSites.listRunsForUser(222, 10);
    const other = createSites.listRunsForUser(333, 10);
    check('poori manual details sirf usi user ke hisaab me',
      mine.length === 1 && mine[0].username === 'arbaz.manual1' &&
      mine[0].email === 'meri.apni@gmail.com' && mine[0].name === 'Arbaz Khan' &&
      other.length === 0 && !('details_enc' in mine[0]));
    const dbBytes = Buffer.concat(['formfill.db', 'formfill.db-wal']
      .map((f) => { try { return fs.readFileSync(path.join(tmp, f)); } catch (_) { return Buffer.alloc(0); } }));
    check('DB file me manual details plain nahi',
      !dbBytes.includes(Buffer.from('meri.apni@gmail.com')) &&
      !dbBytes.includes(Buffer.from('arbaz.manual1')) &&
      !dbBytes.includes(Buffer.from('MeraPass123')) &&
      !dbBytes.includes(Buffer.from('Arbaz Khan')));
    check('details wale saare message chat se hate',
      sent.filter((s) => s.method === 'deleteMessage').length >= 9,
      `delete=${sent.filter((s) => s.method === 'deleteMessage').length}`);
    const adminTexts = sent.filter((s) => String(s.body.chat_id) === '111')
      .map((s) => String(s.body.text || s.body.caption || '')).join('\n');
    check('admin ko manual ki khabar masked gayi',
      /Manual Create/.test(adminTexts) && adminTexts.includes('@a•••') &&
      adminTexts.includes('m•••@•••.com') &&
      !adminTexts.includes('arbaz.manual1') &&
      !adminTexts.includes('meri.apni@gmail.com') &&
      !adminTexts.includes('MeraPass123'), adminTexts.slice(-300));
    check('screenshot sirf account banane wale user ko, admin ko nahi',
      sent.some((s) => s.method === 'sendPhoto' && s.raw.includes('name="chat_id"\r\n\r\n222')) &&
      !sent.some((s) => s.method === 'sendPhoto' && s.raw.includes('name="chat_id"\r\n\r\n111')));

    console.log('— Admin hisaab me manual tag —');
    await bot.handleUpdate(cb(111, 'cradm:runs'));
    check('hisaab me ✍️ Manual + manager + masked details dikha',
      /✍️ Manual/.test(lastText()) && /Sita Manager/.test(lastText()) &&
      lastText().includes('@a•••') && lastText().includes('m•••@•••.com') &&
      !lastText().includes('arbaz.manual1') && !lastText().includes('meri.apni@gmail.com'),
      lastText().slice(0, 250));

    console.log('— Manual beech me rokna —');
    const ptsStop = db.getPoints(222);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    await bot.handleUpdate(cb(222, `cr:manual:${site.id}`));
    mark = sent.length;
    await bot.handleUpdate(msg(222, 'skip'));
    check('dusre run me email poochha', await waitNew(/Apna email bhejo/, mark));
    // dusra run usi user ka beech me na chale
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    await bot.handleUpdate(cb(222, `cr:manual:${site.id}`));
    check('chal rahe manual ke beech dusra nahi chala', /pehle se chal raha/.test(lastText()), lastText().slice(0, 150));
    mark = sent.length;
    await bot.handleUpdate(cb(222, 'cr:manualstop'));
    check('manual roka gaya', await waitNew(/Manual run rok diya/, mark));
    await new Promise((r) => setTimeout(r, 800));
    check('rokne par point nahi kata', db.getPoints(222) === ptsStop, `${ptsStop} -> ${db.getPoints(222)}`);
    const runs2 = createSites.listRuns(10);
    check('roka run hisaab me failed + manual',
      runs2[0].mode === 'manual' && runs2[0].status === 'failed' && !runs2[0].manager,
      JSON.stringify(runs2.map((r) => [r.mode, r.status, r.manager])));

    console.log('— License niyam manual par —');
    license.setLicenseRequired(true);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('license ON: bina license manual rukta hai', /license/i.test(lastText()));
    license.setLicenseRequired(false);

    console.log('— Website hisaab —');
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
    check('website hisaab me manual mode + manager, details masked',
      d.ok && d.runs.some((x) => x.mode === 'manual' && x.manager === 'Sita Manager' &&
        x.username === 'a•••' && x.email === 'm•••@•••.com') &&
      !JSON.stringify(d).includes('arbaz.manual1') &&
      !JSON.stringify(d).includes('meri.apni@gmail.com') &&
      !JSON.stringify(d).includes('MeraPass123') &&
      !JSON.stringify(d).includes('details_enc'),
      JSON.stringify((d.runs || []).map((x) => [x.mode, x.manager, x.username, x.email])));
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
