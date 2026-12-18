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
const routeStats = require('./route-stats');
const { inspectPage, classifyField, fieldKindUnclear, promptFor, pickButton, rankButtons, autoPickButton } = require('./create-detect');
const { solveCaptcha, injectToken, startCaptchaPrefetch, isTokenFresh } = require('./create-captcha');
const { randomName, randomDob, formatDobForField, randomUsername, randomPassword } = require('./create-autofill');
const emailApi = require('./email-api');
const privacy = require('./privacy');
const { normalizeUrl } = require('./create-url');
const createProxy = require('./create-proxy');
const fingerprint = require('./fingerprint');
const httpForm = require('./http-form');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Page load majboot (2026-12-17, PAGE-408 fix): dheemi site par bot
// jaldi haar na mane. Goto ka time 30s se 60s, form dikhte hi aage
// badho (photo/script ke poora load hone ka intezaar nahi), 3 retry
// har baar ruk kar aur naya page lekar. Test ke liye env se chhota
// kiya ja sakta hai, production me default hi chalta hai.
const GOTO_TIMEOUT_MS = Number(process.env.CREATE_GOTO_TIMEOUT_MS) || 40000;
const SETTLE_MS = Number(process.env.CREATE_SETTLE_MS) || 30000;
const RETRY_DELAY_MS = Number(process.env.CREATE_RETRY_DELAY_MS) || 600;
// Tunnel flap rukna (2026-12-18): koshish jaldi mare to 6s/12s/18s
// ruk kar nayi line, discovery dusra round 12s baad. Test env chhota.
const FLAP_WAIT_MS = Number(process.env.CREATE_FLAP_WAIT_MS) || 6000;
const FLAP_ROUND_MS = Number(process.env.CREATE_FLAP_ROUND_MS) || 12000;
// Page aadha load ho / form der se aaye to admin ko "dobara" likhne ki
// majboori na ho: bot khud 2 baar ruk kar phir check karta hai.
const RECHECK_MS = Number(process.env.CREATE_RECHECK_MS) || 1200;
// Click/recheck ke baad form/button ka intezaar (production 15s).
const WAIT_MS = Math.min(15000, Math.max(SETTLE_MS, 2000));
// Redirect/loading settle (2026-12-17): page par "Redirecting" dikh
// raha ho tabhi bot check karke "raasta saaf nahi" bol deta tha.
// Ab URL badalna band + loading text gayab + network shaant hone tak
// wait, cap ke andar (default 45s). Beech me issue/screenshot nahi.
const REDIRECT_WAIT_MS = Number(process.env.CREATE_REDIRECT_WAIT_MS) || 75000;
// Speed fix (2026-12-17): redirect-only page (elements bahut kam,
// form/button/link 0) par 75s cap pura karna bekaar hai — 15-20s me
// naya proxy lekar agli koshish. JS error ho to aur jaldi. Asli slow
// redirect (URL badal raha / form aa raha) par cap reset hota hai.
const REDIRECT_ONLY_MS = Number(process.env.CREATE_REDIRECT_ONLY_MS) || 18000;
const REDIRECT_ONLY_JSERR_MS = Number(process.env.CREATE_REDIRECT_ONLY_JSERR_MS) || 15000;
// Kul navigate budget: saari koshish milakar itne se zyada latkao mat,
// warna FORM-404 wajah ke saath jaldi do (7-8 minute nahi).
const NAV_BUDGET_MS = Number(process.env.CREATE_NAV_BUDGET_MS) || 170000;
// Ek koshish ki pakki hadd: pehle waits jud-jud kar 120s ho jate the
// (redirect 75 + form 6+20+SPA 35 + reload phir wahi), budget sirf
// koshishon ke beech check hota tha isliye cap paar ho jata tha aur
// Telangana backup tak bot pahuncha hi nahi. Ab har wait ek hi
// attempt-deadline se katega, aur baaki koshishon ke liye samay
// bacha kar rakha jayega.
const ATTEMPT_CAP_MS = Number(process.env.CREATE_ATTEMPT_CAP_MS) || 75000;
const EMPTY_SHELL_MS = Number(process.env.CREATE_EMPTY_SHELL_MS) || 20000;
const remainMs = (deadline) => deadline ? Math.max(0, deadline - Date.now()) : Infinity;
// Form ka intezaar (scroll/lazy-load ke baad bhi): dheemi site par form
// der se aata hai, beech me issue mat do.
const FORM_WAIT_MS = Number(process.env.CREATE_FORM_WAIT_MS) || 20000;
// Har route par kitni koshish, har koshish NAYA proxy session (naya IP)
// — Form Fill ki tarah. Ek IP par atke mat raho.
// Sakht site (x/muse jaisi) kuch IP ko 403/checking deti hai, kuch ko
// khol deti hai — isliye har route par 4 naye IP. 403 par koshish jaldi
// khatm hoti hai, kul budget cap phir bhi barkarar hai.
const PROXY_ATTEMPTS = Math.max(1, Number(process.env.CREATE_PROXY_ATTEMPTS) || 4);
const ATTEMPTS_ENV = Boolean(process.env.CREATE_PROXY_ATTEMPTS);
const LOADING_RE = /redirecting|please wait|just a moment|checking your browser|verifying you|one moment|taking you|wait a moment|loading\.\.\.|page is loading/i;

async function pageState(page) {
  return page.evaluate(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
      return st.display !== 'none' && st.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
    let fields = 0, buttons = 0, links = 0, elements = 0, text = '';
    const scan = (doc) => {
      elements += doc.querySelectorAll('*').length;
      fields += [...doc.querySelectorAll('input,select,textarea')].filter(vis).length;
      buttons += [...doc.querySelectorAll('button,[role="button"],[onclick]')].filter(vis).length;
      links += [...doc.querySelectorAll('a[href]')].filter(vis).length;
      text += ' ' + ((doc.body && doc.body.innerText) || '');
      doc.querySelectorAll('iframe').forEach((f) => {
        try { if (f.contentDocument) scan(f.contentDocument); } catch (_) {}
      });
    };
    scan(document);
    return { url: location.href, ready: document.readyState, fields, buttons,
      links, elements, textLen: text.trim().length, text: text.slice(0, 4000) };
  }).then((st) => ({ ...st, loading: LOADING_RE.test(st.text || ''), text: undefined }))
    .catch(() => null);
}

async function waitRedirectSettle(page, progress, label, attemptDeadline) {
  const deadline = Math.min(Date.now() + REDIRECT_WAIT_MS,
    attemptDeadline || Infinity);
  const startedAt = Date.now();
  let lastUrl = null, stableSince = Date.now(), told = false, sawLoading = false;
  let emptySince = null, lastTellAt = 0;
  let shellSig = null, shellSince = null;
  const tag = label ? ` (${label})` : '';
  while (Date.now() < deadline) {
    const st = await pageState(page);
    if (!st) { await sleep(200); continue; }
    if (st.url !== lastUrl) {
      // URL badla = redirect aage badh raha hai, khali-page ghadi reset.
      lastUrl = st.url; stableSince = Date.now(); emptySince = null;
    }
    // Form aa gaya to turant aage — poora load/network shaant hone ka
    // wait nahi (speed fix). Sirf button ho to chhota stable wait.
    if (st.fields) return true;
    if (st.buttons && Date.now() - stableSince >= 300) return true;
    // Khali shell: page khula, elements hain, lekin form/button/link
    // 0 aur koi badlav nahi (script fail/kati ho to aisa hota hai).
    // 20s me agli koshish, 75s cap pura mat karo. Badlav dikhe to
    // ghadi reset — asli slow render ko mauka milega.
    if (!st.fields && !st.buttons && !st.links && (st.elements || 0) > 12 &&
        (st.loading || st.ready !== 'complete')) {
      const sig = `${st.elements}|${st.textLen}|${page.__jsErrors || 0}`;
      if (sig !== shellSig) { shellSig = sig; shellSince = Date.now(); }
      else if (Date.now() - shellSince >= EMPTY_SHELL_MS) {
        if (!told && progress) {
          try { await progress(`⏳ Page redirect/load ho raha hai${tag} — ruk kar wait kar raha hoon, issue nahi hai...`); } catch (_) {}
        }
        console.log(`[create] khali shell — jaldi agli koshish (elements=${st.elements || 0} textLen=${st.textLen || 0} jsErr=${page.__jsErrors || 0})`);
        return 'empty-shell';
      }
    } else { shellSig = null; shellSince = null; }
    const loading = st.loading;
    if (loading) {
      sawLoading = true; stableSince = Date.now();
      if (!told && progress) {
        told = true; lastTellAt = Date.now();
        try { await progress(`⏳ Page redirect/load ho raha hai${tag} — ruk kar wait kar raha hoon, issue nahi hai...`); } catch (_) {}
      } else if (progress && Date.now() - lastTellAt >= 15000) {
        // Ek hi line minute tak na dikhe: beeta samay batate raho.
        lastTellAt = Date.now();
        const secs = Math.round((Date.now() - startedAt) / 1000);
        try { await progress(`⏳ Page abhi redirect/load par hai${tag} — ${secs} second ho gaye, wait kar raha hoon...`); } catch (_) {}
      }
      // Redirect-only page: elements bahut kam, form/button/link kuch
      // nahi. 75s cap pura mat karo — jaldi wapas, caller naya proxy
      // lekar agli koshish karega. JS error ho to aur jaldi.
      // Ek nav link/button bacha ho tab bhi redirect-only hi hai
      // (asal diag: elements=5, buttons=1, links=1 par cap pura hua).
      const redirectOnly = (st.elements || 0) <= 12 && !st.fields &&
        (st.buttons || 0) <= 1 && (st.links || 0) <= 1;
      if (redirectOnly) {
        if (!emptySince) emptySince = Date.now();
        // Checking/security page par text zyada hota hai (muse.ai jaisa
        // textLen~4900) — use apna checking khatm karne ka zyada samay
        // do, khali redirect page ko jaldi chhodo. Captcha khud solve/
        // click kabhi nahi, sirf wait.
        const cap = (st.textLen || 0) > 1000
          ? Math.max(REDIRECT_ONLY_MS, 30000)
          : (page.__jsErrors || 0) > 0
            ? REDIRECT_ONLY_JSERR_MS : REDIRECT_ONLY_MS;
        if (Date.now() - emptySince >= cap) {
          console.log(`[create] redirect-only page — jaldi agli koshish (elements=${st.elements || 0} jsErr=${page.__jsErrors || 0})`);
          return 'redirect-only';
        }
      } else {
        emptySince = null;
      }
      // networkidle ka wait form aane ko 2.5s tak rok deta tha — sirf
      // tez polling, form dikhte hi upar wali shart se bahar.
      await sleep(200);
      continue;
    }
    emptySince = null;
    const stableMs = Date.now() - stableSince;
    if (st.ready === 'complete' && stableMs >= (sawLoading ? 400 : 500)) return true;
    await sleep(200);
  }
  console.log('[create] redirect settle cap khatm — aage check kar raha hoon');
  return false;
}

const ACTION_BTN_RE = /sign ?up|register|create( new)? account|join|get started|continue|next|verify|submit|start|log ?in|proceed|apply|enter/i;
// Page kaam ka hai ya nahi: form, action button, challenge ya captcha.
// Sirf nav link (About/Help) kaam ka nahi — naya proxy try hoga.
function usableInfo(info) {
  if (!info) return false;
  if (info.fields && info.fields.length) return true;
  const ch = info.challenge || {};
  if (ch.grid || ch.accountsList || ch.blocked || ch.checkpoint ||
      ch.verifyHuman || ch.videoVerification) return true;
  if (info.captcha && info.captcha.sitekey) return true;
  return (info.buttons || []).some((b) => ACTION_BTN_RE.test(b.text));
}

async function waitSettled(page, capMs = 6000, attemptDeadline) {
  const deadline = Math.min(Date.now() + capMs, attemptDeadline || Infinity);
  let info = await safeInspect(page).catch(() => null);
  while (!usableInfo(info) && Date.now() < deadline) {
    await page.waitForTimeout(100).catch(() => {});
    info = await safeInspect(page).catch(() => info);
  }
  return info;
}

// Masked diagnostics: sirf ginti log hoti hai — site naam/URL/text/
// button text/IP kabhi nahi. Agli baar bina site dekhe wajah pata chale.
function logDiag(routeId, attempt, status, info, page, initialUrl) {
  const d = (info && info.diag) || {};
  const ps = (page && page.__proxyStats) || {};
  let urlChanged = 0;
  try { urlChanged = initialUrl && page.url() !== initialUrl ? 1 : 0; } catch (_) {}
  console.log(
    `[create] diag route=${routeId || '-'} try=${attempt || 0} status=${status || 0} ` +
    `elements=${d.elements || 0} inputs=${d.inputs || 0} fields=${(info && info.fields.length) || 0} ` +
    `buttons=${(info && info.buttons.length) || 0} links=${d.links || 0} ` +
    `iframes=${(d.iframesSame || 0) + (d.iframesCross || 0)}(same=${d.iframesSame || 0},cross=${d.iframesCross || 0}) ` +
    `frames=${d.framesChecked || 0}/${d.frames || 0} canvas=${d.canvas || 0} ` +
    `textLen=${d.textLen || 0} urlChanged=${urlChanged} jsErr=${(page && page.__jsErrors) || 0} ` +
    `req=${ps.req || 0} scriptOk=${ps.scriptOk || 0} scriptFail=${ps.scriptFail || 0} ` +
    `scriptTrunc=${ps.scriptTrunc || 0} docBytes=${ps.docBytes || 0} docScripts=${ps.docScripts || 0} ` +
    `integrity=${ps.docIntegrity || 0} junk=${ps.junk || 0} ` +
    `outerFail=${ps.outerFail || 0} docRetry=${ps.docRetry || 0} shell103=${ps.shell103 || 0} ` +
    `types=${Object.entries(ps.types || {}).map(([k, v]) => k + ':' + v).join(',') || '-'}`);
}


function setupPage(page) {
  page.__jsErrors = 0;
  page.on('pageerror', (e) => {
    page.__jsErrors++;
    console.log(`[create] page JS error: ${privacy.issueMessage(e && e.message, 'PAGE-500')}`);
  });
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(GOTO_TIMEOUT_MS);
  return page;
}

// Page taiyaar karo: redirect settle, popup/consent band, scroll karke
// neeche ka lazy form, phir form ka intezaar. Kaam ka page mile to info,
// na mile to bhi aakhri info (diagnostics ke liye).
async function scrollPage(page) {
  for (const frame of page.frames()) {
    await frame.evaluate(async () => {
      const sleepIn = (ms) => new Promise((r) => setTimeout(r, ms));
      const h = Math.max(document.body ? document.body.scrollHeight : 0,
        document.documentElement ? document.documentElement.scrollHeight : 0);
      const step = Math.max(300, window.innerHeight * 0.9);
      for (let y = 0; y < h && y < step * 10; y += step) {
        window.scrollTo(0, y);
        await sleepIn(120);
      }
      window.scrollTo(0, document.body ? document.body.scrollHeight : 0);
      await sleepIn(200);
      window.scrollTo(0, 0);
    }).catch(() => {});
  }
}

async function preparePage(page, progress, label, deadline) {
  const settle = await waitRedirectSettle(page, progress, label, deadline);
  if (settle === 'redirect-only') {
    // Redirect-only page par scroll/form-wait/reload sab bekaar hai —
    // turant wapas, caller naya proxy lekar agli koshish karega.
    const info = await safeInspect(page).catch(() => null);
    if (info && !usableInfo(info)) info.redirectOnly = true;
    return info;
  }
  if (settle === 'empty-shell') {
    const info = await safeInspect(page).catch(() => null);
    if (info && !usableInfo(info)) info.emptyShell = true;
    return info;
  }
  // Form pehle se dikh raha ho to popup/mouse/scroll sab skip — turant
  // aage (speed fix). Popup form ke upar ho to baad wale step sambhalte.
  const first = await safeInspect(page).catch(() => null);
  if (usableInfo(first)) return first;
  await dismissPopups(page);
  // Halki mouse harkat: bilkul sthir cursor bhi ek nishan hai.
  try {
    const vp = page.viewportSize() || { width: 800, height: 600 };
    await page.mouse.move(vp.width * 0.3, vp.height * 0.4, { steps: 8 });
    await page.mouse.move(vp.width * 0.55, vp.height * 0.6, { steps: 8 });
  } catch (_) {}
  // Bilkul khali page (kuch element hi nahi) par lamba intezaar bekaar
  // hai — chhota mauka de kar wapas, caller reload/naya proxy karega.
  if (first && !usableInfo(first)) {
    const d = first.diag || {};
    if ((d.elements || 0) <= 5 && (d.textLen || 0) < 3 && !d.canvas &&
        !(d.iframesSame + d.iframesCross)) {
      await page.waitForTimeout(1500).catch(() => {});
      const again = await safeInspect(page).catch(() => first);
      if (!usableInfo(again)) return again;
      return again;
    }
  }
  // Static khali page (script hi nahi, elements kam): form apne aap
  // nahi aayega, lamba wait/reload bekaar hai — jaldi agli koshish.
  const fd = (first && first.diag) || {};
  const ps = page.__proxyStats || {};
  if (first && !usableInfo(first) && (fd.elements || 0) <= 20 &&
      ps.docScripts === 0 && !fd.canvas) {
    await page.waitForTimeout(1200).catch(() => {});
    const again = await safeInspect(page).catch(() => first);
    if (!usableInfo(again)) { again.emptyShell = true; return again; }
    return again;
  }
  let info = await waitSettled(page, Math.min(FORM_WAIT_MS, 6000), deadline);
  if (usableInfo(info)) return info;
  // Neeche scroll par lazy form aata ho to wo bhi pakdo.
  if (remainMs(deadline) > 8000) await scrollPage(page);
  await dismissPopups(page);
  info = await waitSettled(page, FORM_WAIT_MS, deadline);
  if (usableInfo(info)) return info;
  // SPA shell aa gaya hai (elements zyada) lekin JS render dheema hai
  // (proxy par har script 5-15s): reload karke shuru se mat karo,
  // render pura hone ka aur samay do. x.com ~53s me khula tha.
  const d = (info && info.diag) || {};
  if ((d.elements || 0) > 20) {
    info = await waitSettled(page, Math.max(FORM_WAIT_MS, 35000), deadline);
    if (usableInfo(info)) return info;
  }
  await dismissPopups(page);
  return safeInspect(page).catch(() => info);
}

// Checking/security interstitial: page par form/button nahi, sirf ek
// link hai (muse.ai jaisa). Asli user wahi link dabata hai — ek baar
// follow karke dekho, usi proxy session/cookie ke saath. Captcha wala
// page ho to ye nahi chalega (wahan iframe/input hota hai).
async function followInterstitialLink(page, deadline) {
  const ok = await page.evaluate(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
    const links = [...document.querySelectorAll('a[href]')].filter(vis);
    const inputs = [...document.querySelectorAll('input,select,textarea')].filter(vis).length;
    const buttons = [...document.querySelectorAll('button,[role="button"]')].filter(vis).length;
    const textLen = ((document.body && document.body.innerText) || '').trim().length;
    if (links.length !== 1 || inputs || buttons || textLen < 200) return false;
    if (!/^https?:\/\//i.test(links[0].href)) return false;
    links[0].click();
    return true;
  }).catch(() => false);
  if (!ok) return false;
  console.log('[create] checking page ka ek link follow kiya');
  await page.waitForLoadState('commit', { timeout: Math.max(3000, Math.min(GOTO_TIMEOUT_MS, remainMs(deadline))) }).catch(() => {});
  await page.waitForTimeout(1500).catch(() => {});
  return true;
}

// Ek koshish (hamesha proxy se): commit par ruko, page taiyaar karo,
// form na mile to ek reload (JS fail/blank ki dawa) de kar phir taiyaar
// karo. Phir bhi na mile to issue-code wala error — caller naya proxy
// lekar phir try karega. Site naam/URL/text kabhi bahar nahi.
async function loadOnce(page, url, progress, routeId, attempt, totalAttempts, deadline) {
  const response = await page.goto(url, { waitUntil: 'commit',
    timeout: Math.max(5000, Math.min(GOTO_TIMEOUT_MS, remainMs(deadline))) });
  const status = response ? response.status() : 0;
  // Block/link-galti wale status par lamba intezaar nahi: form dikhe to
  // aage, warna turant naya proxy. (5xx par checking page ho sakta hai,
  // wahan poora prepare chalega.)
  if (status === 403 || status === 404 || status === 429) {
    await dismissPopups(page);
    const info = await waitSettled(page, 3000, deadline);
    logDiag(routeId, attempt, status, info, page, url);
    if (usableInfo(info)) return { status, info };
    const err = new Error(status === 403 ? 'site-blocked-403'
      : status === 429 ? 'security block 429' : 'link-not-found-404');
    err.diag = (info && info.diag) || {};
    err.status = status;
    err.info = info;
    throw err;
  }
  const label = `koshish ${attempt}/${totalAttempts || attempt}`;
  let info = await preparePage(page, progress, label, deadline);
  if (!usableInfo(info) && status < 400 && remainMs(deadline) > 15000 &&
      await followInterstitialLink(page, deadline)) {
    info = await preparePage(page, progress, label, deadline);
  }
  const shellLoaded = info && info.diag && (info.diag.elements || 0) > 20;
  if (!usableInfo(info) && status < 400 && !(info && info.redirectOnly) &&
      !(info && info.emptyShell) && !shellLoaded && remainMs(deadline) > 20000) {
    // JS band/fail ya checking page: ek reload aksar khol deta hai.
    // Redirect-only/SPA-shell page par reload nahi — wahan naya proxy
    // ya render wait hi dawa hai, reload sab shuru se kar deta hai.
    await page.reload({ waitUntil: 'commit',
      timeout: Math.max(5000, Math.min(GOTO_TIMEOUT_MS, remainMs(deadline))) }).catch(() => {});
    info = await preparePage(page, progress, label, deadline);
  }
  logDiag(routeId, attempt, status, info, page, url);
  if (usableInfo(info)) return { status, info };
  const d = (info && info.diag) || {};
  let err;
  if (status === 403) err = new Error('site-blocked-403');
  else if (status === 429) err = new Error('security block 429');
  else if (status === 404) err = new Error('link-not-found-404');
  else if (status >= 500) err = new Error('page load server error');
  else if ((d.textLen || 0) < 3 && !d.canvas && !(d.iframesSame + d.iframesCross)) {
    err = new Error('blank-page');
  } else err = new Error('form nahi mila (empty-fields)');
  err.diag = d;
  err.status = status;
  err.info = info;
  throw err;
}

// Page kholne ka niyam (Arbaz, 2026-12-17): DIRECT (server ke apne IP
// se) kabhi nahi — "Normal mat open karwao". Sirf proxy, Form Fill ki
// tarah har koshish NAYA proxy session (naya IP):
//   proxy-desktop (naye IP se PROXY_ATTEMPTS koshish)
//   -> proxy-mobile (phone pehchan, phir naye IP se koshish)
// Jo route form dikhaye wahi site ke saath encrypted save hota hai;
// agli baar wahi route pehle, lekin IP phir bhi naya, aur fail ho to
// agle naye IP par badh jata hai. Proxy set na ho to direct kholne ke
// bajaye saaf PROXY-503 issue. Log me sirf route naam + koshish ginti,
// proxy IP/details kabhi nahi.
// Account creation me US proxy main rasta hai (Arbaz 2026-12-17:
// "account creation ke liye US proxy wale hi use honge"), Telangana
// sirf backup jab US fail ho. Form Fill me Telangana hi rehta hai —
// ye route sirf Auto Create (setup/ek/bulk/manual/stock) ke hain.
// US key set na ho to US route skip, purana Telangana kram chalta hai.
const ROUTES = [
  // Server fallback har US request me hai (2 US attempt -> Telangana),
  // isliye bot ki apni koshish kam: kul 5, budget 150s — 201s wala
  // chakkar dobara na ho.
  { id: 'us-desktop', via: 'proxy', kind: 'us', ua: 'desktop', label: 'US proxy', attempts: 1 },
  { id: 'us-mobile', via: 'proxy', kind: 'us', ua: 'mobile', label: 'US proxy + mobile pehchan', attempts: 1 },
  { id: 'proxy-desktop', via: 'proxy', kind: 'in', ua: 'desktop', label: 'Telangana proxy', attempts: 1 },
  { id: 'proxy-mobile', via: 'proxy', kind: 'in', ua: 'mobile', label: 'Telangana proxy + mobile pehchan', attempts: 1 },
];
const routeById = (id) => ROUTES.find((r) => r.id === id) || null;

function routeOrder(savedRouteId) {
  const available = ROUTES.filter((r) => createProxy.proxyConfig(r.kind).configured);
  // Bot ka apna hisaab (2026-12-18): tez line pehle, 2 fail wali
  // 3 minute bench (sabse peeche). US main niyam bacha hai — US
  // group pehle, Telangana backup; US bench ho to Telangana aage.
  const ordered = routeStats.orderRoutes(available);
  const saved = ordered.find((r) => r.id === savedRouteId && r.kind === 'us' &&
    !routeStats.benched(r.id));
  if (!saved) return ordered;
  return [saved, ...ordered.filter((r) => r.id !== saved.id)];
}

async function navigate(context, page, rawUrl, { freshContext = false, savedRoute = null, tried = null, progress = null, onAttempt = null, onDiag = null } = {}) {
  const url = normalizeUrl(rawUrl);
  if (!createProxy.proxyConfig('us').configured && !createProxy.proxyConfig('in').configured) {
    const err = new Error('proxy-not-set');
    err.pageClosed = true;
    throw err;
  }
  if (!freshContext && context) {
    // Beech-run reload (cooldown ke baad) bhi naya proxy lekar hoga —
    // purana context/IP band karo, fresh koshish chalao.
    if (page) await page.close().catch(() => {});
    await context.close().catch(() => {});
  }
  const order = routeOrder(savedRoute);
  const totalAttempts = order.reduce((n, r) => n + (ATTEMPTS_ENV ? PROXY_ATTEMPTS : (r.attempts || PROXY_ATTEMPTS)), 0);
  const navStartedAt = Date.now();
  let lastErr = null;
  let attemptTotal = 0;
  // Sirf nav-link wala page mila ho to use sambhal kar rakho: saari
  // koshish ke baad bhi form na mile to admin ko wahi options milenge.
  let candidate = null;
  for (const route of order) {
    for (let attempt = 1; attempt <= (ATTEMPTS_ENV ? PROXY_ATTEMPTS : (route.attempts || PROXY_ATTEMPTS)); attempt++) {
      // Kul budget khatm: aur koshish latkao mat, FORM-404 jaldi do.
      if (attemptTotal > 0 && Date.now() - navStartedAt >= NAV_BUDGET_MS) {
        console.log(`[create] navigate budget khatm (${attemptTotal} koshish) — ruk raha hoon`);
        break;
      }
      attemptTotal++;
      const attemptStartedAt = Date.now();
      if (tried && !tried.includes(route.label)) tried.push(route.label);
      if (onAttempt) { try { onAttempt(attemptTotal, route); } catch (_) {} }
      if (progress) {
        try {
          await progress(attemptTotal === 1
            ? `🌐 ${route.label} se page khol raha hoon (koshish 1/${totalAttempts})...`
            : `🔀 Koshish ${attemptTotal}/${totalAttempts} — naya proxy liya (${route.label}), page khol raha hoon...`);
        } catch (_) {}
      }
      let ctx = null;
      let pg = null;
      // Baaki koshishon ke liye samay bacha kar rakho taaki Telangana
      // backup tak pakka pahunche; is koshish ki hadd usi se kategi.
      const attemptsLeft = totalAttempts - attemptTotal;
      const reserveMs = attemptsLeft *
        Math.min(15000, NAV_BUDGET_MS / totalAttempts / 2);
      const attemptDeadline = Math.min(
        navStartedAt + NAV_BUDGET_MS - reserveMs,
        Date.now() + ATTEMPT_CAP_MS);
      try {
        ctx = await newCreateContext(route); // har koshish naya proxy session
        pg = setupPage(await ctx.newPage());
        pg.__proxyStats = ctx.__proxyStats;
        if (ctx.__profile) await fingerprint.applyToPage(pg, ctx.__profile);
        const { info } = await loadOnce(pg, url, progress, route.id, attemptTotal, totalAttempts, attemptDeadline);
        routeStats.record(route.id, true, Date.now() - attemptStartedAt);
        if (progress) {
          const fc = (info.fields || []).length;
          try { await progress(`✅ Page khul gaya (${route.label}, ${Math.round((Date.now() - attemptStartedAt) / 1000)} second) — form me ${fc} field mile, ${(info.buttons || []).length} button.`); } catch (_) {}
        }
        if (onDiag && info && info.diag) { try { onDiag(info.diag); } catch (_) {} }
        console.log(`[create] route ${route.id} kaam kar gaya (koshish ${attemptTotal})`);
        if (candidate) {
          await candidate.page.close().catch(() => {});
          await candidate.context.close().catch(() => {});
        }
        return { context: ctx, page: pg, route: route.id, attempts: attemptTotal };
      } catch (e) {
        lastErr = e;
        routeStats.record(route.id, false, Date.now() - attemptStartedAt);
        if (progress && attemptTotal < totalAttempts) {
          try { await progress(`❌ Koshish ${attemptTotal}/${totalAttempts} fail (${route.label}, ${Math.round((Date.now() - attemptStartedAt) / 1000)} second) — nayi line se dobara try karunga.`); } catch (_) {}
        }
        if (onDiag && e && e.diag) { try { onDiag(e.diag); } catch (_) {} }
        console.log(`[create] route ${route.id} koshish ${attemptTotal} fail: ${privacy.issueMessage(e && e.message, 'PAGE-408')}`);
        if (e && e.chromium) {
          if (pg) await pg.close().catch(() => {});
          if (ctx) await ctx.close().catch(() => {});
          e.pageClosed = true;
          throw e;
        }
        const onlyLinks = e && e.info && (e.info.buttons || []).length > 0 &&
          !(e.info.fields || []).length;
        if (onlyLinks && pg && ctx) {
          if (candidate) {
            await candidate.page.close().catch(() => {});
            await candidate.context.close().catch(() => {});
          }
          candidate = { context: ctx, page: pg, route: route.id };
        } else {
          if (pg) await pg.close().catch(() => {});
          if (ctx) await ctx.close().catch(() => {});
        }
      }
      // Tunnel flap (30-60s) me turant agli koshish bhi maregi:
      // koshish jaldi fail hui ho (proxy/tunnel band ka sanket) to
      // 6s/12s/18s ruk kar nayi line se jao, kul budget ke andar.
      // Dheemi koshish (form der se) par sirf chhota rukna.
      const elapsedNav = Date.now() - navStartedAt;
      if (elapsedNav < NAV_BUDGET_MS && attemptTotal < totalAttempts) {
        const fastFail = Date.now() - attemptStartedAt < 25000;
        const flapWait = fastFail
          ? Math.min(FLAP_WAIT_MS * 3, FLAP_WAIT_MS * attemptTotal) : RETRY_DELAY_MS;
        const wait = Math.min(flapWait,
          Math.max(0, NAV_BUDGET_MS - elapsedNav - 10000));
        if (wait > RETRY_DELAY_MS && progress) {
          try {
            await progress(`⏳ Proxy/tunnel atka lagta hai — ${Math.round(wait / 1000)} second ruk kar nayi line se phir try karunga...`);
          } catch (_) {}
        }
        if (wait > 0) await sleep(wait);
      }
    }
    if (Date.now() - navStartedAt >= NAV_BUDGET_MS) break;
  }
  if (candidate) {
    console.log(`[create] form nahi mila, nav-link wala page admin options ke liye rakha (koshish ${attemptTotal})`);
    return { ...candidate, attempts: attemptTotal };
  }
  const err = lastErr || new Error('page load nahi hua');
  err.pageClosed = true;
  err.attempts = attemptTotal;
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
    let did = false;
    for (const frame of page.frames()) {
      did = await frame.evaluate(() => {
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
          `${(el.closest('[class*=cookie i], [class*=consent i], [class*=popup i], [class*=modal i], [class*=banner i], [class*=gate i], [class*=age i], [id*=cookie i], [id*=popup i], [id*=modal i], [id*=gate i]') || {}).className || ''}`;
        const isClose = /^[×✕✖x]$/i.test(text) ||
          /^(close|dismiss|band karo|band karein|got it|samajh gaya|okay|ok)$/i.test(text) ||
          /close|dismiss/i.test(el.getAttribute('aria-label') || '');
        const isCookieAccept = /cookie|consent/i.test(near) &&
          /accept|allow|agree|ok|got it|haan/i.test(text);
        const isPopupClose = /popup|modal|banner/i.test(near) && isClose;
        // Age/consent gate ke bade clickable: "I am 18+", "Enter site",
        // "Agree and continue" — form ke peeche yahi atka hota hai.
        const r = el.getBoundingClientRect();
        const big = r.height >= 36 && r.width >= 110;
        const isAgeGate = big &&
          /^(i am|i'm|yes,? i am)\s*(18\+?|over 18|above 18)/i.test(text) ||
          /^(enter( the)? (site|website)|continue to (site|website))$/i.test(text);
        const isConsentGate = /consent|gate|age|verify/i.test(near) &&
          /agree|accept|continue|enter|yes|haan/i.test(text);
        if (isClose || isCookieAccept || isPopupClose || isAgeGate || isConsentGate) {
          // Form ke andar ka "OK/Close" submit ho sakta hai — use mat dabao.
          if (el.closest('form') && !/cookie|consent|popup|modal|gate|age/i.test(near)) continue;
          el.click();
          return true;
        }
      }
      return false;
      }).catch(() => false);
      if (did) break;
    }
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
    // Timeout pakka: fill/click atke to chup hang nahi (2026-12-18
    // email ke baad koi response nahi laga). JS se value set aakhri raasta.
    await el.fill(String(value), { timeout: 8000 }).catch(async () => {
      await el.click({ timeout: 5000 }).catch(() => {});
      await el.pressSequentially(String(value), { timeout: 8000 }).catch(async () => {
        await el.evaluate((e, v) => {
          e.focus();
          const setter = Object.getOwnPropertyDescriptor(
            Object.getPrototypeOf(e), 'value')?.set;
          if (setter) setter.call(e, v); else e.value = v;
          e.dispatchEvent(new Event('input', { bubbles: true }));
          e.dispatchEvent(new Event('change', { bubbles: true }));
        }, String(value)).catch(() => {});
      });
    });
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
  // Har proxy session ka apna consistent fingerprint: UA, client hints,
  // screen, WebGL, hardware — sab match. HeadlessChrome wala nishan
  // (sec-ch-ua/userAgentData) sakht site ko 403 dilata tha.
  const profile = fingerprint.makeProfile(mobile, major, route && route.kind === 'us' ? 'US' : 'IN');
  const context = await browser.newContext(fingerprint.contextOptions(profile));
  context.__profile = profile;
  // Bhari media/font load mat karo — dheemi site par form jaldi aaye.
  // Photo/script nahi roke: grid screenshot aur page ka kaam unse hai.
  // Proxy route par baaki har request Arkose proxy se jayegi.
  // Proxy-only niyam: bina proxy session ke context banta hi nahi,
  // taaki koi request server ke apne IP se direct na ja sake.
  if (!route || route.via !== 'proxy' || !createProxy.proxyConfig(route.kind).configured) {
    throw new Error('proxy-not-set');
  }
  const proxySession = createProxy.createProxySession(profile, route.kind);
  context.__proxyStats = proxySession.stats;
  await context.route('**/*', async (r) => {
    const type = r.request().resourceType();
    // Bekaar heavy band (speed): photo/video/font/analytics/chat widget.
    // Proxy API par har request 5-15s leta hai. Captcha host aur
    // grid/challenge photo hamesha chalu (create-proxy.isJunkRequest).
    if (createProxy.isJunkRequest(r.request().url(), type)) {
      proxySession.stats.junk++;
      return r.abort().catch(() => {});
    }
    if (proxySession) {
      const handled = await proxySession.handle(r, context).catch(() => false);
      if (handled) return;
    }
    return r.continue().catch(() => {});
  }).catch(() => {});
  await context.addInitScript(fingerprint.initScript(profile), profile).catch(() => {});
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
    await page.waitForTimeout(40);
  }
  return 'done';
}

// Asli captcha sirf Arkose API se. Return 'none'|'solved'|'failed'|'limit'
async function solveCaptchaStep(page, info, progress, state) {
  const capT0 = Date.now();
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
      if (state) state.lastCaptcha = { kind: cap.kind, sitekey: cap.sitekey, solveUrl: cap.solveUrl || info.url, solvedAt: pf.solvedAt || Date.now() };
      await progress('✅ Captcha Arkose API se solve ho gaya.');
      console.log(`[timing] captcha=${Date.now() - capT0}ms prefetch=1`);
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
      if (state) state.lastCaptcha = { kind: cap.kind, sitekey: cap.sitekey, solveUrl: cap.solveUrl || info.url, solvedAt: Date.now() };
      await progress('✅ Captcha Arkose API se solve ho gaya.');
      console.log(`[timing] captcha=${Date.now() - capT0}ms prefetch=0`);
      return 'solved';
    }
  }
  console.log(`[timing] captcha=${Date.now() - capT0}ms failed=1`);
  return 'failed';
}

// Token purana ho gaya ho (setup me button chunne me samay laga) to
// submit se just pehle fresh solve + inject. Return true = aage badho.
async function refreshCaptchaIfStale(page, progress, state) {
  const last = state && state.lastCaptcha;
  if (!last || Date.now() - last.solvedAt <= 100000) return true;
  await progress('🧩 Captcha token purana ho gaya — submit se pehle fresh solve kar raha hoon...');
  for (let attempt = 1; attempt <= 2; attempt++) {
    const token = await solveCaptcha(last.kind, last.sitekey, last.solveUrl);
    if (token) {
      await injectToken(page, last.kind, token);
      last.solvedAt = Date.now();
      await progress('✅ Fresh captcha token lag gaya.');
      return true;
    }
  }
  return false;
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
  let attemptCount = 0;
  let lastDiag = null;
  // FORM-404 ki masked wajah line: sirf koshish + ginti, site details nahi.
  const form404Summary = () => {
    const d = lastDiag || {};
    const counts = lastDiag
      ? ` (inputs=${d.inputs || 0}, buttons=${d.buttonsRaw || 0}, iframe=${(d.iframesSame || 0) + (d.iframesCross || 0)}, canvas=${d.canvas || 0})`
      : '';
    return `${privacy.issueMessage('form nahi mila (empty-fields)')}\n` +
      `Page khula lekin form nahi mila — ${attemptCount || 1} koshish, har baar naya proxy try kiya.${counts}`;
  };
  const finish = (obj) => ({
    ...obj,
    route: usedRoute,
    routesTried: [...routesTried],
    attempts: attemptCount,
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

    // Setup me prakar saaf na ho to admin se chunwao (2026-12-18):
    // galat andaze se bot email/number wale field par username
    // mang raha tha. Chuna hua prakar recorded flow me save hoga.
    if (setup && fieldKindUnclear(field)) {
      const choice = await askWrap(
        '🛠 Setup: Ek field ka prakar saaf nahi hai. Ye kya hai? Number bhejo:\n' +
        '1. Email\n2. Mobile number\n3. Username\n4. Naam\n5. Password\n6. OTP\n7. Aise hi text',
        field, {});
      const kinds = { 1: 'email', 2: 'mobile', 3: 'username', 4: 'name', 5: 'password', 6: 'otp', 7: 'text' };
      const picked = kinds[parseInt(choice, 10)];
      if (picked) field.kind = picked;
    }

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

    if (field.kind === 'email' || field.kind === 'email_or_mobile') {
      if (manual) {
        // Manual me email user apna dega — Email API se kabhi nahi.
        // Wahi email dobara mange (confirm/error retry) to phir poochho,
        // user chahe to wahi bhej dega. Email-ya-number wale field par
        // number bhi chalega.
        const either = field.kind === 'email_or_mobile';
        const v = await manualAsk(field, promptFor(field),
          (val) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val) ||
            (either && /^(91)?\d{10}$/.test(val.replace(/\D/g, '')))
            ? null : either
              ? 'Sahi email ya 10-digit mobile number bhejo.'
              : 'Ye sahi email nahi lag raha — jaise naam@gmail.com bhejo.'));
        if (v && v.includes('@')) { identity.email = v; account.email = v; }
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
          await progress('📧 Email mil gaya, bhar raha hoon...');
          return { value: r.email, source: 'auto_email' };
        }
        await progress('⚠️ Email API se email nahi mila — haath se mang raha hoon. (code: EMAIL-503)');
      }
      const v = setup
        ? await askWrap('🛠 Setup: 📧 Email bhejo (agli baar bot Email API se khud lega — admin panel me Email API base URL + key dalna):', field, {})
        : await askWrap(promptFor(field), field, {});
      if (v && String(v).includes('@')) { identity.email = String(v).trim(); account.email = identity.email; }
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
        const otpT0 = Date.now();
        const code = await emailApi.waitForCode(identity.email, { progress });
        console.log(`[timing] otp=${Date.now() - otpT0}ms`);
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
        return manual ? { value: v, source: 'manual' }
          : { value: v, source: 'checkbox_yes', fixedValue: field.value || 'on' };
      }
      return { value: 'YES', source: 'checkbox_yes', fixedValue: field.value || 'on' };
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
      // Ek saaf button ho to khud chun lo, sawaal hi nahi; warna sirf
      // form/submit wale seemit options (nav/menu/footer bahar).
      const auto = autoPickButton(buttons);
      console.log(`[create] buttons kul=${buttons.length} kaam=${rankButtons(buttons).length} auto=${auto ? 1 : 0}`);
      if (auto) return auto;
      const ranked = rankButtons(buttons);
      if (!ranked.length) return null;
      askedAny = true;
      const chosen = await askButton(ranked, info, opts || {});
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
      ? '🛠 Setup shuru — page khol raha hoon, dekh raha hoon kya mang raha hai...'
      : manual
        ? '✍️ Manual Account shuru — page khol raha hoon, jo detail page mangega ek-ek karke poochhunga...'
        : '🌐 Account banana shuru kar raha hoon...');
    // Timing hisaab (speed target): page/form/captcha/OTP alag-alag.
    const timing = { page: 0, form: 0, captcha: 0, otp: 0, totalStart: Date.now() };
    const captchaState = { count: 0, prefetch: null, timing };
    // Replay me recorded sitekey se captcha token page khulne ke saath
    // parallel taiyaar rakho — form bharte-bharte token ready milega.
    const recCap = recorded.find((st) => st.captchaSitekey);
    if (!setup && recCap && !/test|local|demo/i.test(recCap.captchaSitekey)) {
      const pf = startCaptchaPrefetch(recCap.captchaKind || 'recaptcha',
        recCap.captchaSitekey, site.url);
      pf.kind = recCap.captchaKind || 'recaptcha'; pf.sitekey = recCap.captchaSitekey;
      captchaState.prefetch = pf; captchaState.count++;
    }
    const navT0 = Date.now();
    const nav = await navigate(null, null, site.url, {
      freshContext: true, progress,
      savedRoute: site.route || (site.flow && site.flow.route) || null,
      tried: routesTried,
      onAttempt: (n) => { attemptCount = n; },
      onDiag: (d) => { lastDiag = d; },
    });
    context = nav.context; page = nav.page; usedRoute = nav.route;
    timing.page = Date.now() - navT0;

    let gridAsks = 0;
    let generalAsks = 0;
    let lastStuckSig = ''; let sameStuckAsks = 0;
    let stuckRechecks = 0;
    // Stuck-run fix (2026-12-17): lagatar khali-fields steps (form kabhi
    // aaya hi nahi) par loop todo — warna user lock phasa rehta hai.
    // Setup me admin khud button chunta hai, isliye wahan cap nahi.
    let emptyStreak = 0;
    let cooldownWaited = false;

    for (let step = 1; step <= 25; step++) {
      if (shouldStop && shouldStop()) {
        return finish({ ok: false, steps, account, summary: privacy.issueMessage('run rok diya gaya') });
      }
      const stepStartedAt = Date.now();
      await waitRedirectSettle(page, progress, `step ${step}`);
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
          !/test|local|demo/i.test(info.prefetchCaptcha.sitekey)) {
        const cap = info.prefetchCaptcha;
        captchaState.count++;
        const pf = startCaptchaPrefetch(cap.kind, cap.sitekey, cap.solveUrl || info.url);
        pf.kind = cap.kind; pf.sitekey = cap.sitekey;
        captchaState.prefetch = pf;
        Promise.resolve(progress('🧩 Captcha background me Arkose API se solve kar raha hoon...')).catch(() => {});
      }
      // Log me site URL/naam kabhi nahi (privacy encryption).
      console.log(`[create] step ${step}: fields=[${fields.map((f) => f.kind).join(',')}] captcha=${(info.captcha && info.captcha.kind) || 'none'}`);
      if (info.diag) lastDiag = info.diag;
      if (!fields.length && !(info.buttons || []).length) {
        logDiag(usedRoute, attemptCount, 0, info, page, null);
      }

      const record = { fields: [], button: null, captcha: info.captcha ? info.captcha.kind : null, grid: false,
        ...(setup && info.directForm ? { directForm: info.directForm } : {}),
        ...(setup && info.captcha && info.captcha.sitekey
          ? { captchaKind: info.captcha.kind, captchaSitekey: info.captcha.sitekey } : {}) };
      const finishStep = () => { if (setup) steps.push(record); recIdx++; };

      // Security block / cooldown
      if (info.challenge && info.challenge.blocked && !fields.length) {
        const mins = info.challenge.cooldownMinutes;
        if (!cooldownWaited && mins && mins <= 12) {
          cooldownWaited = true;
          await progress(`⏳ Site ne security block lagaya hai (${mins} minute). Wait karke dobara try karunga, run band mat karo...`);
          await page.waitForTimeout((mins * 60 + 15) * 1000);
          const reNav = await navigate(context, page, site.url, {
            progress, savedRoute: usedRoute,
            onAttempt: (n) => { attemptCount += n; },
            onDiag: (d) => { lastDiag = d; },
          });
          context = reNav.context; page = reNav.page;
          if (reNav.route) usedRoute = reNav.route;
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
          summary: form404Summary() });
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
            await progress('▶️ Submit / aage wala button dabaa raha hoon...');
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
          if (solved === 'failed' || solved === 'limit') {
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
          const pacedMs = 400 - (Date.now() - stepStartedAt);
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
          await progress('▶️ Submit / aage wala button dabaa raha hoon...');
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
            summary: form404Summary() });
        }
        if (generalAsks < 3) {
          generalAsks++;
          const shot = await shotOf(page);
          // Setup me button options inline do (screenshot sirf admin ko,
          // Privacy ON par bot screenshot rokta hai) + dobara-check.
          if (setup && askButton && rankButtons(info.buttons).length) {
            askedAny = true;
            const chosen = await askButton(rankButtons(info.buttons), info, { image: shot, recheck: true });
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
          const rankedBtns = rankButtons(info.buttons);
          const btnList = rankedBtns.map((b, i) => `${i + 1}. ${b.text}`).join('\n');
          const sig = info.buttons.map((b) => b.text).join('|');
          sameStuckAsks = sig === lastStuckSig ? sameStuckAsks + 1 : 1;
          lastStuckSig = sig;
          if (sameStuckAsks > 2) {
            // Wahi haal baar-baar: wahi message phir mat bhejo, saaf
            // code ke saath ruk jao (loop/lock nahi phansega).
            return finish({ ok: false, screenshot: shot, steps, account,
              summary: form404Summary() });
          }
          const answer = await askWrap(
            `${setup ? '🛠 Setup: ' : ''}🤔 Page par aage ka raasta saaf nahi hai (screenshot dekho):\n` +
            (btnList ? `Kaunsa button dabaaun? Number ya naam bhejo:\n${btnList}\n`
                     : `Page par koi button/form nahi dikha (code: FORM-404).\n` +
                       `Page khula lekin form nahi mila — ${attemptCount || 1} koshish, har baar naya proxy try kiya.\n`) +
            `"dobara" bhejo to page phir se check karunga, ya "rukna" bhejo to yahin band kar dunga.`,
            { kind: 'general', buttons: rankedBtns.map((b) => b.text) }, { image: shot });
          if (/^rukna|band karo|stop$/i.test(String(answer || '').trim())) {
            return finish({ ok: false, screenshot: shot, steps, account,
              summary: form404Summary() });
          }
          if (!answer) return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
          const num = parseInt(String(answer).trim(), 10);
          const chosen = (!isNaN(num) && rankedBtns[num - 1]) ||
            rankedBtns.find((b) => b.text.toLowerCase().includes(String(answer).trim().toLowerCase()));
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

      // Fields bharo — live me sirf prakar, value kabhi nahi.
      await progress(`📝 Form mila (step ${step}) — ${fields.length} field: ${fields.map((f) => f.kind).join(', ')}. Bhar raha hoon...`);
      const formT0 = Date.now();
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
        await progress(`✍️ ${field.kind} bhar raha hoon...`);
        await fillField(page, field, value);
        // value kabhi log nahi (OTP/password safety)
      }

      console.log(`[timing] form=${Date.now() - formT0}ms fields=${fields.length}`);
      await page.waitForTimeout(info.challenge && info.challenge.verifyHuman ? 200 : 50);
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
      if (captchaResult === 'failed' || captchaResult === 'limit') {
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
            summary: form404Summary() });
        }
        if (generalAsks < 3) {
          generalAsks++;
          const shot = await shotOf(page);
          if (setup && askButton && rankButtons(info.buttons || []).length) {
            askedAny = true;
            const chosenBtn = await askButton(rankButtons(info.buttons), info, { image: shot, recheck: true });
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
          const rankedBtns = rankButtons(info.buttons || []);
          const btnList = rankedBtns.map((b, i) => `${i + 1}. ${b.text}`).join('\n');
          const answer = await askWrap(
            `${setup ? '🛠 Setup: ' : ''}🤔 Form bhar diya lekin aage badhne wala button nahi mil raha (screenshot dekho).\n` +
            (btnList ? `Page par ye button hain, number ya naam bhejo:\n${btnList}\n`
                     : `Page par koi button nahi dikha (code: BTN-404).\n`) +
            `"dobara" bhejo to phir check karunga, ya "rukna" bhejo to yahin band kar dunga:`,
            { kind: 'general', buttons: rankedBtns.map((b) => b.text) }, { image: shot });
          if (/^rukna|band karo|stop$/i.test(String(answer || '').trim())) {
            return finish({ ok: false, screenshot: shot, steps, account,
              summary: privacy.issueMessage('submit button nahi mila') });
          }
          if (!answer) return finish({ ok: false, steps, account, summary: privacy.issueMessage('cancel ho gaya') });
          const num = parseInt(String(answer).trim(), 10);
          const chosen = (!isNaN(num) && rankedBtns[num - 1]) ||
            rankedBtns.find((b) => b.text.toLowerCase().includes(String(answer).trim().toLowerCase()));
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
      const pacedMs = 400 - (Date.now() - stepStartedAt); // speed: lamba pace wait nahi
      if (pacedMs > 0) await page.waitForTimeout(pacedMs);
      record.button = btn.text;
      finishStep();
      if (!(await refreshCaptchaIfStale(page, progress, captchaState))) {
        const shot = await shotOf(page);
        return finish({ ok: false, screenshot: shot, steps, account,
          summary: privacy.issueMessage('captcha solve nahi hua') });
      }
      await progress('▶️ Submit / aage wala button dabaa raha hoon...');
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
    if (e && e.attempts) attemptCount = Math.max(attemptCount, e.attempts);
    if (e && e.diag) lastDiag = e.diag;
    console.log(`[create] run fail: ${privacy.issueMessage(e && e.message)}`);
    const shot = page ? await shotOf(page) : null;
    return finish({
      ok: false, screenshot: shot, steps, account,
      retryable: e.chromium || manual ? false : !askedAny,
      summary: /form nahi mila|empty-fields/.test(String(e && e.message))
        ? form404Summary()
        : privacy.issueMessage(e && e.message, e.chromium ? 'BRW-503' : 'GEN-500'),
      error: privacy.issueMessage(e && e.message),
    });
  } finally {
    if (context) await context.close().catch(() => {});
  }
}


// ---- HTTP-first setup discovery (2026-12-18, speed target) ----
// Browser ke bahut saare bade script jawab tunnel/public raaste par
// kat sakte hain (muse.ai browser 0/10, document seedha 5.6-6.9s).
// Isliye setup me pehle proxy se seedha HTML laakar form parse karo:
// form mile to wahi step-by-step sawaal admin se poochho aur wahi
// saved-flow structure banao jo browser setup banata hai, taaki replay
// direct-submit se 5-7s ke andar ja sake. Form na mile (SPA) ya HTTP
// submit saaf reject ho to browser wala purana rasta chalega. Browser
// PAGE-408/FORM-404 de to ek baar HTTP phir try hoga (naya proxy).
// Niyam wahi: proxy-only (direct kabhi nahi), har koshish naya proxy
// session, US main -> Telangana backup, log me sirf ginti + issue
// code (site naam/link/text/key kabhi nahi), flow encrypted save.
const HTTP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const httpHeaders = (kind) => ({
  'user-agent': HTTP_UA,
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': kind === 'us' ? 'en-US,en;q=0.9' : 'en-IN,en;q=0.9',
});

async function fetchPageViaProxy(kind, url, { session = null, cookies = '', timeoutSec = 30, maxTry = null } = {}) {
  let current = url;
  let sess = session;
  let jar = cookies;
  for (let hop = 0; hop <= 3; hop++) {
    const res = await createProxy.fetchViaProxy(kind, current, {
      session: sess, timeoutSec, maxTry,
      headers: { ...httpHeaders(kind), ...(jar ? { cookie: jar } : {}) },
    });
    if (!res) return null;
    sess = res.session;
    jar = httpForm.cookiesFromHeaders(res.headers, jar);
    const location = res.headers && (res.headers.location || res.headers.Location);
    if (res.status >= 300 && res.status < 400 && location && hop < 3) {
      try { current = new URL(location, current).toString(); } catch (_) { break; }
      continue;
    }
    return { ...res, url: current, cookies: jar };
  }
  return null;
}

// Sirf form-discovery: proxy se document, parse, ginti. Login/account
// bilkul nahi — ye sirf page padhta hai.
async function discoverHttpForm(rawUrl, { tryAllRoutes = false, progress = null } = {}) {
  const url = normalizeUrl(rawUrl);
  const kinds = routeStats.orderKinds(['us', 'in'].filter((k) => createProxy.proxyConfig(k).configured));
  const routesTried = [];
  let last = null;
  const discStartedAt = Date.now();
  // Tunnel flap: dono route proxy-fail (status 0) dein to 12s ruk kar
  // ek round aur, nayi line/session se — flap 30-60s me nikal jata
  // hai. SPA/block (page aaya) par dusra round nahi, samay barbaad.
  // Kul cap: dusra round sirf jab pehla 35s ke andar khatm hua ho.
  for (let round = 1; round <= 2; round++) {
  let proxyFailOnly = kinds.length > 0;
  for (const kind of kinds) {
    const label = kind === 'us' ? 'US proxy' : 'Telangana proxy';
    if (progress) { try { await progress(`🌐 ${label} se page khol raha hoon (seedha raasta, round ${round})...`); } catch (_) {} }
    if (!routesTried.includes(label)) routesTried.push(label);
    const t0 = Date.now();
    // Safal discovery 3-8s me aati hai; kharab line ko 12s se zyada
    // mat pakdo, dusri koshish nayi line se, phir backup route.
    const res = await fetchPageViaProxy(kind, url, round === 1 ? { timeoutSec: 12, maxTry: 2 } : { timeoutSec: 8, maxTry: 1 });
    const ms = Date.now() - t0;
    if (!res) {
      routeStats.record(kind === 'us' ? 'us-desktop' : 'proxy-desktop', false, ms);
      if (progress) { try { await progress(`❌ ${label} se page nahi khula (${Math.round(ms / 1000)} second) — dusri line try karunga.`); } catch (_) {} }
      console.log(`[create] http discovery kind=${kind} fail ms=${ms}`);
      last = { usable: false, kind, status: 0, ms, routesTried, attempts: routesTried.length };
      continue;
    }
    routeStats.record(kind === 'us' ? 'us-desktop' : 'proxy-desktop', res.status < 400, ms);
    const info = httpForm.parsePage(res.body, res.url);
    if (progress) { try { await progress(`✅ Page khul gaya (${label}, ${(ms / 1000).toFixed(1)} second) — form me ${info.fields.length} field mile.`); } catch (_) {} }
    const usable = res.status < 400 && httpForm.formUsableForHttp(info);
    console.log(
      `[create] http discovery kind=${kind} status=${res.status} ms=${ms} ` +
      `forms=${info.diag.forms} inputs=${info.diag.inputs} fields=${info.fields.length} ` +
      `buttons=${info.diag.buttonsRaw} links=${info.diag.links} usable=${usable ? 1 : 0}`);
    last = {
      usable, kind, route: kind === 'us' ? 'us-desktop' : 'proxy-desktop',
      status: res.status, ms, info, form: info.form, url: res.url,
      session: res.session, cookies: res.cookies, routesTried,
      attempts: routesTried.length, diag: info.diag,
    };
    proxyFailOnly = false;
    if (usable) return last;
    // Saaf 200 SPA page (form/input hi nahi): dusra proxy bhi wahi
    // dega, samay barbaad mat karo — browser raasta chalega. Block/
    // checking ya form hote hue bhi na chale to Telangana backup try.
    // Page saaf 200 aaya lekin HTTP-submit layak nahi (SPA): dusra
    // proxy bhi wahi dega aur 5-57s khayega (muse.ai par naapa) —
    // seedha browser raaste par jao. Block/checking ho tabhi backup.
    const spaShell = res.status < 400 &&
      !(info.challenge && (info.challenge.verifyHuman || info.challenge.blocked));
    if (spaShell && !tryAllRoutes) { proxyFailOnly = false; break; }
  }
  if (!proxyFailOnly || round === 2) break;
  if (Date.now() - discStartedAt > 35000) break;
  console.log('[create] http discovery proxy-fail — flap ruk kar dusra round');
  if (progress) { try { await progress(`⏳ Proxy/tunnel atka lagta hai — ${Math.round(FLAP_ROUND_MS / 1000)} second ruk kar nayi line se phir try karunga...`); } catch (_) {} }
  await sleep(FLAP_ROUND_MS);
  }
  return last || { usable: false, status: 0, ms: 0, routesTried, attempts: 0 };
}

async function httpSetup(opts, discovery) {
  const { ask, askButton } = opts;
  const progress = async (t) => { try { await opts.progress(t); } catch (_) {} };
  const identity = {
    name: randomName(), dob: randomDob(), username: null, password: null,
    email: null, emailFromApi: false,
  };
  identity.username = randomUsername(identity.name);
  identity.password = randomPassword();
  const account = { name: identity.name.full, username: null, email: null, password: null };
  const steps = [];
  const finish = (obj) => ({
    ...obj, steps, account, route: discovery.route,
    routesTried: [...discovery.routesTried], attempts: discovery.attempts,
    sensitiveValues: [],
  });
  const setupAsk = async (prompt, field) => ask(
    `🛠 Setup: ${prompt}\n(Agli baar se bot ye khud banayega — abhi value bhejo, ya "auto" likho to bot khud bana lega)`,
    field, {});

  // Ek field ki value + source — browser setup ke wahi sawaal/niyam.
  async function resolveHttpValue(field, info) {
    if (isHumanCheckbox(field)) return { value: field.value || 'on', source: 'verify_tick' };
    if (fieldKindUnclear(field)) {
      const choice = await ask(
        '🛠 Setup: Ek field ka prakar saaf nahi hai. Ye kya hai? Number bhejo:\n' +
        '1. Email\n2. Mobile number\n3. Username\n4. Naam\n5. Password\n6. OTP\n7. Aise hi text',
        field, {});
      const kinds = { 1: 'email', 2: 'mobile', 3: 'username', 4: 'name', 5: 'password', 6: 'otp', 7: 'text' };
      const picked = kinds[parseInt(choice, 10)];
      if (picked) field.kind = picked;
    }
    if (field.kind === 'challenge_math') {
      const solved = solveMath(field.label) || solveMath(info.bodyText);
      if (solved !== null) return { value: solved, source: 'math_auto' };
      const v = await ask(promptFor(field), field, {});
      return { value: v, source: 'ask_user' };
    }
    if (['name', 'name_first', 'name_last'].includes(field.kind)) {
      const autoVal = field.kind === 'name_first' ? identity.name.first
        : field.kind === 'name_last' ? identity.name.last : identity.name.full;
      const v = await setupAsk(promptFor(field), field);
      if (v === null || v === undefined || v === '') return { value: v, source: 'auto_name' };
      return { value: /^auto$/i.test(String(v).trim()) ? autoVal : v, source: 'auto_name' };
    }
    if (['dob', 'dob_day', 'dob_month', 'dob_year'].includes(field.kind)) {
      const d = identity.dob;
      const autoVal = field.kind === 'dob_day' ? String(d.day)
        : field.kind === 'dob_month' ? String(d.month)
        : field.kind === 'dob_year' ? String(d.year)
        : formatDobForField(d, field);
      const v = await setupAsk(promptFor(field), field);
      if (v === null || v === undefined || v === '') return { value: v, source: 'auto_dob' };
      return { value: /^auto$/i.test(String(v).trim()) ? autoVal : v, source: 'auto_dob' };
    }
    if (field.kind === 'username') {
      const v = await setupAsk(promptFor(field), field);
      if (v === null || v === undefined || v === '') return { value: v, source: 'auto_username' };
      const val = /^auto$/i.test(String(v).trim()) ? identity.username : String(v).trim();
      account.username = val;
      return { value: val, source: 'auto_username' };
    }
    if (field.kind === 'password') {
      const v = await setupAsk('🔑 Password bhejo:', field);
      if (v === null || v === undefined || v === '') return { value: v, source: 'auto_password' };
      const val = /^auto$/i.test(String(v).trim()) ? identity.password : String(v);
      account.password = val;
      return { value: val, source: 'auto_password' };
    }
    if (field.kind === 'email' || field.kind === 'email_or_mobile') {
      if (identity.email) { account.email = identity.email; return { value: identity.email, source: 'auto_email' }; }
      if (emailApi.configured()) {
        await progress('📧 Email API se email le raha hoon...');
        const r = await emailApi.getNewEmail().catch(() => null);
        if (r && r.ok) {
          identity.email = r.email; identity.emailFromApi = true; account.email = r.email;
          await progress('📧 Email mil gaya, bhar raha hoon...');
          return { value: r.email, source: 'auto_email' };
        }
        await progress('⚠️ Email API se email nahi mila — haath se mang raha hoon. (code: EMAIL-503)');
      }
      const v = await ask(
        '🛠 Setup: 📧 Email bhejo (agli baar bot Email API se khud lega — admin panel me Email API base URL + key dalna):',
        field, {});
      if (v && String(v).includes('@')) { identity.email = String(v).trim(); account.email = identity.email; }
      return { value: v, source: 'auto_email' };
    }
    if (field.kind === 'otp') {
      if (info.demoOtp) {
        await progress('🔐 Demo OTP page par dikh raha hai, wahi bhar raha hoon...');
        return { value: info.demoOtp, source: 'demo_otp' };
      }
      if (identity.email && identity.emailFromApi && emailApi.configured()) {
        await progress('📧 Email par aaya code padh raha hoon...');
        const code = await emailApi.waitForCode(identity.email, { progress }).catch(() => null);
        if (code) return { value: code, source: 'email_code' };
        await progress('⚠️ Email par code nahi aaya — haath se mang raha hoon.');
      }
      const v = await ask(promptFor(field), field, {});
      return { value: v, source: 'email_code' };
    }
    if (field.kind === 'checkbox') {
      const onValue = field.value || 'on';
      if (field.checked) return { value: onValue, source: 'checkbox_yes', fixedValue: onValue };
      const v = await ask(promptFor(field), field, {});
      if (v === null || v === undefined || v === '') return { value: v, source: 'checkbox_yes' };
      const yes = /^(yes|y|haan|ok|1)$/i.test(String(v).trim());
      return { value: yes ? onValue : undefined, source: 'checkbox_yes', fixedValue: onValue };
    }
    if (field.tag === 'select') {
      const v = await ask(`🛠 Setup: ${promptFor(field)}`, field, {});
      if (v === null || v === undefined || v === '') return { value: v, source: 'fixed' };
      const opts2 = field.options || [];
      const n = parseInt(v, 10);
      const chosen = (!isNaN(n) && opts2[n - 1]) ? opts2[n - 1].value
        : (opts2.find((o) => o.value === String(v) || o.text.toLowerCase() === String(v).toLowerCase()) || {}).value || v;
      return { value: chosen, source: 'fixed', fixedValue: chosen };
    }
    if (field.kind === 'mobile' || field.kind === 'file') {
      const v = await ask(`🛠 Setup: ${promptFor(field)}`, field, {});
      return { value: v, source: 'ask_user' };
    }
    const v = await ask(`🛠 Setup: ${promptFor(field)}`, field, {});
    return { value: v, source: 'fixed', fixedValue: v };
  }

  let info = discovery.info;
  let form = discovery.form;
  let pageUrl = discovery.url;
  let session = discovery.session;
  let cookies = discovery.cookies || '';
  const kind = discovery.kind;
  let rechecks = 0;

  for (let step = 1; step <= 6; step++) {
    if (opts.shouldStop && opts.shouldStop()) {
      return finish({ ok: false, httpFinal: true, summary: privacy.issueMessage('run rok diya gaya') });
    }
    const cap = form.captcha || info.captcha;
    // Captcha token background me Arkose API se (sawaal poochhte-poochhte
    // ready) — bot khud checkbox kabhi nahi dabata.
    let captchaPromise = null;
    let captchaSolvedAt = 0;
    if (cap && cap.sitekey && !/test|local|demo/i.test(cap.sitekey)) {
      await progress('🧩 Captcha background me Arkose API se solve kar raha hoon...');
      captchaPromise = solveCaptcha(cap.kind, cap.sitekey, cap.solveUrl || pageUrl)
        .then((t) => { if (t) captchaSolvedAt = Date.now(); return t; })
        .catch(() => null);
    }
    // Radio group ek sawaal me: ek hi naam wale radio ek field banein.
    const rawFields = form.fields.map((f) => ({ ...f, kind: classifyField(f) }));
    const fields = [];
    const radioSeen = new Set();
    for (const f of rawFields) {
      if (f.type === 'radio') {
        if (radioSeen.has(f.name)) continue;
        radioSeen.add(f.name);
        const group = rawFields.filter((x) => x.type === 'radio' && x.name === f.name);
        fields.push({
          ...f, kind: 'checkbox',
          label: f.label || f.name,
          options: group.map((g) => ({ value: g.value || 'on', text: g.label || g.value || 'on' })),
          radio: true,
        });
      } else fields.push(f);
    }
    console.log(`[create] http setup step ${step}: fields=[${fields.map((f) => f.kind).join(',')}] captcha=${(cap && cap.kind) || 'none'}`);
    await progress(`📝 Form mila (step ${step}) — ${fields.length} field: ${fields.map((f) => f.kind).join(', ')}. Bhar raha hoon...`);
    const record = {
      fields: [], button: null, captcha: cap ? cap.kind : null, grid: false,
      directForm: {
        action: form.action, method: form.method, enctype: form.enctype,
        hidden: form.hidden.map((h) => h.name),
        http: true,
        needsFreshPage: Boolean(form.hidden.length ||
          Object.keys(form.defaults || {}).length || cookies),
      },
      ...(cap && cap.sitekey ? { captchaKind: cap.kind, captchaSitekey: cap.sitekey } : {}),
    };
    const values = { ...(form.defaults || {}) };
    for (const h of form.hidden) values[h.name] = h.value;
    for (const field of fields) {
      await progress(`✍️ ${field.kind} bhar raha hoon...`);
      let resolved;
      if (field.radio) {
        const prompt = `🛠 Setup: 📋 ${field.label || field.name} choose karo, number bhejo:\n` +
          field.options.map((o, i) => `${i + 1}. ${o.text}`).join('\n');
        const v = await ask(prompt, field, {});
        if (v === null || v === undefined || v === '') {
          return finish({ ok: false, httpFinal: true, summary: privacy.issueMessage('cancel ho gaya') });
        }
        const n = parseInt(v, 10);
        const chosen = (!isNaN(n) && field.options[n - 1]) ? field.options[n - 1].value : v;
        resolved = { value: chosen, source: 'fixed', fixedValue: chosen };
      } else {
        resolved = await resolveHttpValue(field, info);
      }
      if (resolved.value === null || resolved.value === '') {
        return finish({ ok: false, httpFinal: true, summary: privacy.issueMessage('cancel ho gaya') });
      }
      record.fields.push({
        kind: field.kind, name: field.name || '', label: field.label || '',
        source: resolved.source,
        ...(resolved.fixedValue !== undefined ? { fixedValue: resolved.fixedValue } : {}),
      });
      if (resolved.value !== undefined) values[field.name] = resolved.value;
    }
    // Button admin chunta hai — wahi sawaal jo browser setup poochhta hai.
    const buttons = form.buttons.length ? form.buttons
      : [{ idx: 0, text: 'Submit', type: 'submit', name: '', value: '' }];
    let btn = null;
    // HTTP form ke button form ke andar hi hote hain — ek saaf ho to
    // khud chun lo, warna seemit options.
    const httpBtns = buttons.map((b) => ({ ...b, inForm: true, zone: 'form', tag: 'button' }));
    btn = autoPickButton(httpBtns);
    if (!btn && askButton) {
      btn = await askButton(rankButtons(httpBtns).length ? rankButtons(httpBtns) : httpBtns.slice(0, 5), info, { recheck: step === 1 });
      if (!btn) return finish({ ok: false, httpFinal: true, summary: privacy.issueMessage('cancel ho gaya') });
      if (btn.recheck) {
        if (step === 1 && rechecks < 2) {
          rechecks++;
          await progress('🔄 Page phir se check kar raha hoon...');
          const fresh = await discoverHttpForm(opts.site.url);
          if (fresh.usable) {
            discovery = fresh; info = fresh.info; form = fresh.form;
            pageUrl = fresh.url; session = fresh.session; cookies = fresh.cookies || '';
            steps.length = 0;
            step = 0;
            continue;
          }
        }
        return finish({ ok: false, httpClearFail: true, summary: privacy.issueMessage('form nahi mila (empty-fields)') });
      }
    } else {
      btn = pickButton(buttons) || buttons[0];
    }
    record.button = btn.text;
    if (btn.name) {
      values[btn.name] = btn.value || '';
      record.directForm.buttonName = btn.name;
      record.directForm.buttonValue = btn.value || '';
    }
    if (captchaPromise) {
      let token = await captchaPromise;
      // Jawab dene me samay laga ho to token purana — submit se just
      // pehle fresh solve (ek retry bhi). Bina token submit kabhi nahi.
      if (!token || Date.now() - captchaSolvedAt > 100000) {
        await progress('🧩 Captcha token fresh solve kar raha hoon (submit se pehle)...');
        token = await solveCaptcha(cap.kind, cap.sitekey, cap.solveUrl || pageUrl).catch(() => null)
          || await solveCaptcha(cap.kind, cap.sitekey, cap.solveUrl || pageUrl).catch(() => null);
      }
      if (!token) {
        return finish({ ok: false, httpFinal: true, summary: privacy.issueMessage('captcha solve nahi hua') });
      }
      values[httpForm.CAPTCHA_TOKEN_FIELDS[cap.kind] || 'g-recaptcha-response'] = token;
      await progress('✅ Captcha Arkose API se solve ho gaya.');
    }
    // Admin ke jawab me samay laga ho to hidden/CSRF purana ho sakta
    // hai — submit se pehle wahi session se page taaza karo.
    if (step === 1 && record.directForm.needsFreshPage) {
      const fresh = await fetchPageViaProxy(kind, pageUrl, { session, cookies, timeoutSec: 12, maxTry: 2 });
      if (fresh && fresh.status < 400) {
        const freshInfo = httpForm.parsePage(fresh.body, fresh.url);
        const match = freshInfo.forms.find((f) =>
          f.action === form.action ||
          f.fields.some((x) => fields.some((y) => y.name === x.name)));
        if (match) {
          for (const [k, v] of Object.entries(match.defaults || {})) {
            if (!(k in values) || values[k] === (form.defaults || {})[k]) values[k] = v;
          }
          for (const h of match.hidden) values[h.name] = h.value;
          record.directForm.hidden = match.hidden.map((h) => h.name);
          record.directForm.action = match.action;
          form = { ...form, action: match.action, method: match.method, enctype: match.enctype };
        }
        session = fresh.session; cookies = fresh.cookies;
      }
    }
    await progress('▶️ Form seedha submit kar raha hoon...');
    const submitT0 = Date.now();
    let res;
    if (form.method === 'get') {
      const u = new URL(form.action);
      for (const [k, v] of Object.entries(values)) {
        if (v !== undefined) u.searchParams.set(k, String(v));
      }
      res = await createProxy.fetchViaProxy(kind, u.toString(), {
        session, timeoutSec: 30,
        headers: { ...httpHeaders(kind), referer: pageUrl, ...(cookies ? { cookie: cookies } : {}) },
      });
    } else {
      const encoded = httpForm.encodeBody(values, form.enctype);
      res = await createProxy.fetchViaProxy(kind, form.action, {
        method: 'POST', session, timeoutSec: 30,
        headers: {
          ...httpHeaders(kind), referer: pageUrl,
          'content-type': encoded.contentType,
          ...(cookies ? { cookie: cookies } : {}),
        },
        body: encoded.body,
      });
    }
    const submitMs = Date.now() - submitT0;
    if (!res) {
      console.log(`[create] http setup submit fail ms=${submitMs}`);
      return finish({ ok: false, httpAmbiguous: true, summary: privacy.issueMessage('page load timeout') });
    }
    session = res.session;
    cookies = httpForm.cookiesFromHeaders(res.headers, cookies);
    const location = res.headers && (res.headers.location || res.headers.Location);
    const verdict = httpForm.classifyResponse({
      status: res.status, body: res.body, location, pageUrl: form.action,
    });
    console.log(`[create] http setup submit status=${res.status} ms=${submitMs} verdict=${verdict}`);
    steps.push(record);
    if (verdict === 'success') {
      return finish({ ok: true, summary: '✅ Account ban gaya!' });
    }
    if (verdict === 'next') {
      const nextInfo = httpForm.parsePage(res.body, form.action);
      const nextForm = nextInfo.form;
      const sameFields = nextForm &&
        nextForm.fields.map((f) => f.name).sort().join('|') ===
        form.fields.map((f) => f.name).sort().join('|');
      if (nextForm && httpForm.formUsableForHttp(nextInfo) && !sameFields) {
        info = nextInfo; form = nextForm; pageUrl = form.action;
        continue;
      }
      return finish({ ok: false, httpClearFail: true, summary: privacy.issueMessage('site ne details accept nahi ki') });
    }
    if (verdict === 'error') {
      const plain = httpForm.stripTags(res.body).slice(0, 800);
      const blocked = res.status === 403 || res.status === 429;
      return finish({
        ok: false, httpClearFail: true,
        summary: privacy.issueMessage(blocked ? `status ${res.status}` : plain, 'FORM-422'),
      });
    }
    // Ambiguous: account bana ya nahi, pakka nahi — browser se dobara
    // bana kar dohra account mat banao, admin ko saaf code do.
    return finish({
      ok: false, httpAmbiguous: true,
      summary: privacy.issueMessage('site ne details accept nahi ki'),
    });
  }
  return finish({ ok: false, httpFinal: true, summary: privacy.issueMessage('bahut steps ho gaye', 'PAGE-404') });
}

// Direct form submit fast path (speed target): setup me form ka
// action/method record hua ho, ek hi step ho, OTP/grid/file na ho to
// browser khole bina proxy se seedha submit. Captcha ho to token
// Arkose API se parallel aata hai. Hidden/CSRF ho to pehle page
// taaza, na ho to seedha submit (ek hi proxy request — 5-7s yahi
// mumkin hai). Fail ho to browser wala purana rasta chalega.
async function tryDirectReplay(opts) {
  const flow = opts.site && opts.site.flow;
  if (!flow || !Array.isArray(flow.steps) || flow.steps.length !== 1) return null;
  const step = flow.steps[0];
  const df = step.directForm;
  if (!df || !df.action || step.grid) return null;
  if (step.captcha && !step.captchaSitekey) return null;
  const fields = step.fields || [];
  if (!fields.length || fields.some((f) => !f.name ||
      ['otp', 'file', 'grid', 'challenge_math'].includes(f.kind) ||
      (f.source && !/^auto_|^fixed|checkbox_yes|verify_tick/.test(f.source) && f.fixedValue === undefined))) return null;
  const name = randomName(); const dob = randomDob();
  const identity = { name, dob, username: randomUsername(name), password: randomPassword(), email: null };
  const values = {};
  let needsEmail = false;
  for (const f of fields) {
    if (f.fixedValue !== undefined) { values[f.name] = f.fixedValue; continue; }
    if (f.kind === 'name') values[f.name] = name.full;
    else if (f.kind === 'name_first') values[f.name] = name.first;
    else if (f.kind === 'name_last') values[f.name] = name.last;
    else if (f.kind === 'username') values[f.name] = identity.username;
    else if (f.kind === 'password') values[f.name] = identity.password;
    else if (f.kind === 'dob') values[f.name] = formatDobForField(dob, f);
    else if (f.kind === 'dob_day') values[f.name] = String(dob.day);
    else if (f.kind === 'dob_month') values[f.name] = String(dob.month);
    else if (f.kind === 'dob_year') values[f.name] = String(dob.year);
    else if (f.kind === 'checkbox') values[f.name] = 'on';
    else if (f.kind === 'email' || f.kind === 'email_or_mobile') needsEmail = true;
    else return null;
  }
  if (needsEmail && !emailApi.configured()) return null;
  const emailPromise = needsEmail
    ? emailApi.getNewEmail().catch(() => null) : Promise.resolve(null);
  const kinds = routeStats.orderKinds(['us', 'in'].filter((k) => createProxy.proxyConfig(k).configured));
  const progress = async (t) => { try { await opts.progress(t); } catch (_) {} };
  await progress(`⚡ Seedha raasta: ${fields.length} field (${fields.map((f) => f.kind).join(', ')}) taiyaar kar raha hoon...`);
  const needsFreshPage = Boolean(df.needsFreshPage ||
    (Array.isArray(df.hidden) && df.hidden.length));
  const totalT0 = Date.now();
  for (const kind of kinds) {
    await progress(`🌐 ${kind === 'us' ? 'US proxy' : 'Telangana proxy'} se page khol raha hoon${step.captchaSitekey ? ', captcha saath-saath solve ho raha hai' : ''}${needsEmail ? ', email bhi saath le raha hoon' : ''}...`);
    // Page taaza + captcha token + email — teeno parallel.
    const pageT0 = Date.now();
    const pagePromise = needsFreshPage
      ? fetchPageViaProxy(kind, opts.site.url, { timeoutSec: 8, maxTry: 2 })
      : Promise.resolve(null);
    const captchaPromise = step.captchaSitekey
      ? solveCaptcha(step.captchaKind || 'recaptcha', step.captchaSitekey, opts.site.url)
        .catch(() => null)
      : Promise.resolve(null);
    const [pageRes, token, emailRes] = await Promise.all([pagePromise, captchaPromise, emailPromise]);
    const pageMs = needsFreshPage ? Date.now() - pageT0 : 0;
    if (needsEmail) {
      if (!emailRes || !emailRes.ok) return null;
      identity.email = emailRes.email;
      for (const f of fields) if ((f.kind === 'email' || f.kind === 'email_or_mobile') && f.fixedValue === undefined) values[f.name] = identity.email;
    }
    if (step.captchaSitekey && !token) return null;
    const submitValues = { ...values };
    let session = null;
    let cookies = '';
    let action = df.action;
    let method = df.method || 'post';
    let enctype = df.enctype;
    if (needsFreshPage) {
      if (!pageRes || pageRes.status >= 400) {
        routeStats.record(kind === 'us' ? 'us-desktop' : 'proxy-desktop', false, pageMs);
        await progress(`❌ Page nahi khula (${Math.round(pageMs / 1000)} second) — ruk kar dusri line try karunga.`);
        // Tunnel flap ho to turant backup bhi marega: ruk kar jao.
        if (kind !== kinds[kinds.length - 1]) await sleep(FLAP_WAIT_MS);
        continue; // agla proxy, naya IP
      }
      session = pageRes.session; cookies = pageRes.cookies || '';
      const info = httpForm.parsePage(pageRes.body, pageRes.url);
      const match = info.forms.find((f) => f.action === df.action) ||
        info.forms.find((f) => f.fields.some((x) => fields.some((y) => y.name === x.name))) ||
        info.form;
      if (match) {
        action = match.action; method = match.method; enctype = match.enctype;
        for (const [k, v] of Object.entries(match.defaults || {})) {
          if (!(k in submitValues)) submitValues[k] = v;
        }
        for (const h of match.hidden) submitValues[h.name] = h.value;
        const btn = match.buttons.find((b) => step.button &&
          b.text.trim().toLowerCase() === String(step.button).trim().toLowerCase());
        if (btn && btn.name) submitValues[btn.name] = btn.value || '';
      } else if (Array.isArray(df.hidden) && df.hidden.length) {
        continue; // CSRF wala form hi nahi mila — agla proxy/browser
      }
    }
    if (df.buttonName && !(df.buttonName in submitValues)) {
      submitValues[df.buttonName] = df.buttonValue || '';
    }
    if (token) {
      submitValues[httpForm.CAPTCHA_TOKEN_FIELDS[step.captchaKind || 'recaptcha']] = token;
    }
    if (needsFreshPage) routeStats.record(kind === 'us' ? 'us-desktop' : 'proxy-desktop', true, pageMs);
    await progress(`✅ Page taiyaar (${(pageMs / 1000).toFixed(1)} second) — form seedha submit kar raha hoon...`);
    const submitT0 = Date.now();
    let res;
    if (method === 'get') {
      const u = new URL(action, opts.site.url);
      for (const [k, v] of Object.entries(submitValues)) u.searchParams.set(k, String(v));
      res = await createProxy.fetchViaProxy(kind, u.toString(), {
        session, timeoutSec: 15,
        headers: { ...httpHeaders(kind), referer: opts.site.url, ...(cookies ? { cookie: cookies } : {}) },
      });
    } else {
      const encoded = httpForm.encodeBody(submitValues, enctype);
      res = await createProxy.fetchViaProxy(kind, new URL(action, opts.site.url).toString(), {
        method: 'POST', session, timeoutSec: 15,
        headers: {
          ...httpHeaders(kind), referer: opts.site.url,
          'content-type': encoded.contentType,
          ...(cookies ? { cookie: cookies } : {}),
        },
        body: encoded.body,
      });
    }
    const submitMs = Date.now() - submitT0;
    if (!res) {
      console.log(`[create] direct submit fail kind=${kind} page=${pageMs}ms submit=${submitMs}ms`);
      return null; // jawab kho gaya — dohra account ka khatra, browser sambhalega
    }
    const location = res.headers && (res.headers.location || res.headers.Location);
    const verdict = httpForm.classifyResponse({
      status: res.status, body: res.body, location, pageUrl: action,
    });
    console.log(
      `[create] direct submit kind=${kind} page=${pageMs}ms submit=${submitMs}ms ` +
      `total=${Date.now() - totalT0}ms status=${res.status} verdict=${verdict}`);
    if (verdict === 'success') {
      return {
        ok: true, steps: flow.steps, direct: true, ms: Date.now() - totalT0,
        timing: { page: pageMs, form: submitMs, total: Date.now() - totalT0 },
        route: kind === 'us' ? 'us-desktop' : 'proxy-desktop',
        account: { name: name.full, username: identity.username, email: identity.email, password: identity.password },
        summary: '✅ Account ban gaya!',
      };
    }
    // Block wala jawab saaf reject hai — Telangana backup se naya IP try.
    if ((res.status === 403 || res.status === 429) && kind !== kinds[kinds.length - 1]) continue;
    // Captcha/security-check reject: account bana nahi, saaf reject hai —
    // nayi line se fresh token ke saath ek baar aur (loop har baar
    // fresh solve karta hai).
    if (step.captchaSitekey && kind !== kinds[kinds.length - 1] &&
        /security check|captcha|turnstile/i.test(httpForm.stripTags(res.body || '').slice(0, 2000))) {
      await progress('🧩 Site ne captcha token nahi maana — nayi line se fresh token lekar dobara try kar raha hoon...');
      continue;
    }
    return null;
  }
  return null;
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
  if (opts.mode === 'replay' || !opts.mode) {
    const direct = await tryDirectReplay(opts).catch(() => null);
    if (direct) return direct;
  }
  if (opts.mode === 'setup' && process.env.CREATE_HTTP_FIRST !== '0') {
    const setupStartedAt = Date.now();
    let httpSetupTried = false;
    try {
      await opts.progress('🛠 Setup: page seedha proxy se check kar raha hoon (browser se tez)...');
    } catch (_) {}
    const discovery = await discoverHttpForm(opts.site.url, { progress: opts.progress }).catch(() => null);
    if (discovery && discovery.usable) {
      httpSetupTried = true;
      const httpResult = await httpSetup(opts, discovery).catch((e) => ({
        ok: false, httpClearFail: true, steps: [], account: {},
        summary: privacy.issueMessage(e && e.message, 'GEN-500'),
      }));
      if (httpResult.ok || httpResult.httpFinal || httpResult.httpAmbiguous) return httpResult;
      try {
        await opts.progress('🌐 Seedha form submit nahi hua — ab browser wale raaste se setup try kar raha hoon...');
      } catch (_) {}
    }
    const browserResult = await runAttempt(opts);
    if (browserResult.ok || httpSetupTried) return browserResult;
    // Browser PAGE-408/FORM-404 par atka: HTTP ek baar phir, saare
    // proxy raaste (US -> Telangana), har koshish naya session.
    // Kul samay cap: browser lamba atka ho (tunnel der tak down) to
    // upar se HTTP round aur mat jodo — 283s wala chakkar na bane.
    if (Date.now() - setupStartedAt < 120000 &&
        /code: (PAGE-408|FORM-404|PAGE-204)/.test(String(browserResult.summary || ''))) {
      const retry = await discoverHttpForm(opts.site.url, { tryAllRoutes: true, progress: opts.progress }).catch(() => null);
      if (retry && retry.usable) {
        try {
          await opts.progress('⚡ Browser atka, lekin seedha form mil gaya — wahi se setup pura kar raha hoon...');
        } catch (_) {}
        const httpResult = await httpSetup(opts, retry).catch(() => null);
        if (httpResult && httpResult.ok) return httpResult;
        if (httpResult && (httpResult.httpFinal || httpResult.httpAmbiguous)) return httpResult;
      }
    }
    return browserResult;
  }
  const first = await runAttempt(opts);
  if (first.ok || !first.retryable || opts.mode === 'setup' || opts.mode === 'manual') return first;
  // Replay me transport fail (kuch manga hi nahi) to ek baar fresh
  // context se dobara — point sirf final result par ek baar katega.
  try { await opts.progress('🔁 Page/IP par dikkat aayi, thoda ruk kar khud dobara try kar raha hoon (point sirf ek baar katega)...'); } catch (_) {}
  await sleep(FLAP_ROUND_MS); // tunnel flap nikalne do, phir nayi line
  const second = await runAttempt(first.route
    ? { ...opts, site: { ...opts.site, route: first.route } } : opts);
  return { ...second, retried: true };
}

module.exports = { runCreate, discoverHttpForm };
