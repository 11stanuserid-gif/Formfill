// Auto Create Account — Telegram hissa (2026-12-16, Arbaz ki design).
//
// User panel me "🆕 Auto Create Account" button tabhi dikhta hai jab admin
// ON kare (bot/index.js menu). Admin panel (/admin → 🆕 Auto Create) me:
//   - Form Fill / Auto Create dono ke ON/OFF toggle
//   - Sites list + nayi site ka SETUP (sirf admin, ek martaba per site:
//     naam + link do, bot page dekh kar mangega, button admin chunega,
//     flow save ho jayega)
//   - Email API base URL + key (masked) + endpoint + Test button
//   - Hisaab: kisne kab kaunsi site par account banaya
// User site chunta hai, bot recorded flow andha dohraata hai, bana hua
// account (username/email/password) user ko milta hai. 1 point success
// par kat-ta hai, admin exempt, license niyam dono mode par.
// Teen tareeke: 👤 Ek Account (auto), 📦 Bulk Account (kai, manager
// tag + list/file), ✍️ Manual Account (details user deta hai, bot
// ek-ek karke poochhta hai — email/OTP bhi user ka, 2026-12-17).
// Plus 📦 Ready Stock (2026-12-17): admin pehle se account bana kar
// stock me rakhta hai, user stock se turant leta hai — banne ka
// intezaar nahi. Stock password DB me encrypted, admin list me
// masked, poora sirf lene wale ko milta hai.
// Manual privacy + issue code (2026-12-17): manual details wale message
// chat se hat-te hain, hisaab/admin khabar me email/username masked,
// DB me encrypted. Error/issue me sirf qisam + code jata hai — site
// naam/URL/details/site text kabhi nahi, taaki issue surakshit paste
// karke bheja ja sake. Privacy ON par admin ko screenshot nahi jata.
const { Markup } = require('telegraf');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../src/db');
const config = require('../src/config');
const license = require('../src/license');
const createSites = require('../src/create-sites');
const privacy = require('../src/privacy');
const emailApi = require('../src/email-api');
const { runCreate } = require('../src/create-engine');
const { makeLiveProgress } = require('../src/live-progress');
const { normalizeUrl, looksLikeUrl } = require('../src/create-url');

// Jawab ka intezaar (2026-12-18 STOP-499): pehle sirf 5 minute tha,
// koi yaad-dilao nahi, aur timeout par ye bhi nahi pata chalta tha
// kis sawaal ka jawab baki tha. Ab har sawaal ko kam se kam 10 minute,
// aadhe samay par ek reminder, aur band ho to saaf wajah (sirf field
// ka prakar — value/site kabhi nahi).
const ASK_TIMEOUT_MS = Math.max(10 * 60 * 1000,
  Number(process.env.CREATE_ASK_TIMEOUT_MS) || 0);
const ASK_REMINDER_MS = Math.floor(ASK_TIMEOUT_MS / 2);
const ASK_MINUTES = Math.round(ASK_TIMEOUT_MS / 60000);
function askKindLabel(kind) {
  return { email: '📧 Email', email_or_mobile: '📧 Email/number',
    mobile: '📱 Number', otp: '🔐 OTP', password: '🔑 Password',
    username: '👤 Username', name: '✍️ Naam', dob: '🎂 Janm tareekh',
    file: '📎 File', grid: '🖼 Tasveer wala jawab',
    button: '🔘 Button chunna' }[kind] || '✅ Jawab';
}
function clearWaiterTimers(w) {
  if (!w) return;
  // JAD (2026-12-18): yahan galti se clearWaiterTimers(w) khud ko hi
  // bulata tha — jawab (email) aate hi handler RangeError se gir jata
  // tha, ack/resolve kabhi hota hi nahi tha, engine STOP-499 tak
  // intezaar karta tha. Isliye lagta tha email bot tak pahuncha hi nahi.
  if (w.timer) clearTimeout(w.timer);
  if (w.reminderTimer) clearTimeout(w.reminderTimer);
}
// Stuck-run fix (2026-12-17): har run ka overall timeout — run atke to
// lock hamesha khule, user ko RUN-408 mile, restart ki naubat na aaye.
// Setup/manual me admin/user jawab deta hai isliye zyada samay — har
// sawaal 10 minute ka hai, isliye overall cap bhi usi hisaab se bada.
const RUN_TIMEOUT_MS = Number(process.env.CREATE_RUN_TIMEOUT_MS) || 15 * 60 * 1000;
const SETUP_TIMEOUT_MS = Math.max(45 * 60 * 1000,
  Number(process.env.CREATE_SETUP_TIMEOUT_MS) || 0);
const BULK_TIMEOUT_MS = Number(process.env.CREATE_BULK_TIMEOUT_MS) || 60 * 60 * 1000;
const MAX_CREATE_RUNS = 3;
let runningCreates = 0;
// userId -> run shuru hone ka samay. Purana lock (timeout se zyada)
const activeCreateUsers = new Map();
function createLockActive(userId) {
  const started = activeCreateUsers.get(userId);
  if (!started) return false;
  if (Date.now() - started > SETUP_TIMEOUT_MS + 60 * 1000) {
    activeCreateUsers.delete(userId); // phasa hua purana lock khud kholo
    return false;
  }
  return true;
}

// userId -> { resolve, timer, kind } — engine ke sawal ka jawab wait
const waiters = new Map();
// sessionId -> { userId, buttons, resolve, timer } — button choice wait
const buttonWaiters = new Map();
let buttonSessionSeq = 0;
// adminId -> { step, ... } — admin panel text input (site naam/link, email API)
const adminInput = new Map();
// userId -> { step, siteId, count, manager } — bulk account ka setup sawal
const bulkInput = new Map();
// userId -> { stop } — chal raha bulk job (rokne ke liye)
const bulkJobs = new Map();
const MAX_BULK = 50;
// userId -> { step, siteId } — manual account ka manager-tag sawal
const manualInput = new Map();
// userId -> { stop } — chal raha manual run (rokne ke liye)
const manualJobs = new Map();
// userId -> { step, siteId, count, manager } — ready stock lene ke sawal
const stockInput = new Map();
// adminId -> { stop } — chal raha stock bharna (rokne ke liye)
const stockFillJobs = new Map();
const MAX_STOCK = 50;

// Setup/account/manual/bulk/stock ka koi bhi flow chal raha hai kya?
// bot/index.js isse Form Fill number-flow ko rokta hai: chal rahe
// flow ke dauran number aaye to wo Form Fill kabhi active na kare
// (2026-12-18: setup me number dene par Form Fill chalu ho gaya tha,
// kyunki do sawalon ke beech waiter nahi tha aur text aage gir gaya).
function isCreateFlowActive(userId) {
  if (waiters.has(userId) || adminInput.has(userId) || bulkInput.has(userId) ||
      manualInput.has(userId) || stockInput.has(userId) ||
      bulkJobs.has(userId) || manualJobs.has(userId) || stockFillJobs.has(userId)) return true;
  for (const bw of buttonWaiters.values()) if (bw.userId === userId) return true;
  return createLockActive(userId);
}

function cbtn(text, data) {
  const t = String(text);
  let style = 'primary';
  if (/Remove|Delete|Cancel|OFF karo|Band/.test(t)) style = 'danger';
  else if (/Add|Setup|ON karo|Test|Chalao/.test(t)) style = 'success';
  return { text, callback_data: data, style };
}

function setupCreate(bot, deps) {
  const { mainMenuKeyboard, isAdminUser } = deps;
  const isAdmin = (ctx) => Boolean(ctx.from && isAdminUser(ctx.from.id));
  // Dikhane wala site naam: user ko apni site ka asli naam, admin
  // panel/hisaab/notification me Privacy ON (ya locked) par masked.
  const dn = (site, audience) => createSites.displayName(site, audience);
  const privacyLocked = () => privacy.passphraseSet() && !privacy.isUnlocked();
  const lockedText = '🔒 Privacy locked hai — site details band hain. Admin ko /admin → 🆕 Auto Create → 🔒 Privacy me passphrase de kar unlock karna hoga, tabhi account banega.';

  function makeAsk(ctx) {
    return async (prompt, field, opts = {}) => {
      // Waiter prompt bhejne se PEHLE lagao: prompt jaate-jaate user
      // jawab (khaas kar number) bhej de to wo Form Fill flow me na
      // gire, yahi flow use le.
      const kind = (field && field.kind) || 'text';
      const label = askKindLabel(kind);
      prompt = `${prompt}\n⏳ Jawab ke liye ${ASK_MINUTES} minute hain — ${label} bhejna hai.`;
      const answer = new Promise((resolve) => {
        const old = waiters.get(ctx.from.id);
        if (old) { clearWaiterTimers(old); old.resolve(null); }
        const reminderTimer = setTimeout(() => {
          if (!waiters.has(ctx.from.id)) return;
          ctx.reply(`⏳ Yaad dilao: ${label} ka jawab abhi baki hai — ` +
            `${Math.round((ASK_TIMEOUT_MS - ASK_REMINDER_MS) / 60000)} minute aur hain, ` +
            `jawab bhej do to run wahi se aage badhega.`).catch(() => {});
        }, ASK_REMINDER_MS);
        const timer = setTimeout(() => {
          waiters.delete(ctx.from.id);
          clearTimeout(reminderTimer);
          ctx.reply(`⏰ ${ASK_MINUTES} minute me ${label} ka jawab nahi aaya, ` +
            `isliye run band kar diya. Dobara try karo — is baar ${label} ` +
            `sawaal aate hi bhej dena.`).catch(() => {});
          resolve(null);
        }, ASK_TIMEOUT_MS);
        waiters.set(ctx.from.id, { resolve, timer, reminderTimer, kind,
          askedAt: Date.now(), deleteAnswer: true });
      });
      // Privacy ON par admin ko screenshot bilkul nahi — site dikh
      // sakti hai. Account banane wale user ko grid screenshot jayega.
      if (opts.image && privacy.privacyOn() && isAdminUser(ctx.from.id)) {
        await ctx.reply(prompt + '\n(🔒 Privacy ON hai, screenshot nahi bheja.)');
      } else if (opts.image) {
        await ctx.replyWithPhoto({ source: opts.image }, { caption: prompt.slice(0, 1000) }).catch(async () => {
          await ctx.reply(prompt);
        });
      } else {
        await ctx.reply(prompt).catch(async () => {
          await new Promise((r) => setTimeout(r, 2000));
          await ctx.reply(prompt).catch(() => {
            const w = waiters.get(ctx.from.id);
            if (w) { clearWaiterTimers(w); waiters.delete(ctx.from.id); w.resolve(null); }
          });
        });
      }
      return answer;
    };
  }

  function makeAskButton(ctx) {
    return async (buttons, info, opts = {}) => {
      const sessionId = ++buttonSessionSeq;
      const rows = buttons.slice(0, 12).map((b, i) => [
        { text: `${i + 1}. ${b.text}`.slice(0, 60), callback_data: `crbtn:${sessionId}:${i}`, style: 'primary' },
      ]);
      if (opts.recheck) {
        rows.push([{ text: '🔄 Dobara check karo', callback_data: `crbtn:${sessionId}:-2`, style: 'primary' }]);
      }
      rows.push([{ text: '❌ Setup band karo', callback_data: `crbtn:${sessionId}:-1`, style: 'danger' }]);
      // Screenshot sirf setup karne wale admin ko; Privacy ON par bilkul
      // nahi (site dikh sakti hai). Button text admin ko dikhta hai kyunki
      // usi ki site hai — log/hisaab me button text kabhi nahi jata.
      if (opts.image && privacy.privacyOn() && isAdminUser(ctx.from.id)) {
        await ctx.reply('(🔒 Privacy ON hai, screenshot nahi bheja.)').catch(() => {});
      } else if (opts.image) {
        await ctx.replyWithPhoto({ source: opts.image },
          { caption: '🛠 Setup: page aisa dikh raha hai, neeche se button chuno.' }).catch(() => {});
      }
      await ctx.reply(
        `🛠 Setup: Page par ye button hain. Kaunsa button dabaaun?\n` +
        `(Agli baar se bot khud wahi dabayega)`,
        Markup.inlineKeyboard(rows));
      return new Promise((resolve) => {
        const reminderTimer = setTimeout(() => {
          if (!buttonWaiters.has(sessionId)) return;
          ctx.reply(`⏳ Yaad dilao: 🔘 Button chunna abhi baki hai — ` +
            `${Math.round((ASK_TIMEOUT_MS - ASK_REMINDER_MS) / 60000)} minute aur hain, ` +
            `upar wale button me se ek chun do to setup aage badhega.`).catch(() => {});
        }, ASK_REMINDER_MS);
        const timer = setTimeout(() => {
          buttonWaiters.delete(sessionId);
          clearTimeout(reminderTimer);
          ctx.reply(`⏰ ${ASK_MINUTES} minute me 🔘 Button nahi chuna gaya, ` +
            `isliye setup band kar diya. Dobara try karo — button wala ` +
            `sawaal aate hi ek button chun dena.`).catch(() => {});
          resolve(null);
        }, ASK_TIMEOUT_MS);
        buttonWaiters.set(sessionId, { userId: ctx.from.id, buttons, resolve,
          timer, reminderTimer, askedAt: Date.now() });
      });
    };
  }

  bot.action(/^crbtn:(\d+):(-?\d+)$/, async (ctx) => {
    const sessionId = Number(ctx.match[1]);
    const idx = Number(ctx.match[2]);
    const w = buttonWaiters.get(sessionId);
    await ctx.answerCbQuery().catch(() => {});
    if (!w || w.userId !== ctx.from.id) return;
    buttonWaiters.delete(sessionId);
    clearWaiterTimers(w);
    w.resolve(idx >= 0 ? w.buttons[idx] || null : idx === -2 ? { recheck: true } : null);
  });

  // Live dikhao (2026-12-18): ek hi message me har kadam samay ke
  // saath judta rahega — value/site kabhi nahi (src/live-progress.js).
  const makeProgress = (ctx, keyboard) => makeLiveProgress(ctx, keyboard);

  // runCreate ko overall timeout ke saath chalao. Timeout par: engine ko
  // rukne ko kaho (shouldStop), pending sawal band karo, progress/ask
  // band karo taaki der se aaya engine user ko pareshan na kare, aur
  // RUN-408 result do — caller ka finally lock hamesha kholega.
  async function runCreateTimed(ctx, opts, timeoutMs) {
    const userId = ctx.from.id;
    const state = { timedOut: false };
    const innerAsk = opts.ask;
    const innerAskButton = opts.askButton;
    const innerProgress = opts.progress;
    const innerShouldStop = opts.shouldStop;
    const guarded = {
      ...opts,
      ask: innerAsk ? async (...a) => (state.timedOut ? null : innerAsk(...a)) : innerAsk,
      askButton: innerAskButton ? async (...a) => (state.timedOut ? null : innerAskButton(...a)) : innerAskButton,
      progress: innerProgress ? async (...a) => (state.timedOut ? undefined : innerProgress(...a)) : innerProgress,
      shouldStop: () => state.timedOut || (innerShouldStop ? innerShouldStop() : false),
    };
    let timer = null;
    const timeoutResult = new Promise((resolve) => {
      timer = setTimeout(() => {
        state.timedOut = true;
        const w = waiters.get(userId);
        if (w) { clearWaiterTimers(w); waiters.delete(userId); w.resolve(null); }
        for (const [sid, bw] of buttonWaiters) {
          if (bw.userId === userId) { clearWaiterTimers(bw); buttonWaiters.delete(sid); bw.resolve(null); }
        }
        console.log('[create] run timeout — RUN-408, lock khol raha hoon');
        resolve({ ok: false, timeout: true, account: {}, steps: [],
          summary: privacy.issueMessage('run-timeout') });
      }, timeoutMs);
    });
    try {
      return await Promise.race([runCreate(guarded), timeoutResult]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function runAndReport(ctx, site, mode, opts = {}) {
    const userId = ctx.from.id;
    const manual = mode === 'manual';
    const audience = opts.audience || (mode === 'setup' ? 'admin' : 'user');
    if (site.locked) {
      await ctx.reply(lockedText, mainMenuKeyboard());
      return null;
    }
    if (createLockActive(userId)) {
      await ctx.reply('Ek account pehle se ban raha hai — uska result aane do, phir dobara try karo.', mainMenuKeyboard());
      return null;
    }
    if (runningCreates >= MAX_CREATE_RUNS) {
      await ctx.reply('Abhi saare slot busy hain. Thodi der baad try karo — point nahi kata.', mainMenuKeyboard());
      return null;
    }
    activeCreateUsers.set(userId, Date.now());
    runningCreates++;
    const runId = mode === 'setup' ? null
      : createSites.startRun(site.id, userId, {
        manager: opts.manager || null,
        mode: manual ? 'manual' : 'single',
      });
    const manualJob = manual ? { stop: false } : null;
    if (manualJob) manualJobs.set(userId, manualJob);
    const stopKb = manual
      ? Markup.inlineKeyboard([[cbtn('🛑 Manual Roko', 'cr:manualstop')]])
      : undefined;
    const liveProgress = makeProgress(ctx, stopKb);
    const runStartedAt = Date.now();
    try {
      const result = await runCreateTimed(ctx, {
        // Engine progress me yahi naam dikhayega — admin ke liye
        // Privacy ON par masked, user ke liye uski apni site ka naam.
        site: { ...site, name: dn(site, audience) }, mode,
        ask: makeAsk(ctx),
        askButton: makeAskButton(ctx),
        progress: liveProgress,
        shouldStop: manualJob ? () => manualJob.stop : undefined,
      }, mode === 'setup' || manual ? SETUP_TIMEOUT_MS : RUN_TIMEOUT_MS);
      await liveProgress(result.ok
        ? `🎉 Ho gaya — kul ${Math.round((Date.now() - runStartedAt) / 1000)} second lage.`
        : `🛑 Ruk gaya — kul ${Math.round((Date.now() - runStartedAt) / 1000)} second lage. Neeche issue code hai.`).catch(() => {});
      const acc = result.account || {};
      if (mode === 'setup') {
        if (result.ok && result.steps && result.steps.length) {
          createSites.saveFlow(site.id, { steps: result.steps, route: result.route || null, savedAt: new Date().toISOString() });
          await ctx.reply(
            `✅ Setup ho gaya! "${dn(site, 'admin')}" ka poora flow yaad kar liya (${result.steps.length} steps).\n\n` +
            `Ab Auto Create ON karke user ko button dikha sakte ho — agli baar se bot bina poochhe account banayega.\n\n` +
            accountText(site, acc, 'admin'),
            mainMenuKeyboard());
        } else {
          // Setup fail: flow aadha save kabhi nahi hota. Issue code ke
          // hisaab se saaf batao kya karna hai — site naam/link kabhi nahi.
          const code = (String(result.summary || '').match(/code: ([A-Z]+-\d{3})/) || [])[1] || '';
          const hint = code === 'LINK-404' || code === 'LINK-495'
            ? 'Link check karke sahi signup link ke saath dobara setup try karo.'
            : code === 'BLOCK-403' || code === 'BLOCK-429'
              ? 'Site ne bot ko roka hai — thodi der baad dobara setup try karo.'
              : code === 'PAGE-408' || code === 'PAGE-204'
                ? 'Site phone ke browser me khul rahi hai to thodi der baad dobara setup try karo; na khule to link check karo.'
                : 'Dobara setup try karo.';
          const triedLine = result.routesTried && result.routesTried.length
            ? `\n🧭 Try hue raste: ${result.routesTried.join(' → ')}` : '';
          await ctx.reply(
            `${result.summary}${triedLine}\n\n⚠️ Setup pura nahi hua, flow save nahi kiya. ${hint}`,
            mainMenuKeyboard());
        }
        if (result.screenshot && !privacy.privacyOn()) {
          await ctx.replyWithPhoto({ source: result.screenshot }, { caption: `${dn(site, 'admin')} — setup result` }).catch(() => {});
        }
        return result;
      }
      // Replay
      if (result.ok) {
        if (result.route) createSites.saveRoute(site.id, result.route);
        // 1 point success par (admin exempt). Fail par point nahi kat-ta.
        if (!isAdminUser(userId)) db.addPoints(userId, -1);
        createSites.finishRun(runId, {
          status: 'success', username: acc.username, email: acc.email,
          name: acc.name, sensitiveValues: result.sensitiveValues,
        });
        const balance = isAdminUser(userId) ? 'Unlimited' : String(db.getPoints(userId));
        await ctx.reply(
          `✅ Account ban gaya!${manual ? ' (✍️ Manual)' : ''}\n\n${accountText(site, acc, audience, manual)}\n🪙 Points left: ${balance}\n\n` +
          (manual
            ? `Password tumne khud diya tha, isliye yahan nahi dikha raha — sambhal kar rakho.`
            : `Password sambhal kar rakho — ye dobara nahi dikhega.`),
          mainMenuKeyboard());
        // Admin ko hisaab ki khabar (khud admin ne banaya ho to nahi)
        if (!isAdminUser(userId)) {
          const u = db.getUser(userId);
          ctx.telegram.sendMessage(
            config.adminId(),
            `${manual ? '✍️ Manual Create' : '🆕 Auto Create'}: ${u && u.first_name ? u.first_name : 'User'}${u && u.username ? ' @' + u.username : ''} (${userId}) ne "${dn(site, 'admin')}" par account banaya${acc.username ? ` — @${manual ? privacy.maskUsername(acc.username) : acc.username}` : ''}${acc.email ? ` (${manual ? privacy.maskEmail(acc.email) : acc.email})` : ''}${opts.manager ? ` | 👥 ${opts.manager}` : ''}.`
          ).catch(() => {});
        }
      } else {
        createSites.finishRun(runId, {
          status: 'failed', username: acc.username, email: acc.email, error: result.summary,
          name: acc.name, sensitiveValues: result.sensitiveValues,
        });
        await ctx.reply(`${result.summary}\n\nPoint nahi kata.`, mainMenuKeyboard());
      }
      // Screenshot sirf account banane wale ko; Privacy ON par admin ko
      // bilkul nahi (site dikh sakti hai).
      if (result.screenshot && !(privacy.privacyOn() && isAdminUser(userId))) {
        await ctx.replyWithPhoto({ source: result.screenshot }, { caption: `${dn(site, audience)} — result` }).catch(() => {});
      }
      return result;
    } catch (e) {
      console.log(`[create] runAndReport fail: ${privacy.issueMessage(e && e.message)}`);
      if (runId) createSites.finishRun(runId, { status: 'failed', error: privacy.issueMessage(e && e.message) });
      await ctx.reply(`❌ ${privacy.issueMessage(e && e.message)}\nPoint nahi kata.`, mainMenuKeyboard()).catch(() => {});
      return null;
    } finally {
      activeCreateUsers.delete(userId);
      manualJobs.delete(userId);
      runningCreates = Math.max(0, runningCreates - 1);
    }
  }

  function accountText(site, acc, audience, manual = false) {
    const lines = [`🌐 Site: ${dn(site, audience || 'user')}`];
    if (acc.name) lines.push(`👤 Naam: ${acc.name}`);
    if (acc.username) lines.push(`🆔 Username: ${acc.username}`);
    if (acc.email) lines.push(`📧 Email: ${acc.email}`);
    // Manual password user ne khud diya hai — result/list/file me kabhi nahi.
    if (acc.password && !manual) lines.push(`🔑 Password: ${acc.password}`);
    return lines.join('\n');
  }

  // --- User: Auto Create button ---------------------------------------
  // Ek account (auto), BULK (kai account, manager tag ke saath) ya
  // MANUAL (details user deta hai, bot poochhta hai — 2026-12-17).
  async function canCreate(ctx, needPoints = 1) {
    const from = ctx.from || {};
    db.upsertUser({ telegram_id: from.id, username: from.username, first_name: from.first_name });
    if (!isAdminUser(from.id) && db.isBlocked(from.id)) {
      await ctx.reply('You are blocked from using this bot. Please contact the admin.', mainMenuKeyboard());
      return false;
    }
    if (privacyLocked()) {
      await ctx.reply(lockedText, mainMenuKeyboard());
      return false;
    }
    if (!createSites.autoCreateOn() && !isAdminUser(from.id)) {
      await ctx.reply('🆕 Auto Create Account abhi band hai. Admin chalu karega tab button dikhega.', mainMenuKeyboard());
      return false;
    }
    if (!isAdminUser(from.id)) {
      const u = db.getUser(from.id);
      if (!u || !u.gate_passed) {
        await ctx.reply('Pehle /start karke channels join karo, phir Auto Create chalega.', mainMenuKeyboard());
        return false;
      }
      const lic = license.runBlocked(from.id);
      if (lic.blocked) {
        await ctx.reply(
          lic.reason === 'expired'
            ? '🔑 Tumhara license expire ho gaya hai. Admin se nayi key lekar /redeem karo.'
            : '🔑 Is bot ke liye license chahiye. Admin se key lekar /redeem karo.',
          mainMenuKeyboard());
        return false;
      }
      if (db.getPoints(from.id) < needPoints) {
        await ctx.reply(
          `You have ${db.getPoints(from.id)} points. 1 point = 1 account, isliye abhi ${db.getPoints(from.id)} account ban sakte hain. ` +
          'Referral se points kamao ya admin se license key lo (/redeem).', mainMenuKeyboard());
        return false;
      }
    }
    return true;
  }

  async function showModeChoice(ctx, site) {
    const stock = createSites.stockCount(site.id);
    await ctx.reply(
      `🆕 "${dn(site, isAdminUser(ctx.from.id) ? 'admin' : 'user')}" par account banana hai.\n\n` +
      `👤 Ek Account — ek account banega, 1 point katega.\n` +
      `📦 Bulk Account — ek saath kai account (5/10/20/50), manager ke naam ke saath, aakhir me poori list + file milegi. Har safal account par 1 point katega, fail par nahi.\n` +
      `✍️ Manual Account — bot ek-ek karke tumse email aur details poochhega, tum jo doge wahi bharega. OTP bhi tumse poochhega. 1 point safal hone par katega.\n` +
      `📦 Ready Stock — pehle se bane account stock se turant milenge, banne ka intezaar nahi. Abhi stock me ${stock} account hain. Har account par 1 point katega.`,
      Markup.inlineKeyboard([
        [cbtn('👤 Ek Account Banao', `cr:single:${site.id}`)],
        [cbtn('📦 Bulk Account Banao', `cr:bulk:${site.id}`)],
        [cbtn('✍️ Manual Account Banao', `cr:manual:${site.id}`)],
        [cbtn(`📦 Ready Stock (${stock} hain)`, `cr:stock:${site.id}`)],
        [cbtn('❌ Cancel', 'cr:cancel')],
      ]));
  }

  async function handleAutoCreate(ctx) {
    if (!(await canCreate(ctx, 1))) return;
    const sites = createSites.listSites(true).filter((s) => s.ready && !s.locked);
    if (!sites.length && createSites.listSites(true).some((s) => s.ready && s.locked)) {
      await ctx.reply(lockedText, mainMenuKeyboard());
      return;
    }
    if (!sites.length) {
      await ctx.reply(
        isAdminUser(ctx.from.id)
          ? '🆕 Abhi koi site setup nahi hai. /admin → 🆕 Auto Create → ➕ Nayi Site Setup se pehli site ka setup karo.'
          : '🆕 Abhi koi site taiyaar nahi hai. Admin setup karega tab account banega.',
        mainMenuKeyboard());
      return;
    }
    if (sites.length === 1) {
      await showModeChoice(ctx, sites[0]);
      return;
    }
    const rows = sites.map((s) => [cbtn(`🌐 ${dn(s, isAdminUser(ctx.from.id) ? 'admin' : 'user')}`, `cr:site:${s.id}`)]);
    await ctx.reply('🆕 Kaunsi site par account banana hai? Chuno:', Markup.inlineKeyboard(rows));
  }
  bot.hears('🆕 Auto Create Account', handleAutoCreate);
  bot.command('create', handleAutoCreate);
  bot.command('bulk', handleAutoCreate);

  bot.action('cr:cancel', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    bulkInput.delete(ctx.from.id);
    manualInput.delete(ctx.from.id);
    stockInput.delete(ctx.from.id);
    await ctx.reply('❌ Cancel kar diya.', mainMenuKeyboard());
  });

  // --- Manual ----------------------------------------------------------
  bot.action(/^cr:manual:(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const site = createSites.getSite(Number(ctx.match[1]));
    if (!site || !site.active || !site.ready) {
      await ctx.reply('Ye site abhi taiyaar nahi hai.', mainMenuKeyboard());
      return;
    }
    if (!(await canCreate(ctx, 1))) return;
    if (bulkJobs.has(ctx.from.id) || createLockActive(ctx.from.id)) {
      await ctx.reply('Ek run pehle se chal raha hai — uska result aane do.', mainMenuKeyboard());
      return;
    }
    manualInput.set(ctx.from.id, { step: 'manager', siteId: site.id });
    await ctx.reply(
      `✍️ Manual Account — "${dn(site, isAdminUser(ctx.from.id) ? 'admin' : 'user')}"\n\n` +
      `Bot page dekh kar ek-ek karke tumse email aur details poochhega, tum jo doge wahi bharega. 🔒 Details wale message chat se hata diye jayenge, hisaab me email/username masked rahega.\n\n` +
      `👥 Manager ka naam/tag bhejo — kis manager ke liye ye account ban raha hai?\n` +
      `(Hisaab me yahi naam dikhega. Manager nahi hai to "skip" bhejo.)`,
      Markup.inlineKeyboard([[cbtn('❌ Cancel', 'cr:cancel')]]));
  });

  bot.action('cr:manualstop', async (ctx) => {
    await ctx.answerCbQuery('Rok raha hoon...').catch(() => {});
    const job = manualJobs.get(ctx.from.id);
    if (job) {
      job.stop = true;
      // Sawal ka intezaar ho raha ho to use bhi chhodo, run turant rukega.
      const w = waiters.get(ctx.from.id);
      if (w) {
        waiters.delete(ctx.from.id);
        clearWaiterTimers(w);
        w.resolve(null);
      }
      await ctx.reply('🛑 Manual run rok diya — point nahi kata.');
    } else {
      await ctx.reply('Koi manual run nahi chal raha.');
    }
  });

  // --- Ready Stock (user) ----------------------------------------------
  bot.action(/^cr:stock:(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const site = createSites.getSite(Number(ctx.match[1]));
    if (!site || !site.active || !site.ready) {
      await ctx.reply('Ye site abhi taiyaar nahi hai.', mainMenuKeyboard());
      return;
    }
    if (!(await canCreate(ctx, 1))) return;
    const available = createSites.stockCount(site.id);
    if (!available) {
      await ctx.reply(
        `📦 "${dn(site, isAdminUser(ctx.from.id) ? 'admin' : 'user')}" ke stock me abhi koi account nahi hai.\n\n` +
        `Chaaho to abhi bana kar dun? Bulk se account ban jayenge, manager ke naam ke saath list milegi.`,
        Markup.inlineKeyboard([
          [cbtn('📦 Haan, abhi bana kar do (Bulk)', `cr:bulk:${site.id}`)],
          [cbtn('❌ Cancel', 'cr:cancel')],
        ]));
      return;
    }
    stockInput.set(ctx.from.id, { step: 'count', siteId: site.id });
    const pts = isAdminUser(ctx.from.id) ? 'Unlimited' : String(db.getPoints(ctx.from.id));
    await ctx.reply(
      `📦 Ready Stock — "${dn(site, isAdminUser(ctx.from.id) ? 'admin' : 'user')}"\n\nStock me ${available} account taiyaar hain, turant mil jayenge.\n` +
      `Kitne account chahiye? Number chuno ya khud likh kar bhejo (1-${MAX_STOCK}).\n` +
      `🪙 Tumhare points: ${pts} (har account = 1 point)`,
      Markup.inlineKeyboard([
        [cbtn('1', 'cr:stockcount:1'), cbtn('5', 'cr:stockcount:5')],
        [cbtn('10', 'cr:stockcount:10'), cbtn('20', 'cr:stockcount:20')],
        [cbtn('❌ Cancel', 'cr:cancel')],
      ]));
  });

  bot.action(/^cr:stockcount:(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const st = stockInput.get(ctx.from.id);
    if (!st) { await ctx.reply('Stock setup dobara shuru karo — 🆕 Auto Create Account dabao.', mainMenuKeyboard()); return; }
    await askStockManager(ctx, st, Number(ctx.match[1]));
  });

  async function askStockManager(ctx, st, count) {
    if (!Number.isInteger(count) || count < 1 || count > MAX_STOCK) {
      await ctx.reply(`Number 1 se ${MAX_STOCK} ke beech bhejo:`);
      return;
    }
    st.count = count;
    st.step = 'manager';
    stockInput.set(ctx.from.id, st);
    await ctx.reply(
      `📦 Stock se ${count} account milenge.\n\n👥 Manager ka naam/tag bhejo — kis manager ke liye ye account hain?\n` +
      `(Hisaab me yahi naam dikhega. Manager nahi hai to "skip" bhejo.)`);
  }

  async function confirmStock(ctx, st) {
    const site = createSites.getSite(st.siteId);
    if (!site || !site.ready) {
      stockInput.delete(ctx.from.id);
      await ctx.reply('Ye site ab taiyaar nahi hai.', mainMenuKeyboard());
      return;
    }
    const managerLabel = st.manager || '(bina manager)';
    const available = createSites.stockCount(site.id);
    if (available < st.count) {
      await ctx.reply(
        `📦 Stock me sirf ${available} account bache hain, tumne ${st.count} mange the.\n\n` +
        (available > 0
          ? `${available} account stock se dun manager "${managerLabel}" ke liye? Ya ${st.count} abhi bana kar dun (Bulk, thoda time lagega)?`
          : `Stock khali hai. ${st.count} account abhi bana kar dun (Bulk, thoda time lagega)?`),
        Markup.inlineKeyboard([
          ...(available > 0 ? [[cbtn(`✅ Haan, stock se ${available} do`, 'cr:stockfit')]] : []),
          [cbtn(`📦 ${st.count} abhi bana kar do (Bulk)`, 'cr:stockmake')],
          [cbtn('❌ Cancel', 'cr:cancel')],
        ]));
      return;
    }
    if (!isAdminUser(ctx.from.id) && db.getPoints(ctx.from.id) < st.count) {
      const can = db.getPoints(ctx.from.id);
      await ctx.reply(
        `🪙 Tumhare paas ${can} points hain, isliye stock se abhi ${can} account mil sakte hain (${st.count} mange the).\n\n` +
        `${can} account dun manager "${managerLabel}" ke liye?`,
        Markup.inlineKeyboard([
          ...(can >= 1 ? [[cbtn(`✅ Haan, ${can} account do`, 'cr:stockfit')]] : []),
          [cbtn('❌ Cancel', 'cr:cancel')],
        ]));
      return;
    }
    await ctx.reply(
      `📦 Ready Stock taiyaar hai:\n🌐 Site: ${dn(site, isAdminUser(ctx.from.id) ? 'admin' : 'user')}\n🔢 Account: ${st.count} (stock me ${available} hain)\n👥 Manager: ${managerLabel}\n` +
      `🪙 Points: ${isAdminUser(ctx.from.id) ? 'admin exempt, nahi katega' : `${st.count} katega`}\n\nStock se dun?`,
      Markup.inlineKeyboard([
        [cbtn('✅ Haan, Stock Se Do', 'cr:stockgo')],
        [cbtn('❌ Cancel', 'cr:cancel')],
      ]));
  }

  bot.action('cr:stockfit', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const st = stockInput.get(ctx.from.id);
    if (!st || !st.count) { await ctx.reply('Stock setup dobara shuru karo.', mainMenuKeyboard()); return; }
    const available = createSites.stockCount(st.siteId);
    const can = isAdminUser(ctx.from.id) ? st.count : db.getPoints(ctx.from.id);
    st.count = Math.min(st.count, available, can);
    if (!st.count) { stockInput.delete(ctx.from.id); await ctx.reply('Stock ya points nahi hain.', mainMenuKeyboard()); return; }
    await giveStock(ctx, st);
  });

  bot.action('cr:stockgo', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const st = stockInput.get(ctx.from.id);
    if (!st || !st.count) { await ctx.reply('Stock setup dobara shuru karo — 🆕 Auto Create Account dabao.', mainMenuKeyboard()); return; }
    await giveStock(ctx, st);
  });

  // Stock kam pade to wahi count/manager lekar Bulk bana kar do.
  bot.action('cr:stockmake', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const st = stockInput.get(ctx.from.id);
    if (!st || !st.count) { await ctx.reply('Stock setup dobara shuru karo.', mainMenuKeyboard()); return; }
    stockInput.delete(ctx.from.id);
    if (!(await canCreate(ctx, 1))) return;
    bulkInput.set(ctx.from.id, { step: 'confirm', siteId: st.siteId, count: st.count, manager: st.manager || null });
    await confirmBulk(ctx, bulkInput.get(ctx.from.id));
  });

  async function giveStock(ctx, st) {
    const userId = ctx.from.id;
    stockInput.delete(userId);
    const site = createSites.getSite(st.siteId);
    if (!site || !site.active || !site.ready) {
      await ctx.reply('Ye site ab taiyaar nahi hai.', mainMenuKeyboard());
      return;
    }
    if (!(await canCreate(ctx, st.count))) return;
    let taken;
    try {
      taken = createSites.takeStock(site.id, st.count, { userId, manager: st.manager || null });
    } catch (e) {
      console.log(`[create] stock take fail: ${privacy.issueMessage(e && e.message, 'STOCK-500')}`);
      await ctx.reply(`❌ ${privacy.issueMessage(e && e.message, 'STOCK-500')}\nPoint nahi kata.`, mainMenuKeyboard());
      return;
    }
    if (!taken.ok) {
      // Beech me stock khatm ho gaya (kisi aur ne le liya).
      stockInput.set(userId, st);
      await confirmStock(ctx, st);
      return;
    }
    // Points stock milne ke baad hi kato (admin exempt).
    if (!isAdminUser(userId)) db.addPoints(userId, -taken.accounts.length);
    const managerLabel = st.manager || '(bina manager)';
    const balance = isAdminUser(userId) ? 'Unlimited' : String(db.getPoints(userId));
    await sendAccountList(ctx, {
      site, managerLabel, done: taken.accounts,
      head: `📦 Ready Stock se mil gaya — "${dn(site, isAdminUser(userId) ? 'admin' : 'user')}"\n👥 Manager: ${managerLabel}\n` +
        `✅ ${taken.accounts.length} account diye (stock me ab ${taken.available} bache)\n` +
        `🪙 Points left: ${balance}`,
      footNote: 'Password sambhal kar rakho — diye gaye account stock se hat gaye hain, dobara nahi milenge.',
    });
    if (!isAdminUser(userId)) {
      const u = db.getUser(userId);
      ctx.telegram.sendMessage(
        config.adminId(),
        `📦 Ready Stock: ${u && u.first_name ? u.first_name : 'User'}${u && u.username ? ' @' + u.username : ''} (${userId}) ne "${dn(site, 'admin')}" ke stock se manager "${managerLabel}" ke liye ${taken.accounts.length} account liye (stock me ${taken.available} bache).`
      ).catch(() => {});
    }
  }

  bot.action(/^cr:site:(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const site = createSites.getSite(Number(ctx.match[1]));
    if (!site || !site.active || !site.ready) {
      await ctx.reply('Ye site abhi taiyaar nahi hai.', mainMenuKeyboard());
      return;
    }
    if (!(await canCreate(ctx, 1))) return;
    await showModeChoice(ctx, site);
  });

  bot.action(/^cr:single:(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const site = createSites.getSite(Number(ctx.match[1]));
    if (!site || !site.active || !site.ready) {
      await ctx.reply('Ye site abhi taiyaar nahi hai.', mainMenuKeyboard());
      return;
    }
    if (!(await canCreate(ctx, 1))) return;
    // Handler se alag chalao (2026-12-18 ASAL JAD): Telegraf polling
    // ek batch ke saare handler khatm hone par hi agla getUpdates
    // karta hai. Run ko handler me await karne se user ka jawab
    // (email/OTP) Telegram par hi atka rehta tha, bot tak aata hi
    // nahi tha — mock test me polling nahi hoti isliye pass tha.
    runAndReport(ctx, site, 'replay')
      .catch((e) => console.log('[create] replay fail:', privacy.issueMessage(e && e.message)));
  });

  // --- Bulk ------------------------------------------------------------
  bot.action(/^cr:bulk:(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const site = createSites.getSite(Number(ctx.match[1]));
    if (!site || !site.active || !site.ready) {
      await ctx.reply('Ye site abhi taiyaar nahi hai.', mainMenuKeyboard());
      return;
    }
    if (!(await canCreate(ctx, 1))) return;
    if (bulkJobs.has(ctx.from.id) || createLockActive(ctx.from.id)) {
      await ctx.reply('Ek bulk/run pehle se chal raha hai — uska result aane do.', mainMenuKeyboard());
      return;
    }
    bulkInput.set(ctx.from.id, { step: 'count', siteId: site.id });
    const pts = isAdminUser(ctx.from.id) ? 'Unlimited' : String(db.getPoints(ctx.from.id));
    await ctx.reply(
      `📦 Bulk Account — "${dn(site, isAdminUser(ctx.from.id) ? 'admin' : 'user')}"\n\nKitne account banane hain? Number chuno ya khud likh kar bhejo (1-${MAX_BULK}).\n` +
      `🪙 Tumhare points: ${pts} (har safal account = 1 point, fail par nahi katega)`,
      Markup.inlineKeyboard([
        [cbtn('5', 'cr:bulkcount:5'), cbtn('10', 'cr:bulkcount:10')],
        [cbtn('20', 'cr:bulkcount:20'), cbtn('50', 'cr:bulkcount:50')],
        [cbtn('❌ Cancel', 'cr:cancel')],
      ]));
  });

  bot.action(/^cr:bulkcount:(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const st = bulkInput.get(ctx.from.id);
    if (!st) { await ctx.reply('Bulk setup dobara shuru karo — 🆕 Auto Create Account dabao.', mainMenuKeyboard()); return; }
    await askManager(ctx, st, Number(ctx.match[1]));
  });

  async function askManager(ctx, st, count) {
    if (!Number.isInteger(count) || count < 1 || count > MAX_BULK) {
      await ctx.reply(`Number 1 se ${MAX_BULK} ke beech bhejo:`);
      return;
    }
    st.count = count;
    st.step = 'manager';
    bulkInput.set(ctx.from.id, st);
    await ctx.reply(
      `📦 ${count} account banenge.\n\n👥 Manager ka naam/tag bhejo — kis manager ke liye ye account ban rahe hain?\n` +
      `(Hisaab me yahi naam dikhega. Manager nahi hai to "skip" bhejo.)`);
  }

  async function confirmBulk(ctx, st) {
    const site = createSites.getSite(st.siteId);
    if (!site || !site.ready) {
      bulkInput.delete(ctx.from.id);
      await ctx.reply('Ye site ab taiyaar nahi hai.', mainMenuKeyboard());
      return;
    }
    const managerLabel = st.manager || '(bina manager)';
    if (!isAdminUser(ctx.from.id) && db.getPoints(ctx.from.id) < st.count) {
      const can = db.getPoints(ctx.from.id);
      await ctx.reply(
        `🪙 Tumhare paas ${can} points hain, isliye abhi ${can} account ban sakte hain (${st.count} mange the).\n\n` +
        `${can} account banaun manager "${managerLabel}" ke liye?`,
        Markup.inlineKeyboard([
          ...(can >= 1 ? [[cbtn(`✅ Haan, ${can} account banao`, 'cr:bulkfit')]] : []),
          [cbtn('❌ Cancel', 'cr:cancel')],
        ]));
      return;
    }
    await ctx.reply(
      `📦 Bulk taiyaar hai:\n🌐 Site: ${dn(site, isAdminUser(ctx.from.id) ? 'admin' : 'user')}\n🔢 Account: ${st.count}\n👥 Manager: ${managerLabel}\n` +
      `🪙 Points: har safal account par 1 katega, fail par nahi.\n\nShuru karun?`,
      Markup.inlineKeyboard([
        [cbtn('✅ Haan, Bulk Chalao', 'cr:bulkgo')],
        [cbtn('❌ Cancel', 'cr:cancel')],
      ]));
  }

  bot.action('cr:bulkfit', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const st = bulkInput.get(ctx.from.id);
    if (!st || !st.count) { await ctx.reply('Bulk setup dobara shuru karo.', mainMenuKeyboard()); return; }
    st.count = Math.max(0, db.getPoints(ctx.from.id));
    if (!st.count) { bulkInput.delete(ctx.from.id); await ctx.reply('Points nahi hain.', mainMenuKeyboard()); return; }
    runBulk(ctx, st).catch((e) => console.log('[create] bulk fail:', privacy.issueMessage(e && e.message)));
  });

  bot.action('cr:bulkgo', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const st = bulkInput.get(ctx.from.id);
    if (!st || !st.count) { await ctx.reply('Bulk setup dobara shuru karo — 🆕 Auto Create Account dabao.', mainMenuKeyboard()); return; }
    // Handler se alag chalao — bulk lamba chal sakta hai, Telegram
    // handler timeout (90s) use beech me nahi rokna chahiye.
    runBulk(ctx, st).catch((e) => console.log('[create] bulk fail:', privacy.issueMessage(e && e.message)));
  });

  bot.action('cr:bulkstop', async (ctx) => {
    await ctx.answerCbQuery('Rok raha hoon...').catch(() => {});
    const job = bulkJobs.get(ctx.from.id);
    if (job) {
      job.stop = true;
      await ctx.reply('🛑 Bulk rokne ko keh diya — jo account ban raha hai wo pura hoga, uske baad ruk jayega aur bani hui list mil jayegi.');
    } else {
      await ctx.reply('Koi bulk nahi chal raha.');
    }
  });

  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  // Account list message + txt/csv file (ready stock ke liye; bulk apna
  // purana rasta rakhta hai). Password sirf is list/file me jata hai.
  async function sendAccountList(ctx, { site, managerLabel, done, head, footNote }) {
    const userId = ctx.from.id;
    const lines = done.map((a, idx) =>
      `${idx + 1}. ${a.username ? '@' + a.username : '(username nahi)'} | ${a.email || '-'} | Password: ${a.password || '-'}`);
    let chunk = `${head}\n\n📋 Account list (manager ko bhej do):\n🌐 Site: ${dn(site, isAdminUser(userId) ? 'admin' : 'user')} | 👥 Manager: ${managerLabel}\n`;
    for (const line of lines) {
      if ((chunk + line).length > 3500) {
        await ctx.reply(chunk);
        chunk = '';
      }
      chunk += line + '\n';
    }
    chunk += `\n${footNote}`;
    await ctx.reply(chunk, mainMenuKeyboard());
    const stamp = new Date().toISOString().slice(0, 10);
    const safeMgr = managerLabel.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'manager';
    const txt = [
      `Site: ${dn(site, isAdminUser(userId) ? 'admin' : 'user')}`,
      `Manager: ${managerLabel}`,
      `Date: ${new Date().toISOString()}`,
      `Account: ${done.length}`,
      '',
      ...done.map((a, idx) => `${idx + 1}. Username: ${a.username || '-'} | Email: ${a.email || '-'} | Password: ${a.password || '-'}${a.name ? ` | Naam: ${a.name}` : ''}`),
    ].join('\n');
    const csv = ['site,manager,username,email,password,name',
      ...done.map((a) => [dn(site, isAdminUser(userId) ? 'admin' : 'user'), managerLabel, a.username, a.email, a.password, a.name].map(csvCell).join(','))].join('\n');
    await ctx.replyWithDocument(
      { source: Buffer.from(txt, 'utf8'), filename: `accounts-${safeMgr}-${stamp}.txt` },
      { caption: `📄 ${done.length} account ki list — manager "${managerLabel}" ko bhej do.` }).catch(() => {});
    await ctx.replyWithDocument(
      { source: Buffer.from(csv, 'utf8'), filename: `accounts-${safeMgr}-${stamp}.csv` },
      { caption: '📊 Wahi list CSV me (Excel/Sheet ke liye).' }).catch(() => {});
  }

  async function runBulk(ctx, st) {
    const userId = ctx.from.id;
    bulkInput.delete(userId);
    const site = createSites.getSite(st.siteId);
    if (!site || !site.active || !site.ready) {
      await ctx.reply('Ye site ab taiyaar nahi hai.', mainMenuKeyboard());
      return;
    }
    if (!(await canCreate(ctx, 1))) return;
    if (bulkJobs.has(userId) || createLockActive(userId)) {
      await ctx.reply('Ek bulk/run pehle se chal raha hai — uska result aane do.', mainMenuKeyboard());
      return;
    }
    if (runningCreates >= MAX_CREATE_RUNS) {
      await ctx.reply('Abhi saare slot busy hain. Thodi der baad try karo — point nahi kata.', mainMenuKeyboard());
      return;
    }
    const total = st.count;
    const manager = st.manager || null;
    const managerLabel = manager || '(bina manager)';
    const bulkId = `bulk-${Date.now().toString(36)}-${userId}`;
    const job = { stop: false };
    bulkJobs.set(userId, job);
    activeCreateUsers.set(userId, Date.now());
    runningCreates++;
    const done = [];
    const failed = [];
    const stopKb = Markup.inlineKeyboard([[cbtn('🛑 Bulk Roko', 'cr:bulkstop')]]);
    const progress = makeProgress(ctx, stopKb);
    const showProgress = (i, note) => progress(
      `📦 Bulk chal raha hai — "${dn(site, isAdminUser(userId) ? 'admin' : 'user')}"\n👥 Manager: ${managerLabel}\n` +
      `⏳ ${i}/${total} ho gaya — ✅ ${done.length} bane, ❌ ${failed.length} fail${note ? `\n${note}` : ''}`);
    const bulkDeadline = Date.now() + BULK_TIMEOUT_MS;
    try {
      await showProgress(0, 'Pehla account bana raha hoon...');
      for (let i = 1; i <= total; i++) {
        if (job.stop) break;
        if (Date.now() > bulkDeadline) {
          job.stop = true;
          await showProgress(i - 1, `⏰ ${privacy.issueMessage('run-timeout')} Bulk yahi rok diya, bani hui list mil jayegi.`);
          break;
        }
        if (!isAdminUser(userId) && db.getPoints(userId) < 1) {
          failed.push({ n: i, error: 'points khatm' });
          await showProgress(i - 1, '🪙 Points khatm ho gaye, bulk ruk gaya.');
          break;
        }
        const runId = createSites.startRun(site.id, userId, { manager, bulkId, mode: 'bulk' });
        let result = null;
        try {
          const baseAsk = makeAsk(ctx);
          result = await runCreateTimed(ctx, {
            site: { ...site, name: dn(site, isAdminUser(userId) ? 'admin' : 'user') }, mode: 'replay',
            // Bulk me page atke to user se na poochho — wo account fail
            // man kar aage badho. Grid/mobile/file jaisi har-baar-nayi
            // cheez phir bhi user se mangegi.
            ask: async (prompt, field, opts) => {
              if (field && field.kind === 'general') return null;
              if (field && field.kind === 'accounts') return 'naya';
              return baseAsk(prompt, field, opts);
            },
            askButton: makeAskButton(ctx),
            progress: async (t) => { await showProgress(i - 1, `Account ${i}/${total}: ${t}`); },
          }, RUN_TIMEOUT_MS);
        } catch (e) {
          result = { ok: false, summary: privacy.issueMessage(e && e.message), account: {} };
        }
        const acc = (result && result.account) || {};
        if (result && result.ok) {
          if (result.route) createSites.saveRoute(site.id, result.route);
          if (!isAdminUser(userId)) db.addPoints(userId, -1);
          createSites.finishRun(runId, { status: 'success', username: acc.username, email: acc.email });
          done.push({ n: i, name: acc.name || '', username: acc.username || '', email: acc.email || '', password: acc.password || '' });
        } else {
          createSites.finishRun(runId, {
            status: 'failed', username: acc.username, email: acc.email,
            error: (result && result.summary) || 'fail',
          });
          failed.push({ n: i, error: String((result && result.summary) || 'fail').slice(0, 120) });
        }
        await showProgress(i);
      }
    } finally {
      bulkJobs.delete(userId);
      activeCreateUsers.delete(userId);
      runningCreates = Math.max(0, runningCreates - 1);
    }

    const tried = done.length + failed.length;
    const balance = isAdminUser(userId) ? 'Unlimited' : String(db.getPoints(userId));
    const head =
      `${job.stop ? '🛑 Bulk roka gaya' : '📦 Bulk pura ho gaya'} — "${dn(site, isAdminUser(userId) ? 'admin' : 'user')}"\n` +
      `👥 Manager: ${managerLabel}\n` +
      `✅ Safal: ${done.length}/${total} account bane\n` +
      `❌ Fail: ${failed.length}${tried < total ? `\n⏭️ Bache: ${total - tried} (nahi chalaye)` : ''}\n` +
      `🪙 Points left: ${balance} (sirf safal account par kate)`;
    if (!done.length) {
      await ctx.reply(`${head}\n\nEk bhi account nahi bana, isliye point nahi kata.` +
        (failed.length ? `\n\nFail wajah:\n${failed.map((f) => `${f.n}. ${f.error}`).join('\n')}` : ''),
        mainMenuKeyboard());
      return;
    }
    const lines = done.map((a, idx) =>
      `${idx + 1}. ${a.username ? '@' + a.username : '(username nahi)'} | ${a.email || '-'} | Password: ${a.password || '-'}`);
    // List message (lambi ho to tukdo me)
    let chunk = `${head}\n\n📋 Account list (manager ko bhej do):\n🌐 Site: ${dn(site, isAdminUser(userId) ? 'admin' : 'user')} | 👥 Manager: ${managerLabel}\n`;
    for (const line of lines) {
      if ((chunk + line).length > 3500) {
        await ctx.reply(chunk);
        chunk = '';
      }
      chunk += line + '\n';
    }
    if (failed.length) chunk += `\n❌ Fail hue:\n${failed.map((f) => `${f.n}. ${f.error}`).join('\n')}\n`;
    chunk += `\nPassword sambhal kar rakho — ye list dobara nahi milegi, DB me password save nahi hota.`;
    await ctx.reply(chunk, mainMenuKeyboard());
    // File (txt + csv) manager ko bhejne ke liye
    const stamp = new Date().toISOString().slice(0, 10);
    const safeMgr = managerLabel.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'manager';
    const txt = [
      `Site: ${dn(site, isAdminUser(userId) ? 'admin' : 'user')}`,
      `Manager: ${managerLabel}`,
      `Date: ${new Date().toISOString()}`,
      `Safal: ${done.length}/${total}, Fail: ${failed.length}`,
      '',
      ...done.map((a, idx) => `${idx + 1}. Username: ${a.username || '-'} | Email: ${a.email || '-'} | Password: ${a.password || '-'}${a.name ? ` | Naam: ${a.name}` : ''}`),
      ...(failed.length ? ['', 'Fail:', ...failed.map((f) => `${f.n}. ${f.error}`)] : []),
    ].join('\n');
    const csv = ['site,manager,username,email,password,name',
      ...done.map((a) => [dn(site, isAdminUser(userId) ? 'admin' : 'user'), managerLabel, a.username, a.email, a.password, a.name].map(csvCell).join(','))].join('\n');
    await ctx.replyWithDocument(
      { source: Buffer.from(txt, 'utf8'), filename: `accounts-${safeMgr}-${stamp}.txt` },
      { caption: `📄 ${done.length} account ki list — manager "${managerLabel}" ko bhej do.` }).catch(() => {});
    await ctx.replyWithDocument(
      { source: Buffer.from(csv, 'utf8'), filename: `accounts-${safeMgr}-${stamp}.csv` },
      { caption: '📊 Wahi list CSV me (Excel/Sheet ke liye).' }).catch(() => {});
    if (!isAdminUser(userId)) {
      const u = db.getUser(userId);
      ctx.telegram.sendMessage(
        config.adminId(),
        `📦 Bulk Auto Create: ${u && u.first_name ? u.first_name : 'User'}${u && u.username ? ' @' + u.username : ''} (${userId}) ne "${dn(site, 'admin')}" par manager "${managerLabel}" ke liye ${done.length}/${total} account banaye (fail ${failed.length}).`
      ).catch(() => {});
    }
  }

  // --- Admin panel section --------------------------------------------
  async function show(ctx, text, keyboard) {
    try {
      await ctx.editMessageText(text, { reply_markup: keyboard.reply_markup });
    } catch (_) {
      await ctx.reply(text, keyboard);
    }
  }

  function adminMenuText() {
    const st = createSites.createStats();
    const em = emailApi.emailApiStatus();
    return `🆕 Auto Create Account\n\n` +
      `📝 Form Fill: ${st.formFillOn ? '🟢 ON (button dikh raha hai)' : '🔴 OFF (button chhupa hai)'}\n` +
      `🆕 Auto Create: ${st.autoCreateOn ? '🟢 ON (button dikh raha hai)' : '🔴 OFF (button chhupa hai)'}\n` +
      `🌐 Sites: ${st.sites} (taiyaar ${st.readySites})\n` +
      `📦 Ready Stock: ${st.stockAvailable || 0} account taiyaar (${st.stockGiven || 0} diye ja chuke)\n` +
      `🧾 Account runs: ${st.runs} (✅ ${st.okRuns} bane)\n` +
      `📧 Email API: ${em.configured ? '✅ set hai' : '❌ set nahi hai'}\n` +
      `🔒 Privacy: ${privacy.privacyOn() ? '🟢 ON' : '🔴 OFF'}${privacy.passphraseSet() ? (privacy.isUnlocked() ? ' (passphrase set, unlock hai)' : ' (passphrase set, 🔒 locked hai)') : ' (passphrase set nahi hai)'}\n\n` +
      `Setup sirf admin karta hai, ek martaba per site. Uske baad bot bina poochhe account banata hai.`;
  }

  function adminMenuKeyboard() {
    const st = createSites.createStats();
    return Markup.inlineKeyboard([
      [cbtn(st.formFillOn ? '📝 Form Fill: ON (OFF karo)' : '📝 Form Fill: OFF (ON karo)', 'cradm:toggleform')],
      [cbtn(st.autoCreateOn ? '🆕 Auto Create: ON (OFF karo)' : '🆕 Auto Create: OFF (ON karo)', 'cradm:togglecreate')],
      [cbtn('🌐 Sites / Setup', 'cradm:sites')],
      [cbtn('➕ Nayi Site Setup', 'cradm:addsite')],
      [cbtn('📦 Stock (ready account)', 'cradm:stock')],
      [cbtn('📧 Email API', 'cradm:email')],
      [cbtn('🔒 Privacy (encryption)', 'cradm:privacy')],
      [cbtn('🧾 Hisaab (kisne kab banaya)', 'cradm:runs')],
      [cbtn('👥 Manager Report', 'cradm:managers')],
      [cbtn('⬅️ Back', 'adm:menu')],
    ]);
  }

  async function showAdminMenu(ctx) {
    await show(ctx, adminMenuText(), adminMenuKeyboard());
  }

  async function showSites(ctx) {
    const sites = createSites.listSites(false);
    if (!sites.length) {
      return show(ctx,
        '🌐 Sites\n\nAbhi koi site nahi hai. Pehli site ka setup karo — naam aur link doge, bot page dekh kar ek-ek cheez mangega, kaunsa button dabana hai tum chunoge. Ek hi martaba setup hoga.',
        Markup.inlineKeyboard([
          [cbtn('➕ Nayi Site Setup', 'cradm:addsite')],
          [cbtn('⬅️ Back', 'cradm:menu')],
        ]));
    }
    const lines = sites.map((s) =>
      `${s.active ? '✅' : '❌'} #${s.id} ${dn(s, 'admin')} — ${s.ready ? 'taiyaar' : 'setup baki hai'}${s.locked ? ' 🔒 locked' : ''}` +
      (privacy.privacyOn() || s.locked ? '' : `\n   ${s.url}`));
    const rows = sites.map((s) => [cbtn(`${s.active ? '✅' : '❌'} ${dn(s, 'admin')}`, `cradm:site:${s.id}`)]);
    rows.push([cbtn('➕ Nayi Site Setup', 'cradm:addsite')]);
    rows.push([cbtn('⬅️ Back', 'cradm:menu')]);
    await show(ctx, `🌐 Sites (${sites.length})\n\n${lines.join('\n\n')}`, Markup.inlineKeyboard(rows));
  }

  async function showSiteDetail(ctx, id) {
    const s = createSites.getSite(id);
    if (!s) return showSites(ctx);
    const text = `🌐 Site #${s.id} — ${dn(s, 'admin')}\n\n` +
      (privacy.privacyOn() || s.locked
        ? 'Link: ••• (Privacy ki wajah se chhupa hai)\n'
        : `Link: ${s.url}\n`) +
      `Setup: ${s.ready ? '✅ ho gaya (flow yaad hai)' : '❌ baki hai'}${s.locked ? ' 🔒 locked — unlock karo tabhi chalega' : ''}\n` +
      `Status: ${s.active ? '✅ Active (user ko dikhegi)' : '❌ Band (user ko nahi dikhegi)'}`;
    await show(ctx, text, Markup.inlineKeyboard([
      [cbtn(s.ready ? '🛠 Setup Dobara Karo' : '🛠 Setup Karo', `cradm:setup:${s.id}`)],
      ...(s.ready ? [[cbtn('▶️ Test Run (admin, point nahi katega)', `cradm:test:${s.id}`)]] : []),
      [cbtn(s.active ? '❌ Band Karo' : '✅ Chalu Karo', `cradm:sitetoggle:${s.id}`)],
      [cbtn('🗑 Delete', `cradm:sitedel:${s.id}`)],
      [cbtn('⬅️ Sites', 'cradm:sites')],
    ]));
  }

  async function showEmail(ctx) {
    const em = emailApi.emailApiStatus();
    const authLabel = { 'x-api-key': 'X-API-Key header', bearer: 'Authorization Bearer', none: 'koi key nahi' }[em.auth] || em.auth;
    await show(ctx,
      `📧 Email API\n\n` +
      `Account creation me email bot yahi se khud lega, OTP/code bhi yahi se padhega.\n\n` +
      `🔗 Base URL: ${em.base || 'set nahi hai'}\n` +
      `🔑 API Key: ${em.keyMasked}\n` +
      `🪪 Key tareeka: ${authLabel}\n` +
      `📩 Email lene ka endpoint: POST ${em.newPath}\n` +
      `🔐 Code padhne ka endpoint: GET ${em.codePath}?email=...\n\n` +
      `Button dabao, phir value bhejo. Turant lag jayega, restart nahi chahiye.`,
      Markup.inlineKeyboard([
        [cbtn('🔗 Set Email API Base URL', 'cradm:emailset:EMAIL_API_BASE')],
        [cbtn('🔑 Set Email API Key', 'cradm:emailset:EMAIL_API_KEY')],
        [cbtn('📩 Set Email Endpoint', 'cradm:emailset:EMAIL_API_NEW_PATH')],
        [cbtn('🔐 Set Code Endpoint', 'cradm:emailset:EMAIL_API_CODE_PATH')],
        [cbtn(`🪪 Key Tareeka: ${authLabel} (badalne ko dabao)`, 'cradm:emailauth')],
        [cbtn('🧪 Email API Test', 'cradm:emailtest')],
        [cbtn('⬅️ Back', 'cradm:menu')],
      ]));
  }


  // --- Privacy Encryption panel ---------------------------------------
  // Site naam/link/flow DB me encrypted rehte hain. Passphrase set
  // hone ke baad restart par details locked rehti hain, admin unlock
  // kare tabhi khulti hain. Privacy ON par admin panel/website/
  // hisaab/log me site naam masked (Site-1) dikhta hai.
  async function showPrivacy(ctx) {
    const st = privacy.status();
    const text = `🔒 Privacy Encryption\n\n` +
      `Site ka naam, signup link aur setup flow DB me encrypted rehte hain — plain text kahin save nahi hota.\n\n` +
      `🔒 Privacy Mode: ${st.on ? '🟢 ON (admin panel/website/hisaab me site naam masked dikhega)' : '🔴 OFF'}\n` +
      `🔑 Passphrase: ${st.passphraseSet ? '✅ set hai' : '❌ set nahi hai'}\n` +
      `🔓 Halat: ${st.passphraseSet ? (st.unlocked ? 'unlock hai — site details chal sakti hain' : '🔒 LOCKED hai — unlock karo tabhi account banega/setup hoga') : 'passphrase set karte hi lock wala system lag jayega'}\n\n` +
      `⚠️ Passphrase bhool gaye to site details wapas nahi milengi — setup dobara karna padega. Passphrase kahin surakshit likh kar rakho, chat me kisi ko mat bhejo.\n` +
      `Sach wali baat: isse aam halat me server par kaam karne wale ko site naam/details nahi dikhenge, lekin bot jis server par chalta hai uska malik chahe to code badal sakta hai — ye poori guarantee nahi hai, majboot parat hai.`;
    const rows = [];
    if (!st.passphraseSet) {
      rows.push([cbtn('🔑 Privacy Passphrase Set Karo', 'cradm:privacyset')]);
    } else if (!st.unlocked) {
      rows.push([cbtn('🔓 Unlock Karo (passphrase do)', 'cradm:privacyunlock')]);
    } else {
      rows.push([cbtn('🔒 Lock Karo (details band karo)', 'cradm:privacylock')]);
      rows.push([cbtn('🔑 Passphrase Badlo', 'cradm:privacychange')]);
    }
    rows.push([cbtn(st.on ? '🔒 Privacy Mode: ON (OFF karo)' : '🔒 Privacy Mode: OFF (ON karo)', 'cradm:privacytoggle')]);
    rows.push([cbtn('⬅️ Back', 'cradm:menu')]);
    await show(ctx, text, Markup.inlineKeyboard(rows));
  }

  async function showRuns(ctx) {
    const runs = createSites.listRuns(15);
    if (!runs.length) {
      return show(ctx, '🧾 Hisaab\n\nAbhi koi account run nahi hua.', Markup.inlineKeyboard([
        [cbtn('⬅️ Back', 'cradm:menu')],
      ]));
    }
    const lines = runs.map((r) =>
      `${r.status === 'success' ? '✅' : r.status === 'running' ? '⏳' : '❌'} #${r.id} ${r.site_name || '(site delete)'} — ` +
      `${r.tg_name || 'User'}${r.tg_username ? ' @' + r.tg_username : ''} (${r.user_telegram_id})\n` +
      `   ${String(r.created_at).slice(0, 16)}${r.mode === 'manual' ? ' | ✍️ Manual' : r.mode === 'bulk' ? ' | 📦 Bulk' : r.mode === 'stock' ? ' | 📦 Ready Stock' : r.mode === 'stockfill' ? ' | 🏭 Stock Bharna' : ''}${r.manager ? ` | 👥 ${r.manager}` : ''}${r.username ? ` | @${r.username}` : ''}${r.email ? ` | ${r.email}` : ''}`);
    await show(ctx, `🧾 Hisaab — kisne kab account banaya (latest ${runs.length})\n\n${lines.join('\n\n')}`,
      Markup.inlineKeyboard([[cbtn('⬅️ Back', 'cradm:menu')]]));
  }

  async function showManagers(ctx) {
    const rows = createSites.managerReport(30);
    if (!rows.length) {
      return show(ctx, '👥 Manager Report\n\nAbhi koi account run nahi hua. Bulk chalega to manager-wise hisaab yahan dikhega.',
        Markup.inlineKeyboard([[cbtn('⬅️ Back', 'cradm:menu')]]));
    }
    const lines = rows.map((r) =>
      `👥 ${r.manager} — ✅ ${r.ok} account mile (kul ${r.total} try, ❌ ${r.failed} fail)\n` +
      `   🌐 ${r.sites || '-'} | aakhri: ${String(r.last_at || '').slice(0, 16)}`);
    await show(ctx, `👥 Manager Report — kis manager ko kitne account mile\n\n${lines.join('\n\n')}`,
      Markup.inlineKeyboard([[cbtn('⬅️ Back', 'cradm:menu')]]));
  }

  async function showStock(ctx) {
    const counts = createSites.stockCounts();
    if (!counts.length) {
      return show(ctx,
        '📦 Ready Stock\n\nAbhi koi site nahi hai. Pehle site ka setup karo, phir stock bhar sakte ho.',
        Markup.inlineKeyboard([
          [cbtn('➕ Nayi Site Setup', 'cradm:addsite')],
          [cbtn('⬅️ Back', 'cradm:menu')],
        ]));
    }
    const lines = counts.map((c) =>
      `${c.active ? '✅' : '❌'} ${c.site_name} — 📦 stock me ${c.available} account (${c.given} diye ja chuke)`);
    const rows = counts.map((c) => [cbtn(`📦 ${c.site_name} (${c.available})`, `cradm:stocksite:${c.site_id}`)]);
    rows.push([cbtn('🧾 Stock Hisaab (kis ko kab diye)', 'cradm:stockgiven')]);
    rows.push([cbtn('⬅️ Back', 'cradm:menu')]);
    await show(ctx,
      `📦 Ready Stock — pehle se bane account\n\n${lines.join('\n')}\n\n` +
      `Site chuno: stock bharna (bot bana kar rakhega), haath se account dalna, list dekhna (password masked), ya stock saaf karna.`,
      Markup.inlineKeyboard(rows));
  }

  async function showStockSite(ctx, id) {
    const s = createSites.getSite(id);
    if (!s) return showStock(ctx);
    const available = createSites.stockCount(s.id);
    const given = (createSites.stockCounts().find((c) => c.site_id === s.id) || {}).given || 0;
    await show(ctx,
      `📦 Stock — "${dn(s, 'admin')}"\n\nStock me taiyaar: ${available} account\nDiye ja chuke: ${given}\n` +
      `Setup: ${s.ready ? '✅ taiyaar hai' : '❌ setup baki hai (bharne ke liye setup chahiye, haath se phir bhi dal sakte ho)'}`,
      Markup.inlineKeyboard([
        ...(s.ready ? [[cbtn('🏭 Stock Bharo (bot bana kar rakhe)', `cradm:stockfill:${s.id}`)]] : []),
        [cbtn('✍️ Haath Se Account Dalo', `cradm:stockadd:${s.id}`)],
        [cbtn('📋 Stock List (password masked)', `cradm:stocklist:${s.id}`)],
        ...(available ? [[cbtn('🧹 Stock Saaf Karo', `cradm:stockclear:${s.id}`)]] : []),
        [cbtn('⬅️ Stock', 'cradm:stock')],
      ]));
  }

  async function showStockList(ctx, id) {
    const s = createSites.getSite(id);
    if (!s) return showStock(ctx);
    const rows = createSites.listStock(s.id, 30);
    const available = createSites.stockCount(s.id);
    if (!rows.length) {
      return show(ctx, `📋 Stock List — "${dn(s, 'admin')}"\n\nStock khali hai.`,
        Markup.inlineKeyboard([[cbtn('⬅️ Stock', `cradm:stocksite:${s.id}`)]]));
    }
    const lines = rows.map((r, i) =>
      `${i + 1}. ${r.username ? '@' + r.username : '(username nahi)'} | ${r.email || '-'} | Password: ${r.password_masked} | ${r.source === 'manual' ? '✍️ haath se' : '🏭 bot ne banaya'}`);
    await show(ctx,
      `📋 Stock List — "${dn(s, 'admin')}" (${available} account${available > rows.length ? `, pehle ${rows.length} dikha raha hoon` : ''})\n` +
      `Password suraksha ke liye masked hai — poora sirf lene wale ko milta hai.\n\n${lines.join('\n')}`,
      Markup.inlineKeyboard([[cbtn('⬅️ Stock', `cradm:stocksite:${s.id}`)]]));
  }

  async function showStockGiven(ctx) {
    const rows = createSites.stockGivenHistory(20);
    if (!rows.length) {
      return show(ctx, '🧾 Stock Hisaab\n\nAbhi stock se koi account nahi diya gaya.',
        Markup.inlineKeyboard([[cbtn('⬅️ Stock', 'cradm:stock')]]));
    }
    const lines = rows.map((r) =>
      `📦 ${r.site_name || '(site delete)'} — ${r.tg_name || 'User'}${r.tg_username ? ' @' + r.tg_username : ''} (${r.given_to})\n` +
      `   ${String(r.given_at || '').slice(0, 16)}${r.given_manager ? ` | 👥 ${r.given_manager}` : ''}${r.username ? ` | @${r.username}` : ''}${r.email ? ` | ${r.email}` : ''}`);
    await show(ctx, `🧾 Stock Hisaab — kis ko kab diye (latest ${rows.length})\n\n${lines.join('\n\n')}`,
      Markup.inlineKeyboard([[cbtn('⬅️ Stock', 'cradm:stock')]]));
  }

  // Admin stock bharna: bulk ki tarah account bana kar stock me rakho.
  // Admin ke points nahi kat-te. Password sirf encrypted stock me jata
  // hai — progress/list/log me kabhi nahi.
  async function runStockFill(ctx, site, total) {
    const userId = ctx.from.id;
    if (site.locked) { await ctx.reply(lockedText, mainMenuKeyboard()); return; }
    if (stockFillJobs.has(userId) || bulkJobs.has(userId) || createLockActive(userId)) {
      await ctx.reply('Ek run pehle se chal raha hai — uska result aane do.', mainMenuKeyboard());
      return;
    }
    if (runningCreates >= MAX_CREATE_RUNS) {
      await ctx.reply('Abhi saare slot busy hain. Thodi der baad try karo.', mainMenuKeyboard());
      return;
    }
    const job = { stop: false };
    stockFillJobs.set(userId, job);
    activeCreateUsers.set(userId, Date.now());
    runningCreates++;
    let made = 0;
    let failed = 0;
    const stopKb = Markup.inlineKeyboard([[cbtn('🛑 Stock Bharna Roko', 'cradm:stockstop')]]);
    const progress = makeProgress(ctx, stopKb);
    const showProgress = (i, note) => progress(
      `🏭 Stock bhar raha hai — "${dn(site, 'admin')}"\n⏳ ${i}/${total} ho gaya — ✅ ${made} stock me gaye, ❌ ${failed} fail${note ? `\n${note}` : ''}`);
    const bulkDeadline = Date.now() + BULK_TIMEOUT_MS;
    try {
      await showProgress(0, 'Pehla account bana raha hoon...');
      for (let i = 1; i <= total; i++) {
        if (job.stop) break;
        if (Date.now() > bulkDeadline) {
          job.stop = true;
          await showProgress(i - 1, `⏰ ${privacy.issueMessage('run-timeout')} Bulk yahi rok diya, bani hui list mil jayegi.`);
          break;
        }
        const runId = createSites.startRun(site.id, userId, { mode: 'stockfill' });
        let result = null;
        try {
          const baseAsk = makeAsk(ctx);
          result = await runCreateTimed(ctx, {
            site: { ...site, name: dn(site, 'admin') }, mode: 'replay',
            ask: async (prompt, field, opts) => {
              if (field && field.kind === 'general') return null;
              if (field && field.kind === 'accounts') return 'naya';
              return baseAsk(prompt, field, opts);
            },
            askButton: makeAskButton(ctx),
            progress: async (t) => { await showProgress(i - 1, `Account ${i}/${total}: ${t}`); },
          }, RUN_TIMEOUT_MS);
        } catch (e) {
          result = { ok: false, summary: privacy.issueMessage(e && e.message), account: {} };
        }
        const acc = (result && result.account) || {};
        if (result && result.ok && result.route) createSites.saveRoute(site.id, result.route);
        if (result && result.ok && acc.password) {
          createSites.addStock(site.id, {
            name: acc.name, username: acc.username, email: acc.email,
            password: acc.password, source: 'auto', createdBy: userId,
          });
          createSites.finishRun(runId, { status: 'success', username: acc.username, email: acc.email });
          made++;
        } else {
          createSites.finishRun(runId, {
            status: 'failed', username: acc.username, email: acc.email,
            error: (result && result.summary) || 'fail',
          });
          failed++;
        }
        await showProgress(i);
      }
    } finally {
      stockFillJobs.delete(userId);
      activeCreateUsers.delete(userId);
      runningCreates = Math.max(0, runningCreates - 1);
    }
    await ctx.reply(
      `${job.stop ? '🛑 Stock bharna roka gaya' : '🏭 Stock bhar gaya'} — "${dn(site, 'admin')}"\n` +
      `✅ ${made} account stock me gaye, ❌ ${failed} fail\n` +
      `📦 Stock me ab kul ${createSites.stockCount(site.id)} account taiyaar hain.\n` +
      `Admin ke points nahi kate. Password stock me encrypted hai, list me masked dikhega.`,
      mainMenuKeyboard());
  }

  bot.action(/^cradm:(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) return; // non-admin ko koi jawab nahi
    const arg = ctx.match[1];
    await ctx.answerCbQuery().catch(() => {});
    const [action, param, extra] = arg.split(':');
    try {
      if (action === 'menu') { adminInput.delete(ctx.from.id); return showAdminMenu(ctx); }
      if (action === 'toggleform') {
        const now = createSites.setFormFillOn(!createSites.formFillOn());
        await ctx.reply(now
          ? '🟢 Form Fill ON ho gaya — user panel me button dikhega.'
          : '🔴 Form Fill OFF ho gaya — user panel se button chhup gaya, form run bhi band.');
        return showAdminMenu(ctx);
      }
      if (action === 'togglecreate') {
        const now = createSites.setAutoCreateOn(!createSites.autoCreateOn());
        await ctx.reply(now
          ? '🟢 Auto Create ON ho gaya — user panel me "🆕 Auto Create Account" button dikhega.'
          : '🔴 Auto Create OFF ho gaya — user panel se button chhup gaya.');
        return showAdminMenu(ctx);
      }
      if (action === 'sites') return showSites(ctx);
      if (action === 'site') return showSiteDetail(ctx, Number(param));
      if (action === 'sitetoggle') {
        const s = createSites.getSite(Number(param));
        if (s) createSites.setSiteActive(s.id, !s.active);
        return showSiteDetail(ctx, Number(param));
      }
      if (action === 'sitedel') {
        const s = createSites.getSite(Number(param));
        if (!s) return showSites(ctx);
        return show(ctx, `🗑 Site delete kar dun?\n\n#${s.id} ${dn(s, 'admin')}${privacy.privacyOn() || s.locked ? '' : `\n${s.url}`}\n\nSetup flow bhi mit jayega.`, Markup.inlineKeyboard([
          [cbtn('✅ Haan, delete karo', `cradm:sitedelok:${s.id}`)],
          [cbtn('❌ Nahi', `cradm:site:${s.id}`)],
        ]));
      }
      if (action === 'sitedelok') {
        createSites.deleteSite(Number(param));
        await ctx.reply('🗑 Site delete ho gayi.');
        return showSites(ctx);
      }
      if (action === 'addsite') {
        if (privacyLocked()) { await ctx.reply(lockedText); return showPrivacy(ctx); }
        adminInput.set(ctx.from.id, { step: 'sitename' });
        return show(ctx,
          '➕ Nayi Site Setup\n\nPehle site ka naam bhejo (jaise TestGram):',
          Markup.inlineKeyboard([[cbtn('❌ Cancel', 'cradm:sites')]]));
      }
      if (action === 'setup') {
        const s = createSites.getSite(Number(param));
        if (!s) return showSites(ctx);
        if (s.locked) { await ctx.reply(lockedText); return showPrivacy(ctx); }
        await ctx.reply(`🛠 "${dn(s, 'admin')}" ka setup shuru kar raha hoon. Bot page dekh kar ek-ek cheez mangega, kaunsa button dabana hai tum chunna.`);
        // Handler se alag (polling-jad, upar dekho) — jawab wale
        // update tabhi aayenge jab ye handler khatm ho.
        runAndReport(ctx, s, 'setup')
          .then(() => showSiteDetail(ctx, s.id))
          .catch((e) => console.log('[create] setup fail:', privacy.issueMessage(e && e.message)));
        return;
      }
      if (action === 'test') {
        const s = createSites.getSite(Number(param));
        if (!s || !s.ready) return showSites(ctx);
        if (s.locked) { await ctx.reply(lockedText); return showPrivacy(ctx); }
        await ctx.reply(`▶️ "${dn(s, 'admin')}" par test account bana raha hoon (point nahi katega)...`);
        runAndReport(ctx, s, 'replay', { audience: 'admin' })
          .then(() => showSiteDetail(ctx, s.id))
          .catch((e) => console.log('[create] test fail:', privacy.issueMessage(e && e.message)));
        return;
      }
      if (action === 'email') return showEmail(ctx);
      if (action === 'emailauth') {
        const order = ['x-api-key', 'bearer', 'none'];
        const cur = String(config.get('EMAIL_API_AUTH') || 'x-api-key').toLowerCase();
        config.set('EMAIL_API_AUTH', order[(order.indexOf(cur) + 1) % order.length]);
        return showEmail(ctx);
      }
      if (action === 'emailtest') {
        await ctx.reply('🧪 Email API test kar raha hoon...');
        const r = await emailApi.testEmailApi();
        await ctx.reply(r.ok
          ? `✅ Email API chal rahi hai!\n📧 Email mila: ${r.email}\nTime: ${r.ms}ms\n\nCode padhna asli setup/run me check hoga jab site code bhejegi.`
          : `❌ Email API test fail (${r.ms}ms):\n${r.error}`);
        return showEmail(ctx);
      }
      if (action === 'emailset') {
        const keyName = [param, extra].filter(Boolean).join(':');
        adminInput.set(ctx.from.id, { step: 'emailset', keyName });
        const labels = {
          EMAIL_API_BASE: 'Email API Base URL (jaise https://email.arkose.example)',
          EMAIL_API_KEY: 'Email API Key',
          EMAIL_API_NEW_PATH: 'Email lene ka endpoint (jaise /v1/email/new)',
          EMAIL_API_CODE_PATH: 'Code padhne ka endpoint (jaise /v1/email/code)',
        };
        return show(ctx, `📧 ${labels[keyName] || keyName} bhejo:`, Markup.inlineKeyboard([
          [cbtn('❌ Cancel', 'cradm:email')],
        ]));
      }
      if (action === 'privacy') { adminInput.delete(ctx.from.id); return showPrivacy(ctx); }
      if (action === 'privacytoggle') {
        const r = privacy.setPrivacyOn(!privacy.privacyOn());
        await ctx.reply(r.ok
          ? (r.on
            ? '🟢 Privacy Mode ON ho gaya — admin panel, website aur hisaab me site naam masked (Site-1) dikhega. User ko apni chuni site ka naam dikhta rahega.'
            : '🔴 Privacy Mode OFF ho gaya — site naam admin panel me phir dikhega. Details DB me encrypted hi rahengi.')
          : r.error);
        return showPrivacy(ctx);
      }
      if (action === 'privacyset') {
        adminInput.set(ctx.from.id, { step: 'privacyset' });
        return show(ctx,
          '🔑 Privacy Passphrase set karo\n\n' +
          'Ek lamba passphrase bhejo (kam se kam 6 character, zyada lamba behtar hai). Yahi site details ki chaabi hai.\n\n' +
          '⚠️ Passphrase bhool gaye to site details wapas nahi milengi. Kahin surakshit likh kar rakho.\n' +
          'Tumhara message chat se hata diya jayega.',
          Markup.inlineKeyboard([[cbtn('❌ Cancel', 'cradm:privacy')]]));
      }
      if (action === 'privacyunlock') {
        adminInput.set(ctx.from.id, { step: 'privacyunlock' });
        return show(ctx,
          '🔓 Unlock karo\n\nApna Privacy Passphrase bhejo. Message chat se hata diya jayega.',
          Markup.inlineKeyboard([[cbtn('❌ Cancel', 'cradm:privacy')]]));
      }
      if (action === 'privacychange') {
        adminInput.set(ctx.from.id, { step: 'privacyold' });
        return show(ctx,
          '🔑 Passphrase badlo\n\nPehle purana passphrase bhejo. Message chat se hata diya jayega.',
          Markup.inlineKeyboard([[cbtn('❌ Cancel', 'cradm:privacy')]]));
      }
      if (action === 'privacylock') {
        const r = privacy.lock();
        await ctx.reply(r.ok
          ? '🔒 Lock ho gaya — site details band hain. Account banana/setup tab tak nahi chalega jab tak unlock na karo.'
          : r.error);
        return showPrivacy(ctx);
      }
      if (action === 'runs') return showRuns(ctx);
      if (action === 'managers') return showManagers(ctx);
      if (action === 'stock') { adminInput.delete(ctx.from.id); return showStock(ctx); }
      if (action === 'stocksite') return showStockSite(ctx, Number(param));
      if (action === 'stocklist') return showStockList(ctx, Number(param));
      if (action === 'stockgiven') return showStockGiven(ctx);
      if (action === 'stockfill') {
        const s = createSites.getSite(Number(param));
        if (!s || !s.ready) return showStock(ctx);
        adminInput.set(ctx.from.id, { step: 'stockfillcount', siteId: s.id });
        if (s.locked) { await ctx.reply(lockedText); return showPrivacy(ctx); }
        return show(ctx,
          `🏭 Stock Bharo — "${dn(s, 'admin')}"\n\nKitne account bana kar stock me rakhun? Number bhejo (1-${MAX_STOCK}).\n` +
          `Abhi stock me ${createSites.stockCount(s.id)} hain. Admin ke points nahi kat-te.`,
          Markup.inlineKeyboard([[cbtn('❌ Cancel', `cradm:stocksite:${s.id}`)]]));
      }
      if (action === 'stockadd') {
        const s = createSites.getSite(Number(param));
        if (!s) return showStock(ctx);
        adminInput.set(ctx.from.id, { step: 'stockadd', siteId: s.id });
        return show(ctx,
          `✍️ Haath Se Account Dalo — "${dn(s, 'admin')}"\n\n` +
          `Ek line me ek account bhejo, is format me:\nusername | email | password\n\n` +
          `Kai account ek saath bhi bhej sakte ho, har line me ek. Password stock me encrypted rahega, yahan dobara nahi dikhega.`,
          Markup.inlineKeyboard([[cbtn('❌ Cancel', `cradm:stocksite:${s.id}`)]]));
      }
      if (action === 'stockclear') {
        const s = createSites.getSite(Number(param));
        if (!s) return showStock(ctx);
        return show(ctx,
          `🧹 Stock saaf kar dun?\n\n"${dn(s, 'admin')}" ke stock me ${createSites.stockCount(s.id)} account hain — saare mit jayenge. Diye gaye account ka hisaab rehta hai.`,
          Markup.inlineKeyboard([
            [cbtn('✅ Haan, stock saaf karo', `cradm:stockclearok:${s.id}`)],
            [cbtn('❌ Nahi', `cradm:stocksite:${s.id}`)],
          ]));
      }
      if (action === 'stockclearok') {
        const n = createSites.clearStock(Number(param));
        await ctx.reply(`🧹 Stock saaf ho gaya — ${n} account mite.`);
        return showStockSite(ctx, Number(param));
      }
      if (action === 'stockstop') {
        const job = stockFillJobs.get(ctx.from.id);
        if (job) {
          job.stop = true;
          await ctx.reply('🛑 Stock bharna rokne ko keh diya — jo account ban raha hai wo pura hoga, phir ruk jayega.');
        } else {
          await ctx.reply('Stock nahi bhar raha.');
        }
        return;
      }
    } catch (e) {
      await ctx.reply(`❌ ${privacy.issueMessage(e && e.message)}`).catch(() => {});
    }
  });

  // Engine ke sawal ke jawab + admin input. Ye handler bot/index.js ke
  // text handler se PEHLE chalta hai (setupCreate pehle register hota hai).
  bot.on('text', async (ctx, next) => {
    const text = (ctx.message.text || '').trim();
    // Masked arrival log (2026-12-18): flow chal raha ho to sirf ye
    // dikhe ki text update bot tak aaya aur waiter tha ya nahi —
    // value/ID kabhi nahi. Isse polling-atkan turant pakdi jayegi.
    if (isCreateFlowActive(ctx.from.id)) {
      console.log(`[create] text update aaya waiter=${waiters.has(ctx.from.id) ? 'haan' : 'naa'}`);
    }
    // Admin panel input (site naam/link, email API value)
    if (isAdmin(ctx) && adminInput.has(ctx.from.id) && !waiters.has(ctx.from.id) && !text.startsWith('/')) {
      const st = adminInput.get(ctx.from.id);
      // Passphrase aur site naam/link wale message chat me plain na
      // rahen — padhte hi hata do.
      if (st.step.startsWith('privacy') || st.step === 'sitename' || st.step === 'siteurl' ||
          st.step === 'stockadd' ||
          (st.step === 'emailset' && st.keyName === 'EMAIL_API_KEY')) {
        await ctx.deleteMessage().catch(() => {});
      }
      try {
        if (st.step === 'privacyset') {
          const r = privacy.setPassphrase(text);
          if (!r.ok) { await ctx.reply(r.error + '\nDobara bhejo:'); return; }
          adminInput.delete(ctx.from.id);
          await ctx.reply(
            '✅ Privacy Passphrase set ho gaya. Site details ab is passphrase se band hain.\n\n' +
            'Bot restart hone par details locked rahengi — /admin → 🆕 Auto Create → 🔒 Privacy me passphrase de kar unlock karna hoga.\n' +
            '⚠️ Passphrase bhool gaye to site details wapas nahi milengi.\n\n' +
            'Ab Privacy Mode ON kar sakte ho taaki admin panel/website/hisaab me site naam masked dikhe.');
          return showPrivacy(ctx);
        }
        if (st.step === 'privacyunlock') {
          const r = privacy.unlock(text);
          if (!r.ok) { await ctx.reply(r.error + '\nDobara bhejo, ya Cancel dabao:'); return; }
          adminInput.delete(ctx.from.id);
          await ctx.reply('🔓 Unlock ho gaya — site details chal sakti hain. Kaam ho jaye to 🔒 Privacy panel se Lock kar sakte ho.');
          return showPrivacy(ctx);
        }
        if (st.step === 'privacyold') {
          st.oldPassphrase = text;
          st.step = 'privacynew';
          await ctx.reply('🔑 Ab naya passphrase bhejo (kam se kam 6 character, lamba behtar hai). Message chat se hata diya jayega.');
          return;
        }
        if (st.step === 'privacynew') {
          const r = privacy.changePassphrase(st.oldPassphrase, text);
          if (!r.ok) {
            adminInput.delete(ctx.from.id);
            await ctx.reply(r.error);
            return showPrivacy(ctx);
          }
          adminInput.delete(ctx.from.id);
          await ctx.reply('✅ Passphrase badal gaya. Site details naye passphrase se band hain, purana ab nahi chalega.');
          return showPrivacy(ctx);
        }
        if (st.step === 'sitename') {
          if (!text || text.length > 60) { await ctx.reply('Site ka naam bhejo (60 character tak):'); return; }
          st.name = text;
          st.step = 'siteurl';
          await ctx.reply(privacy.privacyOn()
            ? '🌐 Site ka signup link bhejo (https:// se shuru). Naam/link chat se hata diye gaye hain, details encrypted save hongi:'
            : `🌐 "${text}" ka signup link bhejo (https:// se shuru):`);
          return;
        }
        if (st.step === 'siteurl') {
          // Chhoti galti (https:// bhoolna, space) bot khud theek karega.
          if (!looksLikeUrl(text)) { await ctx.reply('Sahi link bhejo, jaise example.com/signup — https:// na ho to main jod dunga:'); return; }
          adminInput.delete(ctx.from.id);
          const site = createSites.addSite({ name: st.name, url: normalizeUrl(text), createdBy: ctx.from.id });
          await ctx.reply(
            `✅ Site add ho gayi: ${dn(site, 'admin')} (details encrypted save hui hain)\n\n🛠 Ab setup shuru kar raha hoon — bot page dekh kar ek-ek cheez mangega, kaunsa button dabana hai tum chunna. Ye setup ek hi martaba hoga.`);
          // Handler se alag chalao (2026-12-18 ASAL JAD): Telegraf
          // polling batch ke handler khatm hone par hi agla update
          // lata hai — setup await karne se email wala jawab
          // Telegram par atka raha, bot tak pahuncha hi nahi.
          runAndReport(ctx, site, 'setup')
            .catch((e) => console.log('[create] setup fail:', privacy.issueMessage(e && e.message)));
          return;
        }
        if (st.step === 'emailset') {
          if (!text || text.length < 3) { await ctx.reply('Poori value bhejo:'); return; }
          if (st.keyName === 'EMAIL_API_BASE' && !/^https?:\/\/.+/.test(text)) {
            await ctx.reply('Ye sahi URL nahi lagta — http:// ya https:// se shuru hona chahiye. Dobara bhejo:');
            return;
          }
          if ((st.keyName === 'EMAIL_API_NEW_PATH' || st.keyName === 'EMAIL_API_CODE_PATH') && !text.startsWith('/')) {
            await ctx.reply('Endpoint / se shuru hona chahiye, jaise /v1/email/new. Dobara bhejo:');
            return;
          }
          config.set(st.keyName, text.replace(/\/+$/, ''));
          adminInput.delete(ctx.from.id);
          const isSecret = st.keyName === 'EMAIL_API_KEY';
          await ctx.reply(`✅ ${st.keyName} save ho gaya (${isSecret ? config.mask(text) : text}). Turant lag gaya — ab Email API Test dabao.`);
          return showEmail(ctx);
        }
        if (st.step === 'stockfillcount') {
          const n = Number(text.replace(/[^\d]/g, ''));
          if (!n || n < 1 || n > MAX_STOCK) {
            await ctx.reply(`Number 1 se ${MAX_STOCK} ke beech bhejo:`);
            return;
          }
          adminInput.delete(ctx.from.id);
          const site = createSites.getSite(st.siteId);
          if (!site || !site.ready) { await ctx.reply('Ye site taiyaar nahi hai.'); return; }
          runStockFill(ctx, site, n)
            .catch((e) => console.log('[create] stock fill fail:', privacy.issueMessage(e && e.message)));
          return;
        }
        if (st.step === 'stockadd') {
          const site = createSites.getSite(st.siteId);
          if (!site) { adminInput.delete(ctx.from.id); await ctx.reply('Site nahi mili.'); return; }
          // Har line: username | email | password (2 hisse ho to
          // email|password ya username|password). Password yahan
          // dobara kabhi nahi dikhaya jata.
          let added = 0;
          let skipped = 0;
          for (const rawLine of text.split('\n')) {
            const line = rawLine.trim();
            if (!line) continue;
            const parts = line.split('|').map((p) => p.trim());
            let username = null; let email = null; let password = null;
            if (parts.length >= 3) {
              [username, email] = parts;
              password = parts.slice(2).join('|').trim();
            } else if (parts.length === 2) {
              if (parts[0].includes('@')) email = parts[0]; else username = parts[0];
              password = parts[1];
            }
            if (!password || (!username && !email)) { skipped++; continue; }
            createSites.addStock(site.id, {
              username, email, password, source: 'manual', createdBy: ctx.from.id,
            });
            added++;
          }
          adminInput.delete(ctx.from.id);
          await ctx.reply(
            added
              ? `✅ ${added} account stock me dal diye "${dn(site, 'admin')}" ke liye${skipped ? ` (${skipped} line samajh nahi aayi, chhod di)` : ''}.\n📦 Stock me ab kul ${createSites.stockCount(site.id)} account hain. Password encrypted hai, list me masked dikhega.`
              : `❌ Koi account nahi dala. Format aisa bhejo:\nusername | email | password`);
          return showStockSite(ctx, site.id);
        }
      } catch (e) {
        adminInput.delete(ctx.from.id);
        await ctx.reply(`❌ ${privacy.issueMessage(e && e.message)}`).catch(() => {});
        return;
      }
    }
    // Manual setup ka jawab (manager naam/tag, phir run shuru)
    const mst = manualInput.get(ctx.from.id);
    if (mst && !waiters.has(ctx.from.id)) {
      if (/^(🚀|💰|🎁|🤝|🏆|⚙️|🆕)/.test(text) || text === '/cancel') {
        manualInput.delete(ctx.from.id);
        if (text === '/cancel') { await ctx.reply('❌ Manual cancel kar diya.', mainMenuKeyboard()); return; }
        return next();
      }
      manualInput.delete(ctx.from.id);
      await ctx.deleteMessage().catch(() => {});
      const site = createSites.getSite(mst.siteId);
      if (!site || !site.active || !site.ready) {
        await ctx.reply('Ye site ab taiyaar nahi hai.', mainMenuKeyboard());
        return;
      }
      if (!(await canCreate(ctx, 1))) return;
      const manager = /^skip$/i.test(text) ? null : text.slice(0, 40);
      // Handler se alag chalao — manual run user ke jawabon par chalta
      // hai, Telegram handler timeout (90s) use beech me na roke.
      runAndReport(ctx, site, 'manual', { manager })
        .catch((e) => console.log('[create] manual fail:', privacy.issueMessage(e && e.message)));
      return;
    }
    // Bulk setup ke jawab (count / manager naam)
    const bst = bulkInput.get(ctx.from.id);
    if (bst && !waiters.has(ctx.from.id)) {
      if (/^(🚀|💰|🎁|🤝|🏆|⚙️|🆕)/.test(text) || text === '/cancel') {
        bulkInput.delete(ctx.from.id);
        if (text === '/cancel') { await ctx.reply('❌ Bulk cancel kar diya.', mainMenuKeyboard()); return; }
        return next();
      }
      if (bst.step === 'count') {
        const n = Number(text.replace(/[^\d]/g, ''));
        if (!n) { await ctx.reply(`Number bhejo, 1 se ${MAX_BULK} ke beech (jaise 10):`); return; }
        await askManager(ctx, bst, n);
        return;
      }
      if (bst.step === 'manager') {
        bst.manager = /^skip$/i.test(text) ? null : text.slice(0, 40);
        bst.step = 'confirm';
        bulkInput.set(ctx.from.id, bst);
        await confirmBulk(ctx, bst);
        return;
      }
    }
    // Ready Stock ke jawab (count / manager naam)
    const sst = stockInput.get(ctx.from.id);
    if (sst && !waiters.has(ctx.from.id)) {
      if (/^(🚀|💰|🎁|🤝|🏆|⚙️|🆕)/.test(text) || text === '/cancel') {
        stockInput.delete(ctx.from.id);
        if (text === '/cancel') { await ctx.reply('❌ Stock cancel kar diya.', mainMenuKeyboard()); return; }
        return next();
      }
      if (sst.step === 'count') {
        const n = Number(text.replace(/[^\d]/g, ''));
        if (!n) { await ctx.reply(`Number bhejo, 1 se ${MAX_STOCK} ke beech (jaise 5):`); return; }
        await askStockManager(ctx, sst, n);
        return;
      }
      if (sst.step === 'manager') {
        sst.manager = /^skip$/i.test(text) ? null : text.slice(0, 40);
        sst.step = 'confirm';
        stockInput.set(ctx.from.id, sst);
        await confirmStock(ctx, sst);
        return;
      }
    }
    // Engine sawal ka jawab
    const w = waiters.get(ctx.from.id);
    if (w) {
      if (/^(🚀|💰|🎁|🤝|🏆|⚙️|🆕)/.test(text) || text === '/cancel') {
        waiters.delete(ctx.from.id);
        clearWaiterTimers(w);
        w.resolve(null);
        if (text === '/cancel') { await ctx.reply('❌ Run band kar diya.', mainMenuKeyboard()); return; }
        return next();
      }
      waiters.delete(ctx.from.id);
      clearWaiterTimers(w);
      // Jawab PEHLE engine ko do (2026-12-18): ack/delete me kuch
      // atke ya gire to bhi run aage badhega, jawab khoyega nahi.
      // Masked log: sirf prakar + intezaar samay, value/ID kabhi nahi.
      console.log(`[create] jawab mila kind=${w.kind} wait=${Math.round((Date.now() - (w.askedAt || Date.now())) / 1000)}s`);
      w.resolve(text);
      // Details wala message chat me plain na rahe — padhte hi hata do.
      if (w.deleteAnswer) await ctx.deleteMessage().catch(() => {});
      // Turant jawab (2026-12-18: email bheja, koi response nahi aaya
      // laga bot mar gaya). Value kabhi nahi, sirf prakar.
      const kindLabel = askKindLabel(w.kind);
      await ctx.reply(`${kindLabel} mil gaya — agla kadam kar raha hoon, live message dekho...`).catch(() => {});
      return;
    }
    // Flow chal raha hai lekin abhi sawal nahi poochha gaya (page khul
    // raha hai / form bhar raha hai): aaya hua text — khaas kar
    // 10-digit number — Form Fill flow ko kabhi na jaye. Menu/command
    // aage ja sakta hai.
    if (isCreateFlowActive(ctx.from.id) &&
        !/^(🚀|💰|🎁|🤝|🏆|⚙️|🆕)/.test(text) && !text.startsWith('/')) {
      await ctx.reply('⏳ Chal raha kaam pura hone do — bot agla sawal poochhe tab jawab bhejna. Ye message Form Fill me nahi gaya.');
      return;
    }
    return next();
  });

  // File field (photo/video/document) ka jawab
  async function handleFile(ctx, next) {
    const w = waiters.get(ctx.from.id);
    if (!w || w.kind !== 'file') return next();
    try {
      const msg = ctx.message;
      const fileId = (msg.document && msg.document.file_id) ||
        (msg.video && msg.video.file_id) ||
        (msg.photo && msg.photo.length && msg.photo[msg.photo.length - 1].file_id);
      if (!fileId) return next();
      const link = await ctx.telegram.getFileLink(fileId);
      const res = await fetch(link.href || String(link));
      if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const ext = msg.video ? '.mp4' : msg.photo ? '.jpg' : path.extname((msg.document && msg.document.file_name) || '') || '.bin';
      const file = path.join(os.tmpdir(), `create-upload-${Date.now()}${ext}`);
      fs.writeFileSync(file, buf);
      waiters.delete(ctx.from.id);
      clearWaiterTimers(w);
      if (w.deleteAnswer) await ctx.deleteMessage().catch(() => {});
      w.resolve(file);
      await ctx.reply('✅ File mil gayi, upload kar raha hoon...');
    } catch (e) {
      await ctx.reply(`❌ ${privacy.issueMessage(e && e.message, 'FILE-400')}\nDobara bhejo:`).catch(() => {});
    }
  }
  bot.on('document', handleFile);
  bot.on('photo', handleFile);
  bot.on('video', handleFile);

  return { handleAutoCreate, makeAsk, makeAskButton };
}

module.exports = { setupCreate, isCreateFlowActive, clearWaiterTimers };
