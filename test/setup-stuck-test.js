// Setup atka hua haal test (2026-12-17): page khul gaya lekin form
// nahi mila — pehle bot sirf "dobara bhejo" par atakta tha kyunki
// button div/span wala tha aur pehchan me nahi aata tha.
// Ab: clickable button options admin ko milte hain, popup/cookie bot
// khud band karta hai, dheere load par bot khud 2 baar phir check
// karta hai. Log/summary me site/button details kabhi nahi.
// Chalao: node test/setup-stuck-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-setup-stuck-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_TELEGRAM_ID = '111';
// Ye browser-raaste ka test hai; HTTP-first alag http-setup-test me hai.
process.env.CREATE_HTTP_FIRST = '0';
delete process.env.BOT_TOKEN;
process.env.CREATE_GOTO_TIMEOUT_MS = '4000';
process.env.CREATE_SETTLE_MS = '800';
process.env.CREATE_RETRY_DELAY_MS = '200';
process.env.CREATE_FLAP_RETRY_MS = '100';
process.env.CREATE_FLAP_WAIT_MS = '100';
process.env.CREATE_FLAP_ROUND_MS = '100';
process.env.CREATE_FORM_WAIT_MS = '2500';
process.env.CREATE_PROXY_ATTEMPTS = '2';
process.env.CREATE_RECHECK_MS = '2500';
process.env.CREATE_REDIRECT_WAIT_MS = '12000';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; process.stdout.write(`  ✅ ${name}\n`); }
  else { fail++; process.stdout.write(`  ❌ ${name}${extra ? ' — ' + extra : ''}\n`); }
}

const FORM = `
  <form id="f" style="display:none" method="POST" action="/signup">
    <label>Email <input type="email" name="email"></label>
    <button type="submit">Sign up</button>
  </form>
  <script>
    function showForm(){ document.getElementById('f').style.display='block'; }
  </script>`;
const SUCCESS = '<!doctype html><html><body><h1>Account created successfully</h1></body></html>';

const sockets = new Set();
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const html = (body) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(body); };
  if (u.pathname === '/signup') {
    req.resume();
    req.on('end', () => html(SUCCESS));
    return;
  }
  if (u.pathname === '/join') {
    // Button asal me cursor-pointer div hai, form dabane par aata hai.
    // Upar nav links bhi hain taaki options me kaam wala upar aaye.
    return html(`<!doctype html><html><body>
      <nav><a href="/about">About SecretNav</a> <a href="/help">Help</a></nav>
      <h1>Welcome secret-site-text</h1>
      <div style="cursor:pointer;padding:12px;background:#eee;width:200px"
           onclick="showForm()">Join Now SecretBtn</div>
      ${FORM}</body></html>`);
  }
  if (u.pathname === '/popup') {
    // Cookie popup form ke upar; band na ho to submit ruk jata hai.
    return html(`<!doctype html><html><body>
      <div class="cookie-consent-popup" style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:99">
        <div style="background:#fff;margin:80px;padding:20px">
          <p>Hum cookies use karte hain secret-site-text</p>
          <button onclick="document.querySelector('.cookie-consent-popup').remove()">Accept cookies</button>
        </div>
      </div>
      <form method="POST" action="/signup" onsubmit="if(document.querySelector('.cookie-consent-popup')){event.preventDefault();document.body.innerHTML+='<p>blocked-by-popup</p>';}">
        <label>Email <input type="email" name="email"></label>
        <button type="submit">Sign up</button>
      </form></body></html>`);
  }
  if (u.pathname === '/slow-form') {
    // Pehle sirf text, form der se aata hai — bot khud phir check kare.
    return html(`<!doctype html><html><body>
      <h1>Loading... secret-site-text</h1><div id="slot"></div>
      <script>
        setTimeout(() => {
          document.getElementById('slot').innerHTML =
            '<form method="POST" action="/signup">' +
            '<label>Email <input type="email" name="email"></label>' +
            '<button type="submit">Sign up</button></form>';
        }, 4500);
      </script></body></html>`);
  }
  if (u.pathname === '/redir1') {
    return html(`<!doctype html><html><body><h1>Redirecting secret-site-text...</h1>
      <script>setTimeout(()=>{location.href='/redir2';},1800);</script></body></html>`);
  }
  if (u.pathname === '/redir2') {
    return html(`<!doctype html><html><body><h1>Redirecting, please wait...</h1>
      <script>setTimeout(()=>{location.href='/join';},1800);</script></body></html>`);
  }
  if (u.pathname === '/inner-form') {
    return html(`<!doctype html><html><body>
      <form method="POST" action="/signup">
        <label>Email <input type="email" name="email"></label>
        <button type="submit">Sign up</button></form></body></html>`);
  }
  if (u.pathname === '/iframe') {
    return html(`<!doctype html><html><body><h1>Welcome secret-site-text</h1>
      <iframe src="/inner-form" width="600" height="300"></iframe></body></html>`);
  }
  if (u.pathname === '/shadow') {
    return html(`<!doctype html><html><body><h1>Welcome secret-site-text</h1>
      <div id="host"></div>${FORM}
      <script>
        const sh = document.getElementById('host').attachShadow({mode:'open'});
        sh.innerHTML = '<button style="padding:12px">Join Shadow SecretBtn</button>';
        sh.querySelector('button').addEventListener('click', showForm);
      </script></body></html>`);
  }
  if (u.pathname === '/never') {
    return html('<!doctype html><html><body><h1>Sirf text hai secret-site-text</h1></body></html>');
  }
  res.writeHead(404, { 'Content-Type': 'text/html' });
  res.end('<!doctype html><html><body>Not here</body></html>');
});
server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const db = require('../src/db');
  const config = require('../src/config');
  db.getDb();
  config.set('BROWSER_MODE', 'local');
  await require('./mock-proxy').startMockProxy(config);
  const { runCreate } = require('../src/create-engine');

  const logs = [];
  const origLog = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };

  // 1) Div-button: options aayein, admin chune, step save ho.
  const offered = [];
  const join = await runCreate({
    site: { id: 1, name: 'TestSite', url: `${base}/join`, flow: null },
    mode: 'setup',
    progress: async () => {},
    askButton: async (buttons) => {
      offered.push(buttons.map((b) => b.text));
      // Pehle Join (form khulega), phir Sign up (submit).
      return buttons.find((b) => /Sign up/.test(b.text)) ||
        buttons.find((b) => /Join Now/.test(b.text)) || buttons[0];
    },
    ask: async (prompt, field) => (field.kind === 'email' ? 'join.test@example.com' : 'test'),
  });
  check('div-button wale page par setup pura hua', join.ok === true, join.summary);
  // 2026-12-18: ek saaf button ho to bot khud chunta hai, sawaal nahi;
  // options aayein to seemit aur nav bahar.
  check('ek saaf div-button khud chuna ya seemit options mile',
    (offered.length === 0 && !!(join.steps && /Join Now/.test(join.steps[0].button || ''))) ||
    (offered[0].length <= 5 && offered[0].some((t) => /Join Now SecretBtn/.test(t)) &&
     !offered[0].some((t) => /SecretNav/.test(t))),
    JSON.stringify(offered[0] || []));
  check('chuna hua button step me save hua',
    !!(join.steps && join.steps[0] && /Join Now/.test(join.steps[0].button || '')),
    JSON.stringify(join.steps && join.steps[0]));

  // Replay: recorded div-button bina poochhe dabna chahiye.
  const replay = await runCreate({
    site: { id: 1, name: 'TestSite', url: `${base}/join`, flow: { steps: join.steps } },
    mode: 'replay',
    progress: async () => {},
    askButton: async () => { throw new Error('replay me button nahi poochhna chahiye'); },
    ask: async (prompt, field) => (field.kind === 'email' ? 'replay.test@example.com' : 'test'),
  });
  check('replay me recorded button khud daba, account bana', replay.ok === true, replay.summary);

  // 2) Popup: bot khud band kare, admin se popup button na poochhe.
  const popupAsked = [];
  const popup = await runCreate({
    site: { id: 2, name: 'TestSite', url: `${base}/popup`, flow: null },
    mode: 'setup',
    progress: async () => {},
    askButton: async (buttons) => {
      popupAsked.push(buttons.map((b) => b.text));
      return buttons.find((b) => /Sign up/.test(b.text)) || buttons[0];
    },
    ask: async (prompt, field) => (field.kind === 'email' ? 'popup.test@example.com' : 'test'),
  });
  check('popup wale page par setup pura hua', popup.ok === true, popup.summary);
  check('popup button admin se nahi poochha (khud band kiya)',
    !popupAsked.flat().some((t) => /Accept cookies/i.test(t)),
    JSON.stringify(popupAsked));

  // 3) Dheere load: bot khud phir check kare, "dobara" na mangna pade.
  let generalAsks = 0;
  const progressTexts = [];
  const slow = await runCreate({
    site: { id: 3, name: 'TestSite', url: `${base}/slow-form`, flow: null },
    mode: 'setup',
    progress: async (t) => { progressTexts.push(t); },
    askButton: async (buttons) => buttons[0] || null,
    ask: async (prompt, field) => {
      if (field.kind === 'general') { generalAsks++; return 'dobara'; }
      return field.kind === 'email' ? 'slow.test@example.com' : 'test';
    },
  });
  check('dheere load par setup khud pura hua', slow.ok === true, slow.summary);
  check('admin ko "dobara" nahi likhna pada', generalAsks === 0, `generalAsks=${generalAsks}`);
  check('bot ne khud wait karke form pakda (progress me dikha)',
    progressTexts.some((t) => /proxy se page khol|redirect\/load ho raha/.test(t)), progressTexts.join(' | '));

  // 4) Kuch na mile: naya proxy badal-badal kar try, phir FORM-404
  // masked wajah ke saath. Admin ko "dobara" nahi likhna padta.
  let neverAsks = 0;
  const neverProgress = [];
  const never = await runCreate({
    site: { id: 4, name: 'TestSite', url: `${base}/never`, flow: null },
    mode: 'setup',
    progress: async (t) => { neverProgress.push(t); },
    askButton: async (buttons) => buttons[0] || null,
    ask: async (prompt, field) => {
      if (field.kind === 'general') neverAsks++;
      return 'test';
    },
  });
  check('khali raaste par setup fail saaf code ke saath', never.ok === false, never.summary);
  check('admin ko "dobara" nahi likhna pada', neverAsks === 0, `neverAsks=${neverAsks}`);
  check('naya proxy badal kar koshish hui (progress me dikha)',
    neverProgress.filter((t) => /naya proxy liya/.test(t)).length >= 2,
    neverProgress.join(' | '));
  check('kul 4 koshish hui (2 route x 2 naye proxy)', never.attempts === 4,
    `attempts=${never.attempts}`);
  check('aakhir me FORM-404 summary aaya', /FORM-404/.test(never.summary), never.summary);
  check('summary me masked wajah line hai (koshish + naya proxy)',
    /form nahi mila — 4 koshish, har baar naya proxy/.test(never.summary), never.summary);

  // 5) Redirect chain: "Redirecting" ke beech issue na de, wait karke form pakde.
  let redirGeneral = 0;
  const redirProgress = [];
  const redir = await runCreate({
    site: { id: 5, name: 'TestSite', url: `${base}/redir1`, flow: null },
    mode: 'setup',
    progress: async (t) => { redirProgress.push(t); },
    askButton: async (buttons) =>
      buttons.find((b) => /Sign up/.test(b.text)) ||
      buttons.find((b) => /Join Now/.test(b.text)) || buttons[0] || null,
    ask: async (prompt, field) => {
      if (field.kind === 'general') { redirGeneral++; return 'dobara'; }
      return field.kind === 'email' ? 'redir.test@example.com' : 'test';
    },
  });
  check('redirect chain ke baad setup pura hua', redir.ok === true, redir.summary);
  check('redirect ke beech "raasta saaf nahi" nahi poochha', redirGeneral === 0,
    `redirGeneral=${redirGeneral}`);
  check('redirect wait progress me dikha',
    redirProgress.some((t) => /redirect\/load ho raha/.test(t)), redirProgress.join(' | '));

  // Replay me bhi redirect wait: recorded flow bina poochhe pura ho.
  const redirReplay = await runCreate({
    site: { id: 5, name: 'TestSite', url: `${base}/redir1`, flow: { steps: redir.steps } },
    mode: 'replay',
    progress: async () => {},
    askButton: async () => { throw new Error('replay me button nahi poochhna chahiye'); },
    ask: async (prompt, field) => (field.kind === 'email' ? 'redir2.test@example.com' : 'test'),
  });
  check('replay me redirect wait karke account bana', redirReplay.ok === true, redirReplay.summary);

  // 6) Iframe ke andar form: options/fields milein, setup pura ho.
  const ifr = await runCreate({
    site: { id: 6, name: 'TestSite', url: `${base}/iframe`, flow: null },
    mode: 'setup',
    progress: async () => {},
    askButton: async (buttons) => buttons.find((b) => /Sign up/.test(b.text)) || buttons[0] || null,
    ask: async (prompt, field) => (field.kind === 'email' ? 'iframe.test@example.com' : 'test'),
  });
  check('iframe wale form par setup pura hua', ifr.ok === true, ifr.summary);

  // 7) Shadow DOM button: options me aaye, chune to form khule.
  const shadowOffered = [];
  const shadow = await runCreate({
    site: { id: 7, name: 'TestSite', url: `${base}/shadow`, flow: null },
    mode: 'setup',
    progress: async () => {},
    askButton: async (buttons) => {
      shadowOffered.push(buttons.map((b) => b.text));
      return buttons.find((b) => /Sign up/.test(b.text)) ||
        buttons.find((b) => /Join Shadow/.test(b.text)) || buttons[0] || null;
    },
    ask: async (prompt, field) => (field.kind === 'email' ? 'shadow.test@example.com' : 'test'),
  });
  check('shadow DOM button khud chuna ya options me aaya',
    shadowOffered.flat().some((t) => /Join Shadow/.test(t)) ||
    !!(shadow.steps && shadow.steps.some((st) => /Join Shadow/.test(st.button || ''))),
    JSON.stringify(shadowOffered));
  check('shadow DOM wale page par setup pura hua', shadow.ok === true, shadow.summary);

  console.log = origLog;
  const allText = [join.summary, replay.summary, popup.summary, slow.summary, never.summary, redir.summary, redirReplay.summary, ifr.summary, shadow.summary, ...logs].join('\n');
  check('log/summary me button text nahi gaya', !allText.includes('SecretBtn'));
  check('log/summary me site text nahi gaya', !allText.includes('secret-site-text'));
  check('log/summary me site host nahi gaya', !allText.includes('127.0.0.1'));

  for (const s of sockets) s.destroy();
  server.close();
  console.log(`\nSetup-stuck test: ${pass} PASS, ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH', e && e.stack || e); process.exit(1); });
