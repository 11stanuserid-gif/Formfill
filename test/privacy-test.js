// Privacy Encryption test (2026-12-17):
// site naam/link/flow DB me encrypted, passphrase set/unlock/lock/badlo,
// Privacy ON par admin/website/hisaab/log masked, dusre user ki details
// na dikhen, restart par locked.
// Chalao: node test/privacy-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-privacy-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_TELEGRAM_ID = '111';
process.env.ADMIN_PASSWORD = 'testpass123';
delete process.env.BOT_TOKEN;
process.env.CREATE_GOTO_TIMEOUT_MS = '8000';
process.env.CREATE_SETTLE_MS = '1500';
process.env.CREATE_RETRY_DELAY_MS = '200';
process.env.CREATE_FLAP_RETRY_MS = '100';
process.env.CREATE_FLAP_WAIT_MS = '100';
process.env.CREATE_FLAP_ROUND_MS = '100';
process.env.CREATE_FORM_WAIT_MS = '4000';
process.env.CREATE_PROXY_ATTEMPTS = '2';
process.env.CREATE_REDIRECT_WAIT_MS = '12000';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
}

const SECRET_NAME = 'GuptSiteXYZ';
const SECRET_PATH = '/gupt-signup-xyz';
const OLD_PLAIN_NAME = 'PuraniPlainSiteABC';
const PASS1 = 'mera-gupt-passphrase-1';
const PASS2 = 'naya-gupt-passphrase-2';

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
    return send(200, { ok: true, email: `privacy.test.${++emailSeq}@gmail.com` });
  }
  if (req.method === 'GET' && u.pathname === '/v1/email/code') {
    return send(200, { ok: true, messages: [{ subject: 'code 654321', body: 'OTP 654321' }] });
  }
  if (u.pathname === SECRET_PATH && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(`<html><body><h1>Signup</h1>
      <form method="POST" action="${SECRET_PATH}">
        <label>Email <input type="email" name="email" placeholder="Email"></label>
        <label>Username <input type="text" name="username" placeholder="Username"></label>
        <label>Password <input type="password" name="password" placeholder="Password"></label>
        <button type="submit">Sign up</button>
      </form></body></html>`);
  }
  if (u.pathname === SECRET_PATH && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body><h1>Account created successfully</h1><p>Welcome</p></body></html>');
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
  db.getDb();
  // Purani plain site (privacy se pehle wali halat) — migration test.
  db.getDb().exec(`
    CREATE TABLE IF NOT EXISTS create_sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL, url TEXT NOT NULL, flow_json TEXT,
      active INTEGER NOT NULL DEFAULT 1, created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`);
  db.getDb().prepare('INSERT INTO create_sites (name, url, flow_json, created_by) VALUES (?, ?, ?, ?)')
    .run(OLD_PLAIN_NAME, `http://127.0.0.1:${apiPort}/purani-plain-path`,
      JSON.stringify({ steps: [{ fields: [], button: 'PuranaButtonXYZ' }] }), 111);

  const config = require('../src/config');
  const privacy = require('../src/privacy');
  const createSites = require('../src/create-sites');
  db.setSetting('required_channels', '[]');
  config.set('BROWSER_MODE', 'local');
  await require('./mock-proxy').startMockProxy(config);
  config.set('EMAIL_API_BASE', `http://127.0.0.1:${apiPort}`);
  config.set('EMAIL_API_KEY', 'mock-email-key');
  db.upsertUser({ telegram_id: 111, username: 'admin', first_name: 'Admin' });
  db.upsertUser({ telegram_id: 222, username: 'user2', first_name: 'User' });
  db.upsertUser({ telegram_id: 333, username: 'user3', first_name: 'Teesra' });
  db.getDb().prepare('UPDATE users SET gate_passed = 1').run();
  db.addPoints(222, 20);
  db.addPoints(333, 20);

  try {
    console.log('— Default halat —');
    check('Privacy Mode default OFF', privacy.privacyOn() === false);
    check('passphrase set nahi, phir bhi khula (purana vyavhaar)',
      privacy.passphraseSet() === false && privacy.isUnlocked() === true);
    check('passphrase bina Privacy ON nahi hota', privacy.setPrivacyOn(true).ok === false);

    console.log('— Purani plain site migration —');
    const migrated = createSites.listSites(false).find((s) => s.name === OLD_PLAIN_NAME);
    check('purani site details padh sakte hain (decrypt hokar)', Boolean(migrated && migrated.ready));
    const rawOld = db.getDb().prepare('SELECT * FROM create_sites WHERE id = ?').get(migrated.id);
    check('purani site DB me masked + encrypted, plain hata',
      rawOld.name === `Site-${migrated.id}` && rawOld.url === '•••' &&
      rawOld.flow_json === null && /^v1:/.test(rawOld.details_enc || ''));
    createSites.setSiteActive(migrated.id, false);

    console.log('— Nayi site encrypted save —');
    const site = createSites.addSite({
      name: SECRET_NAME, url: `http://127.0.0.1:${apiPort}${SECRET_PATH}`, createdBy: 111,
    });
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
    const raw = db.getDb().prepare('SELECT * FROM create_sites WHERE id = ?').get(site.id);
    check('DB row me masked naam/link, flow khaali, details encrypted',
      raw.name === `Site-${site.id}` && raw.url === '•••' &&
      raw.flow_json === null && /^v1:/.test(raw.details_enc || ''));
    check('unlock halat me asli details milti hain',
      createSites.getSite(site.id).name === SECRET_NAME &&
      createSites.getSite(site.id).url.includes(SECRET_PATH) &&
      createSites.getSite(site.id).ready === true);
    db.getDb().exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const dbBytes = fs.readFileSync(path.join(tmp, 'formfill.db')).toString('latin1');
    check('DB file me site naam/link/flow plain nahi hai',
      !dbBytes.includes(SECRET_NAME) && !dbBytes.includes('gupt-signup-xyz') &&
      !dbBytes.includes(OLD_PLAIN_NAME) && !dbBytes.includes('purani-plain-path') &&
      !dbBytes.includes('PuranaButtonXYZ'));

    console.log('— Bot handlers (mock Telegram) —');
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
        id: String(updId), from: { id: fromId, is_bot: false, first_name: 'Admin', username: 'u' + fromId },
        message: { message_id: 5, date: Math.floor(Date.now() / 1000), chat: { id: fromId, type: 'private' }, text: 'panel' },
        data,
      },
    });
    const texts = () => sent.map((s) => String(s.body.text || s.body.caption || '')).join('\n---\n');
    const lastText = () => {
      const m = [...sent].reverse().find((s) => ['sendMessage', 'editMessageText', 'sendPhoto'].includes(s.method));
      return m ? String(m.body.text || m.body.caption || '') : '';
    };
    const waitFor = async (re, ms = 60000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        if (re.test(texts())) return true;
        await new Promise((r) => setTimeout(r, 400));
      }
      return false;
    };

    console.log('— Passphrase set + Privacy ON (Telegram) —');
    await bot.handleUpdate(cb(111, 'cradm:privacy'));
    check('privacy panel khula, seema saaf likhi hai',
      /Privacy Encryption/.test(lastText()) && /poori guarantee nahi/.test(lastText()) &&
      /bhool gaye to site details wapas nahi/.test(lastText()), lastText().slice(0, 200));
    const sentBefore = sent.length;
    await bot.handleUpdate(cb(222, 'cradm:privacy'));
    check('non-admin ko privacy panel nahi milta',
      sent.slice(sentBefore).every((s) => !/Privacy Encryption/.test(String(s.body.text || ''))));
    await bot.handleUpdate(cb(111, 'cradm:privacyset'));
    check('passphrase manga, bhoolne ki chetaavni di', /bhool gaye to site details wapas nahi/.test(lastText()));
    sent.length = 0;
    await bot.handleUpdate(msg(111, PASS1));
    check('passphrase set ho gaya', /Passphrase set ho gaya/.test(texts()) && privacy.passphraseSet());
    check('passphrase wala message chat se hataya gaya',
      sent.some((s) => s.method === 'deleteMessage'));
    check('bot ke jawab me passphrase nahi aaya', !texts().includes(PASS1));
    check('plain local key settings se hat gayi',
      !db.getSetting('privacy_local_key', ''));
    await bot.handleUpdate(cb(111, 'cradm:privacytoggle'));
    check('Privacy Mode ON ho gaya', privacy.privacyOn() === true && /Privacy Mode ON/.test(texts()));

    console.log('— Privacy ON: admin ko masked —');
    sent.length = 0;
    await bot.handleUpdate(cb(111, 'cradm:sites'));
    check('admin sites list masked, naam/link nahi',
      lastText().includes(`Site-${site.id}`) && !lastText().includes(SECRET_NAME) &&
      !lastText().includes('gupt-signup'), lastText().slice(0, 300));
    await bot.handleUpdate(cb(111, `cradm:site:${site.id}`));
    check('admin site detail masked, link chhupa',
      !lastText().includes(SECRET_NAME) && !lastText().includes('gupt-signup') &&
      /chhupa hai/.test(lastText()), lastText().slice(0, 300));

    console.log('— User run: apni site ka naam dikhe, admin khabar masked —');
    createSites.setAutoCreateOn(true);
    sent.length = 0;
    const logLines = [];
    const origLog = console.log;
    console.log = (...a) => { logLines.push(a.join(' ')); };
    try {
      await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
      await bot.handleUpdate(cb(222, `cr:single:${site.id}`));
      await waitFor(/Account ban gaya/);
    } finally {
      console.log = origLog;
    }
    await new Promise((r) => setTimeout(r, 500));
    const userTexts = sent.filter((s) => Number(s.body.chat_id) === 222)
      .map((s) => String(s.body.text || s.body.caption || '')).join('\n');
    const adminTexts = sent.filter((s) => Number(s.body.chat_id) === 111)
      .map((s) => String(s.body.text || s.body.caption || '')).join('\n');
    check('user ka account bana, use apni site ka naam dikha',
      /Account ban gaya/.test(userTexts) && userTexts.includes(SECRET_NAME), userTexts.slice(-400));
    check('admin khabar me site naam masked',
      adminTexts.includes(`Site-${site.id}`) && !adminTexts.includes(SECRET_NAME), adminTexts.slice(-300));
    check('screenshot sirf account banane wale user ko, admin khabar me nahi',
      sent.some((s) => s.method === 'sendPhoto' && s.raw.includes('name="chat_id"\r\n\r\n222')) &&
      !sent.some((s) => s.method === 'sendPhoto' && s.raw.includes('name="chat_id"\r\n\r\n111')));
    check('log me site naam/link nahi gaya',
      !logLines.join('\n').includes(SECRET_NAME) && !logLines.join('\n').includes('gupt-signup'),
      logLines.join(' | ').slice(0, 300));

    console.log('— Privacy ON par admin ko screenshot bilkul nahi —');
    sent.length = 0;
    await bot.handleUpdate(msg(111, '🆕 Auto Create Account'));
    await bot.handleUpdate(cb(111, `cr:single:${site.id}`));
    await waitFor(/Account ban gaya/);
    await new Promise((r) => setTimeout(r, 500));
    check('admin run safal, lekin Privacy ON par screenshot nahi gaya',
      /Account ban gaya/.test(texts()) &&
      !sent.some((s) => s.method === 'sendPhoto' && s.raw.includes('name="chat_id"\r\n\r\n111')),
      texts().slice(-300));

    console.log('— Hisaab masked + user isolation —');
    const runs = createSites.listRuns(10);
    check('hisaab me site naam masked, link nahi',
      runs.length >= 1 && runs[0].site_name === `Site-${site.id}` && !runs[0].site_url);
    const mgr = createSites.managerReport(10);
    check('manager report me site naam masked',
      mgr.every((r) => !String(r.sites || '').includes(SECRET_NAME)));
    const mine = createSites.listRunsForUser(222, 10);
    const other = createSites.listRunsForUser(333, 10);
    check('user ka hisaab sirf usi ko (dusre user ke run nahi)',
      mine.length >= 1 && mine.every((r) => r.user_telegram_id === 222) && other.length === 0);
    const errRun = createSites.startRun(site.id, 222, { mode: 'single' });
    createSites.finishRun(errRun, {
      status: 'failed',
      error: `fail ${SECRET_NAME} http://127.0.0.1:${apiPort}${SECRET_PATH} par`,
    });
    const errRow = db.getDb().prepare('SELECT error FROM create_runs WHERE id = ?').get(errRun);
    check('hisaab error me site naam/link scrub hai',
      !errRow.error.includes(SECRET_NAME) && !errRow.error.includes('gupt-signup'), errRow.error);
    sent.length = 0;
    await bot.handleUpdate(cb(111, 'cradm:runs'));
    check('Telegram hisaab masked', !lastText().includes(SECRET_NAME) && lastText().includes(`Site-${site.id}`));

    console.log('— Lock: details band, run ruka —');
    await bot.handleUpdate(cb(111, 'cradm:privacylock'));
    check('lock ho gaya', privacy.isUnlocked() === false && /Lock ho gaya/.test(texts()));
    const lockedSite = createSites.getSite(site.id);
    check('locked site: masked naam, link •••, flow nahi',
      lockedSite.locked === true && lockedSite.name === `Site-${site.id}` &&
      lockedSite.url === '•••' && lockedSite.flow === null && lockedSite.ready === true);
    sent.length = 0;
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('locked me user run ruka, saaf message',
      /Privacy locked/.test(lastText()) && !/Ek Account Banao/.test(lastText()), lastText().slice(0, 200));
    let addThrew = false;
    try { createSites.addSite({ name: 'BandSite', url: 'https://example.com/signup', createdBy: 111 }); }
    catch (e) { addThrew = /locked/i.test(e.message); }
    check('locked me nayi site plain save nahi hoti (error)', addThrew);

    console.log('— Galat passphrase reject, sahi se unlock —');
    await bot.handleUpdate(cb(111, 'cradm:privacyunlock'));
    sent.length = 0;
    await bot.handleUpdate(msg(111, 'galat-passphrase-xyz'));
    check('galat passphrase reject, locked hi raha',
      /Galat passphrase/.test(texts()) && privacy.isUnlocked() === false);
    check('galat passphrase bhi chat se hataya, jawab me nahi',
      sent.some((s) => s.method === 'deleteMessage') && !texts().includes('galat-passphrase-xyz'));
    await bot.handleUpdate(msg(111, PASS1));
    check('sahi passphrase se unlock', /Unlock ho gaya/.test(texts()) && privacy.isUnlocked() === true);
    check('unlock ke baad asli details wapas',
      createSites.getSite(site.id).name === SECRET_NAME);

    console.log('— Passphrase badalna —');
    await bot.handleUpdate(cb(111, 'cradm:privacychange'));
    await bot.handleUpdate(msg(111, 'galat-purana-pass'));
    await bot.handleUpdate(msg(111, PASS2));
    check('purana galat ho to passphrase nahi badla', /Purana passphrase galat/.test(texts()));
    await bot.handleUpdate(cb(111, 'cradm:privacychange'));
    await bot.handleUpdate(msg(111, PASS1));
    sent.length = 0;
    await bot.handleUpdate(msg(111, PASS2));
    check('passphrase badal gaya, jawab me nahi aaya',
      /Passphrase badal gaya/.test(texts()) && !texts().includes(PASS2));
    privacy.lock();
    check('purana passphrase ab nahi chalta', privacy.unlock(PASS1).ok === false);
    check('naya passphrase chalta hai', privacy.unlock(PASS2).ok === true);

    console.log('— Restart par locked (alag process) —');
    privacy.lock();
    const childOut = execFileSync(process.execPath, ['-e', `
      const privacy = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'privacy'))});
      const createSites = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'create-sites'))});
      const s = createSites.getSite(${site.id});
      console.log(JSON.stringify({
        on: privacy.privacyOn(), set: privacy.passphraseSet(),
        unlocked: privacy.isUnlocked(), name: s.name, url: s.url,
        locked: s.locked, ready: s.ready,
      }));
    `], { env: { ...process.env, DATA_DIR: tmp }, encoding: 'utf8' });
    const child = JSON.parse(childOut.trim().split('\n').pop());
    check('restart ke baad locked + masked, ready yaad hai',
      child.on === true && child.set === true && child.unlocked === false &&
      child.name === `Site-${site.id}` && child.url === '•••' &&
      child.locked === true && child.ready === true, childOut.slice(0, 300));
    check('restart wale process ko bhi asli naam nahi mila', !childOut.includes(SECRET_NAME));
    privacy.unlock(PASS2);

    console.log('— Website parity —');
    const { createAdminApp } = require('../admin');
    const app = createAdminApp();
    const srv = app.listen(0, '127.0.0.1');
    await new Promise((r) => srv.on('listening', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    let r = await fetch(`${base}/api/create`);
    check('bina login website 401', r.status === 401);
    r = await fetch(`${base}/api/create/privacy`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'unlock', passphrase: PASS2 }),
    });
    check('bina login privacy unlock 401', r.status === 401);
    r = await fetch(`${base}/api/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'testpass123' }),
    });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    r = await fetch(`${base}/api/create`, { headers: { cookie } });
    let d = await r.json();
    const payloadText = JSON.stringify(d);
    check('website payload masked: naam/link/passphrase nahi',
      d.ok && d.privacy && d.privacy.on === true && d.privacy.passphraseSet === true &&
      d.sites.some((s) => s.id === site.id && s.name === `Site-${site.id}` && s.url === '•••') &&
      !payloadText.includes(SECRET_NAME) && !payloadText.includes('gupt-signup') &&
      !payloadText.includes(PASS2),
      payloadText.slice(0, 300));
    r = await fetch(`${base}/api/create/privacy`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ action: 'lock' }),
    });
    d = await r.json();
    check('website se lock', d.ok && d.privacy.unlocked === false);
    r = await fetch(`${base}/api/create/privacy`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ action: 'unlock', passphrase: 'galat-web-pass' }),
    });
    check('website galat passphrase reject', r.status === 400 && privacy.isUnlocked() === false);
    r = await fetch(`${base}/api/create/privacy`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ action: 'unlock', passphrase: PASS2 }),
    });
    d = await r.json();
    check('website sahi passphrase se unlock, jawab me passphrase nahi',
      d.ok && d.privacy.unlocked === true && !JSON.stringify(d).includes(PASS2));
    srv.close();

    console.log('— Privacy OFF par admin ko naam wapas, details encrypted hi —');
    privacy.setPrivacyOn(false);
    check('OFF par admin hisaab me asli naam',
      createSites.listRuns(5)[0].site_name === SECRET_NAME);
    const raw2 = db.getDb().prepare('SELECT * FROM create_sites WHERE id = ?').get(site.id);
    check('OFF par bhi DB me encrypted hi hai',
      raw2.name === `Site-${site.id}` && raw2.url === '•••' && /^v1:/.test(raw2.details_enc || ''));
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
