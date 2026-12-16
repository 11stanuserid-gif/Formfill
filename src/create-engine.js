'use strict';
// Auto Create engine (2026-12-16, Arbaz ki design — Smart Bot merge).
//
// Do mode:
//   setup  — sirf admin, ek martaba per site. Bot link khol kar khud
//            dekhta hai kya mang raha hai, ek-ek karke admin se mangta
//            hai, kaunsa button dabana hai admin chunta hai. Poora flow
//            record hokar save ho jata hai (create-sites.saveFlow).
//   replay — agli baar se bot wahi flow andha dohraata hai bina poochhe:
//            naam/DOB/username/password khud banata hai, email Email API
//            se khud leta hai, OTP/code bhi wahi se padhta hai. Sirf jo
//            har baar naya chahiye (mobile, file, image grid) wahi
//            user se mangta hai.
//
// Challenge handling Smart Bot wala: Verify tick, math auto, image grid
// screenshot user se, asli captcha sirf Arkose API se (bot khud checkbox
// nahi dabata).
const chromiumMod = require('./chromium');
const antiblock = require('./antiblock');
const { inspectPage, classifyField, promptFor, pickButton } = require('./create-detect');
const { solveCaptcha, injectToken, startCaptchaPrefetch, isTokenFresh } = require('./create-captcha');
const { randomName, randomDob, formatDobForField, randomUsername, randomPassword } = require('./create-autofill');
const emailApi = require('./email-api');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitSettled(page, capMs = 6000) {
  await page.waitForFunction(() => {
    const vis = (e) => e.offsetParent !== null || e.getClientRects().length;
    const fields = document.querySelectorAll('input,select,textarea');
    if ([...fields].some(vis)) return true;
    const btns = document.querySelectorAll('button,a,[role="button"]');
    return [...btns].some((e) => vis(e) && (e.innerText || '').trim().length > 1);
  }, null, { timeout: capMs }).catch(() => {});
  await page.waitForTimeout(120);
}

async function gotoWithRetry(page, url) {
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await page.goto(url, { waitUntil: 'commit', timeout: 30000 });
      await waitSettled(page, 10000);
      return;
    } catch (e) {
      lastErr = e;
      console.log(`[create] navigation fail (try ${attempt}/2): ${String(e.message).split('\n')[0]}`);
      if (attempt < 2) await page.waitForTimeout(500);
    }
  }
  throw lastErr;
}

async function safeInspect(page) {
  for (let i = 1; i <= 4; i++) {
    try {
      return await inspectPage(page);
    } catch (e) {
      if (i === 4) throw e;
      await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(500);
    }
  }
}

const shotOf = (page) => page.screenshot({ type: 'jpeg', quality: 75 }).catch(() => null);

async function clickBtn(page, btn) {
  const el = page.locator(`[data-sfb-btn="${btn.idx}"]`).first();
  try {
    await el.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    await el.click({ timeout: 8000 });
    return true;
  } catch (e) {
    const ok = await el.evaluate((node) => { node.click(); return true; }).catch(() => false);
    console.log(`[create] button "${btn.text}" JS click: ${ok}`);
    return ok;
  }
}

async function fillField(page, field, value) {
  const el = page.locator(`[data-sfb-idx="${field.idx}"]`).first();
  if (field.kind === 'file') {
    await el.setInputFiles(value);
  } else if (field.kind === 'checkbox') {
    if (/^(yes|y|haan|ok|1)$/i.test(String(value).trim())) {
      await el.check({ force: true }).catch(() => el.click({ force: true }));
    }
  } else if (field.tag === 'select') {
    const opts = field.options || [];
    const n = parseInt(value, 10);
    const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
    const byValueOrText = opts.find((o) =>
      o.value === String(value) || o.text.toLowerCase() === String(value).toLowerCase() ||
      (!isNaN(n) && (parseInt(o.value, 10) === n || parseInt(o.text, 10) === n)) ||
      (!isNaN(n) && n >= 1 && n <= 12 && o.text.toLowerCase().startsWith(MONTHS[n - 1].slice(0, 3))));
    const chosen = byValueOrText ? byValueOrText.value
      : ((!isNaN(n) && opts[n - 1]) ? opts[n - 1].value : value);
    await el.selectOption(chosen);
  } else if (field.kind === 'dob' && field.type === 'date') {
    const m = String(value).match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
    await el.fill(m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : value);
  } else {
    await el.fill(String(value)).catch(async () => { await el.click(); await el.pressSequentially(String(value)); });
  }
}

function solveMath(text) {
  const m = String(text || '').match(/what is\s+([0-9][0-9\s+\-*/x×().]*?)\s*\?/i) ||
            String(text || '').match(/^\s*([0-9][0-9\s+\-*/x×().]*[0-9)])\s*=?\s*$/);
  if (!m) return null;
  const expr = m[1].replace(/[x×]/gi, '*').trim();
  if (!/^[0-9\s+\-*/().]+$/.test(expr) || !/[+\-*/]/.test(expr)) return null;
  try {
    const val = Function(`"use strict"; return (${expr});`)();
    if (typeof val !== 'number' || !isFinite(val)) return null;
    return Number.isInteger(val) ? String(val) : String(Math.round(val * 100) / 100);
  } catch { return null; }
}

const isHumanCheckbox = (field) =>
  field.kind === 'checkbox' && /verify you are human|i'?m not a robot|not a robot|human/i.test(`${field.label} ${field.name}`);

// Desktop context, FormFill ke shared browser par (API mode me remote,
// local mode me isi machine ka Chromium). Har run ka alag context.
async function newCreateContext() {
  if (chromiumMod.chromiumDisabled()) {
    throw chromiumMod.chromiumError(
      '🌐 Browser band hai (admin ne Chromium OFF kiya hai). Auto Create ke liye browser chahiye — admin panel se Browser ON karo.',
      'CHROMIUM_DISABLED');
  }
  const browser = await chromiumMod.getSharedBrowser();
  const major = String(browser.version() || '131').split('.')[0] || '131';
  const context = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    screen: { width: 1600, height: 900 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    colorScheme: 'light',
  });
  try { await context.addInitScript(antiblock.stealthInitScript()); } catch (_) {}
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'languages', { get: () => ['en-IN', 'en'] });
    Object.defineProperty(navigator, 'platform', { get: () => 'Win32' });
    if (!window.chrome) window.chrome = { runtime: {} };
  }).catch(() => {});
  return context;
}

// Image grid: screenshot bhej kar number puchho, tiles click karo.
async function handleGrid(page, info, ask, progress) {
  const grid = info.challenge.grid;
  await progress(`🖼️ Image wala challenge aaya hai${grid.target ? ` — "${grid.target}" wale box` : ''}. Screenshot bhej kar puchh raha hoon...`);
  const shot = await shotOf(page);
  const answer = await ask(
    `🖼️ Security challenge: screenshot me ${grid.target ? `"${grid.target}"` : 'sahi cheez'} wale box kaunse hain?\n` +
    `Box par number likhe hain (1-9). Sahi number comma se bhejo, jaise: 1,4,7\n` +
    `Agar ek bhi na ho to "none" bhejo.`,
    { kind: 'grid', target: grid.target, tiles: grid.tiles },
    { image: shot });
  if (answer === null || answer === undefined || answer === '') return 'cancel';
  const nums = /none|koi nahi|skip/i.test(String(answer))
    ? []
    : [...new Set(String(answer).match(/[1-9]/g) || [])].map(Number);
  for (const n of nums) {
    const tile = page.locator(`[data-sfb-tile="${n - 1}"]`).first();
    const already = await tile.evaluate((el) => el.classList.contains('selected')).catch(() => false);
    if (!already) {
      await tile.click({ timeout: 5000 }).catch(async () => {
        await tile.evaluate((node) => node.click()).catch(() => {});
      });
    }
    await page.waitForTimeout(120);
  }
  return 'done';
}

// Asli captcha sirf Arkose API se. Return 'none'|'solved'|'failed'|'limit'
async function solveCaptchaStep(page, info, progress, state) {
  const cap = info.captcha;
  if (!cap || !cap.sitekey || /test|local|demo/i.test(cap.sitekey)) return 'none';
  const pf = state && state.prefetch;
  if (pf && pf.kind === cap.kind && pf.sitekey === cap.sitekey) {
    state.prefetch = null;
    const ready = pf.solvedAt && isTokenFresh(pf.solvedAt);
    await progress(ready
      ? '✅ Captcha pehle se Arkose API se solve ready hai, token laga raha hoon...'
      : '🧩 Captcha background me Arkose API se solve ho raha hai, thoda wait...');
    const token = await pf.take();
    if (token) {
      await injectToken(page, cap.kind, token);
      await progress('✅ Captcha Arkose API se solve ho gaya.');
      return 'solved';
    }
  }
  if (state && state.count >= 4) return 'limit';
  for (let attempt = 1; attempt <= 2; attempt++) {
    await progress(attempt === 1
      ? '🧩 Arkose API se captcha solve kar raha hoon...'
      : '🧩 Captcha solve nahi hua, Arkose API se dobara try kar raha hoon...');
    const token = await solveCaptcha(cap.kind, cap.sitekey, cap.solveUrl || info.url);
    if (token) {
      if (state) state.count++;
      await injectToken(page, cap.kind, token);
      await progress('✅ Captcha Arkose API se solve ho gaya.');
      return 'solved';
    }
  }
  return 'failed';
}

// Recorded step me is field ka source dhundho (kind + name/label match).
function recordedSource(recordedStep, field) {
  if (!recordedStep || !Array.isArray(recordedStep.fields)) return null;
  const key = (f) => `${f.kind}|${(f.name || f.label || '').toLowerCase()}`;
  return recordedStep.fields.find((f) => key(f) === key(field)) ||
    recordedStep.fields.find((f) => f.kind === field.kind) || null;
}

async function runAttempt({ site, mode, ask, askButton, progress }) {
  const setup = mode === 'setup';
  const recorded = (!setup && site.flow && Array.isArray(site.flow.steps)) ? site.flow.steps : [];
  let recIdx = 0;
  const steps = []; // setup me record hota hai
  const identity = {
    name: randomName(), dob: randomDob(),
    username: null, password: null, email: null, emailFromApi: false,
  };
  identity.username = randomUsername(identity.name);
  identity.password = randomPassword();
  const account = { name: identity.name.full, username: null, email: null, password: null };
  let askedAny = false;
  let context = null;
  let page = null;

  const askWrap = async (prompt, field, opts) => {
    askedAny = true;
    return ask(prompt, field, opts || {});
  };

  // Ek field ki value + source. Setup me admin se mangta hai (auto wali
  // cheezon par "auto" likhne se bot khud bana lega), replay me recorded
  // source se khud banata hai.
  async function resolveValue(field, info, rec) {
    const src = rec && rec.source;
    const setupAsk = async (prompt) => askWrap(
      `🛠 Setup: ${prompt}\n(Agli baar se bot ye khud banayega — abhi value bhejo, ya "auto" likho to bot khud bana lega)`,
      field, {});

    if (isHumanCheckbox(field)) return { value: 'YES', source: 'verify_tick' };

    if (field.kind === 'challenge_math') {
      const solved = solveMath(field.label) || solveMath(info.bodyText);
      if (solved !== null) {
        await progress('🧮 Security sawal ka jawab khud bhar raha hoon...');
        return { value: solved, source: 'math_auto' };
      }
      const v = await askWrap(promptFor(field), field, { image: await shotOf(page) });
      return { value: v, source: 'ask_user' };
    }

    if (['name', 'name_first', 'name_last'].includes(field.kind)) {
      const autoVal = field.kind === 'name_first' ? identity.name.first
        : field.kind === 'name_last' ? identity.name.last : identity.name.full;
      if (setup) {
        const v = await setupAsk(promptFor(field));
        if (v === null || v === undefined || v === '') return { value: v, source: 'auto_name' };
        return { value: /^auto$/i.test(String(v).trim()) ? autoVal : v, source: 'auto_name' };
      }
      return { value: autoVal, source: 'auto_name' };
    }

    if (['dob', 'dob_day', 'dob_month', 'dob_year'].includes(field.kind)) {
      const d = identity.dob;
      const autoVal = field.kind === 'dob_day' ? String(d.day)
        : field.kind === 'dob_month' ? String(d.month)
        : field.kind === 'dob_year' ? String(d.year)
        : formatDobForField(d, field);
      if (setup) {
        const v = await setupAsk(promptFor(field));
        if (v === null || v === undefined || v === '') return { value: v, source: 'auto_dob' };
        return { value: /^auto$/i.test(String(v).trim()) ? autoVal : v, source: 'auto_dob' };
      }
      return { value: autoVal, source: 'auto_dob' };
    }

    if (field.kind === 'username') {
      if (setup) {
        const v = await setupAsk(promptFor(field));
        if (v === null || v === undefined || v === '') return { value: v, source: 'auto_username' };
        const val = /^auto$/i.test(String(v).trim()) ? identity.username : String(v).trim();
        account.username = val;
        return { value: val, source: 'auto_username' };
      }
      account.username = identity.username;
      return { value: identity.username, source: 'auto_username' };
    }

    if (field.kind === 'password') {
      if (setup) {
        const v = await setupAsk('🔑 Password bhejo:');
        if (v === null || v === undefined || v === '') return { value: v, source: 'auto_password' };
        const val = /^auto$/i.test(String(v).trim()) ? identity.password : String(v);
        account.password = val;
        return { value: val, source: 'auto_password' };
      }
      account.password = identity.password;
      return { value: identity.password, source: 'auto_password' };
    }

    if (field.kind === 'email') {
      if (identity.email) {
        account.email = identity.email;
        return { value: identity.email, source: 'auto_email' };
      }
      if (emailApi.configured()) {
        await progress('📧 Email API se email le raha hoon...');
        const r = await emailApi.getNewEmail();
        if (r.ok) {
          identity.email = r.email;
          identity.emailFromApi = true;
          account.email = r.email;
          await progress(`📧 Email mil gaya: ${r.email}`);
          return { value: r.email, source: 'auto_email' };
        }
        await progress(`⚠️ Email API se email nahi mila (${r.error}) — haath se mang raha hoon.`);
      }
      const v = setup
        ? await askWrap('🛠 Setup: 📧 Email bhejo (agli baar bot Email API se khud lega — admin panel me Email API base URL + key dalna):', field, {})
        : await askWrap(promptFor(field), field, {});
      if (v) { identity.email = String(v).trim(); account.email = identity.email; }
      return { value: v, source: 'auto_email' };
    }

    if (field.kind === 'otp') {
      if (info.demoOtp) {
        await progress('🔐 Demo OTP page par dikh raha hai, wahi bhar raha hoon...');
        return { value: info.demoOtp, source: 'demo_otp' };
      }
      if (identity.email && identity.emailFromApi && emailApi.configured()) {
        await progress('📧 Email par aaya code padh raha hoon...');
        const code = await emailApi.waitForCode(identity.email, { progress });
        if (code) {
          await progress('✅ Code mil gaya, bhar raha hoon...');
          return { value: code, source: 'email_code' };
        }
        await progress('⚠️ Email par code nahi aaya — haath se mang raha hoon.');
      }
      const v = await askWrap(promptFor(field), field,
        (info.challenge && (info.challenge.checkpoint || info.challenge.wasThisYou))
          ? { image: await shotOf(page) } : {});
      return { value: v, source: 'email_code' };
    }

    if (field.kind === 'checkbox') {
      if (setup) {
        const v = await askWrap(promptFor(field), field, {});
        return { value: v, source: 'checkbox_yes' };
      }
      return { value: 'YES', source: 'checkbox_yes' };
    }

    if (field.tag === 'select') {
      if (!setup && rec && rec.fixedValue !== undefined && rec.fixedValue !== null) {
        return { value: rec.fixedValue, source: 'fixed', fixedValue: rec.fixedValue };
      }
      const v = await askWrap(
        (setup ? '🛠 Setup: ' : '') + promptFor(field), field, {});
      // Chuna hua option value record karo, replay me wahi lagega.
      const opts = field.options || [];
      const n = parseInt(v, 10);
      const chosen = (!isNaN(n) && opts[n - 1]) ? opts[n - 1].value : v;
      return { value: v, source: 'fixed', fixedValue: chosen };
    }

    if (field.kind === 'mobile' || field.kind === 'file') {
      // Har baar naya chahiye — setup me admin, replay me user dega.
      let prompt = promptFor(field);
      if (field.kind === 'file' && info.challenge && info.challenge.videoVerification) {
        prompt = '🎥 Video verification hai — apni 5-10 second ki video file bhejo (chehra dikhe, sir left-right). Photo nahi chalegi:';
      }
      const v = await askWrap((setup ? '🛠 Setup: ' : '') + prompt, field,
        field.kind === 'file' ? { image: await shotOf(page) } : {});
      return { value: v, source: 'ask_user' };
    }

    // Baaki text/pincode: setup me admin jo de wahi fixed save, replay
    // me wahi lagega.
    if (!setup && rec && rec.fixedValue !== undefined && rec.fixedValue !== null) {
      return { value: rec.fixedValue, source: 'fixed', fixedValue: rec.fixedValue };
    }
    const v = await askWrap((setup ? '🛠 Setup: ' : '') + promptFor(field), field, {});
    return { value: v, source: 'fixed', fixedValue: v };
  }

  // Button chunna: setup me admin chunta hai, replay me recorded wala.
  async function chooseButton(info, recStep) {
    const buttons = info.buttons || [];
    if (!buttons.length) return null;
    if (setup && askButton) {
      askedAny = true;
      const chosen = await askButton(buttons, info);
      if (chosen) return chosen;
      return pickButton(buttons);
    }
    if (recStep && recStep.button) {
      const exact = buttons.find((b) => b.text.trim().toLowerCase() === String(recStep.button).trim().toLowerCase());
      if (exact) return exact;
      const fuzzy = buttons.find((b) => b.text.toLowerCase().includes(String(recStep.button).trim().toLowerCase()));
      if (fuzzy) return fuzzy;
    }
    return pickButton(buttons);
  }

  try {
    context = await newCreateContext();
    page = await context.newPage();
    page.on('pageerror', (e) => console.log(`[create] page JS error: ${String(e.message || e).slice(0, 200)}`));
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(45000);
    await progress(setup
      ? `🛠 Setup: ${site.name} ka page khol raha hoon, dekh raha hoon kya mang raha hai...`
      : `🌐 ${site.name} par account bana raha hoon...`);
    await gotoWithRetry(page, site.url);

    let gridAsks = 0;
    let generalAsks = 0;
    const captchaState = { count: 0, prefetch: null };
    let cooldownWaited = false;

    for (let step = 1; step <= 25; step++) {
      const stepStartedAt = Date.now();
      let info = await safeInspect(page);
      if (step === 1 && !info.fields.length && !info.buttons.length) {
        await waitSettled(page, 30000);
        info = await safeInspect(page);
      }
      const fields = info.fields.map((f) => ({ ...f, kind: classifyField(f) }));
      const recStep = recorded[recIdx] || null;

      // Captcha token prefetch (background, Arkose API)
      if (!captchaState.prefetch && info.prefetchCaptcha && info.prefetchCaptcha.sitekey &&
          !/test|local|demo/i.test(info.prefetchCaptcha.sitekey) &&
          fields.some((f) => ['otp', 'username', 'password'].includes(f.kind))) {
        const cap = info.prefetchCaptcha;
        captchaState.count++;
        const pf = startCaptchaPrefetch(cap.kind, cap.sitekey, cap.solveUrl || info.url);
        pf.kind = cap.kind; pf.sitekey = cap.sitekey;
        captchaState.prefetch = pf;
        Promise.resolve(progress('🧩 Captcha background me Arkose API se solve kar raha hoon...')).catch(() => {});
      }
      console.log(`[create] step ${step}: ${info.url} fields=[${fields.map((f) => f.kind).join(',')}] captcha=${(info.captcha && info.captcha.kind) || 'none'}`);
      if (process.env.CREATE_DEBUG) console.log('[create] page:', info.bodyText.replace(/\s+/g, ' ').slice(0, 1000));

      const record = { fields: [], button: null, captcha: info.captcha ? info.captcha.kind : null, grid: false };
      const finishStep = () => { if (setup) steps.push(record); recIdx++; };

      // Security block / cooldown
      if (info.challenge && info.challenge.blocked && !fields.length) {
        const mins = info.challenge.cooldownMinutes;
        if (!cooldownWaited && mins && mins <= 12) {
          cooldownWaited = true;
          await progress(`⏳ Site ne security block lagaya hai (${mins} minute). Wait karke dobara try karunga, run band mat karo...`);
          await page.waitForTimeout((mins * 60 + 15) * 1000);
          await gotoWithRetry(page, site.url);
          continue;
        }
        const shot = await shotOf(page);
        return { ok: false, screenshot: shot, steps, account, retryable: !askedAny,
          summary: `⛔ Site ne security block laga diya hai${mins ? ` — ${mins} minute baad try karo` : ''}.\n${info.bodyText.slice(0, 250)}` };
      }
      if (info.challenge && info.challenge.checkpoint) {
        await progress('⚠️ Checkpoint aaya hai (unusual activity). Jo manga jayega step-by-step bharunga...');
      } else if (info.challenge && info.challenge.wasThisYou) {
        await progress('⚠️ "Was this you?" verification aaya hai. Code bharunga...');
      } else if (info.challenge && info.challenge.videoVerification) {
        await progress('🎥 Video verification manga hai — video file bhej do, main upload kar dunga. Photo nahi chalegi.');
      }

      // Success page
      if (step > 1 && /account created|successfully|thank you|congratulations|welcome to/i.test(info.bodyText) &&
          !(info.challenge && info.challenge.checkpoint)) {
        const shot = await shotOf(page);
        return { ok: true, screenshot: shot, steps, account,
          summary: `✅ Account ban gaya!\n${info.bodyText.slice(0, 400)}` };
      }

      if (!fields.length) {
        if (/thank|success|congrat|account created|welcome to/i.test(info.bodyText)) {
          const shot = await shotOf(page);
          return { ok: true, screenshot: shot, steps, account,
            summary: `✅ Account ban gaya!\n${info.bodyText.slice(0, 400)}` };
        }
        // Purane accounts list: setup me admin, replay me khud "naya"
        if (info.challenge && info.challenge.accountsList) {
          let btn = info.buttons.find((b) => /create new account/i.test(b.text));
          if (setup) {
            const shot = await shotOf(page);
            const answer = await askWrap(
              '🛠 Setup: 👥 Is email/number par pehle se account bane hain (screenshot dekho).\nNaya account banana hai to "naya" bhejo:',
              { kind: 'accounts' }, { image: shot });
            if (!answer) return { ok: false, steps, account, summary: '❌ Setup cancel ho gaya.' };
            if (!/naya|new|create/i.test(String(answer))) {
              btn = info.buttons.find((b) => /log ?in/i.test(b.text)) || btn;
            }
          }
          if (btn) {
            record.button = btn.text;
            finishStep();
            await progress(`▶️ "${btn.text}" dabaa raha hoon...`);
            await clickBtn(page, btn);
            await waitSettled(page, 15000);
            continue;
          }
        }
        // Grid bina fields ke
        if (info.challenge && info.challenge.grid && gridAsks < 6) {
          gridAsks++;
          record.grid = true;
          const r = await handleGrid(page, info, askWrap, progress);
          if (r === 'cancel') return { ok: false, steps, account, summary: '❌ Cancel ho gaya.' };
          const btn = await chooseButton(info, recStep);
          if (btn) {
            record.button = btn.text;
            await clickBtn(page, btn);
          }
          finishStep();
          await waitSettled(page, 15000);
          continue;
        }
        // Sirf captcha + button wala page
        if (info.captcha && info.captcha.sitekey && !/test|local|demo/i.test(info.captcha.sitekey)) {
          const solved = await solveCaptchaStep(page, info, progress, captchaState);
          if ((solved === 'failed' || solved === 'limit') && info.captcha.kind === 'recaptcha') {
            const shot = await shotOf(page);
            return { ok: false, screenshot: shot, steps, account,
              summary: '⚠️ reCAPTCHA Arkose API se solve nahi hua (2 try). Bot khud solve nahi karta — Arkose server/keys check karke dobara try karo.' };
          }
        }
        const btn = await chooseButton(info, recStep);
        if (btn && info.captcha) {
          const pacedMs = 2300 - (Date.now() - stepStartedAt);
          if (pacedMs > 0) await page.waitForTimeout(pacedMs);
        }
        if (btn && (step === 1 || setup || /continue|next|verify|get started|sign ?up|log ?in|create/i.test(btn.text))) {
          record.button = btn.text;
          finishStep();
          await progress(`▶️ "${btn.text}" dabaa raha hoon...`);
          await clickBtn(page, btn);
          await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
          await waitSettled(page, 15000);
          continue;
        }
        if (generalAsks < 3) {
          generalAsks++;
          const shot = await shotOf(page);
          const btnList = info.buttons.map((b, i) => `${i + 1}. ${b.text}`).join('\n');
          const answer = await askWrap(
            `${setup ? '🛠 Setup: ' : ''}🤔 Page par ye dikh raha hai (screenshot dekho):\n${info.bodyText.slice(0, 250)}\n` +
            (btnList ? `Kaunsa button dabaaun? Number ya naam bhejo:\n${btnList}\n` : '') +
            `"dobara" bhejo to page phir se check karunga.`,
            { kind: 'general', buttons: info.buttons.map((b) => b.text) }, { image: shot });
          if (!answer) return { ok: false, steps, account, summary: '❌ Cancel ho gaya.' };
          const num = parseInt(String(answer).trim(), 10);
          const chosen = (!isNaN(num) && info.buttons[num - 1]) ||
            info.buttons.find((b) => b.text.toLowerCase().includes(String(answer).trim().toLowerCase()));
          if (chosen) {
            record.button = chosen.text;
            finishStep();
            await clickBtn(page, chosen);
            await waitSettled(page, 15000);
          } else {
            await page.waitForTimeout(3000);
            await waitSettled(page, 15000);
          }
          continue;
        }
        const shot = await shotOf(page);
        return { ok: false, screenshot: shot, steps, account, retryable: !askedAny,
          summary: `⚠️ Page par aage badhne ka raasta nahi mila.\n${info.heading || info.bodyText.slice(0, 300)}` };
      }

      // Fields bharo
      for (const field of fields) {
        if (field.checked) continue;
        if (field.inCaptchaWidget === 'recaptcha' ||
            (info.captcha && info.captcha.kind === 'recaptcha' && isHumanCheckbox(field))) {
          console.log('[create] reCAPTCHA checkbox skip — Arkose API se solve hoga, khud tick nahi');
          continue;
        }
        const rec = recordedSource(recStep, field);
        const { value, source, fixedValue } = await resolveValue(field, info, rec);
        if (value === null || value === undefined || value === '') {
          return { ok: false, steps, account, summary: setup ? '❌ Setup cancel ho gaya.' : '❌ Cancel ho gaya.' };
        }
        record.fields.push({
          kind: field.kind, name: field.name || '', label: field.label || '',
          source, ...(fixedValue !== undefined ? { fixedValue } : {}),
        });
        await fillField(page, field, value);
        // value kabhi log nahi (OTP/password safety)
      }

      await page.waitForTimeout(info.challenge && info.challenge.verifyHuman ? 600 : 250);
      if (info.challenge && info.challenge.verifyHuman) {
        await page.waitForFunction(() => {
          const vis = (e) => e && (e.offsetParent !== null || e.getClientRects().length);
          return vis(document.querySelector('.rc-grid .rc-tile')) ||
            [...document.querySelectorAll('input')].some((e) => vis(e) && /challenge_answer/.test(e.name || '')) ||
            /mobile number or email|account created|access temporarily blocked/i.test(document.body?.innerText || '') ||
            (document.querySelector('.err')?.innerText || '').trim().length > 0;
        }, null, { timeout: 25000 }).catch(() => {});
      }
      await waitSettled(page, 6000);
      const afterFill = await safeInspect(page).catch(() => null);
      if (afterFill) {
        const afterFields = afterFill.fields.map((f) => ({ ...f, kind: classifyField(f) }));
        const newMath = afterFields.some((f) => f.kind === 'challenge_math') &&
          !fields.some((f) => f.kind === 'challenge_math');
        const newGrid = !!(afterFill.challenge && afterFill.challenge.grid) &&
          !(info.challenge && info.challenge.grid);
        const newFields = afterFields.filter((f) => !f.checked &&
          !fields.some((old) => old.idx === f.idx && old.kind === f.kind));
        if (newMath || newGrid || (newFields.length && !pickButton(afterFill.buttons))) {
          console.log(`[create] fill ke baad naya challenge/field (math=${newMath} grid=${newGrid}), agla loop handle karega`);
          finishStep();
          continue;
        }
        info = afterFill;
      }

      if (info.challenge && info.challenge.grid) {
        if (gridAsks >= 6) {
          const shot = await shotOf(page);
          return { ok: false, screenshot: shot, steps, account, summary: '⚠️ Image challenge baar-baar galat ho raha hai, ruk gaya. Screenshot dekho.' };
        }
        gridAsks++;
        record.grid = true;
        const r = await handleGrid(page, info, askWrap, progress);
        if (r === 'cancel') return { ok: false, steps, account, summary: '❌ Cancel ho gaya.' };
      }

      const captchaResult = await solveCaptchaStep(page, info, progress, captchaState);
      if ((captchaResult === 'failed' || captchaResult === 'limit') && info.captcha && info.captcha.kind === 'recaptcha') {
        const shot = await shotOf(page);
        return { ok: false, screenshot: shot, steps, account,
          summary: '⚠️ reCAPTCHA Arkose API se solve nahi hua (2 try). Bot khud solve nahi karta — Arkose server/keys check karke dobara try karo.' };
      }

      const btn = await chooseButton(info, recStep);
      if (!btn) {
        await waitSettled(page, 15000);
        const again = await safeInspect(page).catch(() => null);
        if (again && (again.fields.length || (again.challenge && again.challenge.grid) || pickButton(again.buttons))) {
          finishStep();
          continue;
        }
        if (generalAsks < 3) {
          generalAsks++;
          const shot = await shotOf(page);
          const answer = await askWrap(
            `${setup ? '🛠 Setup: ' : ''}🤔 Form bhar diya lekin aage badhne wala button nahi mil raha (screenshot dekho).\n` +
            `Page par: ${info.bodyText.slice(0, 250)}\n"dobara" bhejo to phir check karunga, ya batao kya karun:`,
            { kind: 'general', buttons: [] }, { image: shot });
          if (!answer) return { ok: false, steps, account, summary: '❌ Cancel ho gaya.' };
          finishStep();
          await page.waitForTimeout(2000);
          continue;
        }
        const shot = await shotOf(page);
        return { ok: false, screenshot: shot, steps, account, summary: '⚠️ Form bhar diya lekin submit button nahi mila. Screenshot dekho.' };
      }
      const pacedMs = 2100 - (Date.now() - stepStartedAt); // too-fast flag se bacho
      if (pacedMs > 0) await page.waitForTimeout(pacedMs);
      record.button = btn.text;
      finishStep();
      await progress(`▶️ "${btn.text}" dabaa raha hoon...`);
      const sigOf = () => page.evaluate(() =>
        location.href + '|' + (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 800) +
        '|' + document.querySelectorAll('.rc-tile.selected').length).catch(() => '');
      const beforeSig = await sigOf();
      await clickBtn(page, btn);
      const pageChanged = await page.waitForFunction((sig) => {
        const cur = location.href + '|' + (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 800) +
          '|' + document.querySelectorAll('.rc-tile.selected').length;
        return cur !== sig;
      }, beforeSig, { timeout: 35000 }).then(() => true).catch(() => false);
      await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
      if (captchaResult === 'solved' && !pageChanged) {
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
      }
      await waitSettled(page, 4000);
    }
    const shot = await shotOf(page);
    return { ok: false, screenshot: shot, steps, account, summary: '⚠️ Bahut steps ho gaye, ruk gaya. Screenshot dekho.' };
  } catch (e) {
    console.log(`[create] run fail: ${e.message}`);
    const shot = page ? await shotOf(page) : null;
    return {
      ok: false, screenshot: shot, steps, account,
      retryable: e.chromium ? false : !askedAny,
      summary: e.chromium ? e.message : '❌ Kuch gadbad ho gayi, dobara try karo.',
      error: String((e && e.message) || e),
    };
  } finally {
    if (context) await context.close().catch(() => {});
  }
}

/**
 * runCreate({ site, mode, ask, askButton, progress })
 * site: { id, name, url, flow }  mode: 'setup' | 'replay'
 * ask(prompt, field, opts) -> value (file field: local path)
 * askButton(buttons, info) -> button object (setup me admin chunta hai)
 * progress(text)
 * Return { ok, summary, screenshot, steps, account }
 */
async function runCreate(opts) {
  const first = await runAttempt(opts);
  if (first.ok || !first.retryable || opts.mode === 'setup') return first;
  // Replay me transport fail (kuch manga hi nahi) to ek baar fresh
  // context se dobara — point sirf final result par ek baar katega.
  try { await opts.progress('🔁 Page/IP par dikkat aayi, khud dobara try kar raha hoon (point sirf ek baar katega)...'); } catch (_) {}
  const second = await runAttempt(opts);
  return { ...second, retried: true };
}

module.exports = { runCreate };
