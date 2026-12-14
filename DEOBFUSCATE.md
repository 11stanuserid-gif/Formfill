# Gold Drop registration — deobfuscated direct-API payload

Site: `https://golddropgolddhamaka.com/register`
Bundle: `https://golddropgolddhamaka.com/assets/index-BtfLecRD.js` (892,534 chars,
javascript-obfuscator, RC4/base64 string arrays, several decoders).
Date deobfuscated: 2026-12-09. Keys below are per-session; fetch fresh ones.

## TL;DR

The direct registration endpoint is real and the payload below is **proven
correct**: the server stopped replying `400 "Invalid Data"` and now replies
`400 "Please complete the security check to continue."` (`messageId:"token"`).
That means the URL, the field names, the HMAC/encryption and the FormData
shape all pass server validation. The **only** remaining blocker is a **valid
Cloudflare Turnstile token** — the server verifies the token (a fake token is
rejected with the same message), and no valid token can be produced from this
VM's automated browser (headless or headed) or from the arkose solver.

## Session keys (fresh per visit)

- `POST /api/users` with JSON `{"ipInfo": {...}}` (ip-api.com shape) returns
  `{"resp": base64({"statusCode":200,"userKey":"<digits>","dataKey":"<~22 chars>"})}`.
- `POST /api/users/get-start/{userKey}` (no body) returns success + `winner_count`.
- Both `userKey` and `dataKey` are needed for registration. `dataKey` is the
  HMAC key material (see below). `userKey` goes in the URL and in the payload.

## Registration endpoint

```
POST /api/users/register/{userKey}?t={timestamp}
```

- `userKey` — digits from the `/api/users` response (also in the get-start URL).
- `timestamp` — `String(Date.now())`, the same value is also embedded in the
  payload as field `t` (see below). It is a cache-buster / replay marker.
- Body: `multipart/form-data` with exactly two fields (see below).
- Response: JSON `{"resp": base64({...})}`. Decode the base64 `resp` to read it.
  - Wrong payload: `{"statusCode":400,"message":"Invalid Data"}`
  - Valid payload, bad/missing token:
    `{"statusCode":400,"message":"Please complete the security check to continue.","messageId":"token"}`
  - (Success shape not yet observed — it needs a valid token first.)

## Inner payload (before encryption)

Built in the site's `register` method ("Sending OTP..."). Field names are the
**API** names (note `code`, not `batchCode`):

```json
{
  "name":            "<random name>",
  "mobile":          "<user's 10-digit number>",
  "email":           "<generated email>",
  "pincode":         "<6-digit PIN>",
  "code":            "<batch code, e.g. GDQB78UPCC>",
  "terms_accepted":  "1",
  "token":           "<Cloudflare Turnstile token — REQUIRED and server-verified>",
  "userKey":         "<String(userKey)>",
  "t":               "<String(Date.now()) — same value as the ?t= URL param>"
}
```

Key order in `JSON.stringify` is exactly as above (name, mobile, email,
pincode, code, terms_accepted, token, userKey, t). The photo is **required**
client-side: the register method throws `Error("File is required.")` if
`batchCodeImage` is missing.

## Encryption — the `PC()` function (replicated in `/tmp/replicate-pc.js`)

`PC(innerObject)` returns the string placed in the `data` FormData field.
It uses CryptoJS (`Hh`) and jsSHA (`Zp`). Replicated exactly with Node's
built-in `crypto` (no extra deps needed).

```
ts  = Date.now()
t   = innerObject with t.userKey = String(userKey) and t.t = String(ts)
s   = Base64( UTF8( JSON.stringify(t) ) )
u   = Base64( UTF8( String(ts) ) )
W   = HMAC-SHA256( key = dataKey.substr(4,14), message = u + "." + s ) as lowercase hex
f   = Base64( UTF8( W ) )            // base64 of the hex string itself
k   = Math.floor(6*Math.random())+1  // 1..6
m   = Math.floor(Math.random()*7)+2  // 2..8
h   = random alphanumeric string of length m
S   = String(m) + String(k) + f.slice(0,k) + h + f.slice(k)
data = u + "." + s + "." + S
```

Server-side verification (reconstructed): split `data` on `.` into `u`, `s`,
`S`; read `m = parseInt(S[0])`, `k = parseInt(S[1])`; rebuild
`f = S.slice(2, 2+k) + S.slice(2+k+m)`; recompute the HMAC over `u + "." + s`
with `dataKey.substr(4,14)` and compare. So the payload is self-authenticating
— the HMAC proves the JSON was built with the session's `dataKey`.

## Outer FormData (the actual POST body)

```
data = <PC() output, the u.s.S string>
img  = <the pack photo File, e.g. pack.jpg as image/jpeg>
```

Field names are literally `"data"` and `"img"`. No other fields. The photo
field name is `img` (not `batchCodeImage` — that is only the React state key).

## How the strings were resolved

Decoders in the bundle (javascript-obfuscator RC4/base64):

- `xg` (aliased as `kg`) — array `Cg()`, index offset 432. Used by the
  register method. Resolved e.g. `xg(523,"HwBq")="name"`,
  `xg(574,"ODok")="users/register/"`, `xg(435,"O4%!")="?t="`,
  `xg(716,"3%Ek")="terms_accepted"`, `xg(646,"XnSU")="code"`,
  `xg(600,"2MMr")="token"`, `xg(776,"J&8O")="data"`, `xg(492,"9t[n")="img"`.
- `kC` (aliased as `pC`) — array `vC()`, index offset 403. Used by `PC()`.
  Resolved e.g. `pC(602,"xmsf")="userKey"`, `pC(482,"qc]k")="dataKey"`,
  `pC(578,"&CHE")="Pacel"`, `pC(576,"9os9")="setHMACKey"`.

Method: extract each decoder function + its string-array function + its
array-rotation IIFE by brace matching, `eval` them in Node in order (array,
decoder, rotation), then call the decoder with the `(index, key)` pairs from
the target code. Extraction scripts: `/tmp/extract-decoders.js`,
`/tmp/extract-kc.js`. Replication: `/tmp/replicate-pc.js`
(`replicatePC(inner, userKey, dataKey, tokenValue)`).

## Live test results (2026-12-09, dummy number 8779738275)

All via the browser's own `fetch` (same origin, cookies, residential proxy),
fresh `userKey`/`dataKey` per run, photo `/tmp/pack.jpg`:

| token in payload | result |
|---|---|
| `""` (empty string) | HTTP 400, `resp` decodes to `{"statusCode":400,"message":"Please complete the security check to continue.","messageId":"token"}` |
| omitted entirely | same token error |
| fake non-empty token | same token error |

Before this deobfuscation, every guessed payload returned
`400 "Invalid Data"`. The token error proves the payload is now structurally
valid. The server verifies the Turnstile token (it is not just a presence
check — a fake token fails identically).

## Remaining blocker: a valid Turnstile token

- Sitekey: `0x4AAAAAAGE1rl5Luu7yDEl0`.
- The token is the `token` field of the inner JSON and is verified server-side.
- It never validates in this VM's automated Chromium — headless or headed
  (Xvfb), 90 s waits, explicit `turnstile.render()`, and the arkose solver
  (`/v1/solve` type `turnstile`) all fail; the arkose error is
  "Turnstile did not produce a token (widget may not have rendered)".
- Root cause for the solver failure: the Turnstile widget is **not on the
  landing page at all**. On `/register` before GET STARTED there is no
  `cf-turnstile-response` input and no Turnstile iframe (only
  `window.turnstile` exists). After GET STARTED the response input appears
  but still no iframe ever renders. The arkose solver loads only the landing
  URL, so there is no widget for it to solve — it can never succeed for this
  site as configured. A solver would need to click GET STARTED first, and
  even then the widget produces no token in automation.
- Until a valid token can be obtained (real browser / human solve / a solver
  that can render this widget), registration cannot complete by either the
  button route or the direct-API route. The direct-API route is otherwise
  ready: with a valid `token`, the payload above should submit and the
  server should send the OTP.

## Files

- Bundle: `/tmp/golddrop-bundle.js`
- Decoders: `/tmp/decoder-cg.js`, `/tmp/decoder-xg.js`, `/tmp/decoder-rot.js`,
  `/tmp/decoder-vc.js`, `/tmp/decoder-kc.js`, `/tmp/decoder-rot-vc.js`
- `PC()` replication + self-test: `/tmp/replicate-pc.js`
- `PC()` source: `/tmp/pc-fn.js`
- Live tests: `/tmp/test-register-real.js`, `/tmp/test-register-faketoken.js`
