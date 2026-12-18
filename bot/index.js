// Telegram bot (Telegraf) for formfill-bot.
//
// Flow (SINGLE-FORM mode): /start -> user pastes 10-digit mobile number as
// TEXT (no contact-share button) -> bot starts the single active form
// directly (no form list) -> engine fills it in a real browser (random name
// from the names DB, email via email.js) -> site sends OTP to the user's
// number -> OTP pause: bot asks the user for the OTP on Telegram, user
// replies, bot submits it on the site -> result text + screenshot pasted
// directly into the chat, order marked success.
//
// If BOT_TOKEN is missing the bot does NOT start and does NOT crash — it
// logs a clear message and the admin panel keeps running.
const { Telegraf, Markup } = require('telegraf');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { setupAdmin } = require('./admin');
const { setupCreate, isCreateFlowActive } = require('./create');
const createSites = require('../src/create-sites');
const db = require('../src/db');
const config = require('../src/config');
const { t } = require('../src/i18n');
const userLang = (id) => { try { const u = db.getUser(id); return (u && u.language) || 'en'; } catch (_) { return 'en'; } };
const license = require('../src/license');
const emailMod = require('../src/email');
const userProxy = require('../src/user-proxy');
const { runFillJob, getWinnersList } = require('../engine');

// --- Animated custom emoji (2026-12-10) ----------------------------------
// The reference bot uses Telegram Premium ANIMATED custom emoji (they move),
// not plain Unicode emoji. These IDs were extracted by forwarding that
// bot's messages here (the extractor in the text handler below). They are
// public identifiers, not secrets. Mapping is fallback character -> ID.
// Usage: build a message with the fallback characters, then call
// customEmojiEntities(text) and pass the entities to ctx.reply.
// NOTE: only the MESSAGE text can carry them — reply-keyboard buttons are
// plain text and cannot use custom emoji. The bot owner needs Telegram
// Premium for the bot to send them; non-Premium users see the fallback.
const CUSTOM_EMOJI = {
  '⚠️': '6267039884016358504',
  '✨': '5325547803936572038',
  '👤': '6267150926100829360',
  '🪙': '6267068789146260253',
  '🛡️': '6266995104687330978',
  '✅': '6267008582294705964',
  '📊': '5231200819986047254',
  '💎': '5427168083074628963',
  '🎉': '6267117038808870117',
  '⚡': '5456140674028019486',
  '⬇️': '5406745015365943482',
  '🔒': '6282846669335702032',
  '❌': '5210952531676504517',
  '🔗': '6267115986541877538',
};
// Build Telegram custom_emoji entities for every known fallback character
// found in the text. Offsets/lengths are UTF-16 code units, which is what
// both JS strings and Telegram use, so indexOf/length line up.
function customEmojiEntities(text) {
  const entities = [];
  for (const [ch, id] of Object.entries(CUSTOM_EMOJI)) {
    let from = 0;
    while (true) {
      const idx = text.indexOf(ch, from);
      if (idx === -1) break;
      entities.push({ type: 'custom_emoji', offset: idx, length: ch.length, custom_emoji_id: id });
      from = idx + ch.length;
    }
  }
  entities.sort((a, b) => a.offset - b.offset);
  return entities;
}
// Send a reply with animated custom emoji where the text has them.
async function replyWithEmoji(ctx, text, extra) {
  const entities = customEmojiEntities(text);
  return ctx.reply(text, { ...(extra || {}), ...(entities.length ? { entities } : {}) });
}

const OTP_TIMEOUT_MS = 5 * 60 * 1000;
// OTP Resend (2026-12-10 ~02:15 IST, bundle-verified): the channel-join gate
// is live, so resend is enabled as the user asked ("channel join ke baad
// use"). Tapping the Resend button resolves the OTP waiter with this
// sentinel; the engine then calls the site's resend-otp endpoint and waits
// for the new OTP. Max 2 resends per order, at least 60s apart.
const RESEND_SENTINEL = '__RESEND__';
const MAX_RESENDS_PER_ORDER = 2;
const RESEND_MIN_GAP_MS = 60 * 1000;

// --- Country detection (2026-12-10, user asked) --------------------------
// The number should be recognised by country; if it is from another
// country, the bot tells the user to use an Indian number (the form only
// accepts Indian numbers). Dialing code -> country name.
const COUNTRY_CODES = {
  '1': 'United States / Canada', '7': 'Russia / Kazakhstan',
  '20': 'Egypt', '27': 'South Africa', '30': 'Greece', '31': 'Netherlands',
  '32': 'Belgium', '33': 'France', '34': 'Spain', '36': 'Hungary',
  '39': 'Italy', '40': 'Romania', '41': 'Switzerland', '43': 'Austria',
  '44': 'United Kingdom', '45': 'Denmark', '46': 'Sweden', '47': 'Norway',
  '48': 'Poland', '49': 'Germany', '51': 'Peru', '52': 'Mexico',
  '53': 'Cuba', '54': 'Argentina', '55': 'Brazil', '56': 'Chile',
  '57': 'Colombia', '58': 'Venezuela', '60': 'Malaysia', '61': 'Australia',
  '62': 'Indonesia', '63': 'Philippines', '64': 'New Zealand',
  '65': 'Singapore', '66': 'Thailand', '81': 'Japan', '82': 'South Korea',
  '84': 'Vietnam', '86': 'China', '90': 'Turkey', '91': 'India',
  '92': 'Pakistan', '93': 'Afghanistan', '94': 'Sri Lanka', '95': 'Myanmar',
  '98': 'Iran', '212': 'Morocco', '213': 'Algeria', '216': 'Tunisia',
  '220': 'Gambia', '221': 'Senegal', '222': 'Mauritania', '223': 'Mali',
  '224': 'Guinea', '225': 'Ivory Coast', '226': 'Burkina Faso',
  '227': 'Niger', '228': 'Togo', '229': 'Benin', '230': 'Mauritius',
  '231': 'Liberia', '232': 'Sierra Leone', '233': 'Ghana', '234': 'Nigeria',
  '235': 'Chad', '236': 'Central African Republic', '237': 'Cameroon',
  '238': 'Cape Verde', '239': 'Sao Tome and Principe',
  '240': 'Equatorial Guinea', '241': 'Gabon', '242': 'Congo',
  '243': 'DR Congo', '244': 'Angola', '245': 'Guinea-Bissau',
  '248': 'Seychelles', '249': 'Sudan', '250': 'Rwanda', '251': 'Ethiopia',
  '252': 'Somalia', '253': 'Djibouti', '254': 'Kenya', '255': 'Tanzania',
  '256': 'Uganda', '257': 'Burundi', '258': 'Mozambique', '260': 'Zambia',
  '261': 'Madagascar', '263': 'Zimbabwe', '264': 'Namibia', '265': 'Malawi',
  '266': 'Lesotho', '267': 'Botswana', '268': 'Eswatini', '269': 'Comoros',
  '291': 'Eritrea', '297': 'Aruba', '298': 'Faroe Islands',
  '299': 'Greenland', '350': 'Gibraltar', '351': 'Portugal',
  '352': 'Luxembourg', '353': 'Ireland', '354': 'Iceland',
  '355': 'Albania', '356': 'Malta', '357': 'Cyprus', '358': 'Finland',
  '359': 'Bulgaria', '370': 'Lithuania', '371': 'Latvia', '372': 'Estonia',
  '373': 'Moldova', '374': 'Armenia', '375': 'Belarus', '376': 'Andorra',
  '377': 'Monaco', '378': 'San Marino', '380': 'Ukraine', '381': 'Serbia',
  '382': 'Montenegro', '383': 'Kosovo', '385': 'Croatia', '386': 'Slovenia',
  '387': 'Bosnia and Herzegovina', '389': 'North Macedonia',
  '420': 'Czech Republic', '421': 'Slovakia', '423': 'Liechtenstein',
  '501': 'Belize', '502': 'Guatemala', '503': 'El Salvador',
  '504': 'Honduras', '505': 'Nicaragua', '506': 'Costa Rica',
  '507': 'Panama', '509': 'Haiti', '591': 'Bolivia', '592': 'Guyana',
  '593': 'Ecuador', '595': 'Paraguay', '597': 'Suriname', '598': 'Uruguay',
  '670': 'East Timor', '673': 'Brunei', '674': 'Nauru',
  '675': 'Papua New Guinea', '676': 'Tonga', '677': 'Solomon Islands',
  '678': 'Vanuatu', '679': 'Fiji', '680': 'Palau', '682': 'Cook Islands',
  '685': 'Samoa', '686': 'Kiribati', '687': 'New Caledonia', '688': 'Tuvalu',
  '689': 'French Polynesia', '691': 'Micronesia', '692': 'Marshall Islands',
  '850': 'North Korea', '852': 'Hong Kong', '853': 'Macau',
  '855': 'Cambodia', '856': 'Laos', '880': 'Bangladesh', '886': 'Taiwan',
  '960': 'Maldives', '961': 'Lebanon', '962': 'Jordan', '963': 'Syria',
  '964': 'Iraq', '965': 'Kuwait', '966': 'Saudi Arabia', '967': 'Yemen',
  '968': 'Oman', '970': 'Palestine', '971': 'United Arab Emirates',
  '972': 'Israel', '973': 'Bahrain', '974': 'Qatar', '975': 'Bhutan',
  '976': 'Mongolia', '977': 'Nepal', '992': 'Tajikistan',
  '993': 'Turkmenistan', '994': 'Azerbaijan', '995': 'Georgia',
  '996': 'Kyrgyzstan', '998': 'Uzbekistan',
};
// Detect the country from the digit-only number. Returns { code, name } or
// null if no country code matches. A bare 10-digit number, or a 0/91
// prefix, is treated as India (the form is India-only).
function detectCountry(digits) {
  if (/^\d{10}$/.test(digits)) return { code: '91', name: 'India' };
  if (/^0\d{10}$/.test(digits)) return { code: '91', name: 'India' };
  if (/^91\d{10}$/.test(digits)) return { code: '91', name: 'India' };
  // Longest-prefix match on the dialing code (1-4 digits). Only for
  // numbers of 10+ digits — a shorter string (e.g. a 6-digit OTP) is not
  // an international number, and matching its first digit would give a
  // false country (e.g. '12345' -> +1 USA).
  if (digits.length < 10) return null;
  for (let len = 4; len >= 1; len--) {
    const prefix = digits.slice(0, len);
    if (COUNTRY_CODES[prefix]) return { code: prefix, name: COUNTRY_CODES[prefix] };
  }
  return null;
}

// --- Channel-join gate (2026-12-10) ---------------------------------------
// Users must join these 3 channels before they get access. The bot MUST be
// an admin in each channel for Telegram to let it check membership
// (getChatMember). If the bot is not admin yet, the check returns null and
// the gate FAILS OPEN (lets the user through) so the bot never breaks —
// it starts enforcing automatically once the bot is made admin.
const DEFAULT_CHANNELS = [
  { id: -1005848594459, username: 'GoldDrop2026', title: 'Gold Drop', link: 'https://t.me/GoldDrop2026' },
  { id: -1004443479783, username: 'vynumdrops', title: 'Vynum Daily drops', link: 'https://t.me/vynumdrops' },
  { id: -1003909246557, username: 'pretiano', title: 'Pretiano', link: 'https://t.me/pretiano' },
];
// Channels are admin-managed (2026-12-15, VPS deploy): stored in DB
// settings, edited from the in-bot admin panel (📢 Channels). Empty list
// = gate OFF. Unset = the defaults above (current deployment unchanged).
function getRequiredChannels() {
  try {
    const raw = db.getSetting('required_channels', '');
    if (raw) {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) return list;
    }
  } catch (_) {}
  return DEFAULT_CHANNELS;
}
// Returns { missing, joined } — the channels the user has NOT joined and
// the ones they HAVE joined; or null if the check could not run (bot is
// not admin in a channel).
async function getJoinStatus(bot, userId) {
  const missing = [];
  const joined = [];
  for (const ch of getRequiredChannels()) {
    try {
      const member = await bot.telegram.getChatMember(ch.id, userId);
      const s = member.status;
      if (s === 'left' || s === 'kicked' || s === 'restricted') missing.push(ch);
      else joined.push(ch);
    } catch (e) {
      const msg = (e && e.message) || String(e);
      if (/member list is inaccessible/i.test(msg)) {
        console.log(`[bot] channel-join check unavailable for @${ch.username}: bot is not admin there yet.`);
        return null;
      }
      // Any other error (network, etc.) — treat as not joined; user retries.
      missing.push(ch);
    }
  }
  return { missing, joined };
}
// Back-compat wrapper: array of channels the user has NOT joined, [] if
// all joined, or null if the check could not run.
async function getMissingChannels(bot, userId) {
  const st = await getJoinStatus(bot, userId);
  return st === null ? null : st.missing;
}
// Join gate text (smoothness, 2026-12-10): shows progress — how many of
// the 3 are joined and which ones are still left, so the user always
// knows where they stand.
function joinGateText(status) {
  const missing = status && status.missing ? status.missing : getRequiredChannels();
  const joined = status && status.joined ? status.joined : [];
  const done = joined.length;
  const total = getRequiredChannels().length;
  if (done === 0) {
    return `To use this bot, first join all ${total} channel${total === 1 ? '' : 's'} below.\n\nAfter joining, tap "✅ I Joined".`;
  }
  const doneLines = joined.map((c) => `✅ ${c.title}`).join('\n');
  return `Joined: ${done}/${total} — almost there!\n\n${doneLines}\n\nStill to join — tap a channel below, then tap "✅ I Joined".`;
}
// Join gate buttons (user 2026-12-10 ~01:57 IST): the 3 channels as
// tappable URL buttons (not plain text links), plus the "I Joined" check
// button. Only the channels the user still has to join are shown.
function joinGateKeyboard(missing) {
  const list = missing && missing.length ? missing : getRequiredChannels();
  const rows = list.map((c) => [Markup.button.url(c.title, c.link)]);
  rows.push([{ text: '✅ I Joined', callback_data: 'check_joined', style: 'success' }]);
  return Markup.inlineKeyboard(rows);
}
// 1 point = 1 OTP request (form fill). New users start with 3 free points.
// A successful referral (referred user completes their first OTP) pays the
// referrer 5 points. The bot owner/admin is exempt from points.
// Daily bonus: +1 point per day (claim with /daily or the menu button).
// OTP Resend is LIVE (2026-12-10 ~02:15 IST): the channel-join gate now
// enforces, so the resend button is enabled as the user asked ("channel
// join ke baad use"). Bundle-verified endpoint:
// POST /api/users/resend-otp/{userKey}, no body, no ?t=, no token.
// Max 2 resends per order, 60s apart, no extra point charged.
const POINTS_PER_FORM = 1;
const POINTS_PER_REFERRAL = 5;
const FREE_POINTS_NEW_USER = 3;
const DAILY_BONUS_POINTS = 1;
const BOT_USERNAME = 'GoldDrop2026bot';
// Admin ID from setup wizard / .env (2026-12-15), read dynamically.
const isAdminUser = (telegramId) => String(telegramId) === config.adminId();
function referralLink(telegramId, username) {
  return `https://t.me/${username || BOT_USERNAME}?start=ref_${telegramId}`;
}
// Main menu buttons (2026-12-10): a REPLY keyboard that stays below the
// chat, above the typing area — NOT inline buttons under a message (user
// asked 2026-12-10 ~01:46 IST). Tapping a button sends its label as text,
// which the text handler below answers. Professional 2-column layout
// (2026-12-10, user showed the "Shona Paglu" bot as the reference): the
// main action + wallet on top, referral + daily bonus next, stats last.
function mainMenuKeyboard() {
  // Colourful buttons (Bot API 9.4 style: success=green, primary=blue,
  // danger=red) — user request 2026-12-15.
  // Do mode (2026-12-16, Arbaz ki design): Form Fill (🚀 Start, default
  // ON) aur Auto Create Account (default OFF). Admin panel se jo mode
  // OFF hai uska button user ko bilkul nahi dikhta.
  const btn = (text, style) => ({ text, style });
  const rows = [];
  if (createSites.formFillOn()) rows.push([btn('🚀 Start', 'success')]);
  if (createSites.autoCreateOn()) rows.push([btn('🆕 Auto Create Account', 'success')]);
  rows.push([btn('💰 Wallet', 'primary'), btn('🎁 Daily Bonus', 'success')]);
  rows.push([btn('🤝 Refer & Earn', 'primary'), btn('🏆 Winners', 'success')]);
  rows.push([btn('⚙️ Set Proxy', 'danger')]);
  return {
    reply_markup: {
      keyboard: rows,
      resize_keyboard: true,
      is_persistent: true,
    },
  };
}
function walletText(u, telegramId) {
  const points = isAdminUser(telegramId) ? 'Unlimited' : String(u.points || 0);
  const used = db.getDb().prepare(
    `SELECT COUNT(*) c FROM orders WHERE user_telegram_id = ? AND status IN ('waiting_otp','success')`
  ).get(telegramId).c;
  // License expiry Wallet me dikhti hai (2026-12-16).
  let licenseLine;
  if (isAdminUser(telegramId)) licenseLine = '🔑 License: Admin (hamesha chalega)';
  else if (u.license_until && new Date(u.license_until) > new Date()) {
    licenseLine = `🔑 License valid till: ${String(u.license_until).slice(0, 10)}`;
  } else if (u.license_until) {
    licenseLine = `🔑 License expired on: ${String(u.license_until).slice(0, 10)} — nayi key ke liye /redeem karo`;
  } else {
    licenseLine = license.licenseRequired()
      ? '🔑 License: nahi hai — admin se key lekar /redeem karo'
      : '🔑 License: nahi hai (abhi zaroori nahi hai)';
  }
  return `💰 Wallet\n\nBalance: ${points} points\n1 point = 1 form fill (OTP request)\n${licenseLine}\n\nPoints used: ${used}\nPoints earned from referrals: ${(u.referrals_count || 0) * POINTS_PER_REFERRAL}\nReferrals: ${u.referrals_count || 0}`;
}
function referText(u, telegramId, username) {
  return `🤝 Refer & Earn\n\nYour referral link:\n${referralLink(telegramId, username)}\n\nShare it — when someone joins through your link and joins all the channels, you get +${POINTS_PER_REFERRAL} points.\n\nYour referrals: ${u.referrals_count || 0}\nPoints earned: ${(u.referrals_count || 0) * POINTS_PER_REFERRAL}`;
}

// userId -> { resolve, timer, orderId }
const otpWaiters = new Map();
// userId -> { count, lastAt, orderId } — resend taps for the current order
const resendState = new Map();
// userId -> true while a fill job is running
const activeJobs = new Map();
// userId -> true while the user is expected to send their own proxy
// (after tapping "⚙️ Set Proxy"). The proxy is used ONLY for that
// user's own requests — never for any other user.
const proxyWaiters = new Set();
// userId -> true while the user is expected to send a license key
// (after /redeem with no key). Handled in the text handler below.
const redeemWaiters = new Set();

// Job queue for scale (2026-12-10): this VM can only run a limited number
// of jobs at once. Since 2026-12-10 the engine shares ONE browser and each
// job is just a context/tab (~50-100MB), so 20 concurrent jobs fit easily
// (~2GB); before the shared browser each job was a full browser (~300MB)
// and the safe limit was 5. If jobs ever exceed this, the rest wait in a
// FIFO queue and get a position message. A slot is held for the whole job
// (including the OTP wait). True 100-500-way parallelism still needs a
// bigger server, a proxy pool, paid SolveGate credits and a real DB —
// this queue is the honest limit of this single VM.
const MAX_CONCURRENT_JOBS = Math.max(1, parseInt(process.env.MAX_CONCURRENT_JOBS || '5', 10) || 5);
let runningJobs = 0;
const jobQueue = []; // [{ ctx, phone, resolve }]
// Run a fill job through the queue: run now if a slot is free, else wait
// in line. `startFn` is the async job (startSingleForm). Resolves when
// the job finishes and the slot is freed.
async function runJobWithQueue(ctx, phone, startFn) {
  if (activeJobs.has(ctx.from.id) || jobQueue.some((q) => q.ctx.from.id === ctx.from.id)) {
    await ctx.reply('You already have a form in progress — please wait for its result.');
    return;
  }
  if (runningJobs >= MAX_CONCURRENT_JOBS) {
    const position = jobQueue.length + 1;
    await ctx.reply(`All slots are busy. You are in queue — position #${position}. Please wait, your turn will come.`);
    await new Promise((resolve) => jobQueue.push({ ctx, phone, resolve }));
  }
  runningJobs++;
  try {
    await startFn(ctx, phone);
  } finally {
    runningJobs--;
    const next = jobQueue.shift();
    if (next) next.resolve();
  }
}

function telegramOpts() {
  // Telegraf uses node-fetch v2, which ignores proxy env vars — pass an
  // explicit proxy agent so the bot can reach api.telegram.org from this VM.
  // TELEGRAM_API_ROOT sirf testing ke liye hai (mock Telegram server);
  // production me set nahi hota, default api.telegram.org hi rehta hai.
  const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy || '';
  const tg = {};
  if (proxyUrl && !process.env.TELEGRAM_API_ROOT) tg.agent = new HttpsProxyAgent(proxyUrl);
  if (process.env.TELEGRAM_API_ROOT) tg.apiRoot = process.env.TELEGRAM_API_ROOT;
  return tg;
}

// Error message log ke liye saaf karo — site/link/email/token kabhi log me nahi.
function scrubBotError(e) {
  return String((e && e.message) || e || 'unknown')
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g, '[token]')
    .slice(0, 200);
}

function createBot(token) {
  // handlerTimeout Infinity (2026-12-18 fix): Telegraf ka default 90s hai.
  // Setup/manual/bulk handler user ke jawab ka intezaar karte hue 90s se
  // lamba chalta hai — timeout phat-te hi polling band ho jati thi aur bot
  // mara lagta tha (service active, website 200, bot chup). Lambe run ka
  // apna timeout pehle se hai (RUN-408), isliye yahan koi cap nahi.
  const bot = new Telegraf(token, { telegram: telegramOpts(), handlerTimeout: Infinity });

  // Handler error par polling kabhi na mare (2026-12-18): default Telegraf
  // error ko rethrow karke polling band kar deta tha aur poora update
  // (site text samet) log me chhapta tha. Ab sirf saaf error line log hogi,
  // user ko chhota message jayega, bot jawab deta rahega.
  bot.catch(async (err, ctx) => {
    console.log(`[bot] handler error: ${scrubBotError(err)}`);
    try {
      if (ctx && ctx.chat) {
        await ctx.reply('⚠️ Kuch gadbad ho gayi, lekin bot chalu hai. Dobara try karo ya /start bhejo.');
      }
    } catch (_) {}
  });

  // Mark the channel gate passed AND pay the referrer (2026-12-10 fix:
  // referral was "not working" because the +5 was only paid on the
  // referred user's first OTP — referred users who never filled a form
  // earned their referrer nothing, so referrers saw no points at all.
  // Now the referrer is paid when the referred user passes the channel
  // gate, which proves they are a real user who joined all 3 channels.
  // creditReferrerForFirstOtp is idempotent (referral_credited flag), so
  // the OTP path kept below can only ever pay once — whichever fires
  // first pays, the other is a no-op.
  async function markGatePassed(userId) {
    db.getDb().prepare('UPDATE users SET gate_passed = 1 WHERE telegram_id = ?').run(userId);
    const referrerId = db.creditReferrerForFirstOtp(userId);
    if (referrerId) {
      bot.telegram.sendMessage(
        referrerId,
        `Someone joined through your referral link and joined all the channels! You earned +${POINTS_PER_REFERRAL} points. Your balance: ${db.getPoints(referrerId)} points.`
      ).catch(() => {});
    }
  }

  // In-bot admin panel (secret command, admin Telegram ID only). Called
  // first so its text handler runs before the OTP/phone text handler below.
  // User Panel ON/OFF gate — setupAdmin se PEHLE lagaya hai lekin admin
  // khud hamesha pass hota hai, isliye admin panel kabhi band nahi hota.
  bot.use(async (ctx, next) => {
    try {
      const text = (ctx.message && ctx.message.text) || '';
      if (config.get('USER_PANEL') === '0' && ctx.from && !isAdminUser(ctx.from.id)
          && !text.startsWith('/admin')) {
        if (ctx.callbackQuery) await ctx.answerCbQuery('Bot is under maintenance.').catch(() => {});
        else if (ctx.message) await ctx.reply(`${t(userLang(ctx.from.id), 'maintenance')}\n(Your ID: ${ctx.from.id})`).catch(() => {});
        return;
      }
    } catch (_) {}
    return next();
  });
  setupAdmin(bot);
  // Auto Create Account mode (2026-12-16): user button + admin setup +
  // Email API. Iska text handler OTP/phone handler se pehle chalta hai,
  // taaki engine ke sawal ke jawab number/OTP na samjhe jayein.
  setupCreate(bot, { mainMenuKeyboard, isAdminUser });

  // Multi-form (2026-12-15): ek active form = seedha bharo. Ek se zyada
  // active = user ko choose karne do. Admin Forms panel se add/activate.
  const pendingFormChoice = new Map(); // userId -> phone
  async function startSingleForm(ctx, phone) {
    const forms = db.listForms(true);
    if (!forms.length) {
      await ctx.reply('No form is active right now. Ask the admin to add a form.');
      return;
    }
    if (forms.length === 1) {
      await startFill(ctx, forms[0], phone);
      return;
    }
    pendingFormChoice.set(ctx.from.id, phone);
    const rows = forms.map((f) => [{
      text: `📝 ${f.name.length > 40 ? f.name.slice(0, 40) + '…' : f.name}`,
      callback_data: `formpick:${f.id}`,
      style: 'primary',
    }]);
    await ctx.reply('📋 Choose which form to fill:', Markup.inlineKeyboard(rows));
  }
  bot.action(/^formpick:(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const phone = pendingFormChoice.get(ctx.from.id);
    pendingFormChoice.delete(ctx.from.id);
    if (!phone) {
      await ctx.reply('Please send your mobile number again.');
      return;
    }
    const form = db.getForm(Number(ctx.match[1]));
    if (!form || !form.active) {
      await ctx.reply('That form is not active anymore. Send your number again.');
      return;
    }
    runJobWithQueue(ctx, phone, (c, p) => startFill(c, form, p))
      .catch((e) => console.log('[bot] formpick job error:', (e && e.message) || e));
  });

  // Single-form fill job for `form` and the user's `phone`.
  // Order is fixed: fill form -> site sends OTP to the user's number -> bot
  // asks the user for the OTP on Telegram -> user enters OTP -> bot submits
  // it on the site -> result text + screenshot pasted into the chat.
  async function startFill(ctx, form, phone) {
    if (activeJobs.has(ctx.from.id)) {
      await ctx.reply('A form is already being filled — wait for its result, then start a new one.');
      return;
    }
    const nameRecord = db.randomName();
    if (!nameRecord) {
      await ctx.reply('Names database is empty — the admin needs to add names (admin panel > Names).');
      return;
    }
    const { address: emailAddr } = await emailMod.getEmailAddress(nameRecord);
    const orderId = db.createOrder({
      user_telegram_id: ctx.from.id, form_id: form.id,
      name_used: nameRecord.full_name, email_used: emailAddr, phone,
    });
    // One simple status line only. The user asked for no "Number saved"
    // message and no website/live-work technical details — just
    // "Sending OTP..." after the number, then the OTP-sent message.
    // The "Sending OTP..." message is EDITED into the "OTP sent!" message
    // when the OTP is sent, so it disappears instead of staying in the
    // chat alongside the sent message (user asked 2026-12-10 ~01:21 IST).
    const sendingMsg = await ctx.reply('Sending OTP...');
    const sendingMsgId = sendingMsg.message_id;
    activeJobs.set(ctx.from.id, orderId);
    // No-op progress: the engine still calls onProgress for its internal
    // steps, but no technical detail (proxy, session keys, SolveGate,
    // direct submit, etc.) is shown in the chat.
    const progress = () => {};
    // User-facing status (2026-12-15): show live steps (connecting /
    // solving captcha / backup solver) by editing the "Sending OTP..."
    // message, so a slow solve does not look stuck. Deduped; stops once
    // the OTP-sent message is shown (otpShown) so it never overwrites it.
    // Submission details (2026-12-15, user asked): IP address, email,
    // batch code etc. shown ABOVE the sending status, so the user sees
    // exactly what is being submitted and from which IP.
    let detailsText = '';
    let statusText = 'Sending OTP...';
    // Remaining points shown with the details every time (2026-12-15):
    // 1 point = 1 form fill, charged when the OTP is sent. Admin = Unlimited.
    const pointsLine = () => isAdminUser(ctx.from.id)
      ? '🪙 Points: Unlimited'
      : `🪙 Points left: ${db.getPoints(ctx.from.id)}`;
    let lastRendered = '';
    const renderSending = () => {
      if (otpShown) return;
      const text = detailsText ? `${detailsText}\n${pointsLine()}\n\n⏳ ${statusText}` : statusText;
      if (text === lastRendered) return;
      lastRendered = text;
      ctx.telegram.editMessageText(ctx.chat.id, sendingMsgId, undefined, text).catch(() => {});
    };
    const onStatus = (text) => {
      const t = String(text || '').trim();
      if (!t) return;
      statusText = t;
      renderSending();
    };
    const onDetails = (d) => {
      if (!d || typeof d !== 'object') return;
      const lines = ['📋 Form Details'];
      if (d.name) lines.push(`👤 Name: ${d.name}`);
      if (d.email) lines.push(`📧 Email: ${d.email}`);
      if (d.batchCode) lines.push(`🔖 Batch Code: ${d.batchCode}`);
      if (d.pincode) lines.push(`📍 Pincode: ${d.pincode}`);
      if (d.ip) lines.push(`🌐 IP: ${d.ip}${d.region ? ` (${d.region})` : ''}`);
      detailsText = lines.join('\n');
      renderSending();
    };
    // otpProvider is called AGAIN after a resend tap (the engine waits for
    // the new OTP), so the points charge + OTP-sent message happen ONLY on
    // the first call — a resend must not charge another point, and must not
    // re-send the message (which would also drop the Resend button).
    let otpShown = false;
    const otpProvider = async ({ log }) => {
      db.updateOrder(orderId, { status: 'waiting_otp' });
      if (!otpShown) {
        otpShown = true;
      // Points (2026-12-10): the form was accepted and the OTP was sent,
      // so charge 1 point now (admin exempt). If this is the user's first
      // successful OTP and they were referred, pay the referrer 5 points.
      if (!isAdminUser(ctx.from.id)) {
        db.addPoints(ctx.from.id, -POINTS_PER_FORM);
        const referrerId = db.creditReferrerForFirstOtp(ctx.from.id);
        if (referrerId) {
          ctx.telegram.sendMessage(
            referrerId,
            `Someone joined through your referral link! You earned +${POINTS_PER_REFERRAL} points. Your balance: ${db.getPoints(referrerId)} points.`
          ).catch(() => {});
        }
      }
      const otpText = (detailsText ? detailsText + '\n' + pointsLine() + '\n\n' : '') + t(userLang(ctx.from.id), 'otpSent');
      // Replace the "Sending OTP..." message with the OTP-sent message
      // (so "Sending OTP..." disappears); fall back to a new message if
      // the edit fails. The 🔁 Resend OTP button rides on this message.
      const resendKb = Markup.inlineKeyboard([[{ text: '🔁 Resend OTP', callback_data: 'resend_otp', style: 'primary' }]]);
      await ctx.telegram.editMessageText(ctx.chat.id, sendingMsgId, undefined, otpText, resendKb).catch(async () => {
        await ctx.reply(otpText, resendKb);
      });
      resendState.set(ctx.from.id, { count: 0, lastAt: 0, orderId });
      }
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          otpWaiters.delete(ctx.from.id);
          resolve(null);
        }, OTP_TIMEOUT_MS);
        otpWaiters.set(ctx.from.id, { resolve, timer, orderId });
      });
    };
    try {
      // Per-user proxy (2026-12-10, BULK; STRICT 2026-12-10): if this
      // user set their own proxies, route ONLY this user's job through
      // ONE of them (round-robin across their list). If the user's own
      // proxy cannot be started, do NOT fall back to the shared pool —
      // the user said use ONLY their own real proxy (shared pool proxies
      // can be fake/MITM). The job stops with a clear message instead.
      // DEVELOPER DEFAULT (2026-12-10, user: "Aeonproxy lgao sabke liye"):
      // if the user set NO proxy, the job uses the shared path — which now
      // tries the 72-hour AeonProxy free tier FIRST (then the pool). AeonProxy
      // is the developer's real proxy for everyone. Set Proxy is just an
      // option for users who want their own proxy instead.
      let userProxyPort = null;
      let ownProxy = null;
      const ownProxyList = userProxy.getUserProxyList(ctx.from.id);
      if (ownProxyList.length > 0) {
        try {
          // Chromium API mode ke liye seedha proxy bhi (remote browser
          // localhost port nahi dekh sakta); local mode me port chalega.
          const picked = userProxy.getUserProxyForJob(ctx.from.id);
          userProxyPort = picked ? picked.port : null;
          ownProxy = picked ? picked.parsed : null;
        } catch (e) {
          console.log(`[bot] user proxy lookup failed: ${(e && e.message) || e}`);
          userProxyPort = null;
        }
        if (!userProxyPort) {
          await ctx.reply('Your proxy could not be started. Please check your proxy (it may have expired) and set it again via ⚙️ Set Proxy. Your request was NOT sent through the shared pool.', mainMenuKeyboard());
          return;
        }
      }
      const res = await runFillJob({
        form, nameRecord, email: emailAddr, phone,
        otpProvider, onProgress: progress, onStatus, onDetails, userProxyPort, userProxy: ownProxy,
      });
      // User ko kabhi page ka raw text NAHI dikhana — wo lamba form content
      // bot ko bekaar dikhata hai. Har haal me ek chhota saaf message.
      // (resultText sirf DB/screenshot me rehta hai, user ko nahi dikhta.)
      const cleanError = (reason) => {
        switch (reason) {
          case 'captcha_manual': return 'Captcha could not be solved, please try again.';
          case 'otp_missing': return 'No OTP received (not sent within 5 minutes). Please try again.';
          case 'otp_invalid': return 'OTP was wrong / could not be verified. Please try again.';
          case 'otp_no_provider': return 'Reached the OTP step but there was no way to ask for the OTP. Please try again.';
          case 'otp_fields': return 'Could not find the OTP input box on the site. Please try again.';
          case 'site_error': return 'The site rejected the form. Please try another number.';
          case 'rate_limited': return 'The site is busy right now (too many requests). Please wait 2-3 minutes and try again — no point was used.';
          case 'browser_unavailable': return 'The site is busy right now. Please wait 2-3 minutes and try again — no point was used.';
          case 'number_rejected': return 'This number was not accepted on the site — it may already be registered or invalid. Try another number.';
          case 'campaign_closed': return 'This promo has been closed by the site. No form was submitted and no point was used.';
          case 'campaign_coming_soon': return 'This promo has not started yet. Please try again later.';
          default: return 'Form could not be submitted, please try again.';
        }
      };
      // Format the site's OTP-verify result as a professional result card
      // (2026-12-10, user showed the "Shona Paglu" bot as the reference):
      // a bold title line, then one emoji-prefixed field per line — User,
      // Mobile (masked), Win Type, Reward, Batch Code, Pincode — then a
      // "try again" / "claim" line. Only REAL data is shown: the verify
      // response gives win_type + reward, the engine returns the name /
      // batch code / PIN it actually used (res.usedFields). No coin balance
      // or site-wide score is invented — the verify response carries none.
      const formatVerifyResult = (verifyResult, usedFields, extra) => {
        const v = (verifyResult && typeof verifyResult === 'object') ? verifyResult : {};
        const msg = String(v.message || '').trim();
        const uf = (usedFields && typeof usedFields === 'object') ? usedFields : {};
        const ex = (extra && typeof extra === 'object') ? extra : {};
        // Find a reward/code-like value anywhere in the response (top level
        // or one level deep), e.g. code / voucherCode / rewardCode / coupon.
        const codeKeys = ['code', 'voucher', 'voucherCode', 'voucher_code', 'rewardCode', 'reward_code', 'coupon', 'couponCode', 'coupon_code', 'giftCode', 'gift_code', 'prizeCode', 'prize_code', 'reward', 'prize'];
        let foundCode = '';
        const scan = (obj) => {
          if (!obj || typeof obj !== 'object') return;
          for (const [k, val] of Object.entries(obj)) {
            if (foundCode) return;
            if (codeKeys.includes(k) && (typeof val === 'string' || typeof val === 'number') && String(val).trim()) {
              foundCode = String(val).trim();
              return;
            }
            if (val && typeof val === 'object') scan(val);
          }
        };
        scan(v);
        const lower = msg.toLowerCase();
        const winTypeRaw = String(v.win_type || v.winType || 'None').trim() || 'None';
        // win_type "none" is the site's own loss marker — trust it over the
        // message text (a "THANK YOU FOR YOUR PARTICIPATION" message with
        // win_type none is a loss, not a win).
        const isWin = (!/^(none|no|null|lose|lost)$/i.test(winTypeRaw)) && (!!foundCode || /congrat|won|winner|reward|voucher|cashback|prize|success/.test(lower));
        const winType = winTypeRaw.charAt(0).toUpperCase() + winTypeRaw.slice(1);
        // "User" is the TELEGRAM user who sent the number (ex.telegramName),
        // NOT the random name the bot generated to fill the form (uf.name).
        // The reference bot shows the Telegram user's name; showing the
        // random form name (e.g. "Ishani Sapru") looked like someone else's
        // result. Fall back to the form name only if no Telegram name given.
        const name = String(ex.telegramName || uf.name || '').trim();
        const mobile = String(uf.mobile || '').trim();
        const masked = mobile.length >= 7 ? (mobile.slice(0, 3) + '****' + mobile.slice(-3)) : ('******' + mobile.slice(-4));
        const batchCode = String(uf.batchCode || '').trim();
        const pincode = String(uf.pincode || '').trim();
        const lines = [];
        if (isWin) {
          lines.push('🎉 CONGRATULATIONS! YOU WON! 🏆');
          lines.push('');
          if (name) lines.push(`👤 User: ${name}`);
          if (masked) lines.push(`📍 Mobile: ${masked}`);
          lines.push(`✨ Win Type: ${winType}`);
          lines.push(`% Reward: ${foundCode ? 'You won!' : (msg || 'You won!')}`);
          if (batchCode) lines.push(`🔖 Batch Code: ${batchCode}`);
          if (pincode) lines.push(`📍 Pincode: ${pincode}`);
          if (foundCode) {
            lines.push('');
            lines.push(`💎 Your Code: ${foundCode}`);
          }
          if (typeof ex.points === 'number') lines.push(`🪙 Points: ${ex.points}`);
          if (ex.score) lines.push(`📊 Score: ${ex.score.wins} Wins / ${ex.score.claims} Claims`);
          if (ex.winnerCount) lines.push(`🏅 Winners so far: ${Number(ex.winnerCount).toLocaleString('en-IN')}`);
          lines.push('');
          lines.push('➡️ Claim your reward now! ⚡');
        } else {
          lines.push('⚠️ BETTER LUCK NEXT TIME 🔄');
          lines.push('');
          if (name) lines.push(`👤 User: ${name}`);
          if (masked) lines.push(`📍 Mobile: ${masked}`);
          lines.push(`✨ Win Type: ${winType}`);
          lines.push('% Reward: Better Luck Next Time');
          if (batchCode) lines.push(`🔖 Batch Code: ${batchCode}`);
          if (pincode) lines.push(`📍 Pincode: ${pincode}`);
          if (typeof ex.points === 'number') lines.push(`🪙 Points: ${ex.points}`);
          if (ex.score) lines.push(`📊 Score: ${ex.score.wins} Wins / ${ex.score.claims} Claims`);
          // Prize info (2026-12-10, from the site's T&Cs): this entry stays
          // eligible for the Mega Reward Lucky Draw — instant-win prizes are
          // the Rs. 9999 Gold eGift Voucher (code + link by SMS) and 10 gm /
          // 100 gm Gold Coin Vouchers (concierge call); prizes are dispatched
          // within 45 business days after verification.
          if (ex.winnerCount) lines.push(`🏅 Winners so far: ${Number(ex.winnerCount).toLocaleString('en-IN')}`);
          lines.push('🏆 Your entry is eligible for the Mega Reward Lucky Draw — winners are contacted by SMS/call.');
          lines.push('');
          lines.push('➡️ Try with another number ⚡');
        }
        return lines.join('\n');
      };
      if (res.success) {
        db.updateOrder(orderId, { status: 'success', result_text: res.resultText, screenshot_path: res.screenshotPath, route: res.route || 'browser' });
        if (res.reason === 'api_accepted_otp_pending') {
          await ctx.reply('Form submitted! The OTP will arrive on your mobile by SMS — please send the OTP here.');
        } else if (res.reason === 'verified') {
          // Store the formatted result as the order's result text, and log
          // the raw verify response to the console so the exact reward/code
          // the site returned is recoverable later.
          // Win tracking: a reward code (or a non-"none" win_type) means a
          // win — store it so the site-wide Score line has real data.
          const vv = (res.verifyResult && typeof res.verifyResult === 'object') ? res.verifyResult : {};
          const winTypeV = String(vv.win_type || vv.winType || 'none').trim();
          const hasRewardV = vv.reward !== null && vv.reward !== undefined && String(vv.reward).trim() !== '';
          const isWinV = !/^(none|no|null|lose|lost)$/i.test(winTypeV) || hasRewardV;
          const uNow = db.getUser(ctx.from.id);
          const pointsNow = isAdminUser(ctx.from.id) ? null : (uNow ? (uNow.points || 0) : 0);
          const telegramName = (ctx.from && ctx.from.first_name) || (uNow && uNow.first_name) || '';
          const formatted = formatVerifyResult(res.verifyResult, res.usedFields, { points: pointsNow, score: db.getScoreStats(), telegramName, winnerCount: res.winnerCount });
          db.updateOrder(orderId, { result_text: formatted, win: isWinV ? 1 : 0 });
          console.log(`[bot] order #${orderId} verify result: ${JSON.stringify(res.verifyResult || {})}${typeof res.winnerCount === 'number' ? ` winner_count=${res.winnerCount}` : ''}`);
          await replyWithEmoji(ctx, formatted);
          // Winner announcement (2026-12-15): post wins to the Gold Drop
          // channel for trust + growth. Masked mobile only, best-effort.
          if (isWinV) {
            const mob = String((res.usedFields && res.usedFields.mobile) || '');
            const maskedMob = mob.length >= 7 ? mob.slice(0, 3) + '****' + mob.slice(-3) : '******';
            const winLabel = winTypeV.charAt(0).toUpperCase() + winTypeV.slice(1);
            ctx.telegram.sendMessage(
              (getRequiredChannels()[0] || {}).id,
              `🎉 CONGRATULATIONS! 🏆\n\nA FormFill Bot user just won (${winLabel})!\n📍 Mobile: ${maskedMob}\n\n➡️ Fill your form with @GoldDrop2026bot — your name could be next! ⚡`
            ).catch(() => {});
          }
        } else {
          await ctx.reply('Done! Form submitted successfully.');
        }
        if (res.screenshotPath) {
          await ctx.replyWithPhoto({ source: res.screenshotPath }, { caption: `Order #${orderId} — result screenshot` }).catch(() => {});
        }
      } else if (res.reason === 'captcha_manual') {
        db.updateOrder(orderId, { status: 'failed', error: 'captcha_manual', result_text: res.resultText, screenshot_path: res.screenshotPath, route: res.route || 'browser' });
        // Key missing vs solve failed are different problems — don't blame
        // the key when it's actually set and the solve just failed.
        if (res.captchaNotConfigured) {
          await ctx.reply('Captcha could not be solved — captcha solving is not set up yet (admin needs to add CAPTCHA_API_KEY). Order failed.');
        } else if (res.captchaError) {
          await ctx.reply(`Captcha could not be solved (${res.captchaError}). Please try again.`);
        } else {
          await ctx.reply('Captcha could not be solved, please try again.');
        }
      } else {
        // Cancelled by a new number? The cancellation already told the
        // user ("Previous order cancelled...") and marked this order —
        // do NOT also send "No OTP received", which is confusing (the
        // user did start a new number; the old OTP is not "missing").
        const cur = db.getDb().prepare('SELECT result_text FROM orders WHERE id = ?').get(orderId);
        const wasCancelled = cur && /user started a new number/i.test(String(cur.result_text || ''));
        if (wasCancelled) {
          return;
        }
        db.updateOrder(orderId, { status: 'failed', error: res.reason || 'unknown', result_text: res.resultText, screenshot_path: res.screenshotPath, route: res.route || 'browser' });
        // For a site rejection, show the SPECIFIC reason the site gave
        // (it is in res.resultText), not just the generic line — otherwise
        // the user cannot tell why it failed. Known cases:
        // - "Participation limit reached..." = this number already participated.
        // - "This offer is valid only in Telangana and Andhra Pradesh" =
        //   the PIN used is outside Telangana/AP.
        if (res.reason === 'site_error' && res.resultText) {
          const m = String(res.resultText);
          if (/participation limit/i.test(m)) {
            await ctx.reply('The site rejected the form: participation limit reached for this number — it has already participated. Please try another number.');
          } else if (/only in Telangana and Andhra Pradesh/i.test(m)) {
            await ctx.reply('The site rejected the form: this offer is valid only in Telangana and Andhra Pradesh — the PIN code used is outside those states. Please try a Telangana/AP PIN.');
          } else if (/batch.?code|invalid.?code/i.test(m)) {
            // INVALID_BATCH_CODE (2026-12-10 fix): the batch code is stale
            // or expired — this also surfaces the moment the 2 rotating
            // codes go stale, so the admin knows to add fresh pack codes.
            await ctx.reply('The site rejected the form: this batch code is not valid or has expired. Please send a batch code from a new pack.');
          } else if (/too many requests/i.test(m)) {
            await ctx.reply('The site is busy right now (too many requests). Please wait 2-3 minutes and try again — no point was used.');
          } else if (/session keys not found/i.test(m)) {
            // Technical page-load failure, not a rejection of the number —
            // never show the jargon (userKey/dataKey, /api/users) to the user.
            await ctx.reply('The site did not load properly. Please try another number.');
          } else {
            await ctx.reply(`The site rejected the form: ${m}`);
          }
        } else {
          await ctx.reply(cleanError(res.reason));
        }
      }
    } catch (e) {
      db.updateOrder(orderId, { status: 'failed', error: String(e && e.message || e) });
      await ctx.reply(`Error: ${e && e.message || e}`);
    } finally {
      // Guard each cleanup by orderId: a newer job may already have
      // started (e.g. user sent a new number while this order's OTP was
      // awaited) — never delete the NEW job's tracking entries.
      if (activeJobs.get(ctx.from.id) === orderId) activeJobs.delete(ctx.from.id);
      const rs = resendState.get(ctx.from.id);
      if (rs && rs.orderId === orderId) resendState.delete(ctx.from.id);
      const w = otpWaiters.get(ctx.from.id);
      if (w && w.orderId === orderId) { clearTimeout(w.timer); otpWaiters.delete(ctx.from.id); }
    }
  }

  // Shared start flow (2026-12-10 ~02:16 IST): used by the /start command
  // AND by the "▶️ Start" button at the top of the reply keyboard, so
  // tapping Start does exactly what /start does (join gate first, then
  // the welcome + ask for the number). The button tap has no start
  // payload, so no referral is recorded from it.
  async function handleStart(ctx) {
    const from = ctx.from || {};
    db.upsertUser({ telegram_id: from.id, username: from.username, first_name: from.first_name });
    // Blocked users (2026-12-10, admin panel): cannot use the bot at all.
    if (!isAdminUser(from.id) && db.isBlocked(from.id)) {
      await ctx.reply('You are blocked from using this bot. Please contact the admin.');
      return;
    }
    // Referral: /start ref_<referrerId> (from a shared referral link).
    // Record who referred this user (only once, never self-referral).
    const payload = (ctx.startPayload || '').trim();
    const refMatch = payload.match(/^ref_(\d+)$/);
    if (refMatch) db.setReferredBy(from.id, Number(refMatch[1]));
    // Channel-join gate FIRST (user 2026-12-10 ~01:50 IST): when a NEW user
    // comes, the join prompt is the first thing they see — before the
    // welcome message. Admin is exempt. gate_passed is set once the user
    // passes (verified joined, or tapped "I Joined" while the bot could
    // not verify yet). If the check cannot run (bot not admin yet) we still
    // SHOW the join prompt (the user asked for it first), and let them
    // through when they tap "I Joined".
    if (!isAdminUser(from.id)) {
      const u = db.getUser(from.id);
      if (!u || !u.gate_passed) {
        const status = await getJoinStatus(bot, from.id);
        if (status === null || status.missing.length) {
          const toShow = status === null ? getRequiredChannels() : status.missing;
          await ctx.reply(joinGateText(status), joinGateKeyboard(toShow));
          return;
        }
        // Verified: user already joined all 3 — mark passed.
        await markGatePassed(from.id);
      }
    }
    // /start par number khud fetch/start NAHI karna — user se number
    // maango, wo type/paste karega, tab kaam shuru hoga. Pehle bot saved
    // number se khud hi fill shuru kar deta tha, jisse user ka naya number
    // "already filling" bolke reject ho jata tha (wahi block lagta tha).
    await replyWithEmoji(
      ctx,
      t(userLang(ctx.from.id), 'welcome'),
      mainMenuKeyboard()
    );
  }
  bot.start(async (ctx) => { await handleStart(ctx); });
  // "🚀 Start" button (top of the reply keyboard): same as /start.
  bot.hears('🚀 Start', async (ctx) => { await handleStart(ctx); });
  bot.hears('▶️ Start', async (ctx) => { await handleStart(ctx); });

  // "I Joined" button: re-check the 3 channels; if all joined, mark the
  // gate passed and show the welcome + menu. If the check cannot run (bot
  // not admin yet), mark passed anyway — the user saw the prompt and tapped
  // "I Joined". If still missing some (verified), show which ones are left.
  // SMOOTHNESS (2026-12-10 ~02:13 IST): the join message is EDITED in
  // place instead of sending a new copy every time, so the chat does not
  // fill up with duplicate join prompts. When all 3 are joined, the join
  // message turns into a short confirmation and the welcome follows.
  bot.action('check_joined', async (ctx) => {
    await ctx.answerCbQuery();
    const from = ctx.from || {};
    if (!isAdminUser(from.id) && db.isBlocked(from.id)) {
      await ctx.reply('You are blocked from using this bot. Please contact the admin.');
      return;
    }
    const status = await getJoinStatus(bot, from.id);
    if (status !== null && status.missing.length) {
      try {
        await ctx.editMessageText(joinGateText(status), joinGateKeyboard(status.missing));
      } catch (_) {
        await ctx.reply(joinGateText(status), joinGateKeyboard(status.missing));
      }
      return;
    }
    // Passed (verified joined, or check unavailable). Mark it so /start
    // does not show the join prompt again.
    await markGatePassed(from.id);
    try {
      await ctx.editMessageText('✅ All channels joined! Welcome.', Markup.inlineKeyboard([]));
    } catch (_) { /* message may be gone — welcome still follows */ }
    await replyWithEmoji(
      ctx,
      t(userLang(ctx.from.id), 'welcome'),
      mainMenuKeyboard()
    );
  });

  // OTP Resend button (on the OTP-sent message): resolves the current OTP
  // waiter with the resend sentinel; the engine then calls the site's
  // resend-otp endpoint and waits for the new OTP. Limits: max 2 resends
  // per order, at least 60s apart. No extra point is charged for a resend.
  bot.action('resend_otp', async (ctx) => {
    if (!isAdminUser(ctx.from.id) && db.isBlocked(ctx.from.id)) {
      await ctx.answerCbQuery('You are blocked from using this bot.');
      return;
    }
    const waiter = otpWaiters.get(ctx.from.id);
    if (!waiter) { await ctx.answerCbQuery('No active OTP request.'); return; }
    const st = resendState.get(ctx.from.id) || { count: 0, lastAt: 0, orderId: waiter.orderId };
    if (st.count >= MAX_RESENDS_PER_ORDER) {
      await ctx.answerCbQuery('Resend limit reached. Please use the OTP sent to your phone.');
      return;
    }
    const waitMs = RESEND_MIN_GAP_MS - (Date.now() - st.lastAt);
    if (waitMs > 0) {
      await ctx.answerCbQuery(`Please wait ${Math.ceil(waitMs / 1000)}s before resending.`);
      return;
    }
    st.count += 1;
    st.lastAt = Date.now();
    resendState.set(ctx.from.id, st);
    clearTimeout(waiter.timer);
    otpWaiters.delete(ctx.from.id);
    waiter.resolve(RESEND_SENTINEL);
    await ctx.answerCbQuery('Resending OTP...');
  });

  // Menu buttons are a reply keyboard (see mainMenuKeyboard) — tapping one
  // sends its label as a text message, answered by the text handler below.
  // (The old inline-button actions were removed 2026-12-10 ~01:46 IST.)

  // /points: balance + referral link + how many people the user referred.
  // Language choice (2026-12-15): /language ya Wallet button se.
  async function showLanguage(ctx) {
    await ctx.reply(t(userLang(ctx.from.id), 'chooseLang'), Markup.inlineKeyboard([
      [{ text: '🇬🇧 English', callback_data: 'lang:en', style: 'primary' },
       { text: '🇮🇳 Hindi', callback_data: 'lang:hi', style: 'success' }],
    ]));
  }
  bot.command('language', async (ctx) => { await showLanguage(ctx); });
  bot.action('langmenu', async (ctx) => { await ctx.answerCbQuery().catch(() => {}); await showLanguage(ctx); });
  bot.action(/^lang:(en|hi)$/, async (ctx) => {
    const lang = ctx.match[1];
    db.getDb().prepare('UPDATE users SET language = ? WHERE telegram_id = ?').run(lang, ctx.from.id);
    await ctx.answerCbQuery().catch(() => {});
    await ctx.reply(t(lang, 'langSet'), mainMenuKeyboard());
  });
  bot.command('points', async (ctx) => {
    const from = ctx.from || {};
    const u = db.getUser(from.id);
    if (!u) return ctx.reply('Send /start first.');
    await ctx.reply(`${walletText(u, from.id)}\n\n${referText(u, from.id, ctx.botInfo && ctx.botInfo.username)}`, mainMenuKeyboard());
  });

  // License redeem (2026-12-16): /redeem KEY ya sirf /redeem (phir key
  // bhejo). Points turant judte hain, validity Wallet me dikhti hai.
  async function handleRedeem(ctx, rawKey) {
    const from = ctx.from || {};
    db.upsertUser({ telegram_id: from.id, username: from.username, first_name: from.first_name });
    const lang = userLang(from.id);
    const r = license.redeemLicense(from.id, rawKey);
    if (!r.ok) {
      const msg = r.reason === 'used' ? t(lang, 'redeemUsed')
        : r.reason === 'revoked' ? t(lang, 'redeemRevoked')
        : t(lang, 'redeemBad');
      await ctx.reply(msg, mainMenuKeyboard());
      return;
    }
    await ctx.reply(
      `✅ License lag gaya!\n\n🔑 Validity: ${r.days} din (till ${r.untilDate})\n🪙 Points mile: +${r.points}\n💰 Balance: ${isAdminUser(from.id) ? 'Unlimited' : r.balance} points`,
      mainMenuKeyboard()
    );
  }
  bot.command('redeem', async (ctx) => {
    const from = ctx.from || {};
    if (!isAdminUser(from.id) && db.isBlocked(from.id)) {
      await ctx.reply(t(userLang(from.id), 'blocked'));
      return;
    }
    const key = (ctx.message.text.split(/\s+/)[1] || '').trim();
    if (!key) {
      redeemWaiters.add(from.id);
      await ctx.reply(t(userLang(from.id), 'redeemAsk'), mainMenuKeyboard());
      return;
    }
    await handleRedeem(ctx, key);
  });

  // Daily bonus: +1 point per day (Asia/Kolkata date). One claim per day.
  async function claimDailyBonus(ctx) {
    const from = ctx.from || {};
    const u = db.getUser(from.id);
    if (!u) return ctx.reply('Send /start first.', mainMenuKeyboard());
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    if (u.last_daily === today) {
      await ctx.reply(`You already claimed your daily bonus today (streak: ${u.daily_streak || 1} day${(u.daily_streak || 1) > 1 ? 's' : ''}). Come back tomorrow for more. Your balance: ${isAdminUser(from.id) ? 'Unlimited' : (u.points || 0)} points.`, mainMenuKeyboard());
      return;
    }
    // Streak (2026-12-15): consecutive days earn more, up to +5/day.
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const streak = u.last_daily === yesterday ? (u.daily_streak || 0) + 1 : 1;
    const bonus = Math.min(streak, 5) * DAILY_BONUS_POINTS;
    db.getDb().prepare('UPDATE users SET last_daily = ?, daily_streak = ? WHERE telegram_id = ?').run(today, streak, from.id);
    if (!isAdminUser(from.id)) db.addPoints(from.id, bonus);
    const balance = isAdminUser(from.id) ? 'Unlimited' : String(db.getPoints(from.id));
    await ctx.reply(`🎁 Daily bonus claimed! +${bonus} point${bonus > 1 ? 's' : ''} (🔥 ${streak}-day streak).\nYour balance: ${balance} points. Come back tomorrow — longer streak, bigger bonus (up to +5)!`, mainMenuKeyboard());
  }
  bot.command('daily', claimDailyBonus);

  // Winners (2026-12-15): real recent winners from the site (name, masked
  // mobile, city, win type, date) via the engine's cached proxy fetch.
  async function showWinners(ctx) {
    const loading = await ctx.reply('🏆 Loading winners...').catch(() => null);
    let list = null;
    try { list = await getWinnersList(); } catch (_) { list = null; }
    let text;
    if (!list || !list.length) {
      text = '🏆 Winners\n\nWinners list is not available right now. Please try again in a few minutes.';
    } else {
      const lines = ['🏆 Recent Winners', ''];
      list.slice(0, 10).forEach((w, i) => {
        const winType = String(w.win_type || '').trim();
        const label = winType ? winType.charAt(0).toUpperCase() + winType.slice(1) : 'Win';
        lines.push(`${i + 1}. ${w.name || 'Winner'} (${w.city || ''}) — ${label}`);
        lines.push(`   📱 ${w.mobile || ''}  •  📅 ${w.date || ''}`);
      });
      lines.push('');
      lines.push('➡️ Fill the form and your name could be next! ⚡');
      text = lines.join('\n');
    }
    if (loading) {
      await ctx.telegram.editMessageText(ctx.chat.id, loading.message_id, undefined, text).catch(async () => {
        await ctx.reply(text, mainMenuKeyboard());
      });
    } else {
      await ctx.reply(text, mainMenuKeyboard());
    }
  }
  bot.command('winners', showWinners);

  // Result re-view (2026-12-15): My Stats order buttons resend the stored
  // result text + screenshot. Own orders only (admin can view any).
  bot.action('leaderboard', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    await showLeaderboard(ctx);
  });
  bot.action(/^vieworder:(\d+)$/, async (ctx) => {
    const orderId = Number(ctx.match[1]);
    await ctx.answerCbQuery().catch(() => {});
    const o = db.getOrder(orderId);
    if (!o || (o.user_telegram_id !== ctx.from.id && !isAdminUser(ctx.from.id))) {
      await ctx.reply('Order not found.');
      return;
    }
    await ctx.reply(`🧾 Order #${o.id} — ${o.status}${o.win === 1 ? ' 🏆 WIN' : ''}\n\n${o.result_text || 'No result text stored for this order.'}`);
    if (o.screenshot_path) {
      await ctx.replyWithPhoto({ source: o.screenshot_path }, { caption: `Order #${o.id} — result screenshot` }).catch(() => {});
    }
  });

  // Leaderboard: top 10 users by referrals.
  async function showLeaderboard(ctx) {
    const rows = db.getDb().prepare(
      `SELECT telegram_id, username, first_name, referrals_count FROM users
       WHERE referrals_count > 0 ORDER BY referrals_count DESC, telegram_id ASC LIMIT 10`
    ).all();
    if (!rows.length) {
      await ctx.reply('🏆 Leaderboard\n\nNo referrals yet. Be the first — share your referral link from "🤝 Refer & Earn"!', mainMenuKeyboard());
      return;
    }
    const lines = rows.map((r, i) => {
      const name = r.first_name || r.username || `User ${r.telegram_id}`;
      return `${i + 1}. ${name} — ${r.referrals_count} referrals`;
    });
    await ctx.reply(`🏆 Leaderboard — Top Referrers\n\n${lines.join('\n')}`, mainMenuKeyboard());
  }
  bot.command('leaderboard', showLeaderboard);

  bot.command('myorders', async (ctx) => {
    const rows = db.getDb().prepare(
      `SELECT o.*, f.name AS form_name FROM orders o JOIN forms f ON f.id = o.form_id
       WHERE o.user_telegram_id = ? ORDER BY o.id DESC LIMIT 10`
    ).all(ctx.from.id);
    if (!rows.length) return ctx.reply('No orders yet.');
    const lines = rows.map((o) => `#${o.id} ${o.form_name} — ${o.status}`);
    await ctx.reply(lines.join('\n'));
  });

  // (No form list in single-form mode — the old form:(\d+) action handler was
  // removed; startSingleForm -> startFill runs the one active form directly.)

  // OTP reply handler: a 6-digit message while an OTP is awaited.
  bot.on('text', async (ctx, next) => {
    const text = (ctx.message.text || '').trim();
    // Custom-emoji extractor (2026-12-10): the reference bot uses Telegram
    // Premium ANIMATED custom emoji (they move), not plain Unicode emoji.
    // To use the same ones, forward a message from that bot here — this
    // reads its message entities and replies with the custom_emoji_id
    // values, which are public identifiers (not secrets). Only the admin
    // can use this.
    const fwd = ctx.message.forward_from_chat || ctx.message.forward_from;
    if (fwd && isAdminUser(ctx.from.id)) {
      const ents = ctx.message.entities || [];
      const found = ents.filter((e) => e.type === 'custom_emoji' && e.custom_emoji_id);
      if (found.length) {
        const lines = found.map((e) => {
          const ch = text.slice(e.offset, e.offset + e.length) || '?';
          return `${ch} -> ${e.custom_emoji_id}`;
        });
        console.log(`[bot] custom emoji extracted: ${JSON.stringify(found.map((e) => ({ ch: text.slice(e.offset, e.offset + e.length), id: e.custom_emoji_id })))}`);
        await ctx.reply(`Custom emoji found (${found.length}):\n${lines.join('\n')}`, mainMenuKeyboard());
      } else {
        await ctx.reply('No custom emoji in that message — forward the result message from the other bot (the one with the moving icons).', mainMenuKeyboard());
      }
      return;
    }
    // Blocked users (2026-12-10, admin panel): cannot use the bot at all.
    if (!isAdminUser(ctx.from.id) && db.isBlocked(ctx.from.id)) {
      await ctx.reply('You are blocked from using this bot. Please contact the admin.');
      return;
    }
    // License key input: user ne /redeem kiya tha, ab key bhej raha hai.
    // Menu button tap kare to waiter saaf karke aage badho.
    if (redeemWaiters.has(ctx.from.id)) {
      redeemWaiters.delete(ctx.from.id);
      if (!/^(🚀|💰|🎁|🤝|🏆|⚙️)/.test(text)) {
        await handleRedeem(ctx, text);
        return;
      }
    }
    // Reply-keyboard menu buttons (their tap sends the label as text).
    if (text === '💰 Wallet' || text === '📊 My Stats' || text === '📋 My Orders') {
      const u = db.getUser(ctx.from.id) || { points: 0, referrals_count: 0 };
      const my = db.getDb().prepare(
        `SELECT COUNT(*) c, SUM(CASE WHEN win = 1 THEN 1 ELSE 0 END) w FROM orders WHERE user_telegram_id = ? AND status = 'success'`
      ).get(ctx.from.id);
      const site = db.getScoreStats();
      const rows = db.getDb().prepare(
        `SELECT o.*, f.name AS form_name FROM orders o JOIN forms f ON f.id = o.form_id
         WHERE o.user_telegram_id = ? ORDER BY o.id DESC LIMIT 5`
      ).all(ctx.from.id);
      const lines = [
        walletText(u, ctx.from.id),
        '',
        `✅ My Forms: ${my.c || 0}  •  🏆 My Wins: ${my.w || 0}`,
        `🌍 All Users: ${site.wins} Wins / ${site.claims} Claims`,
      ];
      if (rows.length) {
        lines.push('');
        lines.push('Recent orders (tap to view result again):');
        for (const o of rows) lines.push(`#${o.id} — ${o.status}${o.win === 1 ? ' 🏆' : ''}`);
        const viewKb = Markup.inlineKeyboard([
          ...rows.map((o) => [Markup.button.callback(`👁 View #${o.id} result`, `vieworder:${o.id}`)]),
          [{ text: '🌐 Language / Bhasha', callback_data: 'langmenu', style: 'primary' }],
        ]);
        await ctx.reply(lines.join('\n'), viewKb);
      } else {
        lines.push('');
        lines.push('No orders yet.');
        await ctx.reply(lines.join('\n'), Markup.inlineKeyboard([
          [{ text: '🌐 Language / Bhasha', callback_data: 'langmenu', style: 'primary' }],
        ]));
      }
      return;
    }
    if (text === '🤝 Refer & Earn' || text === '👥 Refer and Earn') {
      const u = db.getUser(ctx.from.id) || { points: 0, referrals_count: 0 };
      await ctx.reply(referText(u, ctx.from.id, ctx.botInfo && ctx.botInfo.username), Markup.inlineKeyboard([
        [{ text: '🥇 Leaderboard', callback_data: 'leaderboard', style: 'primary' }],
      ]));
      return;
    }
    if (text === '🏆 Winners') {
      await showWinners(ctx);
      return;
    }
    if (text === '🥇 Leaderboard') {
      await showLeaderboard(ctx);
      return;
    }
    if (text === '🎁 Daily Bonus') {
      await claimDailyBonus(ctx);
      return;
    }
    if (text === '🏆 Leaderboard') {
      await showLeaderboard(ctx);
      return;
    }
    // "⚙️ Set Proxy" (2026-12-10): every user can set their OWN proxy.
    // It is used ONLY for that user's own requests — never for any other
    // user, never shared. This is stated clearly in the message below.
    // BULK: the user can paste MANY proxies at once (one per line) and
    // the bot rotates their jobs across them.
    if (text === '⚙️ Set Proxy' || text === 'Set Proxy') {
      const u = db.getUser(ctx.from.id);
      const list = userProxy.getUserProxyList(ctx.from.id);
      const curLines = list.length
        ? list.map((p, i) => `${i + 1}. ${userProxy.maskProxyForLog(p)}`).join('\n')
        : null;
      const lines = [
        '⚙️ Set Proxy',
        '',
        list.length ? `Your proxies (${list.length}):\n${curLines}` : 'Your proxy: not set (using the shared pool).',
        '',
        'Send your proxy (or MANY proxies at once — one per line):',
        'host:port  OR  host:port:username:password',
        'Example: 1.2.3.4:8080  or  gw.example.com:443:user:pass',
        '',
        '🔒 Your proxies will ONLY be used for YOUR requests. They will never be used for any other user. Your jobs rotate across your proxies.',
        '',
        'To remove ONE proxy, send: remove 1  (or remove 2, remove 3...)',
        'To remove ALL your proxies, send: remove',
      ];
      proxyWaiters.add(ctx.from.id);
      await ctx.reply(lines.join('\n'), mainMenuKeyboard());
      return;
    }
    // Proxy input: the user tapped "Set Proxy" and is now sending their
    // proxy (or "remove" to clear it). Handle it before the OTP / number
    // logic below, so a proxy line is never misread as a phone number.
    // BULK: the user may paste MANY proxies at once (one per line).
    if (proxyWaiters.has(ctx.from.id)) {
      const low = text.toLowerCase();
      if (low === 'remove' || low === 'clear' || low === 'none' || low === 'delete') {
        proxyWaiters.delete(ctx.from.id);
        db.setUserProxy(ctx.from.id, null);
        userProxy.removeUserProxy(ctx.from.id);
        await ctx.reply('All your proxies have been removed. Your requests will now use the shared pool.', mainMenuKeyboard());
        return;
      }
      // "remove N" (2026-12-10): remove just ONE proxy by its number in
      // the list above (1-based). "remove" alone still removes them all.
      const rmMatch = low.match(/^remove\s+(\d+)$/);
      if (rmMatch) {
        const list = userProxy.getUserProxyList(ctx.from.id);
        const idx = parseInt(rmMatch[1], 10) - 1;
        if (idx < 0 || idx >= list.length) {
          await ctx.reply(`No proxy #${rmMatch[1]}. You have ${list.length} prox${list.length === 1 ? 'y' : 'ies'}.`, mainMenuKeyboard());
          return;
        }
        const target = list[idx];
        const remaining = list.filter((_, i) => i !== idx);
        db.setUserProxy(ctx.from.id, remaining.length ? remaining.join('\n') : null);
        userProxy.removeUserProxy(ctx.from.id, target);
        proxyWaiters.delete(ctx.from.id);
        await ctx.reply(`Proxy #${rmMatch[1]} removed (${userProxy.maskProxyForLog(target)}). ${remaining.length} left.`, mainMenuKeyboard());
        return;
      }
      const bulk = userProxy.parseBulkProxies(text);
      if (bulk.valid.length === 0) {
        await ctx.reply('That proxy format is not valid. Send it as:\nhost:port  OR  host:port:username:password\nOne per line for many proxies.\nExample: 1.2.3.4:8080', mainMenuKeyboard());
        return;
      }
      await ctx.reply(`Testing ${bulk.valid.length} prox${bulk.valid.length === 1 ? 'y' : 'ies'} against the site, please wait...`);
      // Test all of them (in parallel, max 5 at a time to stay fast).
      const results = [];
      for (let i = 0; i < bulk.valid.length; i += 5) {
        const chunk = bulk.valid.slice(i, i + 5);
        const chunkRes = await Promise.all(chunk.map(async (v) => {
          const t = await userProxy.testUserProxy(v.parsed);
          return { raw: v.raw, ok: t.ok, error: t.error };
        }));
        results.push(...chunkRes);
      }
      const working = results.filter((r) => r.ok);
      const failed = results.filter((r) => !r.ok);
      if (working.length === 0) {
        await ctx.reply(`None of your proxies worked: ${failed[0] ? failed[0].error : 'unknown error'}\nPlease check them and send working proxies, or send "remove" to cancel.`, mainMenuKeyboard());
        return;
      }
      proxyWaiters.delete(ctx.from.id);
      // Save the working proxies (one per line) and start an instance
      // for each. New proxies REPLACE the old list (a fresh paste is a
      // fresh list); the user can send "remove" first if they want to
      // keep the old ones, but replace is the clear, simple rule.
      const saved = working.map((w) => w.raw).join('\n');
      db.setUserProxy(ctx.from.id, saved);
      let started = 0;
      for (const w of working) {
        const port = userProxy.ensureUserProxy(ctx.from.id, w.raw);
        if (port) started++;
      }
      if (started === 0) {
        await ctx.reply('Your proxies work, but they could not be started for your requests. Please try again later.', mainMenuKeyboard());
        return;
      }
      const lines = [
        `✅ ${working.length} prox${working.length === 1 ? 'y' : 'ies'} set:`,
        ...working.map((w) => `• ${userProxy.maskProxyForLog(w.raw)}`),
      ];
      if (failed.length) lines.push('', `⚠️ ${failed.length} did not work and were skipped.`);
      if (bulk.invalid.length) lines.push(`⚠️ ${bulk.invalid.length} line(s) had a bad format and were skipped.`);
      lines.push('', '🔒 They will ONLY be used for YOUR requests. They will never be used for any other user. Your jobs rotate across your proxies.');
      await ctx.reply(lines.join('\n'), mainMenuKeyboard());
      return;
    }
    // Auto Create ka flow (setup/account/manual/bulk/stock) chal raha
    // ho to number/OTP Form Fill ko kabhi na jaye (2026-12-18 fix):
    // chal raha flow hi jawab lega, yahan sirf rukne ko bolo.
    if (isCreateFlowActive(ctx.from.id) && /^[+\d][\d\s-]{3,}$/.test(text)) {
      await ctx.reply('⏳ Auto Create ka kaam chal raha hai — bot ke sawal ka jawab wahi bhejo, Form Fill chalu nahi hoga.');
      return;
    }
    const waiter = otpWaiters.get(ctx.from.id);
    if (waiter && /^\d{4,8}$/.test(text)) {
      clearTimeout(waiter.timer);
      otpWaiters.delete(ctx.from.id);
      waiter.resolve(text);
      await ctx.reply('OTP received, submitting it on the site...');
      return;
    }
    // A 6-digit OTP with NO waiter: the wait was lost (bot restarted, or
    // the 5-minute OTP window expired) so the code cannot be accepted.
    // Say so clearly instead of the confusing "That number looks wrong"
    // (the code IS a valid 6-digit OTP — there is just no order waiting
    // for it anymore). If they have a recent waiting_otp order, mark it
    // failed so it does not linger.
    if (!waiter && /^\d{6}$/.test(text)) {
      const recent = db.getDb().prepare(
        "SELECT id FROM orders WHERE user_telegram_id = ? AND status = 'waiting_otp' ORDER BY id DESC LIMIT 1"
      ).get(ctx.from.id);
      if (recent) {
        db.updateOrder(recent.id, { status: 'failed', result_text: 'OTP not received — order interrupted. Please try again.' });
        await ctx.reply('That order was interrupted. Please send your 10-digit mobile number again to start a new form.');
      } else {
        await ctx.reply('No OTP is being waited for right now. Please send your 10-digit mobile number to start a form.');
      }
      return;
    }
    // Number accept karo: 10 digit, +91 ke saath 12 digit, ya 0 ke saath
    // 11 digit — sabme aakhri 10 digit hi number hai. Pehle regex sirf
    // exactly 10 digit maangta tha, isliye +91 wala number chup-chaap
    // ignore ho jata tha (user ko lagta tha number accept hi nahi hua).
    // Galat format bheje to chup-chaap ignore NAHI karna — user ko batao.
    const digits = text.replace(/\D/g, '');
    let phone = null;
    if (/^\d{10}$/.test(digits)) phone = digits;
    else if (/^91\d{10}$/.test(digits)) phone = digits.slice(-10);
    else if (/^0\d{10}$/.test(digits)) phone = digits.slice(-10);
    // Country check (2026-12-10): the form only accepts Indian numbers.
    // If the number carries a foreign country code, name the country and
    // ask for an Indian number — do not start a job (and do not charge a
    // point). This does NOT cancel an in-progress OTP wait.
    if (!phone && /^\d{6,15}$/.test(digits)) {
      const country = detectCountry(digits);
      if (country && country.code !== '91') {
        await ctx.reply(`This number is from ${country.name} (+${country.code}). This form only works with Indian numbers. Please send an Indian 10-digit mobile number.`);
        return;
      }
      if (!waiter) {
        await ctx.reply('That number looks wrong — please send a valid 10-digit mobile number (like 9876543210, or with +91).');
      }
      return;
    }
    // A new number while an OTP is still awaited for a previous order:
    // cancel the old OTP wait and start the new number. Never silently
    // ignore a valid number (2026-12-10: users sent a new number and got
    // NO reply at all because the old OTP waiter blocked it — "OTP nhi
    // bhej rha"). Resolving the old waiter with null lets its engine job
    // end cleanly (otp_missing); the guarded finally-block cleanup above
    // will not touch the new job's entries.
    if (waiter && phone) {
      clearTimeout(waiter.timer);
      otpWaiters.delete(ctx.from.id);
      waiter.resolve(null);
      activeJobs.delete(ctx.from.id);
      resendState.delete(ctx.from.id);
      if (waiter.orderId) db.updateOrder(waiter.orderId, { status: 'failed', result_text: 'OTP not entered — user started a new number.' });
      await ctx.reply('Previous order cancelled. Starting with the new number...');
    }
    if (phone) {
      // Mobile validation (2026-12-10 fix): the site's register form
      // only accepts Indian mobiles starting with 6, 7, 8 or 9
      // (Yup /^[6789][0-9]{9}$/). Reject anything else BEFORE starting a
      // job — otherwise the bot burns 1 point + a SolveGate solve and the
      // site rejects it anyway.
      if (!/^[6789]\d{9}$/.test(phone)) {
        await ctx.reply('That mobile number is not valid — Indian mobile numbers start with 6, 7, 8 or 9. Please send a valid 10-digit mobile number.');
        return;
      }
      // 3-per-day cap (2026-12-10 fix): the site's T&Cs allow max 3
      // registrations per day per mobile number, and the cap appears to
      // count ATTEMPTS (not just successes). Refuse a 4th attempt in a
      // rolling 24h window instead of burning a point + a SolveGate solve
      // on a doomed retry.
      const attempts24h = db.countPhoneAttemptsLast24h(phone);
      if (attempts24h >= 3) {
        await ctx.reply('This number has already been used 3 times in the last 24 hours — the site allows max 3 registrations per day per number. Please try tomorrow or use another number.');
        return;
      }
      const from = ctx.from || {};
      db.upsertUser({ telegram_id: from.id, username: from.username, first_name: from.first_name, phone });
      // Channel-join gate (also checked here, in case the user skips /start
      // and sends a number directly). If the user has not passed the gate,
      // the join prompt comes first. Admin is exempt.
      if (!isAdminUser(from.id)) {
        const u = db.getUser(from.id);
        if (!u || !u.gate_passed) {
          const status = await getJoinStatus(bot, from.id);
          if (status === null || status.missing.length) {
            const toShow = status === null ? getRequiredChannels() : status.missing;
            await ctx.reply(joinGateText(status), joinGateKeyboard(toShow));
            return;
          }
          await markGatePassed(from.id);
        }
      }
      // Form Fill mode OFF (2026-12-16): admin ne band kiya ho to form
      // run nahi hoga, button bhi menu me nahi dikhta. Admin exempt hai
      // taaki wo test kar sake.
      if (!isAdminUser(from.id) && !createSites.formFillOn()) {
        await ctx.reply('📝 Form Fill abhi band hai. Admin chalu karega tab button dikhega.', mainMenuKeyboard());
        return;
      }
      // License Required gate (2026-12-16): toggle ON ho aur valid
      // license na ho to run yahin rukta hai — point bhi nahi katta.
      // Toggle OFF (default) par kuch nahi rukta. Admin hamesha exempt.
      if (!isAdminUser(from.id)) {
        const lic = license.runBlocked(from.id);
        if (lic.blocked) {
          await ctx.reply(
            t(userLang(from.id), lic.reason === 'expired' ? 'licenseExpired' : 'licenseRequired'),
            mainMenuKeyboard()
          );
          return;
        }
      }
      // Per-user daily cap (2026-12-15): max 10 form fills per user per
      // day (admin exempt) — abuse protection for the points system.
      if (!isAdminUser(from.id) && db.countUserOrdersToday(from.id) >= 10) {
        await ctx.reply('You have reached today\'s limit of 10 form fills. Please come back tomorrow — your points are safe.');
        return;
      }
      // Points check (2026-12-10): 1 point = 1 form fill. Admin is exempt.
      // If the user has 0 points, do not start the job — tell them how to
      // earn points (referral) instead.
      if (!isAdminUser(from.id) && db.getPoints(from.id) < POINTS_PER_FORM) {
        await ctx.reply(
          `You have 0 points. 1 point = 1 form fill.\n\nShare your referral link to earn ${POINTS_PER_REFERRAL} points per referral:\n${referralLink(from.id, ctx.botInfo && ctx.botInfo.username)}\n\nWhen someone joins through your link and joins all the channels, you get ${POINTS_PER_REFERRAL} points.`
        );
        return;
      }
      // No "Number saved" reply — the job sends "Sending OTP..." itself.
      // Fire-and-forget through the job queue (max 5 concurrent): the
      // queue holds the job until a slot frees, so 100-500 users at once
      // do not crash the VM. runJobWithQueue handles its own errors.
      runJobWithQueue(ctx, phone, startSingleForm).catch((e) => console.log('[bot] fill job error:', (e && e.message) || e));
      return;
    }
    return next();
  });

  // Auto-join detection (smoothness, 2026-12-10): when a user joins one of
  // the 3 channels, Telegram sends the bot (admin there) a chat_member
  // update. If that user was waiting at the gate and has now joined all 3,
  // let them in automatically — no need to tap "I Joined". Only users who
  // already started the bot (in the DB, gate not passed yet) get the
  // welcome; random channel joiners are ignored.
  bot.on('chat_member', async (ctx) => {
    try {
      const upd = ctx.chatMember;
      if (!upd || !upd.chat) return;
      if (!getRequiredChannels().some((c) => c.id === upd.chat.id)) return;
      const newStatus = upd.new_chat_member && upd.new_chat_member.status;
      if (!['member', 'administrator', 'creator'].includes(newStatus)) return;
      const userId = upd.from && upd.from.id;
      if (!userId || isAdminUser(userId)) return;
      const u = db.getUser(userId);
      if (!u || u.gate_passed) return;
      const status = await getJoinStatus(bot, userId);
      if (!status || status.missing.length) return;
      await markGatePassed(userId);
      const autoWelcome = '✅ All channels joined! ' + t(userLang(userId), 'welcome');
      const autoEnts = customEmojiEntities(autoWelcome);
      const autoKb = mainMenuKeyboard();
      await bot.telegram.sendMessage(
        userId,
        autoWelcome,
        { reply_markup: autoKb.reply_markup, ...(autoEnts.length ? { entities: autoEnts } : {}) }
      );
      console.log(`[bot] auto-welcomed user ${userId} after channel join.`);
    } catch (e) {
      console.log('[bot] chat_member handler error:', (e && e.message) || e);
    }
  });

  // allowedUpdates includes chat_member so the auto-join detection above
  // receives channel join/leave events (bot must be admin in the channels).
  // Retry launch forever (2026-12-10): a transient network/TLS failure at
  // startup (e.g. egress proxy dropping the TLS handshake to api.telegram.org)
  // used to leave the process running with a DEAD bot — the service looked
  // "active" but never polled. Now it retries every 10s until it connects.
  // Polling gire to khud dobara judo (2026-12-18): backoff 5s -> 60s cap,
  // judte hi backoff reset. Ek samay par ek hi launch koshish.
  let launchDelayMs = Number(process.env.BOT_LAUNCH_RETRY_MS) || 5000;
  let launching = false;
  const launchBot = () => {
    if (launching) return;
    launching = true;
    bot.launch(
      { allowedUpdates: ['message', 'callback_query', 'chat_member'] },
      () => {
        launchDelayMs = Number(process.env.BOT_LAUNCH_RETRY_MS) || 5000;
        console.log('[bot] Telegram bot started (polling chalu).');
      }
    ).then(() => {
      launching = false;
      console.log('[bot] polling band hua (stop manga gaya).');
    }).catch((e) => {
      launching = false;
      console.log(`[bot] polling band (${scrubBotError(e)}) — ${Math.round(launchDelayMs / 1000)}s me dobara jud raha hoon`);
      setTimeout(launchBot, launchDelayMs);
      launchDelayMs = Math.min(launchDelayMs * 2, 60000);
    });
  };
  // Backfill win flags for old successful orders (one-time, idempotent)
  // so the Score line has real history from the first professional message.
  try { db.backfillWins(); } catch (_) {}
  launchBot();
  return bot;
}

// Clone bots (2026-12-15): admin panel se dusra token dalo, wahi bot
// dusre naam se bhi chalega. Tokens config CLONE_BOTS me save hote hain,
// restart par khud chalu ho jate hain.
const cloneBots = new Map(); // username -> bot
function savedClones() {
  try { return JSON.parse(config.get('CLONE_BOTS') || '[]'); } catch (_) { return []; }
}
function saveClones(list) { config.set('CLONE_BOTS', JSON.stringify(list)); }
async function startClone(token) {
  const { Telegram } = require('telegraf');
  const me = await new Telegram(token, telegramOpts()).getMe();
  if (cloneBots.has(me.username)) return me.username;
  const bot = createBot(token);
  cloneBots.set(me.username, bot);
  const list = savedClones().filter((c) => c.username !== me.username);
  list.push({ token, username: me.username });
  saveClones(list);
  console.log(`[bot] clone bot started: @${me.username}`);
  return me.username;
}
async function stopClone(username) {
  const bot = cloneBots.get(username);
  if (bot) { try { bot.stop('clone removed'); } catch (_) {} cloneBots.delete(username); }
  saveClones(savedClones().filter((c) => c.username !== username));
  console.log(`[bot] clone bot stopped: @${username}`);
}
function listClones() { return [...cloneBots.keys()]; }

let botStarted = false;
let mainBot = null;
function startBot() {
  if (botStarted) return mainBot;
  const token = config.get('BOT_TOKEN');
  if (!token) {
    console.log('[bot] BOT_TOKEN not configured — waiting for setup wizard.');
    return null;
  }
  botStarted = true;
  mainBot = createBot(token);
  require('../src/clones').register({ startClone, stopClone, listClones, restartMainBot });
  for (const c of savedClones()) {
    startClone(c.token).catch((e) => console.log(`[bot] clone @${c.username} start failed: ${e.message}`));
  }
  return mainBot;
}

// Web admin panel se bot token change (2026-12-16): purana main bot band
// karke naye token se live chalu karo. Token pehle hi getMe se verify ho
// chuka hota hai (admin/index.js). Clone bots par koi asar nahi.
async function restartMainBot(newToken) {
  if (!botStarted) {
    // Bot abhi chalu hi nahi tha (setup pending) — config me token set ho
    // chuka hai, seedha start kar do.
    const bot = startBot();
    if (!bot) throw new Error('bot start nahi hua');
    return true;
  }
  const old = mainBot;
  mainBot = null;
  if (old) {
    try { old.stop('bot token changed from web panel'); } catch (_) {}
  }
  // Purani polling band hone ka chhota sa waqt do, phir naya bot chalu.
  await new Promise((r) => setTimeout(r, 500));
  mainBot = createBot(newToken);
  console.log('[bot] main bot restarted with new token (web panel)');
  return true;
}

module.exports = { startBot, restartMainBot, createBot, mainMenuKeyboard };
