'use strict';
// Auto Create field detection (Smart Bot se liya, 2026-12-16): page ke
// andar chalta hai, fields/buttons/captcha/challenge ki jaankari deta hai.
// Classification Node me hoti hai (classifyField).

// Ek frame ke andar ki jaanch. Cross-origin iframe ka form main frame
// se nahi dikhta, isliye inspectPage har frame me alag chalata hai aur
// idx ka base aage badhata hai taaki click/fill sahi frame me lage.
function inspectFrameInPage({ fieldBase, btnBase }) {
    const visible = (el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    // Open shadow DOM ke andar ke field/button bhi dekho — kai nayi site
    // form wahi rakhti hain, aam querySelector wahan nahi pahunchta.
    const collectAll = (selector) => {
      const out = [];
      const walk = (root) => {
        root.querySelectorAll(selector).forEach((el) => out.push(el));
        root.querySelectorAll('*').forEach((el) => {
          if (el.shadowRoot) walk(el.shadowRoot);
          // Iframe (same ya cross-origin) inspectPage frame-by-frame
          // dekhta hai — yahan walk karne se dohra gin liya jayega.
        });
      };
      walk(document);
      return out;
    };
    // Purane step ke nishan saaf karo — warna chhupa purana button
    // naye button ke number se takra kar galat click karwa deta hai.
    collectAll('[data-sfb-btn], [data-sfb-idx], [data-sfb-tile]').forEach((el) => {
      el.removeAttribute('data-sfb-btn');
      el.removeAttribute('data-sfb-idx');
      el.removeAttribute('data-sfb-tile');
    });
    const labelFor = (el) => {
      if (el.id) {
        const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (l) return l.innerText.trim();
      }
      const wrap = el.closest('label');
      if (wrap) return wrap.innerText.trim();
      return el.getAttribute('aria-label') || '';
    };
    const fields = [];
    const els = collectAll('input, select, textarea');
    els.forEach((el, i) => {
      const type = (el.getAttribute('type') || el.tagName).toLowerCase();
      if (['hidden', 'submit', 'button', 'image', 'reset'].includes(type)) return;
      if (!visible(el)) {
        // File input aksar label ke peeche chhupa hota hai, lekin hidden
        // step (display:none parent) wala file field abhi nahi mangna —
        // warna signup step1 par hi age-video file mang lega.
        if (type !== 'file') return;
        let p = el.parentElement;
        while (p) {
          const s = getComputedStyle(p);
          if (s.display === 'none' || s.visibility === 'hidden') return;
          p = p.parentElement;
        }
      }
      if (el.disabled || el.readOnly) return;
      if (el.value && type !== 'checkbox' && type !== 'radio') return; // already filled
      el.setAttribute('data-sfb-idx', String(fieldBase + i));
      // Captcha widget ke andar wala checkbox bot KHUD tick nahi karega —
      // asli captcha sirf Arkose API se solve hoga (engine isse skip karta hai)
      const capWidget = el.closest('.g-recaptcha, .h-captcha, .cf-turnstile[data-sitekey]');
      fields.push({
        idx: fieldBase + i,
        tag: el.tagName.toLowerCase(),
        type,
        inCaptchaWidget: capWidget
          ? (capWidget.classList.contains('g-recaptcha') ? 'recaptcha'
            : capWidget.classList.contains('h-captcha') ? 'hcaptcha' : 'turnstile')
          : null,
        checked: type === 'checkbox' || type === 'radio' ? !!el.checked : undefined,
        value: type === 'checkbox' || type === 'radio' ? (el.value || 'on') : undefined,
        name: el.getAttribute('name') || '',
        id: el.id || '',
        placeholder: el.getAttribute('placeholder') || '',
        label: labelFor(el),
        autocomplete: el.getAttribute('autocomplete') || '',
        inputmode: el.getAttribute('inputmode') || '',
        maxlength: el.getAttribute('maxlength') || '',
        options: el.tagName === 'SELECT'
          ? [...el.options].map((o) => ({ value: o.value, text: o.innerText.trim() })).filter((o) => o.value)
          : undefined,
      });
    });
    const buttons = [];
    const seenBtnText = new Set();
    const addButton = (el, rawText) => {
      if (!visible(el) || el.disabled) return;
      if (el.classList && el.classList.contains('rc-tile')) return; // grid tiles alag handle hote hain
      let text = String(rawText || '').replace(/\s+/g, ' ').trim();
      if (!text) text = '(icon button)';
      if (text.length > 80) text = text.slice(0, 80);
      const r0 = el.getBoundingClientRect();
      const key = text === '(icon button)'
        ? `icon:${Math.round(r0.x)},${Math.round(r0.y)}` : text.toLowerCase();
      if (seenBtnText.has(key)) return; // ek hi naam ke dohraaye button ek baar
      seenBtnText.add(key);
      const idx = btnBase + buttons.length;
      el.setAttribute('data-sfb-btn', String(idx));
      // Masked prakar/ginti ke liye: button form ke andar hai ya
      // nav/footer/header me — options chunne me yahi sabse bada
      // sanket hai (2026-12-18: 11 button options ja rahe the).
      const zone = el.closest('nav, [role=navigation]') ? 'nav'
        : el.closest('footer, [role=contentinfo]') ? 'footer'
        : el.closest('header, [role=banner]') ? 'header'
        : el.closest('form') ? 'form' : 'page';
      buttons.push({ idx, text: text.slice(0, 60),
        type: (el.getAttribute('type') || '').toLowerCase(),
        tag: el.tagName.toLowerCase(),
        role: (el.getAttribute('role') || '').toLowerCase(),
        inForm: zone === 'form', zone });
    };
    // Asli button/link ke saath role/onclick wale bhi — kai site par
    // "button" asal me div/span hota hai, pehle wahi miss ho jata tha
    // aur setup me khali list ke saath sirf "dobara" bachta tha.
    collectAll('button, input[type=submit], input[type=button], input[type=image], a[href], a[role=button], [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [onclick], summary, [tabindex]:not([tabindex="-1"])')
      .forEach((el) => {
        if (el.matches && el.matches('input, select, textarea') &&
            !/submit|button|image/i.test(el.getAttribute('type') || '')) return;
        const innerAlt = el.querySelector && el.querySelector('img[alt], svg title');
        const text = el.innerText || el.value || el.getAttribute('aria-label') ||
          el.getAttribute('title') || el.getAttribute('alt') ||
          (innerAlt && (innerAlt.getAttribute('alt') || innerAlt.textContent)) || '';
        // Saare clickable options me aayein (setup me admin chunta hai);
        // action wale upar sort hote hain, plain link neeche.
        addButton(el, text);
      });
    // Cursor-pointer wale div/span/li — bina role/onclick ke bhi site
    // inhe button jaise use karti hai. Chhota text, andar koi aur
    // clickable na ho, tabhi button mano (poora dabba nahi uthana).
    collectAll('div, span, li, p, section, article, td, label').forEach((el) => {
      const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length < 2 || text.length > 80) return;
      if (el.querySelector('input, button, a, select, textarea')) return;
      const r = el.getBoundingClientRect();
      if (r.height > 160 || r.width > 1000) return;
      if (getComputedStyle(el).cursor !== 'pointer') return;
      addButton(el, text);
    });
    // Action jaise button pehle (Sign up/Continue...), baaki baad me —
    // admin ko options me kaam wala button upar dikhe.
    const actionRank = (b) =>
      /sign ?up|register|create( new)? account|get started|join|continue|next|verify|submit|start|log ?in|proceed|apply/i.test(b.text) ? 0
      : /privacy|terms|cookie|forgot|back|cancel|skip|resend|about|help|contact|home/i.test(b.text) || b.text === '(icon button)' ? 2 : 1;
    buttons.sort((a, b) => actionRank(a) - actionRank(b));
    // Captcha presence — sirf VISIBLE widget. Multi-step form me captcha
    // baad wale step par hidden pada ho to pehle step par hi solver call
    // ho jata tha (TestGram test me pakda gaya).
    let captcha = null;
    // Width check: hidden step (display:none parent) par width 0 hoti hai,
    // lekin asli widget load hote waqt height 0 ho sakti hai — use miss na karo.
    const visCaptcha = (sel) => [...document.querySelectorAll(sel)].find((el) => {
      const s = getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' &&
        el.getBoundingClientRect().width > 0;
    }) || null;
    // Entry "Verify you are human" box bhi cf-turnstile class use karta
    // hai lekin uspar data-sitekey nahi — use captcha mat samjho.
    const ts = visCaptcha('.cf-turnstile[data-sitekey], [data-sitekey][class*="turnstile"], iframe[src*="challenges.cloudflare.com"]');
    const rc = visCaptcha('.g-recaptcha, iframe[src*="recaptcha"]');
    const hc = visCaptcha('.h-captcha, iframe[src*="hcaptcha"]');
    const sitekeyOf = (el) => {
      if (!el) return '';
      const own = el.getAttribute?.('data-sitekey') ||
        el.closest?.('[data-sitekey]')?.getAttribute('data-sitekey');
      if (own) return own;
      if (el.tagName === 'IFRAME') {
        try {
          const u = new URL(el.src);
          return u.searchParams.get('k') || u.searchParams.get('sitekey') || '';
        } catch { return ''; }
      }
      const all = document.querySelectorAll('[data-sitekey]');
      return all.length === 1 ? all[0].getAttribute('data-sitekey') : '';
    };
    if (ts) captcha = { kind: 'turnstile', sitekey: sitekeyOf(ts) };
    else if (rc) captcha = { kind: 'recaptcha', sitekey: sitekeyOf(rc) };
    else if (hc) captcha = { kind: 'hcaptcha', sitekey: sitekeyOf(hc) };
    // Hidden captcha widget (multi-step form ke baad wale step par) —
    // engine isse token PREFETCH ke liye use karta hai, abhi solve nahi.
    let prefetchCaptcha = null;
    if (!captcha) {
      const hidden = [...document.querySelectorAll(
        '.g-recaptcha[data-sitekey], .h-captcha[data-sitekey], .cf-turnstile[data-sitekey]')]
        .find((el) => el.getBoundingClientRect().width === 0);
      if (hidden) {
        prefetchCaptcha = {
          kind: hidden.classList.contains('g-recaptcha') ? 'recaptcha'
            : hidden.classList.contains('h-captcha') ? 'hcaptcha' : 'turnstile',
          sitekey: hidden.getAttribute('data-sitekey') || '',
        };
      }
    }
    // Page solver ke liye alag halka widget page declare kare to wahi
    // URL solver ko do (signup page entry-challenge ke peeche ho sakta
    // hai, solver use load nahi kar pata). Sirf same-origin URL chalega.
    const capForUrl = captcha || prefetchCaptcha;
    if (capForUrl) {
      const meta = document.querySelector('meta[name="captcha-solve-url"]');
      const declared = meta && meta.getAttribute('content');
      if (declared) {
        try {
          const u = new URL(declared, location.href);
          if (u.origin === location.origin) capForUrl.solveUrl = u.href;
        } catch {}
      }
    }

    // ---- Challenge detection (Instagram-level pages) ----
    // Verify checkbox / math sawal / image grid / checkpoint / blocked /
    // purane accounts list / video verification — sab pehchano taaki
    // engine rukne ke bajaye user se puchh kar aage badh sake.
    const bodyAll = document.body?.innerText || '';
    const bodyRaw = bodyAll.replace(/\s+/g, ' ').trim();
    const errText = [...document.querySelectorAll('.err, [role="alert"]')]
      .filter(visible).map((e) => (e.innerText || '').trim()).filter(Boolean).join(' ').slice(0, 300);
    let grid = null;
    const gridBox = [...document.querySelectorAll('.rc-grid')].find((el) => visible(el) && el.querySelector('.rc-tile'));
    if (gridBox) {
      const tiles = [...gridBox.querySelectorAll('.rc-tile')].filter(visible);
      tiles.forEach((el, i) => el.setAttribute('data-sfb-tile', String(i)));
      const head = gridBox.closest('.rc-box')?.querySelector('.rc-head');
      const target = (head?.querySelector('b')?.innerText || '').trim();
      grid = {
        target,
        tiles: tiles.map((el) => (el.innerText || '').replace(/^\s*\d+\s*/, '').trim()),
        selected: tiles.map((el) => el.classList.contains('selected')),
      };
    }
    const mathMatch = bodyRaw.match(/what is\s+([0-9][0-9\s+\-*/x×().]*?)\s*\?/i);
    const challenge = {
      verifyHuman: /verify you are human|checking your browser|i'?m not a robot/i.test(bodyRaw),
      checkpoint: /we detected unusual activity|security checkpoint|unusual activity/i.test(bodyRaw),
      wasThisYou: /was this you/i.test(bodyRaw),
      videoVerification: /video verification|age verify karo/i.test(bodyRaw),
      accountsList: /pehle se ye accounts|already (have|exist).*account|choose an account/i.test(bodyRaw) &&
        buttons.some((b) => /create new account/i.test(b.text)),
      blocked: /access temporarily blocked|security block|bahut zyada (suspicious|galat|attempts)|too many (requests|attempts)|temporarily blocked/i.test(bodyRaw),
      cooldownMinutes: (() => { const m = bodyRaw.match(/(\d+)\s*minute/i); return m ? Number(m[1]) : null; })(),
      mathQuestion: mathMatch ? mathMatch[1].trim() : null,
      grid,
      errText,
    };
    const demoOtp = (bodyRaw.match(/demo otp:?\s*(\d{4,8})/i) || [])[1] || null;

    // Masked diagnostics: sirf ginti bahar jati hai, text/URL kabhi nahi.
    let iframesSame = 0, iframesCross = 0;
    document.querySelectorAll('iframe').forEach((f) => {
      let same = false;
      try { same = !!f.contentDocument; } catch (_) {}
      if (same) iframesSame++; else iframesCross++;
    });
    const diag = {
      elements: document.querySelectorAll('*').length,
      inputs: els.length,
      buttonsRaw: collectAll('button, a[href], [role=button], [onclick]').length,
      links: document.querySelectorAll('a[href]').length,
      iframesSame, iframesCross,
      canvas: document.querySelectorAll('canvas').length,
      textLen: bodyRaw.length,
    };
    const formEl = document.querySelector('form');
    const directForm = formEl ? {
      action: formEl.action || location.href,
      method: (formEl.method || 'get').toLowerCase(),
      enctype: formEl.enctype || '',
      hidden: [...formEl.querySelectorAll('input[type=hidden][name]')].map((e) => e.name),
    } : null;
    return {
      directForm,
      url: location.href,
      title: document.title,
      heading: (document.querySelector('h1,h2')?.innerText || '').trim().slice(0, 120),
      bodyText: bodyRaw.slice(0, 1200),
      fields, buttons, captcha, prefetchCaptcha, challenge, demoOtp,
      rawFieldEls: els.length, diag,
    };
  }

async function inspectPage(page) {
  const frames = page.frames();
  let fieldBase = 0, btnBase = 0, framesChecked = 0, framesSkipped = 0;
  const merged = {
    url: '', title: '', heading: '', bodyText: '',
    fields: [], buttons: [], captcha: null, prefetchCaptcha: null, directForm: null,
    challenge: {
      verifyHuman: false, checkpoint: false, wasThisYou: false,
      videoVerification: false, accountsList: false, blocked: false,
      cooldownMinutes: null, mathQuestion: null, grid: null, errText: '',
    },
    demoOtp: null,
    diag: { elements: 0, inputs: 0, buttonsRaw: 0, links: 0,
      iframesSame: 0, iframesCross: 0, canvas: 0, textLen: 0,
      frames: frames.length, framesChecked: 0, framesSkipped: 0 },
  };
  for (const frame of frames) {
    const furl = frame.url() || '';
    // Captcha widget wale frame ke andar ka checkbox bot kabhi nahi
    // dabata — us frame ko field/button ke liye skip karo.
    if (frame !== page.mainFrame() &&
        /recaptcha|hcaptcha|challenges\.cloudflare\.com|turnstile/i.test(furl)) {
      framesSkipped++;
      continue;
    }
    const info = await frame.evaluate(inspectFrameInPage, { fieldBase, btnBase })
      .catch(() => null);
    if (!info) { framesSkipped++; continue; }
    framesChecked++;
    fieldBase += info.rawFieldEls || 0;
    btnBase += info.buttons.length;
    if (!merged.url) {
      merged.url = info.url; merged.title = info.title; merged.heading = info.heading;
    }
    merged.bodyText = `${merged.bodyText} ${info.bodyText}`.trim().slice(0, 1600);
    merged.fields.push(...info.fields);
    merged.buttons.push(...info.buttons);
    if (!merged.directForm && info.directForm) merged.directForm = info.directForm;
    if (!merged.captcha && info.captcha) merged.captcha = info.captcha;
    if (!merged.prefetchCaptcha && info.prefetchCaptcha) merged.prefetchCaptcha = info.prefetchCaptcha;
    if (!merged.demoOtp && info.demoOtp) merged.demoOtp = info.demoOtp;
    const a = merged.challenge, b = info.challenge || {};
    for (const k of ['verifyHuman', 'checkpoint', 'wasThisYou', 'videoVerification', 'accountsList', 'blocked']) {
      a[k] = a[k] || !!b[k];
    }
    if (a.cooldownMinutes == null && b.cooldownMinutes != null) a.cooldownMinutes = b.cooldownMinutes;
    if (!a.mathQuestion && b.mathQuestion) a.mathQuestion = b.mathQuestion;
    if (!a.grid && b.grid) a.grid = b.grid;
    if (b.errText) a.errText = `${a.errText} ${b.errText}`.trim().slice(0, 300);
    for (const k of ['elements', 'inputs', 'buttonsRaw', 'links', 'iframesSame', 'iframesCross', 'canvas', 'textLen']) {
      merged.diag[k] += (info.diag && info.diag[k]) || 0;
    }
  }
  merged.diag.framesChecked = framesChecked;
  merged.diag.framesSkipped = framesSkipped;
  return merged;
}

function classifyField(f) {
  const type = String(f.type || '').toLowerCase();
  const visible = `${f.label || ''} ${f.placeholder || ''}`.toLowerCase();
  // name/id camelCase tod kar: userEmail -> user email, mobileNo -> mobile no
  const ident = `${f.name || ''} ${f.id || ''}`
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  const auto = String(f.autocomplete || '').toLowerCase();
  const hay = `${type} ${ident} ${visible} ${auto}`;
  if (type === 'file') return 'file';
  if (type === 'checkbox' || type === 'radio') return 'checkbox';
  if (f.tag === 'select') {
    if (/(dob|birth|janm).*(day|date)|(day|date).*(dob|birth)/.test(hay)) return 'dob_day';
    if (/(dob|birth|janm).*month|month.*(dob|birth)/.test(hay)) return 'dob_month';
    if (/(dob|birth|janm).*year|year.*(dob|birth)/.test(hay)) return 'dob_year';
    if (/^(day|date)$/.test((f.name||f.id||'').toLowerCase())) return 'dob_day';
    if (/^month$/.test((f.name||f.id||'').toLowerCase())) return 'dob_month';
    if (/^year$/.test((f.name||f.id||'').toLowerCase())) return 'dob_year';
    return 'select';
  }
  if (/challenge_answer|checkpoint_challenge|security challenge|security question|what is/.test(hay)) return 'challenge_math';
  // Type sabse pakka saboot hai — label/name jo bhi ho.
  if (type === 'password') return 'password';
  if (type === 'email') return 'email';
  if (type === 'tel') return 'mobile';
  if (type === 'date') return 'dob';
  if (auto === 'one-time-code' || /\botp\b|one.?time|verification code|verify code/.test(hay)) return 'otp';
  if (/pass(word)?|pwd/.test(hay)) return 'password';
  if (/\bdob\b|date of birth|birth|janm/.test(hay)) return 'dob';

  // Field pehchan (2026-12-18 fix): signup par email + number ho aur
  // bot username mang raha tha. Kaaran: name="username" wala field
  // label/placeholder me "Email" ya "Mobile Number" kehta tha, purana
  // kram username pehle pakad leta tha. Ab dikhne wala label/
  // placeholder pehle, phir name/id, phir autocomplete. Username
  // tabhi jab sach me username likha ho aur email/number ka koi
  // sanket na ho.
  const emailRe = /e-?mail/;
  const mobileRe = /mobile|phone|whatsapp|msisdn|contact (number|no)|\bnumber\b|\bnum\b/;
  const userRe = /user ?name|user ?id|login ?id/;
  const visEmail = emailRe.test(visible);
  const visMobile = mobileRe.test(visible);
  if (visEmail && visMobile) return 'email_or_mobile'; // "Email or mobile number"
  if (visEmail) return 'email';
  if (visMobile) return 'mobile';
  if (userRe.test(visible)) return 'username';
  // Dikhne wala kuch saaf nahi — ab name/id dekho.
  const idEmail = emailRe.test(ident);
  const idMobile = /mobile|phone|whatsapp|msisdn|contact/.test(ident) ||
    /^\s*(number|num|mob|tel)\s*$/.test(ident.trim());
  if (idEmail && idMobile) return 'email_or_mobile';
  if (idEmail) return 'email';
  if (idMobile) return 'mobile';
  if (userRe.test(ident)) return 'username';
  if (auto === 'email') return 'email';
  if (auto === 'tel' || auto.startsWith('tel-')) return 'mobile';
  if (/^username/.test(auto)) return 'username';
  if (f.inputmode === 'tel') return 'mobile';
  if (f.inputmode === 'numeric' && String(f.maxlength) === '10') return 'mobile';
  if (type === 'number' && String(f.maxlength) === '10') return 'mobile';
  if (/first[ _-]?name|given[ _-]?name/.test(hay) || auto === 'given-name') return 'name_first';
  if (/last[ _-]?name|sur[ _-]?name|family[ _-]?name/.test(hay) || auto === 'family-name') return 'name_last';
  if (/full[ _-]?name|your name|poora naam| naam/.test(hay) || auto === 'name' ||
      /^(name|naam|fullname)$/.test((f.name || f.id || '').toLowerCase())) return 'name';
  if (/pin ?code|postal|zip/.test(hay)) return 'pincode';
  return 'text';
}

// Setup me field ka prakar bilkul saaf na ho (label/placeholder nahi,
// name bhi aam sa) to andaza lagane ke bajaye admin se prakar
// chunwao — galat pehchan se poora flow galat ho jata hai.
function fieldKindUnclear(f) {
  if (!f || f.kind !== 'text') return false;
  const visible = `${f.label || ''} ${f.placeholder || ''}`.trim();
  if (visible.length >= 3) return false;
  const ident = String(f.name || f.id || '').toLowerCase();
  return !ident || /^(field|input|text|detail|value|data)\d*$/.test(ident);
}

const PROMPTS = {
  mobile: '📱 Apna 10-digit mobile number bhejo:',
  email_or_mobile: '📧📱 Apna email ya 10-digit mobile number bhejo:',
  email: '📧 Apna email bhejo:',
  username: '👤 Apna username bhejo:',
  otp: '🔐 OTP bhejo jo abhi aaya hai:',
  password: '🔑 Password bhejo:',
  dob: '🎂 Date of birth bhejo (DD/MM/YYYY):',
  name: '👤 Apna poora naam bhejo:',
  name_first: '👤 Apna first name bhejo:',
  name_last: '👤 Apna last name bhejo:',
  dob_day: '🎂 Janm ka din (date) bhejo:',
  dob_month: '🎂 Janm ka mahina bhejo:',
  dob_year: '🎂 Janm ka saal bhejo:',
  pincode: '📍 Pincode bhejo:',
  file: '🖼️ Photo/file bhejo jo page maang raha hai:',
  text: null, // uses label
  select: null,
  checkbox: null,
};

function promptFor(field) {
  const kind = field.kind;
  if (kind === 'select') {
    const opts = (field.options || []).map((o, i) => `${i + 1}. ${o.text}`).join('\n');
    return `📋 ${field.label || field.name || 'Option'} choose karo, number bhejo:\n${opts}`;
  }
  if (kind === 'checkbox') return `☑️ "${field.label || field.name || 'Terms'}" — accept karne ke liye YES bhejo:`;
  if (kind === 'challenge_math') return `🧮 Security sawal: ${field.label || 'jawab bhejo'}\nJawab number me bhejo:`;
  if (kind === 'grid') return field.prompt || '🖼️ Grid me sahi box ke number bhejo (jaise 1,4,7):';
  if (kind === 'accounts') return field.prompt || '👥 Purana account login karna hai ya naya banana hai? "naya" ya account ka number bhejo:';
  if (kind === 'general') return field.prompt || '🤔 Page par ye dikh raha hai. Kya karun, batao:';
  if (kind === 'otp' && field.label && /\d{4,8}/.test(field.label)) {
    // Demo/test sites OTP label me dikhati hain — user ko wahi dikhao
    return `🔐 OTP bhejo (${field.label}):`;
  }
  if (PROMPTS[kind]) return PROMPTS[kind];
  const label = field.label || field.placeholder || field.name || 'detail';
  return `✍️ ${label} bhejo:`;
}

const NEXT_RE = /submit|next|continue|proceed|verify|send otp|get otp|register|sign ?up|sign ?in|log ?in|confirm|done|aage|bhejo|create( new)? account|activate|allow|accept|agree|get started|join|start now|open account/i;
const AVOID_RE = /resend|retake|camera|forgot|back|cancel|skip|log ?in karo|sign ?up karo|privacy|terms|about|help|contact|^home$|\(icon button\)/i;

// Button options seemit + sahi kram (2026-12-18): pehle page ke saare
// link/nav/menu bhi button ban kar 11-12 options admin ko ja rahe the,
// galat chunne par setup fail. Ab sirf form se jude / submit / aage
// badhne wale, zyada se zyada 5, sabse sahi pehle. Nav/footer/header/
// menu/tab/icon/avoid wale bahar. Text log me nahi, sirf ginti.
function buttonScore(b) {
  const text = String(b.text || '').trim();
  if (!text || text === '(icon button)') return -100;
  if (['nav', 'footer', 'header'].includes(b.zone)) return -100;
  if (['menuitem', 'tab', 'option'].includes(b.role)) return -100;
  if (AVOID_RE.test(text)) return -100;
  let score = 0;
  if (b.type === 'submit') score += 50;
  if (b.inForm || b.zone === 'form') score += 40;
  if (/^(verify|next|continue|submit|sign ?up|confirm|send otp|verify otp|verify and activate|create new account|register|proceed|done)$/i.test(text)) score += 45;
  else if (NEXT_RE.test(text)) score += 35;
  if (b.tag === 'button' || b.tag === 'input') score += 10;
  else if (b.role === 'button') score += 5;
  else if (b.tag === 'a') score -= 25; // plain link aam taur par nav hota hai
  if (text.length > 40) score -= 15;
  return score;
}
function rankButtons(buttons, limit = 5) {
  return (buttons || [])
    .map((b) => ({ ...b, score: buttonScore(b) }))
    .filter((b) => b.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
// Ek saaf button ho to setup me sawaal hi na puuchho: akela candidate,
// ya sabse upar wala dusre se bahut aage aur pakka submit/aage wala.
function autoPickButton(buttons) {
  const ranked = rankButtons(buttons);
  if (!ranked.length) return null;
  if (ranked.length === 1) return ranked[0];
  if (ranked[0].score >= 75 && ranked[0].score - ranked[1].score >= 30) return ranked[0];
  return null;
}
function pickButton(buttons) {
  return autoPickButton(buttons) || rankButtons(buttons)[0] || null;
}

module.exports = { inspectPage, classifyField, fieldKindUnclear, promptFor, pickButton, rankButtons, autoPickButton, buttonScore };
