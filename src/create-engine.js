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
//   manual — saved flow ke hisaab se bot ek-ek karke user se details
//            poochhta hai (email/naam/username/password/mobile/DOB jo
//            page mange), user jo de wahi bharta hai. Email Email API
//            se NAHI leta, OTP bhi user se poochhta hai. Site galat
//            detail par error de to saaf bata kar dobara mangta hai.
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
const privacy = require('./privacy');
const { normalizeUrl } = require('./create-url');
const createProxy = require('./create-proxy');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Page load majboot (2026-12-17, PAGE-408 fix): dheemi site par bot
// jaldi haar na mane. Goto ka time 30s se 60s, form dikhte hi aage
// badho (photo/script ke poora load hone ka intezaar nahi), 3 retry
// har baar ruk kar aur naya page lekar. Test ke liye env se chhota
// kiya ja sakta hai, production me default hi chalta hai.
const GOTO_TIMEOUT_MS = Number(process.env.CREATE_GOTO_TIMEOUT_MS) || 60000;
const SETTLE_MS = Number(process.env.CREATE_SETTLE_MS) || 30000;
const RETRY_DELAY_MS = Number(process.env.CREATE_RETRY_DELAY_MS) || 2000;
// Page aadha load ho / form der se aaye to admin ko "dobara" likhne ki
// majboori na ho: bot khud 2 baar ruk kar phir check karta hai.
const RECHECK_MS = Number(process.env.CREATE_RECHECK_MS) || 4000;
// Click/recheck ke baad form/button ka intezaar (production 15s).
const WAIT_MS = Math.min(15000, Math.max(SETTLE_MS, 2000));
// Redirect/loading settle (2026-12-17): page par "Redirecting" dikh
// raha ho tabhi bot check karke "raasta saaf nahi" bol deta tha.
// Ab URL badalna band + loading text gayab + network shaant hone tak
// wait, cap ke andar (default 45s). Beech me issue/screenshot nahi.
const REDIRECT_WAIT_MS = Number(process.env.CREATE_REDIRECT_WAIT_MS) || 45000;
const LOADING_RE = /redirecting|please wait|just a moment|checking your browser|verifying you|one moment|taking you|wait a moment|loading\.\.\.|page is loading/i;

async function pageState(page) {
  return page.evaluate(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
      return st.display !== 'none' && st.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
    let fields = 0, buttons = 0, text = '';
    const scan = (doc) => {
      fields += [...doc.querySelectorAll('input,select,textarea')].filter(vis).length;
      buttons += [...doc.querySelectorAll('button,a[href],[role="button"],[onclick]')].filter(vis).length;
      text += ' ' + ((doc.body && doc.body.innerText) || '');
      doc.querySelectorAll('iframe').forEach((f) => {
        try { if (f.contentDocument) scan(f.contentDocument); } catch (_) {}
      });
    };
    scan(document);
    return { url: location.href, ready: document.readyState, fields, buttons,
      textLen: text.trim().length };
  }).then((st) => ({ ...st, loading: false })).catch(() => null);
}
// Loading text alag se: body text bahar nahi jata, sirf boolean.
async function isLoadingText(page) {
  return page.evaluate((reSrc) => {
    const re = new RegExp(reSrc, 'i');
    let hit = false;
    const scan = (doc) => {
      if (re.test((doc.body && doc.body.innerText) || '')) hit = true;
      doc.querySelectorAll('iframe').forEach((f) => {
        try { if (f.contentDocument) scan(f.contentDocument); } catch (_) {}
      });
    };
    scan(document);
    return hit;
  }, LOADING_RE.source).catch(() => false);
}

async function waitRedirectSettle(page, progress) {
  const deadline = Date.now() + REDIRECT_WAIT_MS;
  let lastUrl = null, stableSince = Date.now(), told = false, sawLoading = false;
  while (Date.now() < deadline) {
    const st = await pageState(page);
    if (!st) { await sleep(400); continue; }
    if (st.url !== lastUrl) { lastUrl = st.url; stableSince = Date.now(); }
    const loading = await isLoadingText(page);
    if (loading) {
      sawLoading = true; stableSince = Date.now();
      if (!told && progress) {
        told = true;
        try { await progress('⏳ Page redirect/load ho raha hai — ruk kar wait kar raha hoon, issue nahi hai...'); } catch (_) {}
      }
      await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
      await sleep(400);
      continue;
    }
    const stableMs = Date.now() - stableSince;
    if ((st.fields || st.buttons) && stableMs >= 400) return true;
    if (st.ready === 'complete' && stableMs >= (sawLoading ? 700 : 800)) return true;
    await sleep(350);
  }
  console.log('[create] redirect settle cap khatm — aage check kar raha hoon');
  return false;
}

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

// Page par kuch kaam ka dikha ya nahi — form/button/body text.
// Site ka text kabhi log/message me nahi jata, sirf ginti dekhi jati hai.
async function pageContent(page) {
  return page.evaluate(() => {
    const vis = (e) => e.offsetParent !== null || e.getClientRects().length;
    const fields = [...document.querySelectorAll('input,select,textarea')].filter(vis).length;
    const buttons = [...document.querySelectorAll('button,a,[role="button"]')]
      .filter((e) => vis(e) && (e.innerText || '').trim().length > 1).length;
    const text = (document.body && document.body.innerText || '').trim();
    // Checking wala page (browser check / intezaar) — sirf boolean
    // bahar jata hai, site ka text kabhi log/message me nahi.
    const checking = /checking your browser|just a moment|please wait|verifying|security check|ddos|attention required/i.test(text);
    return { fields, buttons, textLen: text.length, checking };
  }).catch(() => ({ fields: 0, buttons: 0, textLen: 0, checking: false }));
}

function setupPage(page) {
  page.on('pageerror', (e) => console.log(`[create] page JS error: ${privacy.issueMessage(e && e.message, 'PAGE-500')}`));
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(GOTO_TIMEOUT_MS);
  return page;
}

// Ek koshish: commit par ruko (poori site load hone ka intezaar nahi),
// phir form/button dikhne tak samajhdari se intezaar karo. Site roke,
// khali page de ya link galat ho to alag issue-code wala error do —
// wajah samajh aaye, lekin site naam/URL/text kabhi bahar na jaye.
async function loadOnce(page, url, progress) {
  const response = await page.goto(url, { waitUntil: 'commit', timeout: GOTO_TIMEOUT_MS });
  const status = response ? response.status() : 0;
  // Redirect chain chal rahi ho to beech me fail/check mat karo.
  if (status < 400) await waitRedirectSettle(page, progress);
  // Pehle chhota intezaar: form aa gaya to turant aage. Kuch na aaye
  // aur text ho (dheemi site) to lamba intezaar; bilkul khali ho to
  // ek aur mauka de kar blank maan lo, 30-30 second mat atko.
  await waitSettled(page, Math.min(SETTLE_MS, status >= 400 ? 5000 : 10000));
  let content = await pageContent(page);
  if (!content.fields && !content.buttons && status < 400) {
    await waitSettled(page, content.textLen >= 3 ? SETTLE_MS : Math.min(SETTLE_MS, 10000));
    content = await pageContent(page);
  }
  // Checking wala page (browser check) aaya ho to turant fail mat karo:
  // ruk kar form ka intezaar karo, beech me page khud aage badh sakta
  // hai (redirect/refresh). Form aa jaye to aage, na aaye to ek reload
  // de kar phir intezaar — checking aksar dusri baar me khul jata hai.
  if (!content.fields && content.checking && status < 400) {
    await waitSettled(page, SETTLE_MS);
    content = await pageContent(page);
    if (!content.fields && !content.buttons) {
      await page.reload({ waitUntil: 'commit', timeout: GOTO_TIMEOUT_MS }).catch(() => {});
      await waitSettled(page, SETTLE_MS);
      content = await pageContent(page);
    }
  }
  if (content.fields || content.buttons) return;
  if (status === 403) throw new Error('site-blocked-403');
  if (status === 429) throw new Error('security block 429');
  if (status === 404) throw new Error('link-not-found-404');
  if (status >= 500) throw new Error('page load server error');
  if (content.textLen < 3) throw new Error('blank-page');
  // Text hai par form/button nahi — challenge/accounts/general wala
  // hissa aage inspect karke sambhalega, yahan fail mat karo.
}

// Page load ke raste (2026-12-17, PAGE-408 dobara): kuch site server
// IP se khulti hi nahi, phone par khul jati hai. Isliye ek ke baad ek:
//   direct-desktop -> proxy-desktop -> proxy-mobile -> direct-mobile
// (proxy = Arkose Telangana/AP rasta, mobile = phone wali pehchan).
// Jo rasta kaam kare wo site ke saath encrypted save ho jata hai, agli
// baar bot seedha wahi pehle try karta hai. Har raste ka natija sirf
// route naam + issue code me log hota hai, site details kahin nahi.
const ROUTES = [
  { id: 'direct-desktop', via: 'direct', ua: 'desktop', label: 'direct' },
  { id: 'proxy-desktop', via: 'proxy', ua: 'desktop', label: 'proxy' },
  { id: 'proxy-mobile', via: 'proxy', ua: 'mobile', label: 'proxy + mobile pehchan' },
  { id: 'direct-mobile', via: 'direct', ua: 'mobile', label: 'direct + mobile pehchan' },
];
const routeById = (id) => ROUTES.find((r) => r.id === id) || null;

function routeOrder(savedRouteId) {
  const saved = routeById(savedRouteId);
  if (!saved) return [...ROUTES];
  return [saved, ...ROUTES.filter((r) => r.id !== saved.id)];
}

// Pehli load (freshContext): raste ek-ek karke try karo. Timeout/network
// par fail ho to ek dusra round bhi (dheemi site kabhi dusri baar khul
// jati hai); block/khali/link galat par round dobara nahi — wajah pakki
// hai, sirf rasta badalna kaam karega. Beech wali reload (cooldown ke
// baad) par wahi context/route rakho taaki session/cookies na tootein.
async function navigate(context, page, rawUrl, { freshContext = false, savedRoute = null, onRoute = null, tried = null, progress = null } = {}) {
  const url = normalizeUrl(rawUrl);
  if (!freshContext && context) {
    // Wahi context, wahi rasta — sirf page dobara kholo (3 koshish).
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        if (attempt > 1) {
          await sleep(RETRY_DELAY_MS * attempt);
          if (page) await page.close().catch(() => {});
          page = null;
        }
        if (!page) page = setupPage(await context.newPage());
        await loadOnce(page, url, progress);
        return { context, page, route: null };
      } catch (e) {
        lastErr = e;
        if (page) {
          const content = await pageContent(page);
          if (content.fields || content.buttons) return { context, page, route: null };
        }
        console.log(`[create] navigation fail (try ${attempt}/3): ${privacy.issueMessage(e && e.message, 'PAGE-408')}`);
      }
    }
    if (page) await page.close().catch(() => {});
    if (context) await context.close().catch(() => {});
    const err = lastErr || new Error('page load nahi hua');
    err.pageClosed = true;
    throw err;
  }

  const proxyReady = createProxy.proxyConfig().configured;
  const order = routeOrder(savedRoute);
  let lastErr = null;
  for (let round = 1; round <= 2; round++) {
    for (const route of order) {
      if (route.via === 'proxy' && !proxyReady) {
        if (round === 1 && tried && !tried.includes(`${route.label} (skip — proxy key set nahi)`)) {
          tried.push(`${route.label} (skip — proxy key set nahi)`);
        }
        continue;
      }
      if (tried && !tried.includes(route.label)) tried.push(route.label);
      if (onRoute) {
        try { await onRoute(route, round); } catch (_) {}
      }
      let ctx = null;
      let pg = null;
      try {
        ctx = await newCreateContext(route);
        pg = setupPage(await ctx.newPage());
        await loadOnce(pg, url, progress);
        console.log(`[create] route ${route.id} kaam kar gaya`);
        return { context: ctx, page: pg, route: route.id };
      } catch (e) {
        lastErr = e;
        // Goto timeout hua lekin form asal me aa gaya ho to aage badho.
        if (pg) {
          const content = await pageContent(pg);
          if (content.fields || content.buttons) {
            console.log(`[create] route ${route.id} kaam kar gaya (form der se aaya)`);
            return { context: ctx, page: pg, route: route.id };
          }
        }
        console.log(`[create] route ${route.id} fail: ${privacy.issueMessage(e && e.message, 'PAGE-408')}`);
        if (pg) await pg.close().catch(() => {});
        if (ctx) await ctx.close().catch(() => {});
        // Browser hi band/missing ho to raste badalne se kuch nahi hoga.
        if (e && e.chromium) { e.pageClosed = true; throw e; }
      }
      await sleep(RETRY_DELAY_MS);
    }
    // Dusra round sirf timeout/network par — block/khali/link par nahi.
    const code = privacy.issueFor(lastErr && lastErr.message, 'PAGE-408').code;
    if (code !== 'PAGE-408') break;
  }
  const err = lastErr || new Error('page load nahi hua');
  err.pageClosed = true;
  throw err;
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

async function locateAnywhere(page, selector) {
  for (const frame of page.frames()) {
    const loc = frame.locator(selector).first();
    if (await loc.count().catch(() => 0)) return loc;
  }
  return page.locator(selector).first();
}

async function clickBtn(page, btn) {
  const el = await locateAnywhere(page, `[data-sfb-btn="${btn.idx}"]`);
  try {
    await el.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    await el.click({ timeout: 8000 });
    return true;
  } catch (e) {
    const ok = await el.evaluate((node) => { node.click(); return true; }).catch(() => false);
    console.log(`[create] button JS click: ${ok}`);
    return ok;
  }
}

// Popup/cookie wala band karne ka button dikhe to bot khud band karke
// phir page check kare — admin ko setup me atke rehna na pade. Sirf
// band/cookie-accept wale button dabte hain, form wala button kabhi
// nahi. Button ka text log me kabhi nahi jata, sirf ginti.
async function dismissPopups(page) {
  let closed = 0;
  for (let i = 0; i < 3; i++) {
    const did = await page.evaluate(() => {
      const visible = (el) => {
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return st.display !== 'none' && st.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      const els = document.querySelectorAll(
        'button, a[href], [role=button], [onclick], div, span');
      for (const el of els) {
        if (!visible(el)) continue;
        const text = (el.innerText || el.getAttribute('aria-label') ||
          el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
        if (!text || text.length > 40) continue;
        const near = `${el.className || ''} ${el.id || ''} ` +
          `${(el.closest('[class*=cookie i], [class*=consent i], [class*=popup i], [class*=modal i], [class*=banner i], [id*=cookie i], [id*=popup i], [id*=modal i]') || {}).className || ''}`;
        const isClose = /^[×✕✖x]$/i.test(text) ||
          /^(close|dismiss|band karo|band karein|got it|samajh gaya|okay|ok)$/i.test(text) ||
          /close|dismiss/i.test(el.getAttribute('aria-label') || '');
        const isCookieAccept = /cookie|consent/i.test(near) &&
          /accept|allow|agree|ok|got it|haan/i.test(text);
        const isPopupClose = /popup|modal|banner/i.test(near) && isClose;
        if (isClose || isCookieAccept || isPopupClose) {
          // Form ke andar ka "OK/Close" submit ho sakta hai — use mat dabao.
          if (el.closest('form') && !/cookie|consent|popup|modal/i.test(near)) continue;
          el.click();
          return true;
        }
      }
      return false;
    }).catch(() => false);
    if (!did) break;
    closed++;
    await page.waitForTimeout(450);
  }
  if (closed) console.log(`[create] popup band kiya (${closed})`);
  return closed;
}

async function fillField(page, field, value) {
  const el = await locateAnywhere(page, `[data-sfb-idx="${field.idx}"]`);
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

// Context route ke hisaab se: desktop ya mobile (phone wali) pehchan,
// aur proxy route par har request Arkose proxy API se. FormFill ke
// shared browser par (API mode me remote, local mode me isi machine ka
// Chromium). Har run ka alag context.
async function newCreateContext(route) {
  if (chromiumMod.chromiumDisabled()) {
    throw chromiumMod.chromiumError(
      '🌐 Browser band hai (admin ne Chromium OFF kiya hai). Auto Create ke liye browser chahiye — admin panel se Browser ON karo.',
      'CHROMIUM_DISABLED');
  }
  const browser = await chromiumMod.getSharedBrowser();
  const major = String(browser.version() || '131').split('.')[0] || '131';
  const mobile = route && route.ua === 'mobile';
  const context = await browser.newContext(mobile ? {
    viewport: { width: 412, height: 915 },
    screen: { width: 412, height: 915 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
    userAgent: `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    colorScheme: 'light',
  } : {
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
  // Bhari media/font load mat karo — dheemi site par form jaldi aaye.
  // Photo/script nahi roke: grid screenshot aur page ka kaam unse hai.
  // Proxy route par baaki har request Arkose proxy se jayegi.
  const proxySession = route && route.via === 'proxy'
    ? createProxy.createProxySession() : null;
  await context.route('**/*', async (r) => {
    const type = r.request().resourceType();
    if (type === 'media' || type === 'font') return r.abort().catch(() => {});
    if (proxySession) {
      const handled = await proxySession.handle(r, context).catch(() => false);
      if (handled) return;
    }
    return r.continue().catch(() => {});
  }).catch(() => {});
  try { await context.addInitScript(antiblock.stealthInitScript()); } catch (_) {}
  await context.addInitScript((isMobile) => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'languages', { get: () => ['en-IN', 'en'] });
    Object.defineProperty(navigator, 'platform', { get: () => (isMobile ? 'Linux armv8l' : 'Win32') });
    if (!window.chrome) window.chrome = { runtime: {} };
  }, mobile).catch(() => {});
  return context;
}

// Image grid: screenshot bhej kar number puchho, tiles click karo.
async function handleGrid(page, info, ask, progress) {
  const grid = info.challenge.grid;
  await progress('🖼️ Image wala challenge aaya hai. Screenshot bhej kar puchh raha hoon...');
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
    const tile = await locateAnywhere(page, `[data-sfb-tile="${n - 1}"]`);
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

async function runAttempt({ site, mode, ask, askButton, progress, shouldStop }) {
  const setup = mode === 'setup';
  const manual = mode === 'manual';
  const recorded = (!setup && site.flow && Array.isArray(site.flow.steps)) ? site.flow.steps : [];
  let recIdx = 0;
  const steps = []; // setup me record hota hai
  const identity = {
    name: randomName(), dob: randomDob(),
    username: null, password: null, email: null, emailFromApi: false,
  };
  identity.username = randomUsername(identity.name);
  identity.password = randomPassword();
  // Manual me account ki details user deta hai — random naam result me
  // kabhi na dikhe, password result/DB me kabhi na jaye (user ka apna hai).
  const account = {
    name: manual ? null : identity.name.full,
    username: null, email: null, password: null,
  };
  const manualParts = { first: '', last: '', password: null };
  // Manual details sirf memory me, scrub karne ke liye — log/hisaab/
  // issue message me plain kabhi nahi jayengi.
  const sensitiveValues = [];
  const rawProgress = progress;
  progress = async (text) => rawProgress(
    manual ? privacy.scrubSensitive(text, sensitiveValues) : privacy.scrubSensitive(text, []));
  // Kaunsa rasta kaam kiya / kaun se try hue — caller site ke saath
  // encrypted save karega, setup fail par admin ko batayega.
  let usedRoute = null;
  const routesTried = [];
  const finish = (obj) => ({
    ...obj,
    route: usedRoute,
    routesTried: [...routesTried],
    summary: obj.summary
      ? privacy.scrubSensitive(obj.summary, sensitiveValues)
      : obj.summary,
    sensitiveValues: [...sensitiveValues],
  });
  let askedAny = false;
  let context = null;
  let page = null;

  const askWrap = async (prompt, field, opts) => {
    askedAny = true;
    const value = await ask(prompt, field, opts || {});
    if (manual && value !== null && value !== undefined &&
        !['challenge_math', 'grid', 'accounts', 'general', 'checkbox', 'file'].includes(field && field.kind)) {
      const v = String(value).trim();
      if (v.length >= 3) sensitiveValues.push(v);
    }
    return value;
  };

  // Manual: user se detail poochho, galat format ho to saaf bata kar
  // dobara mango (zyada se zyada 3 try, phir jo diya wahi bharo — site
  // error dega to engine dobara mangega). Cancel par null.
  async function manualAsk(field, prompt, validate) {
    let note = '';
    for (let i = 1; i <= 3; i++) {
      const v = await askWrap(note + prompt, field, {});
      if (v === null || v === undefined || v === '') return v;
      const val = String(v).trim();
      const problem = validate ? validate(val) : null;
      if (!problem) return val;
      if (i === 3) return val;
      note = `⚠️ ${problem}\nDobara bhejo:\n`;
    }
    return null;
  }

  // Ek field ki value + source. Setup me admin se mangta hai (auto wali
  // cheezon par "auto" likhne se bot khud bana lega), replay me recorded
  // source se khud banata hai, manual me user jo de wahi bharta hai.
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
      if (manual) {
        const v = await manualAsk(field, promptFor(field),
          (val) => (val.length < 2 ? 'Naam bahut chhota lag raha hai.' : null));
        if (v) {
          if (field.kind === 'name_first') manualParts.first = v;
          else if (field.kind === 'name_last') manualParts.last = v;
          account.name = field.kind === 'name' ? v
            : [manualParts.first, manualParts.last].filter(Boolean).join(' ') || v;
        }
        return { value: v, source: 'manual' };
      }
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
      if (manual) {
        const v = await manualAsk(field, promptFor(field), (val) => {
          if (field.kind === 'dob') {
            return /^\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4}$/.test(val)
              ? null : 'Date DD/MM/YYYY me bhejo, jaise 15/08/2000.';
          }
          return /^\d+$/.test(val) ? null : 'Sirf number bhejo.';
        });
        return { value: v, source: 'manual' };
      }
      if (setup) {
        const v = await setupAsk(promptFor(field));
        if (v === null || v === undefined || v === '') return { value: v, source: 'auto_dob' };
        return { value: /^auto$/i.test(String(v).trim()) ? autoVal : v, source: 'auto_dob' };
      }
      return { value: autoVal, source: 'auto_dob' };
    }

    if (field.kind === 'username') {
      if (manual) {
        const v = await manualAsk(field, promptFor(field),
          (val) => (/\s/.test(val) ? 'Username me space nahi hona chahiye.' : null));
        if (v) account.username = v;
        return { value: v, source: 'manual' };
      }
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
      if (manual) {
        const v = await manualAsk(field, promptFor(field),
          (val) => (val.length < 6 ? 'Password kam se kam 6 character ka rakho.' : null));
        // Password account/result/DB me kabhi nahi — user ne khud diya hai.
        // (Confirm wala field aaye to wahi password dobara mangega site
        // error dega to engine dobara poochh lega.)
        if (v) manualParts.password = v;
        return { value: v, source: 'manual' };
      }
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
      if (manual) {
        // Manual me email user apna dega — Email API se kabhi nahi.
        // Wahi email dobara mange (confirm/error retry) to phir poochho,
        // user chahe to wahi bhej dega.
        const v = await manualAsk(field, promptFor(field),
          (val) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)
            ? null : 'Ye sahi email nahi lag raha — jaise naam@gmail.com bhejo.'));
        if (v) { identity.email = v; account.email = v; }
        return { value: v, source: 'manual' };
      }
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
          await progress(`📧 Email mil gaya: ${privacy.maskEmail(r.email)}`);
          return { value: r.email, source: 'auto_email' };
        }
        await progress('⚠️ Email API se email nahi mila — haath se mang raha hoon. (code: EMAIL-503)');
      }
      const v = setup
        ? await askWrap('🛠 Setup: 📧 Email bhejo (agli baar bot Email API se khud lega — admin panel me Email API base URL + key dalna):', field, {})
        : await askWrap(promptFor(field), field, {});
      if (v) { identity.email = String(v).trim(); account.email = identity.email; }
      return { value: v, source: 'auto_email' };
    }

    if (field.kind === 'otp') {
      if (manual) {
        // Manual me OTP user se poochho — uske email/mobile par gaya
        // hoga. Demo/test site page par OTP dikhaye to wahi bata do.
        const prompt = info.demoOtp
          ? '🔐 OTP bhejo (test site par demo OTP dikh raha hai, wahi bhejo):'
          : '🔐 OTP bhejo jo tumhare email/mobile par aaya hai:';
        const v = await manualAsk(field, prompt,
          (val) => (/^\d{4,8}$/.test(val.replace(/\s/g, ''))
            ? null : 'OTP sirf number me bhejo (4-8 digit).'));
        return { value: v ? v.replace(/\s/g, '') : v, source: 'manual' };
      }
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
      if (setup || manual) {
        const v = await askWrap(promptFor(field), field, {});
        return { value: v, source: manual ? 'manual' : 'checkbox_yes' };
      }
      return { value: 'YES', source: 'checkbox_yes' };
    }

    if (field.tag === 'select') {
      if (!setup && !manual && rec && rec.fixedValue !== undefined && rec.fixedValue !== null) {
        return { value: rec.fixedValue, source: 'fixed', fixedValue: rec.fixedValue };
      }
      const v = await askWrap(
        (setup ? '🛠 Setup: ' : '') + promptFor(field), field, {});
      // Chuna hua option value record karo, replay me wahi lagega.
      const opts = field.options || [];
      const n = parseInt(v, 10);
      const chosen = (!isNaN(n) && opts[n - 1]) ? opts[n - 1].value : v;
      return manual
        ? { value: v, source: 'manual' }
        : { value: v, source: 'fixed', fixedValue: chosen };
    }

    if (field.kind === 'mobile' && manual) {
      const v = await manualAsk(field, promptFor(field), (val) => {
        const digits = val.replace(/[^\d]/g, '');
        return (digits.length === 10 || (digits.length === 12 && digits.startsWith('91')))
          ? null : '10-digit mobile number bhejo.';
      });
      return { value: v, source: 'manual' };
    }

    if (field.kind === 'mobile' || field.kind === 'file') {
      // Har baar naya chahiye — setup me admin, replay/manual me user dega.
      let prompt = promptFor(field);
      if (field.kind === 'file' && info.challenge && info.challenge.videoVerification) {
        prompt = '🎥 Video verification hai — apni 5-10 second ki video file bhejo (chehra dikhe, sir left-right). Photo nahi chalegi:';
      }
      const v = await askWrap((setup ? '🛠 Setup: ' : '') + prompt, field,
        field.kind === 'file' ? { image: await shotOf(page) } : {});
      return { value: v, source: 'ask_user' };
    }

    // Baaki text/pincode: setup me admin jo de wahi fixed save, replay
    // me wahi lagega, manual me user se poochho.
    if (!setup && !manual && rec && rec.fixedValue !== undefined && rec.fixedValue !== null) {
      return { value: rec.fixedValue, source: 'fixed', fixedValue: rec.fixedValue };
    }
    if (manual) {
      const v = await manualAsk(field, promptFor(field), null);
      return { value: v, source: 'manual' };
    }
    const v = await askWrap((setup ? '🛠 Setup: ' : '') + promptFor(field), field, {});
    return { value: v, source: 'fixed', fixedValue: v };
  }

  // Button chunna: setup me admin chunta hai, replay me recorded wala.
  async function chooseButton(info, recStep, opts) {
    const buttons = info.buttons || [];
    if (!buttons.length) return null;
    if (setup && askButton) {
      askedAny = true;
      const chosen = await askButton(buttons, info, opts || {});
      // Admin ne band kiya to band hi karo, khud button mat dabao.
      if (!chosen) return { cancelled: true };
      return chosen; // button object ya { recheck: true }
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
    await progress(setup
      ? `🛠 Setup: ${site.name} ka page khol raha hoon, dekh raha hoon kya mang raha hai...`
      : manual
        ? `✍️ Manual Account — ${site.name} ka page khol raha hoon. Jo detail page mangega, ek-ek karke tumse poochhunga...`
        : `🌐 ${site.name} par account bana raha hoon...`);
    const nav = await navigate(null, null, site.url, {
      freshContext: true, progress,
      savedRoute: site.route || (site.flow && site.flow.route) || null,
      tried: routesTried,
      onRoute: async (route, round) => {
        if (route.id === 'direct-desktop' && round === 1) return; // pehla aam rasta, shor nahi
        await progress(route.via === 'proxy'
          ? `🔀 Page direct nahi khula — proxy raste se khol raha hoon${route.ua === 'mobile' ? ' (mobile pehchan ke saath)' : ''}...`
          : `📱 Page abhi nahi khula — mobile pehchan se khol raha hoon...`);
      },
    });
    context = nav.context; page = nav.page; usedRoute = nav.route;

    let gridAsks = 0;
    let generalAsks = 0;
    let lastStuckSig = ''; let sameStuckAsks = 0;
    let stuckRechecks = 0;
    // Stuck-run fix (2026-12-17): lagatar khali-fields steps (form kabhi
    // aaya hi nahi) par loop todo — warna user lock phasa rehta hai.
    // Setup me admin khud button chunta hai, isliye wahan cap nahi.
    let emptyStreak = 0;
    const captchaState = { count: 0, prefetch: null };
    let cooldownWaited = false;

    for (let step = 1; step <= 25; step++) {
      if (shouldStop && shouldStop()) {
        return finish({ ok: false, steps, account, summary: privacy.issueMessage('run rok diya gaya') });
      }
      const stepStartedAt = Date.now();
      await waitRedirectSettle(page, progress);
      await dismissPopups(page);
      let info = await safeInspect(page);
      if (step === 1 && !info.fields.length && !info.buttons.length) {
        await waitSettled(page, SETTLE_MS);
        await dismissPopups(page);
        info = await safeInspect(page);
      }
      if (info.fields.length) { stuckRechecks = 0; emptyStreak = 0; }
      else if (!setup) emptyStreak++;
      let fields = info.fields.map((f) => ({ ...f, kind: classifyField(f) }));
      const recStep = recorded[recIdx] || null;

      // Manual: galat detail par site error de to pura run barbaad na
      // ho — error saaf batao, bhare hue field saaf karo taaki detail
      // dobara mangi jaye (inspect bhara field skip kar deta hai).
      if (manual && step > 1 && info.challenge && info.challenge.errText &&
          !/account created|successfully/i.test(info.bodyText)) {
        await progress(
          `⚠️ ${privacy.issueMessage(info.challenge.errText)}\n` +
          `Koi baat nahi — sahi detail dobara bhejo, wahi se aage badhunga.`);
        await page.evaluate(() => {
          document.querySelectorAll('input, textarea').forEach((el) => {
            const t = (el.getAttribute('type') || '').toLowerCase();
            if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file'].includes(t)) return;
            if (el.closest('.g-recaptcha, .h-captcha, .cf-turnstile')) return;
            el.value = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          });
        }).catch(() => {});
        info = await safeInspect(page);
        fields = info.fields.map((f) => ({ ...f, kind: classifyField(f) }));
      }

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
      // Log me site URL/naam kabhi nahi (privacy encryption).
      console.log(`[create] step ${step}: fields=[${fields.map((f) => f.kind).join(',')}] captcha=${(info.captcha && info.captcha.kind) || 'none'}`);

      const record = { fields: [], button: null, captcha: info.captcha ? info.captcha.kind : null, grid: false };
      const finishStep = () => { if (setup) steps.push(record); recIdx++; };

      // Security block / cooldown
      if (info.challenge && info.challenge.blocked && !fields.length) {
        const mins = info.challenge.cooldownMinutes;
        if (!cooldownWaited && mins && mins <= 12) {
          cooldownWaited = true;
          await progress(`⏳ Site ne security block lagaya hai (${mins} minute). Wait karke dobara try karunga, run band mat karo...`);
          await page.waitForTimeout((mins * 60 + 15) * 1000);
          ({ context, page } = await navigate(context, page, site.url, { progress }));
          continue;
        }
        const shot = await shotOf(page);
        return finish({ ok: false, screenshot: shot, steps, account, retryable: !manual && !askedAny,
          summary: privacy.issueMessage(`security block${mins ? ` ${mins} minute` : ''}`) });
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
        return finish({ ok: true, screenshot: shot, steps, account,
          summary: '✅ Account ban gaya!' });
      }

      if (!fields.length && !setup && emptyStreak >= 6 &&
          !(info.challenge && (info.challenge.grid || info.challenge.accountsList)) &&
          !(info.captcha && info.captcha.sitekey)) {
        console.log('[create] empty-fields streak — FORM-404 par ruk raha hoon');
        const shot = await shotOf(page);
        return finish({ ok: false, screenshot: shot, steps, account,
          summary: privacy.issueMessage('form nahi mila (empty-fields)') });
      }
      if (!fields.length) {
        if (/thank|success|congrat|account created|welcome to/i.test(info.bodyText)) {
          const shot = await shotOf(page);
          return finish({ ok: true, screenshot: shot, steps, account,
            summary: '✅ Account ban gaya!' });
        }
        // Purane accounts list: setup me admin, replay me khud "naya"
        if (info.challenge && info.challenge.accountsList) {
          let btn = info.buttons.find((b) => /create new account/i.test(b.text));
          if (setup || manual) {
            const shot = await shotOf(page);
            const answer = await askWrap(
              `${setup ? '🛠 Setup: ' : ''}👥 Is email/number par pehle se account bane hain (screenshot dekho).\nNaya account banana hai to "naya" bhejo:`,
              { kind: 'accounts' }, { image: shot });
            if (!answer) return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
            if (!/naya|new|create/i.test(String(answer))) {
              btn = info.buttons.find((b) => /log ?in/i.test(b.text)) || btn;
            }
          }
          if (btn) {
            record.button = btn.text;
            finishStep();
            await progress('▶️ Aage wala button dabaa raha hoon...');
            await clickBtn(page, btn);
            await waitSettled(page, WAIT_MS);
            continue;
          }
        }
        // Grid bina fields ke
        if (info.challenge && info.challenge.grid && gridAsks < 6) {
          gridAsks++;
          record.grid = true;
          const r = await handleGrid(page, info, askWrap, progress);
          if (r === 'cancel') return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
          const btn = await chooseButton(info, recStep);
          if (btn && btn.cancelled) return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
          if (btn && !btn.recheck) {
            record.button = btn.text;
            await clickBtn(page, btn);
          }
          finishStep();
          await waitSettled(page, WAIT_MS);
          continue;
        }
        // Sirf captcha + button wala page
        if (info.captcha && info.captcha.sitekey && !/test|local|demo/i.test(info.captcha.sitekey)) {
          const solved = await solveCaptchaStep(page, info, progress, captchaState);
          if ((solved === 'failed' || solved === 'limit') && info.captcha.kind === 'recaptcha') {
            const shot = await shotOf(page);
            return finish({ ok: false, screenshot: shot, steps, account,
              summary: privacy.issueMessage('captcha solve nahi hua') });
          }
        }
        const btn = await chooseButton(info, recStep,
          setup ? { image: await shotOf(page), recheck: true } : {});
        if (btn && btn.cancelled) {
          return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
        }
        if (btn && btn.recheck) {
          stuckRechecks = 0;
          await progress('🔄 Page phir se check kar raha hoon...');
          await page.waitForTimeout(RECHECK_MS);
          await dismissPopups(page);
          await waitSettled(page, WAIT_MS);
          continue;
        }
        if (btn && info.captcha) {
          const pacedMs = 2300 - (Date.now() - stepStartedAt);
          if (pacedMs > 0) await page.waitForTimeout(pacedMs);
        }
        // Recorded flow wala button replay me hamesha dabega, naam
        // chahe jo ho — setup me admin ne wahi chuna tha.
        const recordedBtn = !!(recStep && recStep.button && btn &&
          btn.text.trim().toLowerCase() === String(recStep.button).trim().toLowerCase());
        if (btn && (step === 1 || setup || recordedBtn || /continue|next|verify|get started|sign ?up|log ?in|create|join|register|start/i.test(btn.text))) {
          record.button = btn.text;
          finishStep();
          stuckRechecks = 0;
          await progress('▶️ Aage wala button dabaa raha hoon...');
          await clickBtn(page, btn);
          await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
          await waitSettled(page, WAIT_MS);
          continue;
        }
        // Form/button abhi nahi aaya — page aadha load ho sakta hai.
        // Admin ko "dobara" likhne ki majboori na ho: bot khud 2 baar
        // ruk kar phir check kare, uske baad hi poochhe.
        if (!info.buttons.length && stuckRechecks < 2) {
          stuckRechecks++;
          await progress(`⏳ Page abhi pura nahi aaya lagta hai — khud phir check kar raha hoon (${stuckRechecks}/2)...`);
          await page.waitForTimeout(RECHECK_MS);
          await dismissPopups(page);
          await waitSettled(page, WAIT_MS);
          continue;
        }
        if (!setup && !manual) {
          // Replay bina poochhe chalna chahiye — raasta saaf nahi to
          // user ko atka kar mat rakho, FORM-404 de kar lock kholo.
          console.log('[create] replay me raasta saaf nahi — FORM-404 par ruk raha hoon');
          const shot = await shotOf(page);
          return finish({ ok: false, screenshot: shot, steps, account,
            summary: privacy.issueMessage('form nahi mila (empty-fields)') });
        }
        if (generalAsks < 3) {
          generalAsks++;
          const shot = await shotOf(page);
          // Setup me button options inline do (screenshot sirf admin ko,
          // Privacy ON par bot screenshot rokta hai) + dobara-check.
          if (setup && askButton && info.buttons.length) {
            askedAny = true;
            const chosen = await askButton(info.buttons, info, { image: shot, recheck: true });
            if (!chosen) return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
            if (chosen.recheck) {
              stuckRechecks = 0;
              await page.waitForTimeout(RECHECK_MS);
              await dismissPopups(page);
              await waitSettled(page, WAIT_MS);
              continue;
            }
            record.button = chosen.text;
            finishStep();
            stuckRechecks = 0;
            await clickBtn(page, chosen);
            await waitSettled(page, WAIT_MS);
            continue;
          }
          const btnList = info.buttons.map((b, i) => `${i + 1}. ${b.text}`).join('\n');
          const sig = info.buttons.map((b) => b.text).join('|');
          sameStuckAsks = sig === lastStuckSig ? sameStuckAsks + 1 : 1;
          lastStuckSig = sig;
          if (sameStuckAsks > 2) {
            // Wahi haal baar-baar: wahi message phir mat bhejo, saaf
            // code ke saath ruk jao (loop/lock nahi phansega).
            return finish({ ok: false, screenshot: shot, steps, account,
              summary: privacy.issueMessage('form nahi mila (empty-fields)') });
          }
          const answer = await askWrap(
            `${setup ? '🛠 Setup: ' : ''}🤔 Page par aage ka raasta saaf nahi hai (screenshot dekho):\n` +
            (btnList ? `Kaunsa button dabaaun? Number ya naam bhejo:\n${btnList}\n`
                     : `Page par koi button/form nahi dikha (code: FORM-404).\n`) +
            `"dobara" bhejo to page phir se check karunga, ya "rukna" bhejo to yahin band kar dunga.`,
            { kind: 'general', buttons: info.buttons.map((b) => b.text) }, { image: shot });
          if (/^rukna|band karo|stop$/i.test(String(answer || '').trim())) {
            return finish({ ok: false, screenshot: shot, steps, account,
              summary: privacy.issueMessage('form nahi mila (empty-fields)') });
          }
          if (!answer) return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
          const num = parseInt(String(answer).trim(), 10);
          const chosen = (!isNaN(num) && info.buttons[num - 1]) ||
            info.buttons.find((b) => b.text.toLowerCase().includes(String(answer).trim().toLowerCase()));
          if (chosen) {
            record.button = chosen.text;
            finishStep();
            stuckRechecks = 0;
            await clickBtn(page, chosen);
            await waitSettled(page, WAIT_MS);
          } else {
            // "dobara" wala purana rasta: page phir check karo.
            stuckRechecks = 0;
            await page.waitForTimeout(3000);
            await dismissPopups(page);
            await waitSettled(page, WAIT_MS);
          }
          continue;
        }
        const shot = await shotOf(page);
        return finish({ ok: false, screenshot: shot, steps, account, retryable: !manual && !askedAny,
          summary: privacy.issueMessage('page par aage badhne ka raasta nahi mila') });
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
          return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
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
          return finish({ ok: false, screenshot: shot, steps, account, summary: privacy.issueMessage('image challenge galat ho raha hai') });
        }
        gridAsks++;
        record.grid = true;
        const r = await handleGrid(page, info, askWrap, progress);
        if (r === 'cancel') return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
      }

      const captchaResult = await solveCaptchaStep(page, info, progress, captchaState);
      if ((captchaResult === 'failed' || captchaResult === 'limit') && info.captcha && info.captcha.kind === 'recaptcha') {
        const shot = await shotOf(page);
        return finish({ ok: false, screenshot: shot, steps, account,
          summary: privacy.issueMessage('captcha solve nahi hua') });
      }

      const btn = await chooseButton(info, recStep);
      if (btn && btn.cancelled) {
        return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
      }
      if (!btn || btn.recheck) {
        await dismissPopups(page);
        await waitSettled(page, WAIT_MS);
        const again = await safeInspect(page).catch(() => null);
        if (again && (again.fields.length || (again.challenge && again.challenge.grid) || pickButton(again.buttons))) {
          finishStep();
          continue;
        }
        // Button der se aa raha ho to khud 2 baar phir check karo,
        // admin ko "dobara" likhne ki majboori na ho.
        if (stuckRechecks < 2) {
          stuckRechecks++;
          await progress(`⏳ Aage wala button abhi nahi dikha — khud phir check kar raha hoon (${stuckRechecks}/2)...`);
          finishStep();
          await page.waitForTimeout(RECHECK_MS);
          await dismissPopups(page);
          await waitSettled(page, WAIT_MS);
          continue;
        }
        if (!setup && !manual) {
          // Replay bina poochhe chalna chahiye — raasta saaf nahi to
          // user ko atka kar mat rakho, FORM-404 de kar lock kholo.
          console.log('[create] replay me raasta saaf nahi — FORM-404 par ruk raha hoon');
          const shot = await shotOf(page);
          return finish({ ok: false, screenshot: shot, steps, account,
            summary: privacy.issueMessage('form nahi mila (empty-fields)') });
        }
        if (generalAsks < 3) {
          generalAsks++;
          const shot = await shotOf(page);
          if (setup && askButton && (info.buttons || []).length) {
            askedAny = true;
            const chosenBtn = await askButton(info.buttons, info, { image: shot, recheck: true });
            if (!chosenBtn) return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
            if (chosenBtn.recheck) {
              stuckRechecks = 0; finishStep();
              await waitRedirectSettle(page, progress);
              await dismissPopups(page);
              continue;
            }
            record.button = chosenBtn.text;
            finishStep(); stuckRechecks = 0;
            await clickBtn(page, chosenBtn);
            await waitSettled(page, WAIT_MS);
            continue;
          }
          const btnList = (info.buttons || []).map((b, i) => `${i + 1}. ${b.text}`).join('\n');
          const answer = await askWrap(
            `${setup ? '🛠 Setup: ' : ''}🤔 Form bhar diya lekin aage badhne wala button nahi mil raha (screenshot dekho).\n` +
            (btnList ? `Page par ye button hain, number ya naam bhejo:\n${btnList}\n`
                     : `Page par koi button nahi dikha (code: BTN-404).\n`) +
            `"dobara" bhejo to phir check karunga, ya "rukna" bhejo to yahin band kar dunga:`,
            { kind: 'general', buttons: (info.buttons || []).map((b) => b.text) }, { image: shot });
          if (/^rukna|band karo|stop$/i.test(String(answer || '').trim())) {
            return finish({ ok: false, screenshot: shot, steps, account,
              summary: privacy.issueMessage('submit button nahi mila') });
          }
          if (!answer) return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
          const num = parseInt(String(answer).trim(), 10);
          const chosen = (!isNaN(num) && info.buttons[num - 1]) ||
            (info.buttons || []).find((b) => b.text.toLowerCase().includes(String(answer).trim().toLowerCase()));
          if (chosen) {
            record.button = chosen.text;
            finishStep();
            stuckRechecks = 0;
            await clickBtn(page, chosen);
            await waitSettled(page, WAIT_MS);
            continue;
          }
          stuckRechecks = 0;
          finishStep();
          await page.waitForTimeout(2000);
          continue;
        }
        const shot = await shotOf(page);
        return finish({ ok: false, screenshot: shot, steps, account, summary: privacy.issueMessage('submit button nahi mila') });
      }
      const pacedMs = 2100 - (Date.now() - stepStartedAt); // too-fast flag se bacho
      if (pacedMs > 0) await page.waitForTimeout(pacedMs);
      record.button = btn.text;
      finishStep();
      await progress('▶️ Aage wala button dabaa raha hoon...');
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
    return finish({ ok: false, screenshot: shot, steps, account, summary: privacy.issueMessage('bahut steps ho gaye', 'PAGE-404') });
  } catch (e) {
    console.log(`[create] run fail: ${privacy.issueMessage(e && e.message)}`);
    const shot = page ? await shotOf(page) : null;
    return finish({
      ok: false, screenshot: shot, steps, account,
      retryable: e.chromium || manual ? false : !askedAny,
      summary: privacy.issueMessage(e && e.message, e.chromium ? 'BRW-503' : 'GEN-500'),
      error: privacy.issueMessage(e && e.message),
    });
  } finally {
    if (context) await context.close().catch(() => {});
  }
}

/**
 * runCreate({ site, mode, ask, askButton, progress })
 * site: { id, name, url, flow }  mode: 'setup' | 'replay' | 'manual'
 * shouldStop() -> true ho to run beech me ruk jata hai (manual stop button)
 * ask(prompt, field, opts) -> value (file field: local path)
 * askButton(buttons, info) -> button object (setup me admin chunta hai)
 * progress(text)
 * Return { ok, summary, screenshot, steps, account }
 */
async function runCreate(opts) {
  const first = await runAttempt(opts);
  if (first.ok || !first.retryable || opts.mode === 'setup' || opts.mode === 'manual') return first;
  // Replay me transport fail (kuch manga hi nahi) to ek baar fresh
  // context se dobara — point sirf final result par ek baar katega.
  try { await opts.progress('🔁 Page/IP par dikkat aayi, khud dobara try kar raha hoon (point sirf ek baar katega)...'); } catch (_) {}
  const second = await runAttempt(first.route
    ? { ...opts, site: { ...opts.site, route: first.route } } : opts);
  return { ...second, retried: true };
}

module.exports = { runCreate };
