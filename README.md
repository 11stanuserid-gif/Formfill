# FormFill Bot

Telegram bot jo **ek form** ko bhar deta hai — real browser (Playwright +
Chromium) mein. **SINGLE-FORM mode:** bot sirf ek hi form ke liye hai (admin
ek hi form active rakhta hai). Admin panel **bot ke andar hi** hai (secret
command se khulta hai), form wahi se manage hota hai, bot random naam se form
bharta hai, captcha khud solve karta hai, site ka OTP user se lekar submit
karta hai, aur result (confirmation text + screenshot) seedha Telegram chat
mein paste kar deta hai.

> **Payment abhi is build mein nahi hai.** User ne bola: "Abhi payment nhi
> rakhna" — pehle form fill + OTP + result flow kaam kare, payment baad mein
> add hoga. Isliye orders mein sirf filled/failed status, result text aur
> screenshot track hota hai — koi price, paid/pending ya revenue nahi.

## Flow

1. **Admin** bot ke andar secret command se THE ONE form add karta hai: form name, form site URL, OTP Request endpoint URL, OTP Verify endpoint URL.
2. **User** Telegram bot kholta hai (`/start`), apna 10-digit mobile number **TEXT mein type/paste** karta hai — koi contact-share button nahi hai, number chat mein likhna padta hai.
3. **Bot** single active form ko seedha bharna shuru karta hai — koi form list nahi dikhti. Names database se ek **random naam**, email configured email API se (ya fallback generated address).
4. **Captcha** aaye to bot khud solve karta hai (2Captcha-compatible service).
5. Form ki site **OTP** user ke mobile pe bhejti hai — agar form mein OTP Request endpoint set hai to bot pehle usko POST `{phone}` karke OTP trigger karta hai. Bot rukta hai, user se Telegram pe OTP maangta hai, user OTP bhejta hai, phir bot use submit karta hai — agar OTP Verify endpoint set hai to POST `{phone, otp}` se verify karta hai, warna OTP ko site ke OTP wale box mein type karke submit karta hai.
6. **Result** (confirmation text/number + screenshot) bot seedha Telegram chat mein bhej deta hai.

> **Single-form note:** forms table mein sirf ek real form hona chahiye. Agar
> ek se zyada forms active hain to bot sabse recent active form bharta hai
> (aur log mein note karta hai) — admin ko ek hi form active rakhna chahiye.
> Koi form active na ho to bot batata hai: "Abhi koi form active nahi hai."

## Setup

### 1. Telegram bot banao (@BotFather)

1. Telegram mein **@BotFather** kholo.
2. `/newbot` bhejo, bot ka naam aur username do.
3. BotFather jo **token** dega, use `.env` mein `BOT_TOKEN=` mein daalo.

### 2. Install aur run

```bash
cd ~/workspace/formfill-bot
cp .env.example .env
# .env mein BOT_TOKEN aur ADMIN_PASSWORD bharo
npm install --ignore-scripts      # Chromium download NAHI hota (halka install)
npm run seed                      # ~2000 Indian names database mein daalo
npm start
```

**Browser Mode (Chromium):** fresh install par mode **API** rehta hai —
Chromium is machine par install hi nahi hota, alag server se **API key +
base URL** se chalta hai (admin panel 🔑 Keys me dalo, Test Connection se
check karo). Isse bot chhote device (phone/Termux, chhota VPS) par bhi
chal sakta hai. Bina Chromium API set kiye sirf Arkose proxy route chalega.

Local Chromium chahiye to mode **Local** karo aur pehle download karo:

```bash
npx playwright install chromium   # sirf local mode ke liye
```

- Admin panel: `http://127.0.0.1:3101` (ya `ADMIN_PORT` jo `.env` mein ho).
  Login: `ADMIN_PASSWORD` se. Ye web panel ab **secondary/backup** hai —
  roz ka kaam bot ke andar wale admin se hota hai (neeche dekho).
- Telegram bot: `BOT_TOKEN` set ho to bot start hota hai. Token na ho to bot
  start nahi hota — sirf ek clear warning log hota hai aur admin panel
  chalta rehta hai (crash nahi hota).

### 3. Admin panel public karna (opentunnel)

Is VM par pehle se opentunnel use hota hai. Admin panel ko public karne ke
liye usi pattern se ek tunnel banao, jaise:

```bash
opentunnel --profile default serve
# ya apne existing tunnel profile mein ek naya hostname map karo
```

Tunnel dobara configure mat karo — jo setup pehle se chal raha hai, usi mein
admin panel ka port (3101) add karo. Admin panel password se protected hai;
kabhi bina password ke public mat karo.

## In-bot admin (Telegram) — primary admin panel

Admin panel **bot ke andar hi** hai. Koi alag website kholne ki zaroorat nahi.

- **Secret command:** `/admin8779738275admin` — ye command sirf admin ko pata
  hai, bot ke menu ya help mein kahin nahi dikhti.
- **Sirf admin ke liye:** command sirf us Telegram user ID ke liye kaam karti
  hai jo `ADMIN_TELEGRAM_ID` mein hai (default `6769498003`). Koi aur user ye
  command bheje ya admin wale buttons dabaye to bot **koi reply nahi deta** —
  bilkul chup rehta hai, taaki command secret rahe.
- **Menu mein ye sab hai:**
  - 📋 **Forms** — saare forms list (naam, URL, OTP Request/Verify URLs,
    active/inactive); form kholo to activate/deactivate ya delete (delete se
    pehle confirm poochta hai). ➕ Add Form: bot poochta hai naam → form URL →
    OTP Request endpoint URL (ya `skip`) → OTP Verify endpoint URL (ya `skip`).
  - 🧾 **Orders** — recent 10 orders (id, form, user, status, result snippet).
  - 👥 **Users** — total users + recent 10 users (Telegram ID, username, phone).
  - 📛 **Names** — database mein total stored names (har form ke liye inme se
    ek random naam chuna jata hai).
  - 📊 **Stats** — forms, orders (success/failed/pending), success rate,
    users, names.
- Admin ki ID badalni ho to `.env` mein `ADMIN_TELEGRAM_ID` badlo aur bot
  restart karo. Web admin panel backup ke liye waise hi chalta rehta hai.

## 🎫 License System

Bot bechne ke liye license keys:

- **Admin key banata hai** — Telegram `/admin` → 🎫 License → ➕ Nayi Key
  Banao, phir bhejo `<din> <points>` (jaise `30 100` = 30 din validity,
  100 points). Website panel ke 🎫 License tab se bhi banti hai.
- **User key lagata hai** — bot me `/redeem FF-XXXX-XXXX-XXXX` bheje.
  Points turant jud jate hain, license ki expiry 💰 Wallet me dikhti hai.
  Har key sirf **ek baar** chalti hai.
- **Keys List** (Telegram + website dono) — kaunsi key unused hai, kaunsi
  kisne kab use ki, kab expire hogi. **Revoke** se key band ho jati hai;
  use hui key revoke karne par us user ka license bhi khatm ho jata hai
  (points nahi katte).
- **License Required toggle** (default **OFF**) — OFF par sab bina license
  chala sakte hain. ON karne par bina valid license wale user ka run
  rukega aur use license lene ka message milega. Admin hamesha exempt hai.
  License expire hone par points nahi katte — nayi key lagate hi bot
  phir chal padta hai.

## 🆕 Auto Create Account (do mode, ek bot)

User panel me do mode hain — **📝 Form Fill** (purana) aur
**🆕 Auto Create Account** (naya). Admin panel me dono ke alag ON/OFF
toggle hain (`/admin` → 🆕 Auto Create, ya website ka 🆕 Auto Create tab).
Jo mode OFF hai uska button user ko bilkul nahi dikhta. Default:
Form Fill **ON**, Auto Create **OFF**.

- **Site setup (sirf admin, ek martaba per site)** — `/admin` →
  🆕 Auto Create → ➕ Nayi Site Setup → site ka naam aur signup link do.
  Bot page khol kar khud dekhta hai kya manga ja raha hai, ek-ek karke
  admin se mangta hai (naam/DOB/username/password par `auto` bhejo to bot
  khud banayega), aur kaunsa button dabana hai admin chunta hai. Setup
  pura hote hi poora flow site ke naam se save ho jata hai.
- **⚡ HTTP-first setup** — setup me bot pehle proxy se seedha page ka
  HTML laakar form padhta hai (browser ke bade script jawab tunnel par
  kat sakte hain). Form mil jaye to wahi sawaal poochh kar seedha submit
  karke setup pura karta hai; form na mile (SPA/JS site) ya submit saaf
  reject ho to browser wala purana rasta chalega. Dono raaste proxy-only
  hain (direct kabhi nahi), har koshish naya proxy, US main aur
  Telangana backup. Ek-step form par replay bhi seedha submit hota hai
  (hidden/CSRF ho to pehle page taaza, na ho to ek hi request), isliye
  halki site + tez proxy line par account 5–7 second me ban sakta hai;
  OTP/multi-step/SPA site par browser raasta lagega, wahan zyada samay
  lagega.
- **Uske baad replay** — user 🆕 Auto Create Account dabata hai, bot wahi
  flow bina poochhe dohrata hai: naam/DOB/username/password khud banata
  hai. Sirf jo har baar naya chahiye (mobile, file, image-grid challenge)
  wahi manga jata hai. Account banne par username/email/password user ko
  milta hai (password DB me save nahi hota), **1 point** kat-ta hai
  (admin exempt), license wala niyam dono mode par lagta hai. Admin ko
  🧾 Hisaab me dikhta hai kisne kab kaunsi site par account banaya.
- **📧 Email API** — `/admin` → 🆕 Auto Create → 📧 Email API (website tab
  se bhi): apni Email API ka **base URL + API key** dalo. Email bot API se
  khud lega aur us par aaya OTP/code bhi API se padh kar bharega.
  Default shape: `POST {base}/v1/email/new` (email milega) aur
  `GET {base}/v1/email/code?email=...` (code milega), key `X-API-Key`
  header me. Endpoint aur key bhejne ka tareeka (X-API-Key / Bearer /
  none) admin panel me badla ja sakta hai; 🧪 Test button se check karo.
- **Challenge** — Verify tick, math auto, image-grid screenshot user se,
  captcha sirf Arkose API se (bot khud checkbox nahi dabata).
- **📦 Bulk Account + Manager list** — Auto Create dabane par 👤 Ek Account
  ya 📦 Bulk Account chuno. Bulk me site, kitne account (5/10/20/50 ya
  khud number, zyada se zyada 50) aur **manager ka naam/tag** do. Bot
  ek-ek karke banata hai, progress dikhata hai (`3/10 ho gaya`), ek fail
  ho to rukta nahi. Aakhir me safal/failed ginti, poori list message me
  aur **txt + csv file** me milti hai (site, username, email, password —
  manager ko bhej do; password DB me save nahi hota). Points sirf safal
  account par kat-te hain, points kam hon to bot pehle bata deta hai
  kitne ban sakte hain. Chal raha bulk 🛑 button se roka ja sakta hai.
  Admin ko **👥 Manager Report** (`/admin` → 🆕 Auto Create, website tab
  par bhi) me dikhta hai kis manager ko kul kitne account mile, kaunsi
  site par, aakhri kab.
- **✍️ Manual Account** — Auto Create dabane par teesra option. Site
  chuno, manager tag do (ya `skip`), phir bot saved flow ke hisaab se
  ek-ek karke tumse **email aur details poochhega** (naam, username,
  password, mobile, DOB — jo page mange), tum jo doge wahi bharega.
  Email Email API se nahi lega, **OTP bhi tumse poochhega**. Galat
  detail par site error de to bot issue code bata kar dobara mangega,
  run barbaad nahi hoga. 1 point sirf safal hone par katega.
  🔒 **Manual privacy hamesha lagegi** (Privacy Mode ON ho ya OFF):
  details wale message chat se hata diye jate hain, email/username/
  naam DB me AES-256-GCM encrypted rehte hain aur hisaab, manager
  report, admin khabar aur website me masked (`m•••@•••.com`) dikhte
  hain; poori details sirf account banane wale user ko milti hain.
  Password/OTP DB, log, result ya list/file me kabhi nahi jate.
  Chal raha manual run 🛑 button se roka ja sakta hai. Hisaab me
  ✍️ Manual tag ke saath entry hoti hai.
- **📦 Ready Account Stock** — admin pehle se account bana kar stock me
  rakhta hai (`/admin` → 🆕 Auto Create → 📦 Stock → 🏭 Stock Bharo, ya
  haath se `username | email | password` dalo; website tab se bhi).
  User Auto Create → 📦 Ready Stock se turant le leta hai, list + txt/csv
  file ke saath. Diya account dobara kisi ko nahi milta, stock kam ho to
  bot bata deta hai aur abhi bana kar dene ka option deta hai. Password
  stock me AES-256-GCM encrypted rehta hai, admin list me masked dikhta
  hai — poora sirf lene wale ko milta hai.
- **🔒 Privacy Encryption** — site ka naam, signup link aur setup flow
  DB me **AES-256-GCM encrypted** rehte hain, plain text DB/log/report
  me kahin nahi jata (nayi site hamesha encrypted hi save hoti hai,
  purani plain site bhi encrypt karke plain hata di jati hai). Admin
  `/admin` → 🆕 Auto Create → 🔒 Privacy (website ke Auto Create tab par
  bhi) se **Privacy Passphrase** set karta hai; passphrase khud save
  nahi hota, usse key banti hai. Bot restart ke baad site details
  **locked** rehti hain — admin passphrase de kar unlock kare tabhi
  account banega/setup hoga, galat passphrase par saaf error milega.
  **Privacy Mode ON** (default OFF) par admin panel, website, hisaab,
  manager report aur log me site naam masked (`Site-1`) dikhta hai;
  user ko apni chuni site ka naam dikhta rehta hai. Passphrase purana
  de kar badla ja sakta hai, kaam ho jaye to Lock bhi kar sakte ho.
  ⚠️ **Passphrase bhool gaye to site details wapas nahi milengi.**
  Sach wali seema: isse aam halat me server par kaam karne wale ko site
  naam/details nahi dikhenge, lekin bot jis server par chalta hai uska
  malik chahe to code badal sakta hai — ye poori guarantee nahi hai,
  majboot parat hai.
- **🧾 Issue code** — Auto Create ke saare raste (Ek/Bulk/Manual/Stock)
  aur setup me error aaye to bot sirf issue ki qisam aur chhota code
  deta hai, jaise `Issue: page par button nahi mila (code: BTN-404)`.
  Site ka naam, URL, email, username, password, OTP, token ya site se
  aaya text error/log/hisaab me kabhi nahi jata — issue message
  surakshit paste karke bheja ja sakta hai. Screenshot sirf account
  banane wale user ko jata hai; Privacy Mode ON ho to admin ko
  screenshot bilkul nahi jata.

## Keys (.env)

| Key | Kya hai |
| --- | --- |
| `BOT_TOKEN` | @BotFather se mila Telegram bot token |
| `ADMIN_PASSWORD` | Admin panel login password |
| `ADMIN_TELEGRAM_ID` | In-bot admin ke liye admin ka Telegram user ID (sirf ye ID secret admin command use kar sakta hai) |
| `ADMIN_PORT` | Admin panel port (default 3101) |
| `EMAIL_API_BASE` / `EMAIL_API_KEY` | Email provider API (user baad mein dega). Na ho to bot generated address use karta hai |
| `EMAIL_DOMAIN` | Generated email addresses ka domain (fallback) |
| `CAPTCHA_API_KEY` | Captcha service key. Na ho to captcha solving band hai |
| `CAPTCHA_API_BASE` | Captcha service base URL (is bot mein https://arkose.coinivo.bond) |
| `CAPTCHA_PROVIDER` | `arkose` (user ki apni API) ya `2captcha`. Na ho to base URL se auto-detect hota hai |
| `PROXY_LIST` | Anti-block ke liye extra working proxies, comma-separated (optional). VM ka egress proxy hamesha pool mein rehta hai |
| `ANTIBLOCK_ENABLED` | `1` (default) = proxy + fingerprint rotation + human-like typing on; `0` = off |

**Kabhi bhi asli keys code ya chat mein mat daalo — sirf `.env` mein.**

## Project structure

```
index.js               Entry: admin panel + Telegram bot start karta hai
src/db.js              SQLite (node:sqlite) — forms, names, users, orders
src/email.js           Pluggable email provider (API ya generated address)
src/captcha.js         2Captcha-compatible solver (key na ho to disabled)
src/antiblock.js       Anti-block: proxy pool, fingerprint rotation, human-like typing
bot/index.js           Telegraf bot: /start, mobile (text-only paste), single-form fill, OTP, result
bot/admin.js           In-bot admin panel: secret command + menu (Forms/Orders/Users/Names/Stats)
engine/index.js        Playwright generic form filler (koi bhi form)
engine/test-run.js     Engine end-to-end test (test-form.html ke against)
admin/index.js         Express admin API + static dashboard
admin/public/          Admin dashboard (plain HTML/JS, no build step)
data/seed.js           ~2000 realistic Indian names generate karta hai
test-form.html         Local test form (naam/email/phone + fake captcha + OTP + result)
```

## Captcha (arkose API)

Bot user ki apni captcha API use karta hai — `https://arkose.coinivo.bond` (v3.0.0, live).
`POST /v1/solve` with `X-API-Key` header aur JSON `{type, pageurl, sitekey, sync:true}`;
jawab `{status:"done"|"failed", token, error, job_id}` hota hai, solve mein ~15-20s lagte hain.
Live types: recaptcha_v2, recaptcha_v3, turnstile, geetest_v4, lemin, arcaptcha, arkose.
hCaptcha abhi **planned** hai (live nahi) — hCaptcha wale form pe bot manual ke liye rukega.
Note: reCAPTCHA v2 solve kabhi-kabhi fail ho sakta hai (Google is IP ko audio challenge
na de to API honestly fail karta hai); retry par aksar solve ho jata hai. Purana
2Captcha-compatible flow (`CAPTCHA_PROVIDER=2captcha`) abhi bhi code mein hai.

## Anti-block (option 6)

Har job ek naya profile use karta hai, taaki site ko har baar ek hi bot na dikhe:
- **Proxy rotation** — `PROXY_LIST` + VM ka egress proxy pool mein; har job ek random proxy chunta hai. Page khulne mein proxy fail ho to ek baar dusre proxy se retry hota hai. Proxy credentials kabhi log nahi hote (sirf host dikhta hai).
- **Fingerprint rotation** — har job ek realistic Chrome user-agent (desktop Windows/macOS ya Android mobile), matching viewport, locale aur timezone chunta hai.
- **Human-like typing** — fields ek-ek keystroke type hote hain (40-120ms per key), beech mein random pause (250-900ms). Date/number wale fields instant fill hote hain.
- `ANTIBLOCK_ENABLED=0` se band kar sakte ho. Ye detection ko kam karta hai, khatm nahi — kuch sites (Cloudflare wagera) phir bhi block kar sakti hain.

## Test karna

```bash
# Engine end-to-end (bina Telegram ke, bina token ke):
node engine/test-run.js
# Expected: fields fill honge, test captcha tick hoga, OTP 123456 submit
# hoga, result mein "FF-2026-884210" confirmation number aayega, aur
# data/screenshots/ mein screenshot banega. Aakhir mein "TEST PASSED".

# Admin panel:
npm start
curl -s http://127.0.0.1:3101/ | head -5   # login page HTML aana chahiye
```

## Honest limits (jaan lo, phir banao)

- **Captcha solving paid hai** — 2Captcha jaisi service ~Rs 1-3 per captcha leti
  hai, aur solve hone mein 10-60 second lagte hain. Bina `CAPTCHA_API_KEY` ke
  bot captcha pe ruk jayega (fake solve nahi karega).
- **Sites automation block kar sakti hain** — kuch sites bot detection lagati
  hain (Cloudflare, rate limits). Har site pe kaam karne ki guarantee nahi.
- **Random/fake naam official forms pe reject ho sakta hai** — sarkari, exam ya
  job forms mein galat naam daalna reject hoga ya account block hoga. Random
  naam sirf un forms ke liye use karo jahan identity matter nahi karti.
- **OTP site se aata hai** — bot apna SMS gateway nahi chalata. OTP usi site se
  aata hai jiska form bhara ja raha hai. Per-form do endpoint hote hain:
  OTP Request endpoint (bot POST `{phone}` karke OTP trigger karta hai) aur
  OTP Verify endpoint (bot POST `{phone, otp}` karke verify karta hai; HTTP 2xx
  ya `{ok:true}` / `{success:true}` body = verified). Endpoint na ho ya call
  fail ho to bot OTP ko site ke OTP wale box mein type karke submit karta hai
  (browser flow). Endpoint ka exact format site-specific hai — JSON
  `{phone}` / `{phone, otp}` default convention hai.
- **Email API abhi generic hai** — user jab apni email API key dega, tab
  `src/email.js` mein us provider ka adapter add karna padega (base URL + key
  se inbox create karne ka format provider par depend karta hai).
- **Payment baad mein** — jab payment add karna ho to orders mein price/paid
  wapas laana hoga aur UPI/payment gateway (Razorpay/UPI link) jodna hoga.
