// In-bot admin panel for formfill-bot.
//
// Opened ONLY by the secret command /admin8779738275admin, and ONLY for the
// admin's Telegram user ID (ADMIN_TELEGRAM_ID env, default 6769498003).
// Any other user sending the command or tapping admin buttons gets NO reply
// at all — silent ignore, so the command stays secret.
//
// State is kept in a plain Map (same pattern as otpWaiters in index.js).
// No Telegraf scenes, no new dependencies. The web admin panel is untouched
// and stays as a backup.
const { Markup } = require('telegraf');
const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const config = require('../src/config');
const license = require('../src/license');

const ADMIN_COMMAND = 'admin8779738275admin';
const ADMIN_ID = config.adminId(); // fallback for legacy calls; isAdmin reads live config

// userId -> { step: 'name' | 'url' | 'otp_req' | 'otp_ver' | 'addpts' | 'rempts', name?, form_url?, otp_request_url?, userId?, }
const adminState = new Map();

function isAdmin(ctx) {
  return Boolean(ctx.from && String(ctx.from.id) === config.adminId());
}

// Colourful admin buttons (2026-12-15): green = add/confirm/on,
// red = remove/block/off, blue = everything else.
function cbtn(text, data) {
  const t = String(text);
  let style = 'primary';
  if (/Remove|Delete|Deactivate|Cancel|Clear|OFF karo/.test(t) || (/Block/.test(t) && !/Unblock/.test(t))) style = 'danger';
  else if (/Add|Activate|Unblock|Confirm|ON karo|Broadcast/.test(t)) style = 'success';
  return { text, callback_data: data, style };
}

function menuKeyboard() {
  return Markup.inlineKeyboard([
    [cbtn('📋 Forms', 'adm:forms')],
    [cbtn('🧾 Orders', 'adm:orders')],
    [cbtn('👥 Users', 'adm:users')],
    [cbtn('📛 Names', 'adm:names')],
    [cbtn('📊 Stats', 'adm:stats')],
    [cbtn('📢 Broadcast', 'adm:broadcast')],
    [cbtn('🔖 Batch Codes', 'adm:batchcodes')],
    [cbtn('🖼 Pack Photo', 'adm:packphoto')],
    [cbtn('🔑 Keys', 'adm:keys')],
    [cbtn('📣 Channels', 'adm:channels')],
    [cbtn('🤖 Clone Bots', 'adm:clones')],
    [cbtn('🎫 License', 'adm:license')],
    [cbtn('🆕 Auto Create', 'cradm:menu')],
    [cbtn(config.get('CHROMIUM_DISABLED') === '1' ? '🚫 Browser: OFF' : '🌐 Browser: ON', 'adm:chromiumtoggle:menu')],
    [cbtn(config.get('USER_PANEL') === '0' ? '🔴 User Panel: OFF' : '🟢 User Panel: ON', 'adm:userpaneltoggle')],
  ]);
}

function backKeyboard(to) {
  return Markup.inlineKeyboard([[cbtn('⬅️ Back', to)]]);
}

async function showClones(ctx) {
  const clones = require('../src/clones').listClones();
  const lines = [
    '🤖 Clone Bots',
    '',
    clones.length
      ? 'Chal rahe clone bots:\n' + clones.map((u, i) => `${i + 1}. @${u}`).join('\n')
      : 'Abhi koi clone bot nahi chal raha.',
    '',
    'Clone matlab: dusra bot, wahi sab kaam (form, points, admin panel).',
    'BotFather se naya bot banao, uska token yahan dalo, bot chalu ho jayega.',
  ];
  const rows = clones.map((u) => [cbtn(`🗑 Band karo @${u}`, `adm:clonedel:${u}`)]);
  rows.push([cbtn('➕ Add Clone Bot', 'adm:cloneadd')]);
  rows.push([cbtn('⬅️ Back', 'adm:menu')]);
  return show(ctx, lines.join('\n'), Markup.inlineKeyboard(rows));
}

function adminMenuText() {
  return '🛠 Admin Panel\n\nManage forms, orders, users and stats from here.\n(The web panel is still available as a backup.)';
}

async function show(ctx, text, keyboard) {
  // Navigation via callbacks edits the same message; fall back to a fresh
  // reply if editing fails (message deleted, too old, or same content).
  try {
    await ctx.editMessageText(text, { reply_markup: keyboard.reply_markup });
  } catch (_) {
    await ctx.reply(text, keyboard);
  }
}

async function showMenu(ctx) {
  await show(ctx, adminMenuText(), menuKeyboard());
}

async function showForms(ctx) {
  const forms = db.listForms(false);
  if (!forms.length) {
    return show(ctx, '📋 Forms\n\nNo form yet. Add one:', Markup.inlineKeyboard([
      [cbtn('➕ Add Form', 'adm:formadd')],
      [cbtn('⬅️ Menu', 'adm:menu')],
    ]));
  }
  const lines = forms.map((f) =>
    `${f.active ? '✅' : '❌'} #${f.id} ${f.name}\n   ${f.form_url}` +
    `${f.otp_request_url ? `\n   OTP req: ${f.otp_request_url}` : ''}` +
    `${f.otp_verify_url ? `\n   OTP verify: ${f.otp_verify_url}` : ''}`);
  const buttons = forms.map((f) => [
    cbtn(`${f.active ? '✅' : '❌'} ${f.name}`, `adm:form:${f.id}`),
  ]);
  buttons.push([cbtn('➕ Add Form', 'adm:formadd')]);
  buttons.push([cbtn('⬅️ Menu', 'adm:menu')]);
  await show(ctx, `📋 Forms (${forms.length})\n\n${lines.join('\n\n')}`, Markup.inlineKeyboard(buttons));
}

async function showFormDetail(ctx, id) {
  const f = db.getForm(id);
  if (!f) return showForms(ctx);
  const text = `📝 Form #${f.id}\n\nNaam: ${f.name}\nURL: ${f.form_url}\nOTP Request URL: ${f.otp_request_url || '—'}\nOTP Verify URL: ${f.otp_verify_url || '—'}\nStatus: ${f.active ? '✅ Active' : '❌ Inactive'}`;
  await show(ctx, text, Markup.inlineKeyboard([
    [cbtn(f.active ? '❌ Deactivate' : '✅ Activate', `adm:formtog:${f.id}`)],
    [cbtn('🗑 Delete', `adm:formdel:${f.id}`)],
    [cbtn('⬅️ Forms', 'adm:forms')],
  ]));
}

async function showOrders(ctx) {
  const rows = db.listOrders(10);
  if (!rows.length) {
    return show(ctx, '🧾 Orders\n\nNo orders yet.', backKeyboard('adm:menu'));
  }
  const lines = rows.map((o) => {
    const res = (o.result_text || '').replace(/\s+/g, ' ').slice(0, 80);
    return `#${o.id} ${o.form_name || '(deleted form)'} — ${o.status}\n   user: ${o.user_telegram_id}${res ? `\n   ${res}` : ''}`;
  });
  await show(ctx, `🧾 Recent Orders\n\n${lines.join('\n\n')}`, backKeyboard('adm:menu'));
}

async function showUsers(ctx) {
  const stats = db.getStats();
  const users = db.listUsers(10);
  const lines = users.map((u) =>
    `${u.blocked ? '🚫' : '•'} ${u.telegram_id}${u.username ? ` @${u.username}` : ''}${u.phone ? ` — ${u.phone}` : ''} — ${u.points || 0} pts`);
  const buttons = users.map((u) => [
    cbtn(`${u.blocked ? '🚫' : '👤'} ${u.first_name || u.username || u.telegram_id} (${u.points || 0} pts)`, `adm:user:${u.telegram_id}`),
  ]);
  buttons.push([cbtn('⬅️ Menu', 'adm:menu')]);
  await show(ctx, `👥 Users (total: ${stats.totalUsers})\n\nTap a user to manage points / block.\n\n${lines.join('\n') || 'No users yet.'}`, Markup.inlineKeyboard(buttons));
}

// User detail (2026-12-10): points (credits) + block/unblock, all from the
// admin panel. Add/remove points and block/unblock take effect immediately.
async function showUserDetail(ctx, telegramId) {
  const u = db.getUser(telegramId);
  if (!u) return showUsers(ctx);
  const name = u.first_name || u.username || `User ${u.telegram_id}`;
  const text =
    `👤 ${name}\n\n` +
    `Telegram ID: ${u.telegram_id}\n` +
    `Username: ${u.username ? '@' + u.username : '—'}\n` +
    `Phone: ${u.phone || '—'}\n` +
    `Points (credits): ${u.points || 0}\n` +
    `Referrals: ${u.referrals_count || 0} (earned ${(u.referrals_count || 0) * 5} pts)\n` +
    `Referred by: ${u.referred_by || '—'}\n` +
    `Gate passed: ${u.gate_passed ? '✅' : '❌'}\n` +
    `License: ${u.license_until ? (new Date(u.license_until) > new Date() ? `✅ valid till ${String(u.license_until).slice(0, 10)}` : `⌛ expired ${String(u.license_until).slice(0, 10)}`) : 'nahi hai'}\n` +
    `Status: ${u.blocked ? '🚫 BLOCKED' : '✅ Active'}`;
  await show(ctx, text, Markup.inlineKeyboard([
    [cbtn('➕ Add Points', `adm:useraddpts:${u.telegram_id}`),
     cbtn('➖ Remove Points', `adm:userrempts:${u.telegram_id}`)],
    [cbtn(u.blocked ? '✅ Unblock' : '🚫 Block', `adm:usertogblock:${u.telegram_id}`)],
    [cbtn('⬅️ Users', 'adm:users')],
  ]));
}

async function showNames(ctx) {
  const n = db.countNames();
  await show(ctx, `📛 Names Database\n\nTotal stored names: ${n}\nA random name from these is picked for each form.`, backKeyboard('adm:menu'));
}

const PACK_PHOTO_DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'pack-photos');
function listPackPhotos() {
  try {
    return fs.readdirSync(PACK_PHOTO_DIR).filter((f) => /\.(jpe?g|png)$/i.test(f));
  } catch (_) { return []; }
}

async function showBatchCodes(ctx) {
  const codes = db.getBatchCodes();
  const lines = codes.map((c, i) => `${i + 1}. ${c}`).join('\n') || 'No batch codes.';
  const buttons = codes.map((c, i) => [cbtn(`🗑 Remove ${c}`, `adm:batchdel:${i}`)]);
  buttons.push([cbtn('➕ Add Batch Code', 'adm:batchadd')]);
  buttons.push([cbtn('⬅️ Back', 'adm:menu')]);
  await show(ctx, `🔖 Batch Codes (${codes.length})\n\nForms rotate through these pack codes:\n\n${lines}`, Markup.inlineKeyboard(buttons));
}

async function showPackPhoto(ctx) {
  const photos = listPackPhotos();
  await show(ctx,
    `🖼 Pack Photo\n\nReal pack photos in rotation: ${photos.length}${photos.length ? '' : ' (placeholder is being used)'}\n\nTap "Add Photo" then send a real pack photo (pack in kitchen). It will rotate with the others. Keep it under 1 MB if possible.`,
    Markup.inlineKeyboard([
      [cbtn('➕ Add Photo', 'adm:packadd')],
      ...(photos.length ? [[cbtn('🗑 Remove All Photos', 'adm:packclear')]] : []),
      [cbtn('⬅️ Back', 'adm:menu')],
    ]));
}

// Channel-join gate management (2026-12-15, VPS deploy): admin adds/
// removes required channels from the panel. Empty list = gate OFF.
// Stored in DB settings 'required_channels'; bot/index.js reads it live.
const DEFAULT_CHANNELS = [
  { id: -1005848594459, username: 'GoldDrop2026', title: 'Gold Drop', link: 'https://t.me/GoldDrop2026' },
  { id: -1004443479783, username: 'vynumdrops', title: 'Vynum Daily drops', link: 'https://t.me/vynumdrops' },
  { id: -1003909246557, username: 'pretiano', title: 'Pretiano', link: 'https://t.me/pretiano' },
];
function getChannels() {
  try {
    const raw = db.getSetting('required_channels', '');
    if (raw) {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) return list;
    }
  } catch (_) {}
  return DEFAULT_CHANNELS.slice();
}
function saveChannels(list) {
  db.setSetting('required_channels', JSON.stringify(list));
}
async function showChannels(ctx) {
  const list = getChannels();
  const lines = [
    '📣 Channels (join gate)',
    '',
    list.length
      ? `New users must join these ${list.length} channel(s) first:\n` +
        list.map((c, i) => `${i + 1}. ${c.title} (@${c.username})`).join('\n')
      : 'Gate is OFF — no channels required. New users get direct access.',
    '',
    '📌 FOR VERIFICATION: Add this bot to your channel and make it ADMIN.',
    'Without admin, the bot cannot verify who joined — users will enter without joining.',
  ];
  const rows = list.map((c) => [
    cbtn(`🗑 Remove @${c.username}`, `adm:channelremove:${c.username}`),
  ]);
  rows.push([cbtn('➕ Add Channel', 'adm:channeladd')]);
  rows.push([cbtn('⬅️ Back', 'adm:menu')]);
  await show(ctx, lines.join('\n'), Markup.inlineKeyboard(rows));
}

async function showKeys(ctx) {
  const captcha = config.get('ARKOSE_CAPTCHA_KEY');
  const proxy = config.get('ARKOSE_PROXY_KEY');
  const usProxy = config.get('ARKOSE_US_PROXY_KEY');
  const base = config.get('ARKOSE_BASE') || 'https://arkose.coinivo.bond';
  const noChromium = config.get('CHROMIUM_DISABLED') === '1';
  const resultImage = config.get('RESULT_IMAGE') !== '0';
  // Chromium API mode (2026-12-16): mode api = Chromium alag server se
  // API key + base URL se (is machine par install nahi), local = isi
  // machine ka Chromium. Smart Bot jaisa hi design.
  const chr = require('../src/chromium').chromiumStatus();
  const authLabel = { 'x-api-key': 'X-API-Key header', bearer: 'Authorization Bearer', query: 'URL query (?api_key=)', none: 'koi key nahi' }[chr.auth] || chr.auth;
  await show(ctx,
    `🔑 Keys\n\n🎯 Arkose Captcha Key: ${config.mask(captcha)}\n🌐 Arkose Proxy Key (Telangana): ${config.mask(proxy)}\n🇺🇸 US Proxy Key (Auto Create main): ${config.mask(usProxy)}\n🖥️ Arkose Server: ${base}\n🚫 Chromium: ${noChromium ? 'OFF (proxy-only mode)' : 'ON (browser backup)'}\n🌐 Browser Mode: ${chr.mode === 'api' ? 'API (alag server se, is machine par install nahi)' : 'Local (isi machine ka Chromium)'}\n🔗 Chromium Base URL: ${chr.url || 'set nahi hai'}\n🔑 Chromium API Key: ${chr.keyMasked}\n🪪 Key bhejne ka tareeka: ${authLabel}\n🖼️ Result Image: ${resultImage ? 'ON' : 'OFF'}\n\nTap a button, then send the new value. It applies immediately — no restart needed.`,
    Markup.inlineKeyboard([
      [cbtn('🎯 Set Captcha Key', 'adm:keyset:ARKOSE_CAPTCHA_KEY')],
      [cbtn('🌐 Set Proxy Key', 'adm:keyset:ARKOSE_PROXY_KEY')],
      [cbtn('🇺🇸 Set US Proxy Key', 'adm:keyset:ARKOSE_US_PROXY_KEY')],
      [cbtn('🖥️ Set Arkose Server URL', 'adm:keyset:ARKOSE_BASE')],
      [cbtn(chr.mode === 'api' ? '🌐 Browser Mode: API (Local karne ko dabao)' : '💻 Browser Mode: Local (API karne ko dabao)', 'adm:browsermodetoggle')],
      [cbtn('🔗 Set Chromium Base URL', 'adm:keyset:CHROMIUM_URL')],
      [cbtn('🔑 Set Chromium API Key', 'adm:keyset:CHROMIUM_KEY')],
      [cbtn(`🪪 Key Tareeka: ${authLabel} (badalne ko dabao)`, 'adm:chromiumauthcycle')],
      [cbtn('🧪 Chromium Test Connection', 'adm:chromiumtest')],
      [cbtn(noChromium ? '✅ Chromium ON karo' : '🚫 Chromium OFF karo', 'adm:chromiumtoggle')],
      [cbtn(resultImage ? '🖼️ Result Image OFF karo' : '🖼️ Result Image ON karo', 'adm:resultimagetoggle')],
      [cbtn('⬅️ Back', 'adm:menu')],
    ]));
}

async function showStats(ctx) {
  const s = db.getStats();
  let poolSize = '?';
  try {
    const pool = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'proxy-pool.json'), 'utf8'));
    poolSize = (pool.proxies || []).length;
  } catch (_) {}
  let tokenPool = '?';
  try { tokenPool = require('../engine').getTokenPoolSize(); } catch (_) {}
  const upH = Math.floor(process.uptime() / 3600);
  const upM = Math.floor((process.uptime() % 3600) / 60);
  const text = `📊 Stats\n\nForms: ${s.totalForms} (${s.activeForms} active)\nOrders: ${s.totalOrders} (✅ ${s.successOrders} success, ❌ ${s.failedOrders} failed, ⏳ ${s.pendingOrders} pending)\nSuccess rate: ${s.successRate}%\n🏆 Wins: ${s.totalWins}\n📅 Today: ${s.todayOrders} orders (✅ ${s.todaySuccess} success)\n🛣 Routes: proxy ${s.proxyRouteOrders} (✅ ${s.proxyRouteSuccess}), browser ${s.browserRouteOrders} (✅ ${s.browserRouteSuccess})\nUsers: ${s.totalUsers}\nNames: ${s.totalNames}\n\n🔴 Live: token pool ${tokenPool}, free proxy pool ${poolSize}, pack photos ${listPackPhotos().length}, batch codes ${db.getBatchCodes().length}, uptime ${upH}h ${upM}m`;
  await show(ctx, text, backKeyboard('adm:menu'));
}

// Broadcast (2026-12-15): admin sends one message to every bot user.
// Preview + confirm first; sends are throttled and blocked users are
// skipped silently. Report sent/failed counts at the end.
async function runBroadcast(ctx, message) {
  const ids = db.listAllUserIds();
  let sent = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      await ctx.telegram.sendMessage(id, message);
      sent++;
    } catch (_) {
      failed++;
    }
    // Stay well under Telegram's bulk-send limits.
    await new Promise((r) => setTimeout(r, 60));
  }
  await ctx.reply(`📢 Broadcast done.\n\n✅ Sent: ${sent}\n❌ Failed (blocked/inactive): ${failed}\n👥 Total users: ${ids.length}`, menuKeyboard());
}

// License system (2026-12-16): key banana (din + points), list (kaunsi
// use hui, kisne, kab expire), revoke, aur License Required toggle.
// Toggle default OFF hai — ON karne par bina valid license wale user ka
// run rukega. Website panel me bhi yahi sab hai (parity).
function licenseStatusLabel(k) {
  if (k.revoked) return '🚫 Revoked';
  if (k.redeemed_by) {
    const expired = k.expires_at && new Date(k.expires_at) <= new Date();
    return expired ? '⌛ Expired' : '✅ Used';
  }
  return '🟢 Unused';
}
async function showLicense(ctx) {
  const st = license.licenseStats();
  const text =
    `🎫 License\n\n` +
    `License Required: ${st.required ? '🟢 ON (bina license run nahi hoga)' : '🔴 OFF (sab bina license chala sakte hain)'}\n` +
    `Keys: kul ${st.total} | 🟢 unused ${st.unused} | ✅ used ${st.used} | 🚫 revoked ${st.revoked}\n` +
    `Abhi valid license wale users: ${st.activeUsers}\n\n` +
    `User key lagata hai: /redeem KEY\nPoints turant judte hain, validity Wallet me dikhti hai.`;
  await show(ctx, text, Markup.inlineKeyboard([
    [cbtn('➕ Nayi Key Banao', 'adm:liccreate')],
    [cbtn('📋 Keys List', 'adm:liclist')],
    [cbtn('🚫 Key Revoke', 'adm:licrevoke')],
    [cbtn(st.required ? '🔴 License Required OFF karo' : '🟢 License Required ON karo', 'adm:lictoggle')],
    [cbtn('⬅️ Back', 'adm:menu')],
  ]));
}
async function showLicenseList(ctx) {
  const keys = license.listLicenses(20);
  if (!keys.length) {
    return show(ctx, '🎫 License Keys\n\nAbhi koi key nahi bani. Pehli key banao:', Markup.inlineKeyboard([
      [cbtn('➕ Nayi Key Banao', 'adm:liccreate')],
      [cbtn('⬅️ Back', 'adm:license')],
    ]));
  }
  const lines = keys.map((k) => {
    let line = `${licenseStatusLabel(k)} ${k.key}\n   ${k.days} din | ${k.points} points | bani: ${String(k.created_at).slice(0, 10)}`;
    if (k.redeemed_by) {
      line += `\n   use: ${k.redeemed_name || ''}${k.redeemed_username ? ' @' + k.redeemed_username : ''} (${k.redeemed_by}) ${String(k.redeemed_at || '').slice(0, 10)}`;
      if (k.expires_at) line += ` | expire: ${String(k.expires_at).slice(0, 10)}`;
    }
    return line;
  });
  const rows = keys.filter((k) => !k.revoked).slice(0, 10)
    .map((k) => [cbtn(`🚫 Revoke ${k.key}`, `adm:licrevokeid:${k.id}`)]);
  rows.push([cbtn('➕ Nayi Key Banao', 'adm:liccreate')]);
  rows.push([cbtn('⬅️ Back', 'adm:license')]);
  await show(ctx, `🎫 License Keys (latest ${keys.length})\n\n${lines.join('\n\n')}`, Markup.inlineKeyboard(rows));
}

function setupAdmin(bot) {
  // Secret command — non-admin senders are ignored silently (no reply, so
  // the command stays secret). Also clears any half-finished admin flow.
  bot.command(['admin', ADMIN_COMMAND], async (ctx) => {
    if (!isAdmin(ctx)) return;
    adminState.delete(ctx.from.id);
    await ctx.reply(adminMenuText(), menuKeyboard());
  });

  // All admin buttons — every handler re-checks the sender ID first.
  // Non-admin callbacks get no reply at all (no answerCbQuery either).
  bot.action(/^adm:(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) return;
    const arg = ctx.match[1];
    await ctx.answerCbQuery().catch(() => {});
    const [action, param] = arg.split(':');
    try {
      if (action === 'menu') { adminState.delete(ctx.from.id); return showMenu(ctx); }
      if (action === 'forms') return showForms(ctx);
      if (action === 'orders') return showOrders(ctx);
      if (action === 'users') return showUsers(ctx);
      if (action === 'names') return showNames(ctx);
      if (action === 'stats') return showStats(ctx);
      if (action === 'keys') return showKeys(ctx);
      if (action === 'channels') return showChannels(ctx);
      if (action === 'clones') return showClones(ctx);
      if (action === 'license') return showLicense(ctx);
      if (action === 'liclist') return showLicenseList(ctx);
      if (action === 'liccreate') {
        adminState.set(ctx.from.id, { step: 'liccreate' });
        return show(ctx, '🎫 Nayi license key ke liye bhejo: <din> <points>\nJaise: 30 100  (30 din validity, 100 points)\n\nUser /redeem se key lagayega, points turant judenge.', Markup.inlineKeyboard([
          [cbtn('❌ Cancel', 'adm:license')],
        ]));
      }
      if (action === 'licrevoke') {
        adminState.set(ctx.from.id, { step: 'licrevoke' });
        return show(ctx, '🚫 Revoke karne wali key bhejo (jaise FF-XXXX-XXXX-XXXX):\n\nUnused key band ho jayegi. Use hui key revoke karne par us user ka license bhi khatm ho jayega (points nahi katte).', Markup.inlineKeyboard([
          [cbtn('❌ Cancel', 'adm:license')],
        ]));
      }
      if (action === 'licrevokeid') {
        const row = db.getDb().prepare('SELECT key FROM licenses WHERE id = ?').get(Number(param));
        if (!row) return showLicenseList(ctx);
        const r = license.revokeLicense(row.key);
        await ctx.reply(r.ok
          ? `🚫 Key revoke ho gayi: ${row.key}${r.userLicenseCleared ? `\nUser ${r.redeemedBy} ka license bhi khatm ho gaya (points nahi kate).` : ''}`
          : '⚠️ Key revoke nahi hui (pehle se revoked hai).');
        return showLicenseList(ctx);
      }
      if (action === 'lictoggle') {
        const now = license.licenseRequired();
        license.setLicenseRequired(!now);
        await ctx.reply(!now
          ? '🟢 License Required ON ho gaya.\nAb bina valid license wale user ka run rukega aur use license lene ka message milega. Admin hamesha chalega.'
          : '🔴 License Required OFF ho gaya.\nAb sab user pehle ki tarah bina license chala sakte hain.');
        return showLicense(ctx);
      }
      if (action === 'cloneadd') {
        adminState.set(ctx.from.id, { step: 'cloneadd' });
        return show(ctx, '🤖 Naye bot ka token bhejo (BotFather se mila hua):', Markup.inlineKeyboard([
          [cbtn('❌ Cancel', 'adm:clones')],
        ]));
      }
      if (action === 'clonedel') {
        await require('../src/clones').stopClone(param);
        await ctx.reply(`🛑 Clone bot @${param} band ho gaya.`);
        return showClones(ctx);
      }
      if (action === 'channeladd') {
        adminState.set(ctx.from.id, { step: 'channeladd' });
        return show(ctx, '📣 Send the channel username or link (e.g. @mychannel or https://t.me/mychannel).\n\n📌 FOR VERIFICATION: First add this bot to your channel and make it ADMIN, then add the channel here.', Markup.inlineKeyboard([
          [cbtn('❌ Cancel', 'adm:channels')],
        ]));
      }
      if (action === 'channelremove') {
        const list = getChannels().filter((c) => c.username !== param);
        saveChannels(list);
        return showChannels(ctx);
      }
      if (action === 'resultimagetoggle') {
        const now = config.get('RESULT_IMAGE') !== '0';
        config.set('RESULT_IMAGE', now ? '0' : '1');
        return showKeys(ctx);
      }
      if (action === 'userpaneltoggle') {
        const nowOff = config.get('USER_PANEL') === '0';
        config.set('USER_PANEL', nowOff ? '1' : '0');
        return showMenu(ctx);
      }
      if (action === 'chromiumtoggle') {
        const now = config.get('CHROMIUM_DISABLED') === '1';
        config.set('CHROMIUM_DISABLED', now ? '' : '1');
        return param === 'menu' ? showMenu(ctx) : showKeys(ctx);
      }
      if (action === 'browsermodetoggle') {
        const chrMod = require('../src/chromium');
        const next = chrMod.browserMode() === 'api' ? 'local' : 'api';
        config.set('BROWSER_MODE', next);
        await chrMod.closeSharedBrowser().catch(() => {});
        await ctx.reply(next === 'api'
          ? '✅ Browser Mode: API. Ab Chromium alag server se chalega — Base URL + API key set karo, phir Test Connection dabao.'
          : '✅ Browser Mode: Local. Ab isi machine ka Chromium chalega (install hona chahiye, warna installer --with-chromium se chalao).');
        return showKeys(ctx);
      }
      if (action === 'chromiumauthcycle') {
        const order = ['x-api-key', 'bearer', 'query', 'none'];
        const cur = String(config.get('CHROMIUM_AUTH') || 'x-api-key').toLowerCase();
        const next = order[(order.indexOf(cur) + 1) % order.length];
        config.set('CHROMIUM_AUTH', next);
        await require('../src/chromium').closeSharedBrowser().catch(() => {});
        return showKeys(ctx);
      }
      if (action === 'chromiumtest') {
        await ctx.reply('🧪 Chromium se jud kar test kar raha hoon...');
        const r = await require('../src/chromium').testChromiumConnection();
        await ctx.reply(r.ok
          ? `✅ Chromium jud gaya!\nMode: ${r.mode} (${r.kind})\nChrome version: ${r.version}\nPage test: ${r.pageOk ? 'OK' : 'fail'}\nTime: ${r.ms}ms`
          : `❌ Chromium test fail (${r.mode} mode, ${r.ms}ms):\n${r.error}`);
        return showKeys(ctx);
      }
      if (action === 'keyset') {
        adminState.set(ctx.from.id, { step: 'keyset', keyName: param });
        const labels = {
          ARKOSE_PROXY_KEY: 'Arkose Proxy key',
          ARKOSE_US_PROXY_KEY: 'US Proxy key (Auto Create ke liye)',
          ARKOSE_BASE: 'Arkose Server URL (e.g. http://localhost:8100)',
          CHROMIUM_URL: 'Chromium Base URL (Arkose second version wala, e.g. https://server:port ya ws://server:port/...)',
          CHROMIUM_KEY: 'Chromium API key',
        };
        return show(ctx, `🔑 Send the new ${labels[param] || 'Arkose Captcha key'}:`, Markup.inlineKeyboard([
          [cbtn('❌ Cancel', 'adm:keys')],
        ]));
      }
      if (action === 'batchcodes') return showBatchCodes(ctx);
      if (action === 'batchadd') {
        adminState.set(ctx.from.id, { step: 'batchadd' });
        return show(ctx, '➕ Add Batch Code\n\nSend the batch code from a real pack (letters/numbers, max 20 chars):', Markup.inlineKeyboard([
          [cbtn('❌ Cancel', 'adm:batchcodes')],
        ]));
      }
      if (action === 'batchdel') {
        const codes = db.getBatchCodes();
        const idx = Number(param);
        if (codes.length <= 1) {
          return show(ctx, '⚠️ At least one batch code must remain. Add a new one first, then remove this.', backKeyboard('adm:batchcodes'));
        }
        if (idx >= 0 && idx < codes.length) {
          codes.splice(idx, 1);
          db.setBatchCodes(codes);
        }
        return showBatchCodes(ctx);
      }
      if (action === 'packphoto') return showPackPhoto(ctx);
      if (action === 'packadd') {
        adminState.set(ctx.from.id, { step: 'packphoto' });
        return show(ctx, '🖼 Send the pack photo now (as a photo, not a file):', Markup.inlineKeyboard([
          [cbtn('❌ Cancel', 'adm:packphoto')],
        ]));
      }
      if (action === 'packclear') {
        for (const f of listPackPhotos()) {
          try { fs.unlinkSync(path.join(PACK_PHOTO_DIR, f)); } catch (_) {}
        }
        return showPackPhoto(ctx);
      }
      if (action === 'broadcast') {
        adminState.set(ctx.from.id, { step: 'broadcast' });
        return show(ctx, '📢 Broadcast\n\nSend the message to send to ALL bot users:', Markup.inlineKeyboard([
          [cbtn('❌ Cancel', 'adm:cancel')],
        ]));
      }
      if (action === 'broadcastok') {
        const st = adminState.get(ctx.from.id);
        if (!st || st.step !== 'broadcast_confirm' || !st.message) return showMenu(ctx);
        const message = st.message;
        adminState.delete(ctx.from.id);
        await show(ctx, '📢 Sending broadcast...', backKeyboard('adm:menu'));
        return runBroadcast(ctx, message);
      }
      if (action === 'cancel') { adminState.delete(ctx.from.id); return showMenu(ctx); }
      if (action === 'form') return showFormDetail(ctx, Number(param));
      if (action === 'formtog') {
        const f = db.getForm(Number(param));
        if (!f) return showForms(ctx);
        db.updateForm(f.id, { active: f.active ? 0 : 1 });
        return showFormDetail(ctx, f.id);
      }
      if (action === 'formdel') {
        const f = db.getForm(Number(param));
        if (!f) return showForms(ctx);
        return show(ctx, `🗑 Delete this form?\n\n#${f.id} ${f.name}\n${f.form_url}`, Markup.inlineKeyboard([
          [cbtn('✅ Haan, delete karo', `adm:formdelok:${f.id}`)],
          [cbtn('❌ Nahi', `adm:form:${f.id}`)],
        ]));
      }
      if (action === 'formdelok') {
        db.deleteForm(Number(param));
        return showForms(ctx);
      }
      if (action === 'formadd') {
        adminState.set(ctx.from.id, { step: 'name' });
        return show(ctx, '➕ Add Form\n\nSend the form name:', Markup.inlineKeyboard([
          [cbtn('❌ Cancel', 'adm:cancel')],
        ]));
      }
      // User management (2026-12-10): points (credits) + block/unblock.
      if (action === 'user') return showUserDetail(ctx, Number(param));
      if (action === 'useraddpts') {
        adminState.set(ctx.from.id, { step: 'addpts', userId: Number(param) });
        return show(ctx, `➕ Add Points\n\nHow many points to ADD to user ${param}? Send a number (e.g. 10):`, Markup.inlineKeyboard([
          [cbtn('❌ Cancel', `adm:user:${param}`)],
        ]));
      }
      if (action === 'userrempts') {
        adminState.set(ctx.from.id, { step: 'rempts', userId: Number(param) });
        return show(ctx, `➖ Remove Points\n\nHow many points to REMOVE from user ${param}? Send a number (e.g. 5):`, Markup.inlineKeyboard([
          [cbtn('❌ Cancel', `adm:user:${param}`)],
        ]));
      }
      if (action === 'usertogblock') {
        const uid = Number(param);
        const u = db.getUser(uid);
        if (!u) return showUsers(ctx);
        if (u.blocked) {
          db.setBlocked(uid, 0, ADMIN_ID);
          return show(ctx, `✅ User ${uid} unblocked. They can use the bot again.`, Markup.inlineKeyboard([
            [cbtn('⬅️ Back to user', `adm:user:${uid}`)],
            [cbtn('⬅️ Users', 'adm:users')],
          ]));
        }
        return show(ctx, `🚫 Block user ${uid}${u.username ? ' (@' + u.username + ')' : ''}?\n\nThey will not be able to use the bot at all until unblocked.`, Markup.inlineKeyboard([
          [cbtn('✅ Yes, block', `adm:userblockok:${uid}`)],
          [cbtn('❌ No', `adm:user:${uid}`)],
        ]));
      }
      if (action === 'userblockok') {
        const uid = Number(param);
        db.setBlocked(uid, 1, ADMIN_ID);
        return show(ctx, `🚫 User ${uid} blocked. They cannot use the bot now.`, Markup.inlineKeyboard([
          [cbtn('⬅️ Back to user', `adm:user:${uid}`)],
          [cbtn('⬅️ Users', 'adm:users')],
        ]));
      }
    } catch (e) {
      await ctx.reply(`Admin error: ${(e && e.message) || e}`).catch(() => {});
    }
  });

  // Pack photo upload (2026-12-15): admin sends a photo while in the
  // packphoto step; saved to data/pack-photos/ for rotation.
  bot.on('photo', async (ctx, next) => {
    if (!isAdmin(ctx)) return next();
    const st = adminState.get(ctx.from.id);
    if (!st || st.step !== 'packphoto') return next();
    try {
      const photos = ctx.message.photo || [];
      // Pick a medium size (<= ~1000px) to stay under the proxy 1 MB limit.
      const sorted = photos.slice().sort((a, b) => (a.width || 0) - (b.width || 0));
      const pick = sorted.filter((p) => (p.width || 0) <= 1000).pop() || sorted[0];
      const link = await ctx.telegram.getFileLink(pick.file_id);
      const res = await fetch(link.href || String(link));
      if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.mkdirSync(PACK_PHOTO_DIR, { recursive: true });
      const file = path.join(PACK_PHOTO_DIR, `pack-${Date.now()}.jpg`);
      fs.writeFileSync(file, buf);
      adminState.delete(ctx.from.id);
      await ctx.reply(`✅ Pack photo saved (${Math.round(buf.length / 1024)} KB). Photos in rotation: ${listPackPhotos().length}.`);
      return showPackPhoto(ctx);
    } catch (e) {
      adminState.delete(ctx.from.id);
      await ctx.reply(`Photo save failed: ${(e && e.message) || e}`);
    }
  });

  // Add-form conversation. This handler is registered BEFORE the OTP/phone
  // text handler in index.js (setupAdmin is called first), so admin answers
  // are consumed here and never mistaken for a phone number or OTP.
  bot.on('text', async (ctx, next) => {
    if (!isAdmin(ctx)) return next();
    const st = adminState.get(ctx.from.id);
    if (!st) return next();
    const text = (ctx.message.text || '').trim();
    try {
      // Points (credits) add/remove (2026-12-10): admin sends a number.
      if (st.step === 'addpts' || st.step === 'rempts') {
        const n = parseInt(text, 10);
        if (!Number.isFinite(n) || n <= 0 || n > 10000) {
          await ctx.reply('Please send a valid number of points (1–10000):');
          return;
        }
        const u = db.getUser(st.userId);
        if (!u) { adminState.delete(ctx.from.id); await ctx.reply('User not found.'); return showUsers(ctx); }
        db.addPoints(st.userId, st.step === 'addpts' ? n : -n);
        adminState.delete(ctx.from.id);
        const after = db.getUser(st.userId);
        await ctx.reply(
          `${st.step === 'addpts' ? '✅ Added' : '✅ Removed'} ${n} points ${st.step === 'addpts' ? 'to' : 'from'} user ${st.userId}.\nNew balance: ${after.points || 0} points.`,
          Markup.inlineKeyboard([
            [cbtn('⬅️ Back to user', `adm:user:${st.userId}`)],
            [cbtn('⬅️ Users', 'adm:users')],
          ])
        );
        return;
      }
      if (st.step === 'liccreate') {
        const parts = text.split(/\s+/).map(Number);
        if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) {
          await ctx.reply('⚠️ Format: <din> <points> — jaise 30 100');
          return;
        }
        const r = license.createLicense(parts[0], parts[1]);
        if (!r.ok) {
          await ctx.reply(`⚠️ ${r.error}\nDobara bhejo: <din> <points>`);
          return;
        }
        adminState.delete(ctx.from.id);
        await ctx.reply(
          `🎫 Nayi license key ban gayi:\n\n\`${r.key}\`\n\n${r.days} din validity, ${r.points} points.\nUser ko ye key do, wo /redeem ${r.key} bhej kar lagayega. Key sirf ek baar chalegi.`,
          Markup.inlineKeyboard([
            [cbtn('➕ Ek Aur Key Banao', 'adm:liccreate')],
            [cbtn('📋 Keys List', 'adm:liclist')],
            [cbtn('⬅️ Back', 'adm:license')],
          ])
        );
        return;
      }
      if (st.step === 'licrevoke') {
        const r = license.revokeLicense(text);
        adminState.delete(ctx.from.id);
        await ctx.reply(r.ok
          ? `🚫 Key revoke ho gayi: ${r.key}${r.userLicenseCleared ? `\nUser ${r.redeemedBy} ka license bhi khatm ho gaya (points nahi kate).` : ''}`
          : r.reason === 'already_revoked'
            ? '⚠️ Ye key pehle se revoked hai.'
            : '⚠️ Ye key mili hi nahi. Sahi key check karke dobara try karo.');
        return showLicense(ctx);
      }
      if (st.step === 'channeladd') {
        const m = text.match(/(?:t\.me\/|@)([A-Za-z0-9_]{4,})/);
        const username = m ? m[1] : text.replace(/^@/, '').trim();
        if (!/^[A-Za-z0-9_]{4,}$/.test(username)) {
          await ctx.reply('Sahi username bhejo, jaise @mychannel:');
          return;
        }
        let chat;
        try {
          chat = await bot.telegram.getChat('@' + username);
        } catch (e) {
          await ctx.reply(`❌ Channel nahi mila (@${username}). Username check karo — channel public hona chahiye.`);
          return;
        }
        // Bot admin hai ya nahi — join check ke liye zaroori
        let botIsAdmin = false;
        try {
          const me = await bot.telegram.getMe();
          const member = await bot.telegram.getChatMember(chat.id, me.id);
          botIsAdmin = ['administrator', 'creator'].includes(member.status);
        } catch (_) {}
        const list = getChannels();
        if (list.some((c) => c.username.toLowerCase() === username.toLowerCase())) {
          adminState.delete(ctx.from.id);
          await ctx.reply(`ℹ️ @${username} pehle se list me hai.`);
          return showChannels(ctx);
        }
        list.push({
          id: chat.id,
          username: chat.username || username,
          title: chat.title || username,
          link: 'https://t.me/' + (chat.username || username),
        });
        saveChannels(list);
        adminState.delete(ctx.from.id);
        await ctx.reply(botIsAdmin
          ? `✅ Channel added: ${chat.title} (@${username}). Bot admin hai — gate live hai.`
          : `⚠️ Channel added: ${chat.title} (@${username}), lekin bot wahan ADMIN nahi hai. Bot ko admin banao, warna join check kaam nahi karega aur users bina join kiye andar aa jayenge.`);
        return showChannels(ctx);
      }
      if (st.step === 'cloneadd') {
        if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(text)) {
          await ctx.reply('Ye sahi bot token nahi lagta. BotFather wala poora token bhejo:');
          return;
        }
        adminState.delete(ctx.from.id);
        await ctx.reply('⏳ Clone bot chalu kar raha hoon...');
        try {
          const username = await require('../src/clones').startClone(text);
          await ctx.reply(`✅ Clone bot live hai: @${username}\nUsme /admin bhej ke panel kholo.`);
        } catch (e) {
          await ctx.reply(`❌ Clone chalu nahi hua: ${(e && e.message) || e}`);
        }
        return showClones(ctx);
      }
      if (st.step === 'keyset') {
        if (!text || text.length < 8) {
          await ctx.reply('That looks too short — send the full value:');
          return;
        }
        if ((st.keyName === 'CHROMIUM_URL' || st.keyName === 'ARKOSE_BASE') && !/^(https?|wss?):\/\/.+/.test(text)) {
          await ctx.reply('Ye sahi URL nahi lagta — http://, https://, ws:// ya wss:// se shuru hona chahiye. Dobara bhejo:');
          return;
        }
        config.set(st.keyName, text.replace(/\/+$/, ''));
        if (st.keyName === 'CHROMIUM_URL' || st.keyName === 'CHROMIUM_KEY') {
          // URL/key dala matlab admin API mode chahta hai.
          if (st.keyName === 'CHROMIUM_URL') config.set('BROWSER_MODE', 'api');
          await require('../src/chromium').closeSharedBrowser().catch(() => {});
        }
        adminState.delete(ctx.from.id);
        const isUrl = st.keyName === 'ARKOSE_BASE' || st.keyName === 'CHROMIUM_URL';
        await ctx.reply(`✅ ${st.keyName} saved (${isUrl ? text : config.mask(text)}). It is live now — no restart needed.${st.keyName === 'CHROMIUM_URL' ? ' Browser Mode API ho gaya — ab Test Connection dabao.' : ''}`);
        return showKeys(ctx);
      }
      if (st.step === 'batchadd') {
        const code = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!code || code.length > 20) {
          await ctx.reply('That code is not valid — letters/numbers only, max 20 chars. Send it again:');
          return;
        }
        const codes = db.getBatchCodes();
        if (codes.includes(code)) {
          adminState.delete(ctx.from.id);
          await ctx.reply(`ℹ️ ${code} is already in rotation (${codes.length} codes).`);
          return showBatchCodes(ctx);
        }
        codes.push(code);
        db.setBatchCodes(codes);
        adminState.delete(ctx.from.id);
        await ctx.reply(`✅ Batch code added: ${code}\nNow rotating ${codes.length} codes.`);
        return showBatchCodes(ctx);
      }
      if (st.step === 'broadcast') {
        if (!text) {
          await ctx.reply('Message is empty — send the broadcast message:');
          return;
        }
        st.message = text;
        st.step = 'broadcast_confirm';
        const total = db.listAllUserIds().length;
        await ctx.reply(
          `📢 Broadcast preview (${total} users):\n\n${text}\n\nSend to everyone?`,
          Markup.inlineKeyboard([
            [cbtn('✅ Yes, send to all', 'adm:broadcastok')],
            [cbtn('❌ Cancel', 'adm:cancel')],
          ])
        );
        return;
      }
      if (st.step === 'name') {
        if (!text || text.length > 100) {
          await ctx.reply('Name is empty or too long — send it again:');
          return;
        }
        st.name = text;
        st.step = 'url';
        await ctx.reply('Send the form URL (it must start with https://...):');
        return;
      }
      if (st.step === 'url') {
        if (!/^https?:\/\/.+/.test(text)) {
          await ctx.reply('That does not look like a valid URL — send a URL starting with https://:');
          return;
        }
        st.form_url = text;
        st.step = 'otp_req';
        await ctx.reply("Send the OTP Request endpoint URL (the URL that sends the OTP) — or type 'skip' if there is none:");
        return;
      }
      if (st.step === 'otp_req') {
        if (text && text.toLowerCase() !== 'skip') {
          if (!/^https?:\/\/.+/.test(text)) {
            await ctx.reply("That does not look like a valid URL — send the OTP Request URL or type 'skip':");
            return;
          }
          st.otp_request_url = text;
        }
        st.step = 'otp_ver';
        await ctx.reply("Send the OTP Verify endpoint URL (the URL that verifies the OTP) — or type 'skip' if there is none:");
        return;
      }
      if (st.step === 'otp_ver') {
        let otpVerifyUrl = null;
        if (text && text.toLowerCase() !== 'skip') {
          if (!/^https?:\/\/.+/.test(text)) {
            await ctx.reply("That does not look like a valid URL — send the OTP Verify URL or type 'skip':");
            return;
          }
          otpVerifyUrl = text;
        }
        const id = db.addForm({
          name: st.name,
          form_url: st.form_url,
          otp_request_url: st.otp_request_url || null,
          otp_verify_url: otpVerifyUrl,
        });
        adminState.delete(ctx.from.id);
        await ctx.reply(
          `✅ Form added!\n\n#${id} ${st.name}\n${st.form_url}` +
          `${st.otp_request_url ? `\nOTP req: ${st.otp_request_url}` : ''}` +
          `${otpVerifyUrl ? `\nOTP verify: ${otpVerifyUrl}` : ''}`,
          menuKeyboard()
        );
        return;
      }
      // Koi step match nahi hua (packphoto/broadcast_confirm jaisa):
      // text khamoshi se mat khao — aage wale handler ko do, warna
      // setup ka email jawab yahin gayab ho sakta hai (2026-12-18).
      return next();
    } catch (e) {
      adminState.delete(ctx.from.id);
      await ctx.reply(`Admin error: ${(e && e.message) || e}`).catch(() => {});
    }
  });
}

module.exports = { setupAdmin, ADMIN_COMMAND };
