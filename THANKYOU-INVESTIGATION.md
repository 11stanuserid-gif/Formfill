# Gold Drop — the real /thankyou result page: investigation

Date: 2026-12-10. Bundle: `bundle-current.js` (892,621 chars,
`https://golddropgolddhamaka.com/assets/index-BtfLecRD.js`,
javascript-obfuscator, RC4/base64 string arrays).
Decoder scripts (re-extracted, `/tmp` was wiped by a reboot):
`/tmp/extract-decoders2.js`, `/tmp/rebuild-decoders.js`, `/tmp/decoders.js`,
`/tmp/decode-region.js`, `/tmp/decode-region2.js`, `/tmp/findctx.js`,
`/tmp/add-decoders.js`.

## Question

After OTP verify succeeds, the bot screenshotted its own branded card.
Arbaz: "Ye site ka original page nhi hai bhai, Acche se dekho" — he wants
the site's REAL result page. A plain `page.goto('/thankyou')` shows the
generic landing page. What does the site itself do after verify, what does
its real result page show, and can the bot reach it?

## Answer (short)

Yes — recoverable, and the fix is implemented in `engine/index.js`
(`navigateToSiteResultPage`, no bot restart done). The site's own OTP page
navigates, after verify success, to a route chosen from `win_type` with
router state `{reward}`. The three result pages are real React routes, but
they are unreachable by a full page load for two independent reasons, and
unreachable by `pushState` + `popstate` for a third reason. The fix reaches
them the only way that works: find the Redux store and the React Router
navigator through the React fiber tree, dispatch the accessToken, then call
`navigator.replace(route, {reward})` — no reload, no popstate.

## 1. Routes (decoded)

Route table `Tg`/`Jg` (decoder `Og` = `jg`, array `qg`, offset 486):

| key | path | component |
|---|---|---|
| HOME | `/` | `Ty` |
| REGISTER | `/register` | `SQ` |
| OTP | `/otp` | `wQ` |
| GOLD_VOUCHER | `/gold-voucher` | `qN` layout + `jQ` |
| CASHBACK | `/cashback` | `qN` layout + `MQ` |
| THANKYOU | `/thankyou` | `qN` layout + `XQ` |
| WINNERS_LIST | `/winners` | `cN` |
| CAMPAIGN_CLOSED | `/closed` | `YN` |
| COMING_SOON | `/coming-soon` | `zN` |

(`rG(590,"KIml")="HOME"`, `rG(487,"BGRB")="REGISTER"`,
`rG(414,"H[lp")="OTP"`, `rG(530,"GaAw")="GOLD_VOUCHER"`,
`rG(442,"2lie")="CASHBACK"`, `rG(528,"ku#Y")="THANKYOU"`,
`rG(577,"5Ho%")="WINNERS_LIST"`, `rG(413,"M3aB")="COMING_SOON"`,
`rG(461,"fFDB")="CAMPAIGN_CLOSED"` — decoder `rG`, array `oG`,
offset 410.)

## 2. What the site does after verify success (OTP page `wQ`)

Deobfuscated `Rg["verifyOTP"](n["otp"])["then"](...)` handler
(decoder `yQ` = `OQ`, array `RQ`, offset 478):

```js
Rg["verifyOTP"](n["otp"])["then"]((t => {
  const e = r;
  if (i["wXTfQ"](i["exZWD"], i.exZWD)) {   // DEAD BRANCH, see §3
    _0x11ad83.dispatch(_0x57a2b7(_0x282b6f["accessToken"]));
    const t = {};
    t["reward"] = _0x3d0799["reward"];
    const n = {};
    n["replace"] = !0, n["state"] = t,
    i["EVJQY"](_0x3fbbcc,
      (_0x1233e6[_0x36c208["win_type"]] ?? _0x41a0c4["THANKYOU"])
      + _0x191c11.location.search, n)
  } else
    lC.dispatch(i["TRauc"](JS, t["accessToken"])),   // setAccessToken
    i.EVJQY(c,
      i.hjIMZ(PQ[t["win_type"]] ?? Jg["THANKYOU"],
              window["location"]["search"]),
      {replace: !0, state: {reward: t["reward"]}})
}))
```

Live branch (the `else`): store the accessToken in Redux, then
`navigate(PQ[win_type] ?? "/thankyou", {replace:true, state:{reward}})`.

### The route map `PQ` (decoded)

```js
const PQ = {
  [Vg[yQ(631,"E%dO")]]: Jg.GOLD_VOUCHER,   // Vg["MEGA"]="mega"   -> /gold-voucher
  [Vg[yQ(533,"*$HP")]]: Jg.GOLD_VOUCHER,   // Vg["GRAND"]="grand" -> /gold-voucher
  [Vg[yQ(633,"Eicl")]]: Jg[yQ(643,"8!h7")],// Vg["CASHBACK"]="cashback" -> Jg["CASHBACK"]=/cashback
  [Vg[yQ(505,"OiuD")]]: Jg[yQ(479,"vzbd")] // Vg["NONE"]="none"  -> Jg["THANKYOU"]=/thankyou
};
```

`Vg` (decoder `Og`): `{NONE:"none", CASHBACK:"cashback", MEGA:"mega",
GRAND:"grand"}` — win_type (upper-case API value) → slug.

So the **exact state object the site passes is `{reward: <response.reward>}`**
and the route is:

| `win_type` | route | state |
|---|---|---|
| `mega`, `grand` | `/gold-voucher` | `{reward}` |
| `cashback` | `/cashback` | `{reward}` |
| `none` | `/thankyou` | `{reward}` (reward is `null` on a loss) |
| anything else | `/thankyou` | `{reward}` |

### 3. The `if` branch is dead code (proof)

- `i.wXTfQ = (t, e) => t !== e`; `i.exZWD = e["eKhIg"] = "bHlJl"`.
  The condition is `"bHlJl" !== "bHlJl"` — always `false`.
- Every identifier it references (`_0x3fbbcc`, `_0x1233e6`, `_0x36c208`,
  `_0x41a0c4`, `_0x191c11`, `_0x3d0799`, `_0x11ad83`, `_0x57a2b7`,
  `_0x282b6f`) occurs **exactly once** in the whole bundle — never
  defined anywhere. This is javascript-obfuscator dead-code injection
  (opaque predicate + undefined identifiers). The `else` branch is the
  only live path.

## 4. What the three result pages actually render

### `/thankyou` — component `XQ` (decoder `UQ`, array `AQ`, offset 199)

Deobfuscated in full:

```jsx
const XQ = () => {
  const t = UQ, e = { /* ... */ };
  return jsx(XO, {children: jsxs("div", {className: "thank-you-page", children: [
    jsx("h1", {className: "heading", children: "Thank You!"}),
    jsx("p",  {className: "sub-heading",
               children: "Your Next Reward Could Be Just One Pack Away! Buy More, Scan More, Win Gold."}),
    jsx("img", {src: gy.images["voucherImage"], alt: "Gold Drop", className: "voucher-img"}),
    jsx("p",  {className: "reward-note",
               children: "You are eligible for the Mega Reward Lucky Draw. We will contact you if you are selected as a Winner."})
  ]})});
};
```

- **It does NOT read `location.state` at all** — no `useLocation`, no
  `reward`, no `win_type`, no code. The `{reward}` state passed by the
  OTP page is ignored here. The page is identical for every user.
- It is the **loss** page: it only ever shows for `win_type: "none"`.
  It never says win vs loss explicitly — it doesn't need to, because a
  win never lands here. The earlier engine comment ("that page only says
  Thank You … it does NOT confirm win vs loss") was half-right about the
  text but wrong about the conclusion: the *route itself* is the result.

### `/gold-voucher` — component `jQ` (decoder `TQ`, array `LQ`, offset 318)

Reads `{reward} = useLocation()["state"] ?? {}` and renders:

- `Congratulations!` / `You've won` (heading-lg)
- Voucher card: `Gold Dhamaka` / `Gold Drop`, gold-bar image, and, when
  reward exists: `₹{reward.face_value.toLocaleString("en-IN")}`
- Note: `You will receive a Winning Code and Winning Link via SMS to your
  registered Mobile Number to claim your Reward.`

### `/cashback` — component `MQ` (decoder `JQ` = `HQ`, array `KQ`, offset 160)

Reads `{reward} = useLocation()["state"] ?? {}` and renders:

- `Congratulations!` / `You've won`, coin images, and, when reward
  exists: `₹{reward.face_value.toLocaleString("en-IN")}` (class `amount`)
- Same SMS note as the voucher page.

**No page anywhere shows a winning code.** The code/link come only via
SMS. The only win detail on any page is `₹face_value`.

## 5. Why a direct load can never show these pages (three guards)

1. **App mount effect** (App component, decoder `rG`): on every mount it
   calls `Rg["createUser"]()` (POST `/api/users`), dispatches
   `userKey`/`dataKey`, then **navigates to `Jg.HOME` with
   `{replace:true}`**. Any full page load — including `page.goto('/thankyou')`
   — ends on `/`. (On `createUser` failure with a non-closed/coming-soon
   error it stays, but see guard 2.)
2. **The `qN` layout guard** (decoder `LN`, array `FN`, offset 413) —
   wraps `/gold-voucher`, `/cashback`, `/thankyou`:
   ```js
   const qN = ({children: t}) => {
     const e = LN,
     {accessToken: n} = PN((t => t[e(482,"Z%^]")])),  // useSelector(state => state.auth)
     o = {};
     return o.to = Jg[e(494,"6hN7")], n ? t : pt.jsx(gd, o)  // accessToken ? children : <Navigate to={Jg.HOME} />
   };
   ```
   `LN(482,"Z%^]")="auth"`, `LN(494,"6hN7")="HOME"`. No
   `state.auth.accessToken` in the Redux store → redirect to `/`.
   The store is in-memory only (zero `localStorage`/`sessionStorage`
   references in the whole bundle), so a reload always wipes the token.
3. **`pushState` + `popstate` is also blocked**: the App installs a
   `popstate` listener that navigates to `/` on ANY popstate event
   (`ZuMHf="FXlAZ" !== cCBNG="aDqZt"` is always true, so the listener is
   always installed). A synthetic `popstate` would bounce to `/` after
   the router processes it. The site's own `navigate()` never fires
   `popstate`, which is why its own flow works.

The accessToken reaches the store only through the OTP page's
`lC.dispatch(JS(t["accessToken"]))`, where `JS` is the Redux Toolkit
`setAccessToken` action of the `auth` slice (decoder `FS`, array `LS`,
offset 143; slice name `wS(202,"5[Vv")="auth"`, reducer
`t["accessToken"] = action.payload`). Action type: **`auth/setAccessToken`**.

## 6. The fix (implemented, `engine/index.js`)

`navigateToSiteResultPage(page, verifyResult, log)` — new, right after
`buildResultCard`:

1. Route = `{mega,grand → /gold-voucher; cashback → /cashback;
   none → /thankyou}[win_type] || /thankyou` (mirrors `PQ` exactly).
2. In `page.evaluate`, walk the React fiber tree: scan `document.body`
   descendants for `__reactFiber$*` / `__reactContainer$*` keys, walk the
   `.return` chain up, and pick out by shape:
   - Redux store: `memoizedProps.value.store` with `dispatch` + `getState`
     (react-redux v9 Provider context value);
   - Router navigator: `memoizedProps.value.navigator` with `push` +
     `replace` + `go` (React Router v6.23.1 `BrowserRouter` history —
     confirmed from the bundle's own `useNavigate`: 
     `(r.replace ? o.replace : o.push)(s, r.state, r)`).
3. `store.dispatch({type:'auth/setAccessToken', payload: accessToken})`
   **first**, then `navigator.replace(route + location.search,
   {reward})` — `replace` mirrors the site's `{replace:true}`, and
   passing the state this way is exactly what the site's OTP page does.
   No reload, no `popstate`, so neither the mount effect nor the
   `popstate` listener fires.
4. Wait for the route marker (`.thank-you-page` / `.gold-voucher-page` /
   `.cashback-page`, 6 s), settle 500 ms, screenshot.
5. Any failure (no fiber, no store/navigator, dispatch/navigate error,
   marker not seen, no accessToken in the verify response) logs the reason
   and **falls back to the existing branded `buildResultCard`** — the user
   still gets a result image.

The verify-success block now tries the site page first, card second.
`node --check engine/index.js` passes. **No bot restart was done** (per
task); the code takes effect on the next restart.

## 7. What remains / needs a live order to confirm

- The fiber walk + dispatch + `navigator.replace` path has **not been
  run against the live site** (no test touches the live bot while the
  user is away). The next live order will show in the engine log either
  `site result page shown: /thankyou` (or `/gold-voucher` / `/cashback`)
  or `site result page unavailable (<reason>) — using branded card`.
  The logged reason names the exact failing step.
- If the site page shows but looks wrong (e.g. the marker matched but
  the page is mid-transition), the 500 ms settle may need tuning.
- If React's fiber internals ever change (React 18 → 19 keeps
  `memoizedProps` / `.return` / `__reactFiber$*` stable), the walk may
  need updating — the fallback card covers that case silently.
- The bot's text result (`formatVerifyResult` in `bot/index.js`) is
  unchanged and still comes from the verify API response; only the
  screenshot now comes from the site's own page.
