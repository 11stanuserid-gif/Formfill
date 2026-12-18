// Auto Create Account merge test (2026-12-16):
// mock Telegram + mock Email API + mock Arkose solver + local TestGram copy.
// Chalao: node test/create-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-create-test-'));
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

// --- Mock Telegram ---
const sent = [];
const tgMock = http.createServer((req, res) => {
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
    else if (method === 'sendMessage' || method === 'editMessageText' || method === 'sendPhoto' || method === 'sendDocument') {
      result = { message_id: sent.length, chat: { id: body.chat_id }, text: body.text || body.caption || '' };
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true, result }));
  });
});

// --- Mock Email API + mock Arkose solver + mock siteverify + simple site ---
const SITEKEY = '6LeMockCreateKey1234567890abcdefgh';
const SECRET = '6LeMockCreateSecret1234567890abcd';
let emailSeq = 0;
const emailCalls = [];
const solverCalls = [];
const usedTokens = new Set();
let jobSeq = 0;
const jobs = new Map();
const mockApi = http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const u = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'POST' && u.pathname === '/v1/email/new') {
    emailCalls.push({ path: u.pathname, key: req.headers['x-api-key'] || '' });
    return send(200, { ok: true, email: `create.test.${++emailSeq}@gmail.com` });
  }
  if (req.method === 'GET' && u.pathname === '/v1/email/code') {
    emailCalls.push({ path: u.pathname, email: u.searchParams.get('email') });
    return send(200, { ok: true, messages: [{ subject: 'Your code is 654321', body: 'OTP 654321' }] });
  }
  if (req.method === 'POST' && u.pathname === '/v1/solve') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const id = `job${++jobSeq}`;
      solverCalls.push(JSON.parse(body || '{}'));
      jobs.set(id, { readyAt: Date.now() + 800, token: `mock-token-${id}-abcdefghijklmnopqrstuv` });
      send(200, { id, status: 'pending' });
    });
    return;
  }
  const m = u.pathname.match(/^\/v1\/solve\/(.+)$/);
  if (req.method === 'GET' && m) {
    const job = jobs.get(m[1]);
    if (!job) return send(404, { status: 'failed', error: 'no job' });
    if (Date.now() >= job.readyAt) return send(200, { status: 'solved', token: job.token });
    return send(200, { status: 'pending' });
  }
  if (req.method === 'POST' && u.pathname === '/siteverify') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const p = new URLSearchParams(body);
      const token = p.get('response') || '';
      const ok = token.startsWith('mock-token-') && !usedTokens.has(token) && p.get('secret') === SECRET;
      if (ok) usedTokens.add(token);
      send(200, ok ? { success: true } : { success: false, 'error-codes': ['timeout-or-duplicate'] });
    });
    return;
  }
  // Simple signup site (bot wiring test ke liye)
  if (u.pathname === '/simple' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(`<html><head><title>Simple Signup</title></head><body>
      <h1>Simple Signup</h1>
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

const TARGET_EMOJI = {
  cars: '🚗', buses: '🚌', 'traffic lights': '🚦', bicycles: '🚲',
  boats: '⛵', trees: '🌳', dogs: '🐶', cats: '🐱',
  airplanes: '✈️', motorcycles: '🏍️',
};
function gridAnswer(field) {
  const emoji = TARGET_EMOJI[String(field.target || '').toLowerCase()];
  const nums = (field.tiles || []).map((t, i) => (emoji && t.includes(emoji) ? i + 1 : null)).filter(Boolean);
  return nums.length ? nums.join(',') : 'none';
}

async function waitHealth(url, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('health timeout ' + url);
}

async function main() {
  await new Promise((r) => tgMock.listen(0, '127.0.0.1', r));
  await new Promise((r) => mockApi.listen(0, '127.0.0.1', r));
  const apiPort = mockApi.address().port;
  process.env.TELEGRAM_API_ROOT = `http://127.0.0.1:${tgMock.address().port}`;

  // Local TestGram copy (temp data, public limit nahi lagegi)
  const SITE_PORT = 8897;
  fs.writeFileSync(path.join(tmp, 'recaptcha.json'),
    JSON.stringify({ siteKey: SITEKEY, secretKey: SECRET }), { mode: 0o600 });
  const testgramPath = path.join(__dirname, '..', '..', 'smart-form-bot', 'test-site', 'server.js');
  const site = spawn('node', [testgramPath], {
    env: {
      ...process.env,
      TEST_SITE_PORT: String(SITE_PORT),
      TEST_SITE_DATA_FILE: path.join(tmp, 'testgram-state.json'),
      TEST_SITE_RECAPTCHA_FILE: path.join(tmp, 'recaptcha.json'),
      TEST_SITE_RECAPTCHA_SETUP_FILE: path.join(tmp, 'testgram-setup.json'),
      TEST_SITE_RECAPTCHA_SITEVERIFY_URL: `http://127.0.0.1:${apiPort}/siteverify`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  site.stderr.on('data', (d) => process.stderr.write('[testgram-err] ' + d));

  const db = require('../src/db');
  const config = require('../src/config');
  const createSites = require('../src/create-sites');
  const emailApi = require('../src/email-api');
  const license = require('../src/license');
  db.getDb();
  db.setSetting('required_channels', '[]');
  config.set('BROWSER_MODE', 'local');
  config.set('ARKOSE_BASE', `http://127.0.0.1:${apiPort}`);
  config.set('ARKOSE_CAPTCHA_KEY', 'mock-arkose-key');
  config.set('EMAIL_API_BASE', `http://127.0.0.1:${apiPort}`);
  config.set('EMAIL_API_KEY', 'mock-email-key');
  await require('./mock-proxy').startMockProxy(config, { fallbackBase: `http://127.0.0.1:${apiPort}` });
  db.upsertUser({ telegram_id: 111, username: 'admin', first_name: 'Admin' });
  db.upsertUser({ telegram_id: 222, username: 'user2', first_name: 'User' });
  db.getDb().prepare('UPDATE users SET gate_passed = 1').run();

  try {
    console.log('— Mode toggles default —');
    check('Form Fill default ON hai', createSites.formFillOn() === true);
    check('Auto Create default OFF hai', createSites.autoCreateOn() === false);

    console.log('— Email API mock —');
    const em = await emailApi.getNewEmail();
    check('Email API se email mila', em.ok && /@gmail\.com$/.test(em.email), JSON.stringify(em));
    check('Email API ko X-API-Key gaya', emailCalls[0] && emailCalls[0].key === 'mock-email-key');
    const code = await emailApi.waitForCode(em.email, { timeoutMs: 5000 });
    check('Email API se code padha', code === '654321', String(code));
    const emTest = await emailApi.testEmailApi();
    check('Email API test PASS', emTest.ok === true);
    check('Email key masked dikhti hai', !emailApi.emailApiStatus().keyMasked.includes('mock-email-key'));

    const health = await waitHealth(`http://127.0.0.1:${SITE_PORT}/health`);
    check('TestGram copy chalu hai', health.ok === true && health.recaptchaConfigured === true);

    console.log('— Admin setup flow (TestGram) —');
    const { runCreate } = require('../src/create-engine');
    const { pickButton } = require('../src/create-detect');
    const siteRow = createSites.addSite({
      name: 'TestGram', url: `http://127.0.0.1:${SITE_PORT}/`, createdBy: 111,
    });
    const setupAsked = [];
    const setupButtons = [];
    const setupResult = await runCreate({
      site: siteRow, mode: 'setup',
      progress: async () => {},
      askButton: async (buttons) => {
        const b = pickButton(buttons);
        setupButtons.push(b ? b.text : null);
        return b;
      },
      ask: async (prompt, field) => {
        setupAsked.push(field.kind);
        if (field.kind === 'grid') return gridAnswer(field);
        if (field.kind === 'accounts') return 'naya';
        if (field.kind === 'general') return 'dobara';
        if (field.kind === 'mobile') return '9876543210';
        if (field.kind === 'checkbox') return 'YES';
        if (field.kind === 'otp') {
          const m = prompt.match(/demo otp:? (\d{4,8})/i);
          return m ? m[1] : '123456';
        }
        if (field.kind === 'select') return '1';
        if (['name', 'name_first', 'name_last', 'dob', 'dob_day', 'dob_month', 'dob_year', 'username', 'password'].includes(field.kind)) return 'auto';
        return 'test';
      },
    });
    check('setup run me account bana', setupResult.ok === true, setupResult.summary);
    check('setup me button khud chuna ya admin se chunwaya (ek saaf par sawaal nahi)', setupResult.steps.some((st) => st.button), setupButtons.join(','));
    check('setup flow record hua', setupResult.steps.length >= 3, `steps=${setupResult.steps.length}`);
    const flowJson = JSON.stringify(setupResult.steps);
    check('flow me password/OTP value save nahi hai',
      !flowJson.includes(setupResult.account.password || '___none___') && !/"source":"fixed"[^}]*\d{6}/.test(flowJson));
    check('flow me auto sources record hain',
      /auto_email/.test(flowJson) && /auto_username/.test(flowJson) && /auto_password/.test(flowJson));
    check('captcha Arkose API se solve hua (mock solver call)', solverCalls.length >= 1);
    createSites.saveFlow(siteRow.id, { steps: setupResult.steps, savedAt: new Date().toISOString() });
    const readySite = createSites.getSite(siteRow.id);
    check('site taiyaar (ready) ho gayi', readySite.ready === true);

    console.log('— Replay flow (bina poochhe) —');
    const replayAsked = [];
    const replayResult = await runCreate({
      site: readySite, mode: 'replay',
      progress: async () => {},
      askButton: async () => { throw new Error('replay me button nahi poochhna chahiye'); },
      ask: async (prompt, field) => {
        replayAsked.push(field.kind);
        if (field.kind === 'grid') return gridAnswer(field);
        if (field.kind === 'accounts') return 'naya';
        if (field.kind === 'general') return 'dobara';
        if (field.kind === 'mobile') return '9876543211';
        if (field.kind === 'checkbox') return 'YES';
        if (field.kind === 'otp') {
          const m = prompt.match(/demo otp:? (\d{4,8})/i);
          return m ? m[1] : '123456';
        }
        return 'test';
      },
    });
    check('replay me account bana', replayResult.ok === true, replayResult.summary);
    check('replay me naam/DOB/username/password/email nahi manga',
      !replayAsked.some((k) => ['name', 'name_first', 'name_last', 'dob', 'dob_day', 'dob_month', 'dob_year', 'username', 'password', 'email'].includes(k)),
      replayAsked.join(','));
    check('replay account alag hai (username/email naye)',
      replayResult.account.username !== setupResult.account.username &&
      replayResult.account.email !== setupResult.account.email,
      `${setupResult.account.username} vs ${replayResult.account.username}`);
    check('replay email Email API se aaya', /@gmail\.com$/.test(replayResult.account.email || ''));

    console.log('— Bot handlers (mock Telegram) —');
    const { createBot, mainMenuKeyboard } = require('../bot');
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
    const lastText = () => {
      const m = [...sent].reverse().find((s) => ['sendMessage', 'editMessageText', 'sendPhoto'].includes(s.method));
      return m ? String(m.body.text || m.body.caption || '') : '';
    };
    const menuLabels = () => mainMenuKeyboard().reply_markup.keyboard.flat().map((b) => b.text);

    check('default menu: Start hai, Auto Create nahi',
      menuLabels().includes('🚀 Start') && !menuLabels().includes('🆕 Auto Create Account'),
      menuLabels().join(','));
    await bot.handleUpdate(msg(111, '/admin'));
    check('admin menu me Auto Create button hai',
      sent.some((s) => JSON.stringify(s.body).includes('cradm:menu')));
    await bot.handleUpdate(cb(111, 'cradm:menu'));
    check('Auto Create section khula, dono toggle dikhe',
      /Form Fill: 🟢 ON/.test(lastText()) && /Auto Create: 🔴 OFF/.test(lastText()), lastText().slice(0, 200));
    const sentBefore = sent.length;
    await bot.handleUpdate(cb(222, 'cradm:menu'));
    check('non-admin ko Auto Create admin section nahi milta',
      sent.slice(sentBefore).every((s) => !/Auto Create Account/.test(String(s.body.text || ''))));

    // Auto Create ON -> button dikhe
    await bot.handleUpdate(cb(111, 'cradm:togglecreate'));
    check('Auto Create ON karne par menu me button aaya',
      menuLabels().includes('🆕 Auto Create Account') && menuLabels().includes('🚀 Start'));

    // Form Fill OFF -> Start gayab + number blocked
    await bot.handleUpdate(cb(111, 'cradm:toggleform'));
    check('Form Fill OFF karne par Start button chhupa',
      !menuLabels().includes('🚀 Start') && menuLabels().includes('🆕 Auto Create Account'));
    const ordersBefore = db.getDb().prepare('SELECT COUNT(*) c FROM orders').get().c;
    await bot.handleUpdate(msg(222, '9876543210'));
    check('Form Fill OFF par number par band wala message', /Form Fill abhi band hai/.test(lastText()), lastText().slice(0, 120));
    check('band mode me order nahi bana', db.getDb().prepare('SELECT COUNT(*) c FROM orders').get().c === ordersBefore);
    await bot.handleUpdate(cb(111, 'cradm:toggleform'));
    check('Form Fill wapas ON, Start button wapas', menuLabels().includes('🚀 Start'));

    // License ON: bina license create blocked
    license.setLicenseRequired(true);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('license ON: bina license create rukta hai', /license/i.test(lastText()), lastText().slice(0, 150));
    license.setLicenseRequired(false);

    // Simple site par bot se replay: point kata, hisaab row bani
    const simple = createSites.addSite({ name: 'Simple', url: `http://127.0.0.1:${apiPort}/simple`, createdBy: 111 });
    createSites.saveFlow(simple.id, {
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
    createSites.setSiteActive(siteRow.id, false); // sirf Simple active, seedha run
    const ptsBefore = db.getPoints(222);
    await bot.handleUpdate(msg(222, '🆕 Auto Create Account'));
    check('mode choice aaya (Ek / Bulk)', /Ek Account/.test(lastText()) && /Bulk Account/.test(lastText()), lastText().slice(0, 150));
    await bot.handleUpdate(cb(222, `cr:single:${simple.id}`));
    // Run handler se alag chalta hai (polling fix) — result ka intezaar karo.
    for (let i = 0; i < 60 && !sent.some((x) => /Account ban gaya/.test(String(x.body.text || ''))); i++) {
      await new Promise((r) => setTimeout(r, 500));
    }
    check('bot se account bana, result mila', /Account ban gaya/.test(lastText()) || sent.some((s) => /Account ban gaya/.test(String(s.body.text || ''))),
      lastText().slice(0, 200));
    check('create success par 1 point kata', db.getPoints(222) === ptsBefore - 1, `${ptsBefore} -> ${db.getPoints(222)}`);
    const runs = createSites.listRuns(5);
    check('hisaab me run row hai (kisne, kaunsi site, username)',
      runs.length >= 1 && runs[0].user_telegram_id === 222 && runs[0].site_name === 'Simple' && Boolean(runs[0].username),
      JSON.stringify(runs[0] || {}));
    check('hisaab me password save nahi hai', !JSON.stringify(runs).includes('Password:'));
    await bot.handleUpdate(cb(111, 'cradm:runs'));
    check('admin hisaab section khula', /Hisaab/.test(lastText()) && /Simple/.test(lastText()), lastText().slice(0, 200));
    await bot.handleUpdate(cb(111, 'cradm:email'));
    check('admin Email API section, key masked',
      /Email API/.test(lastText()) && !lastText().includes('mock-email-key'), lastText().slice(0, 200));
    bot.stop('test done');

    console.log('— Website panel API —');
    const { createAdminApp } = require('../admin');
    const app = createAdminApp();
    const srv = app.listen(0, '127.0.0.1');
    await new Promise((r) => srv.on('listening', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    let r = await fetch(`${base}/api/create`);
    check('bina login website create API 401', r.status === 401);
    r = await fetch(`${base}/api/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'testpass123' }),
    });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    check('website login ho gaya', r.status === 200 && Boolean(cookie));
    const H = { 'content-type': 'application/json', cookie };
    r = await fetch(`${base}/api/create`, { headers: H });
    let d = await r.json();
    check('website par toggles + sites + email (masked) + hisaab',
      d.ok && d.stats.autoCreateOn === true && d.stats.formFillOn === true &&
      Array.isArray(d.sites) && d.sites.length >= 2 &&
      d.email.configured === true && !JSON.stringify(d).includes('mock-email-key') &&
      Array.isArray(d.runs) && d.runs.length >= 1);
    r = await fetch(`${base}/api/create/toggles`, {
      method: 'POST', headers: H, body: JSON.stringify({ auto_create_on: false }),
    });
    d = await r.json();
    check('website se Auto Create OFF hua', d.ok && d.stats.autoCreateOn === false && createSites.autoCreateOn() === false);
    check('OFF karne par menu se button chhupa', !menuLabels().includes('🆕 Auto Create Account'));
    r = await fetch(`${base}/api/create/toggles`, {
      method: 'POST', headers: H, body: JSON.stringify({ form_fill_on: false }),
    });
    d = await r.json();
    check('website se Form Fill OFF hua', d.ok && d.stats.formFillOn === false);
    r = await fetch(`${base}/api/create/toggles`, {
      method: 'POST', headers: H, body: JSON.stringify({ form_fill_on: true, auto_create_on: true }),
    });
    d = await r.json();
    check('website se dono wapas ON', d.ok && d.stats.formFillOn === true && d.stats.autoCreateOn === true);
    r = await fetch(`${base}/api/create/sites`, {
      method: 'POST', headers: H, body: JSON.stringify({ name: 'WebSite', url: 'https://example.com/signup' }),
    });
    d = await r.json();
    check('website se site add hui (setup baki)', d.ok && d.site && d.sites.some((s) => s.name === 'WebSite' && !s.ready));
    const webSiteId = d.site.id;
    r = await fetch(`${base}/api/create/sites/${webSiteId}/active`, {
      method: 'POST', headers: H, body: JSON.stringify({ active: false }),
    });
    d = await r.json();
    check('website se site band hui', d.ok && d.sites.find((s) => s.id === webSiteId).active === 0);
    r = await fetch(`${base}/api/create/sites/${webSiteId}`, { method: 'DELETE', headers: H });
    d = await r.json();
    check('website se site delete hui', d.ok && !d.sites.some((s) => s.id === webSiteId));
    r = await fetch(`${base}/api/create/email`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ email_api_base: `http://127.0.0.1:${apiPort}`, email_api_key: 'mock-email-key-2' }),
    });
    d = await r.json();
    check('website se Email API save, key masked wapas',
      d.ok && d.email.configured === true && !JSON.stringify(d).includes('mock-email-key-2'));
    r = await fetch(`${base}/api/create/email/test`, { method: 'POST', headers: H, body: '{}' });
    d = await r.json();
    check('website Email API test PASS, email masked', d.ok === true && String(d.email || '').includes('•••@•••.com'));
    srv.close();
  } finally {
    site.kill('SIGTERM');
    tgMock.close();
    mockApi.close();
    try { await require('../src/chromium').closeSharedBrowser(); } catch (_) {}
  }

  console.log(`\n${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH:', e); process.exit(1); });
