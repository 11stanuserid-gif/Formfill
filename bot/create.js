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
const { Markup } = require('telegraf');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../src/db');
const config = require('../src/config');
const license = require('../src/license');
const createSites = require('../src/create-sites');
const emailApi = require('../src/email-api');
const { runCreate } = require('../src/create-engine');

const ASK_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_CREATE_RUNS = 3;
let runningCreates = 0;
const activeCreateUsers = new Set();

// userId -> { resolve, timer, kind } — engine ke sawal ka jawab wait
const waiters = new Map();
// sessionId -> { userId, buttons, resolve, timer } — button choice wait
const buttonWaiters = new Map();
let buttonSessionSeq = 0;
// adminId -> { step, ... } — admin panel text input (site naam/link, email API)
const adminInput = new Map();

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

  function makeAsk(ctx) {
    return async (prompt, field, opts = {}) => {
      if (opts.image) {
        await ctx.replyWithPhoto({ source: opts.image }, { caption: prompt.slice(0, 1000) }).catch(async () => {
          await ctx.reply(prompt);
        });
      } else {
        await ctx.reply(prompt);
      }
      return new Promise((resolve) => {
        const old = waiters.get(ctx.from.id);
        if (old) { clearTimeout(old.timer); old.resolve(null); }
        const timer = setTimeout(() => {
          waiters.delete(ctx.from.id);
          ctx.reply('⏰ Jawab nahi aaya, run band kar diya. Dobara try karo.').catch(() => {});
          resolve(null);
        }, ASK_TIMEOUT_MS);
        waiters.set(ctx.from.id, { resolve, timer, kind: (field && field.kind) || 'text' });
      });
    };
  }

  function makeAskButton(ctx) {
    return async (buttons, info) => {
      const sessionId = ++buttonSessionSeq;
      const rows = buttons.slice(0, 12).map((b, i) => [
        { text: `${i + 1}. ${b.text}`.slice(0, 60), callback_data: `crbtn:${sessionId}:${i}`, style: 'primary' },
      ]);
      rows.push([{ text: '❌ Setup band karo', callback_data: `crbtn:${sessionId}:-1`, style: 'danger' }]);
      await ctx.reply(
        `🛠 Setup: Page par ye button hain. Kaunsa button dabaaun?\n` +
        `(Agli baar se bot khud wahi dabayega)`,
        Markup.inlineKeyboard(rows));
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          buttonWaiters.delete(sessionId);
          resolve(null);
        }, ASK_TIMEOUT_MS);
        buttonWaiters.set(sessionId, { userId: ctx.from.id, buttons, resolve, timer });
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
    clearTimeout(w.timer);
    w.resolve(idx >= 0 ? w.buttons[idx] || null : null);
  });

  function makeProgress(ctx) {
    let msgId = null;
    let last = '';
    let chain = Promise.resolve();
    return (text) => {
      const t = String(text || '').trim();
      if (!t || t === last) return Promise.resolve();
      last = t;
      chain = chain.then(async () => {
        try {
          if (!msgId) {
            const m = await ctx.reply(t);
            msgId = m.message_id;
          } else {
            await ctx.telegram.editMessageText(ctx.chat.id, msgId, undefined, t);
          }
        } catch (_) {
          try {
            const m = await ctx.reply(t);
            msgId = m.message_id;
          } catch (_) {}
        }
      });
      return chain;
    };
  }

  async function runAndReport(ctx, site, mode) {
    const userId = ctx.from.id;
    if (activeCreateUsers.has(userId)) {
      await ctx.reply('Ek account pehle se ban raha hai — uska result aane do, phir dobara try karo.', mainMenuKeyboard());
      return null;
    }
    if (runningCreates >= MAX_CREATE_RUNS) {
      await ctx.reply('Abhi saare slot busy hain. Thodi der baad try karo — point nahi kata.', mainMenuKeyboard());
      return null;
    }
    activeCreateUsers.add(userId);
    runningCreates++;
    const runId = mode === 'replay' ? createSites.startRun(site.id, userId) : null;
    try {
      const result = await runCreate({
        site, mode,
        ask: makeAsk(ctx),
        askButton: makeAskButton(ctx),
        progress: makeProgress(ctx),
      });
      const acc = result.account || {};
      if (mode === 'setup') {
        if (result.ok && result.steps && result.steps.length) {
          createSites.saveFlow(site.id, { steps: result.steps, savedAt: new Date().toISOString() });
          await ctx.reply(
            `✅ Setup ho gaya! "${site.name}" ka poora flow yaad kar liya (${result.steps.length} steps).\n\n` +
            `Ab Auto Create ON karke user ko button dikha sakte ho — agli baar se bot bina poochhe account banayega.\n\n` +
            accountText(site, acc),
            mainMenuKeyboard());
        } else {
          await ctx.reply(
            `${result.summary}\n\n⚠️ Setup pura nahi hua, flow save nahi kiya. Dobara setup try karo.`,
            mainMenuKeyboard());
        }
        if (result.screenshot) {
          await ctx.replyWithPhoto({ source: result.screenshot }, { caption: `${site.name} — setup result` }).catch(() => {});
        }
        return result;
      }
      // Replay
      if (result.ok) {
        // 1 point success par (admin exempt). Fail par point nahi kat-ta.
        if (!isAdminUser(userId)) db.addPoints(userId, -1);
        createSites.finishRun(runId, {
          status: 'success', username: acc.username, email: acc.email,
        });
        const balance = isAdminUser(userId) ? 'Unlimited' : String(db.getPoints(userId));
        await ctx.reply(
          `✅ Account ban gaya!\n\n${accountText(site, acc)}\n🪙 Points left: ${balance}\n\n` +
          `Password sambhal kar rakho — ye dobara nahi dikhega.`,
          mainMenuKeyboard());
        // Admin ko hisaab ki khabar (khud admin ne banaya ho to nahi)
        if (!isAdminUser(userId)) {
          const u = db.getUser(userId);
          ctx.telegram.sendMessage(
            config.adminId(),
            `🆕 Auto Create: ${u && u.first_name ? u.first_name : 'User'}${u && u.username ? ' @' + u.username : ''} (${userId}) ne "${site.name}" par account banaya${acc.username ? ` — @${acc.username}` : ''}${acc.email ? ` (${acc.email})` : ''}.`
          ).catch(() => {});
        }
      } else {
        createSites.finishRun(runId, {
          status: 'failed', username: acc.username, email: acc.email, error: result.summary,
        });
        await ctx.reply(`${result.summary}\n\nPoint nahi kata.`, mainMenuKeyboard());
      }
      if (result.screenshot) {
        await ctx.replyWithPhoto({ source: result.screenshot }, { caption: `${site.name} — result` }).catch(() => {});
      }
      return result;
    } catch (e) {
      console.log(`[create] runAndReport fail: ${(e && e.message) || e}`);
      if (runId) createSites.finishRun(runId, { status: 'failed', error: String((e && e.message) || e) });
      await ctx.reply('❌ Kuch gadbad ho gayi, dobara try karo. Point nahi kata.', mainMenuKeyboard()).catch(() => {});
      return null;
    } finally {
      activeCreateUsers.delete(userId);
      runningCreates = Math.max(0, runningCreates - 1);
    }
  }

  function accountText(site, acc) {
    const lines = [`🌐 Site: ${site.name}`];
    if (acc.name) lines.push(`👤 Naam: ${acc.name}`);
    if (acc.username) lines.push(`🆔 Username: ${acc.username}`);
    if (acc.email) lines.push(`📧 Email: ${acc.email}`);
    if (acc.password) lines.push(`🔑 Password: ${acc.password}`);
    return lines.join('\n');
  }

  // --- User: Auto Create button ---------------------------------------
  async function handleAutoCreate(ctx) {
    const from = ctx.from || {};
    db.upsertUser({ telegram_id: from.id, username: from.username, first_name: from.first_name });
    if (!isAdminUser(from.id) && db.isBlocked(from.id)) {
      await ctx.reply('You are blocked from using this bot. Please contact the admin.', mainMenuKeyboard());
      return;
    }
    if (!createSites.autoCreateOn() && !isAdminUser(from.id)) {
      await ctx.reply('🆕 Auto Create Account abhi band hai. Admin chalu karega tab button dikhega.', mainMenuKeyboard());
      return;
    }
    if (!isAdminUser(from.id)) {
      const u = db.getUser(from.id);
      if (!u || !u.gate_passed) {
        await ctx.reply('Pehle /start karke channels join karo, phir Auto Create chalega.', mainMenuKeyboard());
        return;
      }
      const lic = license.runBlocked(from.id);
      if (lic.blocked) {
        await ctx.reply(
          lic.reason === 'expired'
            ? '🔑 Tumhara license expire ho gaya hai. Admin se nayi key lekar /redeem karo.'
            : '🔑 Is bot ke liye license chahiye. Admin se key lekar /redeem karo.',
          mainMenuKeyboard());
        return;
      }
      if (db.getPoints(from.id) < 1) {
        await ctx.reply('You have 0 points. 1 point = 1 account. Referral se points kamao ya admin se license key lo (/redeem).', mainMenuKeyboard());
        return;
      }
    }
    const sites = createSites.listSites(true).filter((s) => s.ready);
    if (!sites.length) {
      await ctx.reply(
        isAdminUser(from.id)
          ? '🆕 Abhi koi site setup nahi hai. /admin → 🆕 Auto Create → ➕ Nayi Site Setup se pehli site ka setup karo.'
          : '🆕 Abhi koi site taiyaar nahi hai. Admin setup karega tab account banega.',
        mainMenuKeyboard());
      return;
    }
    if (sites.length === 1) {
      await runAndReport(ctx, sites[0], 'replay');
      return;
    }
    const rows = sites.map((s) => [cbtn(`🌐 ${s.name}`, `cr:site:${s.id}`)]);
    await ctx.reply('🆕 Kaunsi site par account banana hai? Chuno:', Markup.inlineKeyboard(rows));
  }
  bot.hears('🆕 Auto Create Account', handleAutoCreate);
  bot.command('create', handleAutoCreate);
  bot.action(/^cr:site:(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const site = createSites.getSite(Number(ctx.match[1]));
    if (!site || !site.active || !site.ready) {
      await ctx.reply('Ye site abhi taiyaar nahi hai.', mainMenuKeyboard());
      return;
    }
    // Button dabane par bhi wahi check (toggle/license/points badal sakte hain)
    if (!createSites.autoCreateOn() && !isAdminUser(ctx.from.id)) {
      await ctx.reply('🆕 Auto Create Account abhi band hai.', mainMenuKeyboard());
      return;
    }
    if (!isAdminUser(ctx.from.id)) {
      const lic = license.runBlocked(ctx.from.id);
      if (lic.blocked) {
        await ctx.reply('🔑 License chahiye — admin se key lekar /redeem karo.', mainMenuKeyboard());
        return;
      }
      if (db.getPoints(ctx.from.id) < 1) {
        await ctx.reply('You have 0 points. 1 point = 1 account.', mainMenuKeyboard());
        return;
      }
    }
    await runAndReport(ctx, site, 'replay');
  });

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
      `🧾 Account runs: ${st.runs} (✅ ${st.okRuns} bane)\n` +
      `📧 Email API: ${em.configured ? '✅ set hai' : '❌ set nahi hai'}\n\n` +
      `Setup sirf admin karta hai, ek martaba per site. Uske baad bot bina poochhe account banata hai.`;
  }

  function adminMenuKeyboard() {
    const st = createSites.createStats();
    return Markup.inlineKeyboard([
      [cbtn(st.formFillOn ? '📝 Form Fill: ON (OFF karo)' : '📝 Form Fill: OFF (ON karo)', 'cradm:toggleform')],
      [cbtn(st.autoCreateOn ? '🆕 Auto Create: ON (OFF karo)' : '🆕 Auto Create: OFF (ON karo)', 'cradm:togglecreate')],
      [cbtn('🌐 Sites / Setup', 'cradm:sites')],
      [cbtn('➕ Nayi Site Setup', 'cradm:addsite')],
      [cbtn('📧 Email API', 'cradm:email')],
      [cbtn('🧾 Hisaab (kisne kab banaya)', 'cradm:runs')],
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
      `${s.active ? '✅' : '❌'} #${s.id} ${s.name} — ${s.ready ? `taiyaar (${s.flow.steps.length} steps)` : 'setup baki hai'}\n   ${s.url}`);
    const rows = sites.map((s) => [cbtn(`${s.active ? '✅' : '❌'} ${s.name}`, `cradm:site:${s.id}`)]);
    rows.push([cbtn('➕ Nayi Site Setup', 'cradm:addsite')]);
    rows.push([cbtn('⬅️ Back', 'cradm:menu')]);
    await show(ctx, `🌐 Sites (${sites.length})\n\n${lines.join('\n\n')}`, Markup.inlineKeyboard(rows));
  }

  async function showSiteDetail(ctx, id) {
    const s = createSites.getSite(id);
    if (!s) return showSites(ctx);
    const text = `🌐 Site #${s.id} — ${s.name}\n\nLink: ${s.url}\n` +
      `Setup: ${s.ready ? `✅ ho gaya (${s.flow.steps.length} steps yaad hain)` : '❌ baki hai'}\n` +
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
      `   ${String(r.created_at).slice(0, 16)}${r.username ? ` | @${r.username}` : ''}${r.email ? ` | ${r.email}` : ''}`);
    await show(ctx, `🧾 Hisaab — kisne kab account banaya (latest ${runs.length})\n\n${lines.join('\n\n')}`,
      Markup.inlineKeyboard([[cbtn('⬅️ Back', 'cradm:menu')]]));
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
        return show(ctx, `🗑 Site delete kar dun?\n\n#${s.id} ${s.name}\n${s.url}\n\nSetup flow bhi mit jayega.`, Markup.inlineKeyboard([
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
        adminInput.set(ctx.from.id, { step: 'sitename' });
        return show(ctx,
          '➕ Nayi Site Setup\n\nPehle site ka naam bhejo (jaise TestGram):',
          Markup.inlineKeyboard([[cbtn('❌ Cancel', 'cradm:sites')]]));
      }
      if (action === 'setup') {
        const s = createSites.getSite(Number(param));
        if (!s) return showSites(ctx);
        await ctx.reply(`🛠 "${s.name}" ka setup shuru kar raha hoon. Bot page dekh kar ek-ek cheez mangega, kaunsa button dabana hai tum chunna.`);
        await runAndReport(ctx, s, 'setup');
        return showSiteDetail(ctx, s.id);
      }
      if (action === 'test') {
        const s = createSites.getSite(Number(param));
        if (!s || !s.ready) return showSites(ctx);
        await ctx.reply(`▶️ "${s.name}" par test account bana raha hoon (point nahi katega)...`);
        await runAndReport(ctx, s, 'replay');
        return showSiteDetail(ctx, s.id);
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
      if (action === 'runs') return showRuns(ctx);
    } catch (e) {
      await ctx.reply(`Admin error: ${(e && e.message) || e}`).catch(() => {});
    }
  });

  // Engine ke sawal ke jawab + admin input. Ye handler bot/index.js ke
  // text handler se PEHLE chalta hai (setupCreate pehle register hota hai).
  bot.on('text', async (ctx, next) => {
    const text = (ctx.message.text || '').trim();
    // Admin panel input (site naam/link, email API value)
    if (isAdmin(ctx) && adminInput.has(ctx.from.id) && !text.startsWith('/')) {
      const st = adminInput.get(ctx.from.id);
      try {
        if (st.step === 'sitename') {
          if (!text || text.length > 60) { await ctx.reply('Site ka naam bhejo (60 character tak):'); return; }
          st.name = text;
          st.step = 'siteurl';
          await ctx.reply(`🌐 "${text}" ka signup link bhejo (https:// se shuru):`);
          return;
        }
        if (st.step === 'siteurl') {
          if (!/^https?:\/\/.+/.test(text)) { await ctx.reply('Sahi link bhejo, https:// se shuru hona chahiye:'); return; }
          adminInput.delete(ctx.from.id);
          const site = createSites.addSite({ name: st.name, url: text, createdBy: ctx.from.id });
          await ctx.reply(
            `✅ Site add ho gayi: ${site.name}\n${site.url}\n\n🛠 Ab setup shuru kar raha hoon — bot page dekh kar ek-ek cheez mangega, kaunsa button dabana hai tum chunna. Ye setup ek hi martaba hoga.`);
          await runAndReport(ctx, site, 'setup');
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
      } catch (e) {
        adminInput.delete(ctx.from.id);
        await ctx.reply(`Admin error: ${(e && e.message) || e}`).catch(() => {});
        return;
      }
    }
    // Engine sawal ka jawab
    const w = waiters.get(ctx.from.id);
    if (w) {
      if (/^(🚀|💰|🎁|🤝|🏆|⚙️|🆕)/.test(text) || text === '/cancel') {
        waiters.delete(ctx.from.id);
        clearTimeout(w.timer);
        w.resolve(null);
        if (text === '/cancel') { await ctx.reply('❌ Run band kar diya.', mainMenuKeyboard()); return; }
        return next();
      }
      waiters.delete(ctx.from.id);
      clearTimeout(w.timer);
      w.resolve(text);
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
      clearTimeout(w.timer);
      w.resolve(file);
      await ctx.reply('✅ File mil gayi, upload kar raha hoon...');
    } catch (e) {
      await ctx.reply(`File nahi mili: ${(e && e.message) || e}. Dobara bhejo:`).catch(() => {});
    }
  }
  bot.on('document', handleFile);
  bot.on('photo', handleFile);
  bot.on('video', handleFile);

  return { handleAutoCreate };
}

module.exports = { setupCreate };
