# FormFill Bot — Deploy Guide (One-Click)

Telegram bot jo Gold Drop form khud bharta hai — user sirf mobile number
aur OTP deta hai. Captcha Arkose solver se, form Telangana proxy se,
backup browser + free proxy pool + SolveGate.

## Deploy (VPS / koi bhi server)

Ek command wala installer (halki lite image, Chromium download nahi hota):

```bash
curl -fsSL https://raw.githubusercontent.com/11stanuserid-gif/Formfill/main/install-vps.sh | bash
```

Phone (Termux) par:

```bash
curl -fsSL https://raw.githubusercontent.com/11stanuserid-gif/Formfill/main/install-android.sh | bash
```

Manual Docker deploy:

```bash
git clone <repo-url> formfill-bot
cd formfill-bot
cp .env.example .env
# .env me apni keys dalo (BOT_TOKEN, ARKOSE keys, ADMIN_TELEGRAM_ID)
docker compose -f docker-compose.lite.yml up -d --build
```

## Chromium Browser Mode (API / Local)

Fresh install par **Browser Mode API** rehta hai: Chromium is machine par
install hi nahi hota, alag server se **API key + base URL** se chalta hai
(Arkose second version Chromium ka base URL + key deta hai). Setup ke baad
admin panel me dalo — Telegram `/admin` → 🔑 Keys, ya website panel →
Keys → Chromium card. Wahan **Test Connection** button se judna check ho
jata hai. Isse bot halka rehta hai aur chhote device (phone, chhota VPS)
par bhi browser route chal sakta hai. Bina Chromium API set kiye sirf
Arkose proxy route chalega (result card ke saath), bot band nahi hoga.

**Local mode** chahiye (Chromium isi server par) to installer ko
`--with-chromium` ke saath chalao, ya full image use karo
(`docker compose up -d --build`), phir admin panel me Browser Mode =
Local kar do.

Bas. Bot live ho jayega:
- Telegram bot polling shuru
- Web admin panel: `http://<server-ip>:3101`
- Pehli baar me names + Gold Drop form auto ban jayenge

## Update (naya version)

```bash
cd formfill-bot
git pull
docker compose -f docker-compose.lite.yml up -d --build
# local Chromium wali full image use kar rahe ho to:
# docker compose up -d --build
```

Data (users, points, orders) `data/` folder me rehta hai — update se
nahi khoyega.

## Railway / Render (one-click)

1. Repo ko Railway/Render se connect karo
2. Environment variables me `.env.example` wali keys dalo
3. Volume mount karo `/app/data` pe (data safe rahega)
4. Deploy dabao

## Zaroori baatein

- **Ek bot = ek instance.** Telegram pe ek token se ek hi bot chal
  sakta hai. Nayi jagah deploy karo to purana band karo, ya naya bot
  token use karo — warna 409 error aayega.
- `.env` kabhi git me push mat karo (keys chori ho jayengi).
- Bot ko 3 channels me admin rakho (channel-join gate ke liye):
  GoldDrop2026, vynumdrops, pretiano.
- Admin panel bot ke andar secret command se khulta hai (sirf admin ID).
- Batch codes aur pack photo admin panel se manage hote hain.

## Logs / band karna

```bash
docker compose logs -f      # live logs
docker compose down         # band karo
docker compose restart      # restart
```
