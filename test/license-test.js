// License system test (2026-12-16): mock Telegram + temp DB + web API.
// Chalao: node test/license-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-license-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_TELEGRAM_ID = '111';
process.env.ADMIN_PASSWORD = 'testpass123';
delete process.env.BOT_TOKEN;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
}

// --- Mock Telegram server ---
const sent = []; // {method, body}
const mock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const method = req.url.split('/').pop();
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch (_) {}
    sent.push({ method, body });
    let result = true;
    if (method === 'getMe') result = { id: 999, is_bot: true, first_name: 'TestBot', username: 'TestFormFillBot' };
    else if (method === 'getUpdates') result = [];
    else if (method === 'getChatMember') result = { status: 'member', user: { id: body.user_id } };
    else if (method === 'sendMessage' || method === 'editMessageText') {
      result = { message_id: sent.length, chat: { id: body.chat_id }, text: body.text || '' };
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true, result }));
  });
});

async function main() {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.TELEGRAM_API_ROOT = `http://127.0.0.1:${mock.address().port}`;

  const db = require('../src/db');
  const license = require('../src/license');
  db.getDb();
  db.setSetting('required_channels', '[]'); // gate OFF test me
  db.upsertUser({ telegram_id: 111, username: 'admin', first_name: 'Admin' });
  db.upsertUser({ telegram_id: 222, username: 'user2', first_name: 'User' });
  db.upsertUser({ telegram_id: 333, username: 'user3', first_name: 'Teen' });

  console.log('— License module —');
  check('default License Required OFF hai', license.licenseRequired() === false);
  check('toggle OFF par bina license run nahi rukta', license.runBlocked(222).blocked === false);

  const bad = license.createLicense(0, 100);
  check('0 din ki key reject', bad.ok === false);
  const k1 = license.createLicense(30, 100);
  check('key bani FF- format me', k1.ok && /^FF-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(k1.key), k1.key);

  const before = db.getPoints(222);
  const r1 = license.redeemLicense(222, k1.key.toLowerCase());
  check('redeem ho gaya (chhoti akshar bhi chale)', r1.ok === true);
  check('points turant jude +100', db.getPoints(222) === before + 100);
  check('license valid hai', license.hasValidLicense(222) === true);
  check('expiry ~30 din baad', Math.abs(new Date(r1.until) - Date.now() - 30 * 864e5) < 60e3);

  const r2 = license.redeemLicense(333, k1.key);
  check('dobara redeem reject (used)', r2.ok === false && r2.reason === 'used');
  check('used key par points nahi jude', db.getPoints(333) === 3);

  const rBad = license.redeemLicense(333, 'FF-0000-0000-0000');
  check('galat key reject', rBad.ok === false && rBad.reason === 'not_found');
  check('galat key par points nahi jude', db.getPoints(333) === 3);

  // Validity extend: dusri key purani expiry ke aage judti hai
  const k2 = license.createLicense(10, 5);
  const r3 = license.redeemLicense(222, k2.key);
  check('dusri key se validity aage badhi (~40 din)', r3.ok && Math.abs(new Date(r3.until) - Date.now() - 40 * 864e5) < 60e3);

  // Revoke unused
  const k3 = license.createLicense(7, 50);
  const rv1 = license.revokeLicense(k3.key);
  check('unused key revoke ho gayi', rv1.ok === true);
  const r4 = license.redeemLicense(333, k3.key);
  check('revoked key redeem reject', r4.ok === false && r4.reason === 'revoked');
  check('revoked par points nahi jude', db.getPoints(333) === 3);
  check('dobara revoke par saaf jawab', license.revokeLicense(k3.key).reason === 'already_revoked');
  check('na-mili key revoke par saaf jawab', license.revokeLicense('FF-1111-1111-1111').reason === 'not_found');

  // Revoke used key: user ka license khatm, points bache
  const k4 = license.createLicense(30, 20);
  license.redeemLicense(333, k4.key);
  check('user3 ka license valid', license.hasValidLicense(333) === true);
  const pts333 = db.getPoints(333);
  const rv2 = license.revokeLicense(k4.key);
  check('used key revoke par license khatm', rv2.ok && rv2.userLicenseCleared === true && !license.hasValidLicense(333));
  check('revoke par points nahi kate', db.getPoints(333) === pts333);

  // Toggle ON: bina license rukega, license wala chalega, expired rukega
  license.setLicenseRequired(true);
  check('toggle ON: bina license run rukta hai', license.runBlocked(333).blocked === true);
  check('toggle ON: license wala run chalega', license.runBlocked(222).blocked === false);
  db.getDb().prepare('UPDATE users SET license_until = ? WHERE telegram_id = 333')
    .run(new Date(Date.now() - 864e5).toISOString());
  const exp = license.runBlocked(333);
  check('expired license par run rukta hai (reason expired)', exp.blocked === true && exp.reason === 'expired');
  check('expiry par points bache hain', db.getPoints(333) === pts333);
  license.setLicenseRequired(false);
  check('toggle OFF: expired wala bhi chalega', license.runBlocked(333).blocked === false);

  const list = license.listLicenses(20);
  check('list me saari keys + kisne use ki', list.length === 4 && list.some((k) => k.redeemed_by === 222 && k.redeemed_username === 'user2'));
  const stats = license.licenseStats();
  check('stats sahi hain', stats.total === 4 && stats.revoked === 2 && stats.activeUsers === 1, JSON.stringify(stats));

  console.log('— Bot handlers (mock Telegram) —');
  const { createBot } = require('../bot');
  const bot = createBot('999:TESTTOKEN');
  await new Promise((r) => setTimeout(r, 800)); // getMe + launch
  let updId = 1;
  const msg = (fromId, text, extra = {}) => ({
    update_id: updId++,
    message: {
      message_id: updId, date: Math.floor(Date.now() / 1000), text,
      from: { id: fromId, is_bot: false, first_name: fromId === 111 ? 'Admin' : 'User', username: 'u' + fromId },
      chat: { id: fromId, type: 'private' },
      ...(text.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(/\s/)[0].length }] } : {}),
      ...extra,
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
  const lastText = () => {
    const m = [...sent].reverse().find((s) => s.method === 'sendMessage' || s.method === 'editMessageText');
    return m ? String(m.body.text || '') : '';
  };

  // Admin: /admin -> License -> key banao
  await bot.handleUpdate(msg(111, '/admin'));
  check('admin menu me License button hai', sent.some((s) => JSON.stringify(s.body).includes('adm:license')));
  await bot.handleUpdate(cb(111, 'adm:license'));
  check('License section khula, toggle OFF dikha', /License Required: 🔴 OFF/.test(lastText()));
  await bot.handleUpdate(cb(111, 'adm:liccreate'));
  await bot.handleUpdate(msg(111, '30 100'));
  const keyMatch = lastText().match(/FF-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}/);
  check('admin ne Telegram se key banayi', Boolean(keyMatch), lastText().slice(0, 120));
  const botKey = keyMatch[0];

  // Non-admin admin panel nahi khol sakta
  const sentBefore = sent.length;
  await bot.handleUpdate(cb(222, 'adm:license'));
  check('non-admin ko admin panel nahi milta', sent.slice(sentBefore).every((s) => s.method === 'answerCallbackQuery' || !/License Required/.test(String(s.body.text || ''))));

  // User redeem: pehle /redeem phir key
  db.getDb().prepare('UPDATE users SET license_until = NULL, gate_passed = 1 WHERE telegram_id = 333').run();
  const ptsBefore = db.getPoints(333);
  await bot.handleUpdate(msg(333, '/redeem'));
  check('/redeem par key maangi', /license key/i.test(lastText()));
  await bot.handleUpdate(msg(333, botKey));
  check('key bhejte hi license lag gaya', /License lag gaya/.test(lastText()), lastText().slice(0, 120));
  check('bot redeem se points jude', db.getPoints(333) === ptsBefore + 100);
  await bot.handleUpdate(msg(333, `/redeem ${botKey}`));
  check('dobara redeem par used wala message', /already been used/i.test(lastText()));

  // Wallet me expiry
  await bot.handleUpdate(msg(333, '💰 Wallet'));
  check('Wallet me license expiry dikhti hai', /License valid till: \d{4}-\d{2}-\d{2}/.test(lastText()), lastText().slice(0, 200));

  // Toggle ON karke bina license wale ka number roko; admin exempt
  license.setLicenseRequired(true);
  db.upsertUser({ telegram_id: 444, username: 'nolic', first_name: 'NoLic' });
  db.getDb().prepare('UPDATE users SET gate_passed = 1 WHERE telegram_id = 444').run();
  await bot.handleUpdate(msg(444, '9876543210'));
  check('toggle ON: bina license number par license wala message', /license is required/i.test(lastText()), lastText().slice(0, 150));
  const ordersBefore = db.getDb().prepare('SELECT COUNT(*) c FROM orders').get().c;
  check('roka gaya run order nahi banata, point nahi katta', db.getDb().prepare('SELECT COUNT(*) c FROM orders').get().c === ordersBefore && db.getPoints(444) === 3);
  // Admin ka number license check se nahi rukta (job shuru hone ki koshish hogi;
  // engine asli site par jayega isliye sirf itna check karo ki license message nahi aaya)
  const sentMark = sent.length;
  const adminRun = bot.handleUpdate(msg(111, '9876543211')).catch(() => {});
  await new Promise((r) => setTimeout(r, 1500));
  const adminTexts = sent.slice(sentMark).map((s) => String(s.body.text || '')).join('\n');
  check('admin exempt hai (license message nahi aaya)', !/license is required/i.test(adminTexts));
  license.setLicenseRequired(false);
  bot.stop('test done');
  adminRun.catch(() => {});

  console.log('— Website panel API —');
  const { createAdminApp } = require('../admin');
  const app = createAdminApp();
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.on('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let r = await fetch(`${base}/api/licenses`);
  check('bina login website license API 401', r.status === 401);
  r = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'testpass123' }),
  });
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  check('website login ho gaya', r.status === 200 && Boolean(cookie));
  const H = { 'content-type': 'application/json', cookie };
  r = await fetch(`${base}/api/licenses`, { headers: H });
  let d = await r.json();
  check('website list + toggle OFF dikha', d.ok && d.required === false && Array.isArray(d.licenses) && d.licenses.length >= 5);
  r = await fetch(`${base}/api/licenses`, { method: 'POST', headers: H, body: JSON.stringify({ days: 15, points: 40 }) });
  d = await r.json();
  check('website se key bani', d.ok && /^FF-/.test(d.key));
  const webKey = d.key;
  r = await fetch(`${base}/api/licenses`, { method: 'POST', headers: H, body: JSON.stringify({ days: 0, points: 40 }) });
  check('website galat din reject', r.status === 400);
  r = await fetch(`${base}/api/licenses/revoke`, { method: 'POST', headers: H, body: JSON.stringify({ key: webKey }) });
  d = await r.json();
  check('website se revoke ho gaya', d.ok === true);
  check('revoked web key redeem nahi hogi', license.redeemLicense(222, webKey).reason === 'revoked');
  r = await fetch(`${base}/api/licenses/required`, { method: 'POST', headers: H, body: JSON.stringify({ on: true }) });
  d = await r.json();
  check('website se toggle ON', d.ok && d.required === true && license.licenseRequired() === true);
  r = await fetch(`${base}/api/licenses/required`, { method: 'POST', headers: H, body: JSON.stringify({ on: false }) });
  d = await r.json();
  check('website se toggle wapas OFF', d.ok && d.required === false && license.licenseRequired() === false);
  r = await fetch(`${base}/`);
  const html = await r.text();
  check('website page me License tab hai', html.includes('data-tab="license"') && html.includes('tab-license'));
  srv.close();

  console.log(`\nLicense test: ${pass} PASS, ${fail} FAIL`);
  mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH:', e); process.exit(1); });
