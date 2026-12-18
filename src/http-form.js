'use strict';
// HTTP form discovery (2026-12-18, speed target 5-7s): browser ke
// bahut saare bade script jawab public/tunnel raaste par kat sakte
// hain, isliye setup me pehle proxy se seedha document (HTML) laakar
// form parse karo. Ye module shudh parser hai — koi network, koi log
// nahi. Site ka naam/URL/text yahan se bahar log me kabhi nahi jata;
// caller sirf ginti + issue code log karta hai. Saved flow me wahi
// structure jata hai jo browser setup banata hai (fields/button/
// directForm), aur wo flow pehle ki tarah encrypted save hota hai.

function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/gi, '"').replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&');
}

function stripTags(html) {
  return decodeEntities(String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ').trim();
}

// Ek tag ke attributes: name -> value (bina value wala attr = '').
function parseAttrs(attrText) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g;
  let m;
  while ((m = re.exec(String(attrText || '')))) {
    const name = m[1].toLowerCase();
    if (name in attrs) continue;
    attrs[name] = decodeEntities(m[2] !== undefined ? m[2]
      : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '');
  }
  return attrs;
}

const CAPTCHA_TOKEN_FIELDS = {
  recaptcha: 'g-recaptcha-response',
  hcaptcha: 'h-captcha-response',
  turnstile: 'cf-turnstile-response',
};

// Captcha widget static HTML me: class + data-sitekey. Bot khud
// checkbox kabhi nahi dabata — token sirf Arkose API se aata hai.
function detectCaptcha(html, pageUrl) {
  const kinds = [
    ['turnstile', /cf-turnstile|challenges\.cloudflare\.com/i],
    ['recaptcha', /g-recaptcha|google\.com\/recaptcha/i],
    ['hcaptcha', /h-captcha|hcaptcha\.com/i],
  ];
  for (const [kind, re] of kinds) {
    if (!re.test(html)) continue;
    // Usi tag par data-sitekey dhundho jahan captcha class hai.
    let sitekey = '';
    const tagRe = /<[a-z][^>]*>/gi;
    let m;
    while ((m = tagRe.exec(html))) {
      if (!re.test(m[0])) continue;
      const attrs = parseAttrs(m[0].replace(/^<[a-z][^\s/>]*/i, ''));
      if (attrs['data-sitekey']) { sitekey = attrs['data-sitekey']; break; }
    }
    if (!sitekey) {
      const all = [...html.matchAll(/data-sitekey\s*=\s*["']([^"']+)["']/gi)];
      if (all.length === 1) sitekey = all[0][1];
    }
    const cap = { kind, sitekey };
    const meta = /<meta[^>]*name\s*=\s*["']captcha-solve-url["'][^>]*>/i.exec(html);
    if (meta) {
      const content = parseAttrs(meta[0].replace(/^<meta/i, '')).content;
      if (content && pageUrl) {
        try {
          const u = new URL(content, pageUrl);
          if (u.origin === new URL(pageUrl).origin) cap.solveUrl = u.href;
        } catch (_) {}
      }
    }
    return cap;
  }
  return null;
}

function labelMap(html) {
  const map = new Map(); // for-id -> text
  const re = /<label\b([^>]*)>([\s\S]*?)<\/label>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = parseAttrs(m[1]);
    if (attrs.for) map.set(attrs.for, stripTags(m[2]).slice(0, 120));
  }
  return map;
}

// Field ke aas-paas wala <label>...</label> (wrap wala) — position se.
function wrappingLabel(html, pos) {
  const before = html.slice(Math.max(0, pos - 600), pos);
  const open = before.toLowerCase().lastIndexOf('<label');
  if (open < 0) return '';
  if (before.toLowerCase().lastIndexOf('</label>') > open) return '';
  const after = html.slice(pos, pos + 600);
  const close = after.toLowerCase().indexOf('</label>');
  if (close < 0) return '';
  return stripTags(before.slice(open) + ' ' + after.slice(0, close)).slice(0, 120);
}

// Field ke turant baad wala <label> (checkbox ke saath aam hai).
function followingLabel(html, pos) {
  const after = html.slice(pos, pos + 400);
  const m = /^[^<]{0,40}<label\b[^>]*>([\s\S]*?)<\/label>/i.exec(after) ||
    /^<[^>]+>\s*<label\b[^>]*>([\s\S]*?)<\/label>/i.exec(after);
  return m ? stripTags(m[1]).slice(0, 120) : '';
}

function isHiddenLike(attrs) {
  const style = String(attrs.style || '').replace(/\s+/g, '').toLowerCase();
  if (/display:none|visibility:hidden/.test(style)) return true;
  if (String(attrs['aria-hidden'] || '').toLowerCase() === 'true') return true;
  if (/honeypot|hp-field|hidden-field/i.test(`${attrs.class || ''} ${attrs.id || ''} ${attrs.name || ''}`)) return true;
  return false;
}

// Ek form ke andar ke field/button/hidden. Field shape browser wale
// inspectPage jaisa hi hai taaki classify/prompt wahi chalein.
function parseFormInner(inner, labels, fieldBase, btnBase) {
  const fields = [];
  const buttons = [];
  const hidden = [];   // {name, value} — CSRF/hidden, sirf memory me
  const defaults = {}; // pehle se bhare/readonly field ke value
  let idx = fieldBase;
  let btnIdx = btnBase;

  const addButton = (text, type, name, value) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 60) || '(icon button)';
    if (buttons.some((b) => b.text.toLowerCase() === t.toLowerCase())) return;
    buttons.push({ idx: btnIdx++, text: t, type: type || '', name: name || '', value: value || '' });
  };

  // Token scan: input / select / textarea / button, kram me.
  const tokenRe = /<input\b([^>]*)>|<select\b([^>]*)>([\s\S]*?)<\/select>|<textarea\b([^>]*)>([\s\S]*?)<\/textarea>|<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
  let m;
  while ((m = tokenRe.exec(inner))) {
    const pos = m.index;
    if (m[1] !== undefined) { // input
      const a = parseAttrs(m[1]);
      const type = String(a.type || 'text').toLowerCase();
      if (type === 'hidden') {
        if (a.name) hidden.push({ name: a.name, value: a.value || '' });
        continue;
      }
      if (['submit', 'button', 'image'].includes(type)) {
        addButton(a.value || a.alt || a['aria-label'] || 'Submit', 'submit', a.name, a.value);
        continue;
      }
      if (type === 'reset') continue;
      if ('disabled' in a) continue;
      if (isHiddenLike(a)) { // honeypot/chhupa field: poochho mat, default bhejo
        if (a.name) defaults[a.name] = a.value || '';
        continue;
      }
      const label = (a.id && labels.get(a.id)) || wrappingLabel(inner, pos) ||
        followingLabel(inner, pos + m[0].length) || a['aria-label'] || '';
      const field = {
        idx: idx++, tag: 'input', type,
        name: a.name || '', id: a.id || '',
        placeholder: a.placeholder || '', label,
        autocomplete: a.autocomplete || '', inputmode: a.inputmode || '',
        maxlength: a.maxlength || '',
        checked: 'checked' in a ? true : undefined,
        value: a.value || '',
      };
      if ('readonly' in a) { if (a.name) defaults[a.name] = a.value || ''; continue; }
      // Pehle se bhara field browser setup bhi nahi poochhta — default
      // submit me jayega, saved flow me purana value band nahi hoga.
      if (field.value && !['checkbox', 'radio'].includes(type)) {
        if (a.name) defaults[a.name] = field.value;
        continue;
      }
      fields.push(field);
    } else if (m[2] !== undefined) { // select
      const a = parseAttrs(m[2]);
      if ('disabled' in a) continue;
      const options = [];
      const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
      let om;
      while ((om = optRe.exec(m[3] || ''))) {
        const oa = parseAttrs(om[1]);
        const text = stripTags(om[2]);
        const value = 'value' in oa ? oa.value : text;
        if (value) options.push({ value, text: text || value });
      }
      const label = (a.id && labels.get(a.id)) || wrappingLabel(inner, pos) ||
        followingLabel(inner, pos + m[0].length) || a['aria-label'] || '';
      fields.push({
        idx: idx++, tag: 'select', type: 'select',
        name: a.name || '', id: a.id || '', placeholder: '', label,
        autocomplete: a.autocomplete || '', inputmode: '', maxlength: '',
        options,
      });
    } else if (m[4] !== undefined) { // textarea
      const a = parseAttrs(m[4]);
      const type = 'textarea';
      if ('disabled' in a) continue;
      // Captcha token textarea field nahi hai — token API se aayega.
      if (Object.values(CAPTCHA_TOKEN_FIELDS).includes(a.name || '')) continue;
      const value = decodeEntities(m[5] || '').trim();
      if (isHiddenLike(a)) { if (a.name) defaults[a.name] = value; continue; }
      if (value) { if (a.name) defaults[a.name] = value; continue; }
      const label = (a.id && labels.get(a.id)) || wrappingLabel(inner, pos) ||
        followingLabel(inner, pos + m[0].length) || a['aria-label'] || '';
      fields.push({
        idx: idx++, tag: 'textarea', type,
        name: a.name || '', id: a.id || '',
        placeholder: a.placeholder || '', label,
        autocomplete: a.autocomplete || '', inputmode: '', maxlength: a.maxlength || '',
        value: '',
      });
    } else if (m[6] !== undefined) { // button
      const a = parseAttrs(m[6]);
      if ('disabled' in a) continue;
      const type = String(a.type || 'submit').toLowerCase();
      if (type === 'reset') continue;
      addButton(stripTags(m[7]) || a['aria-label'] || a.value || 'Submit',
        type, a.name, a.value);
    }
  }
  return { fields, buttons, hidden, defaults };
}

function scoreForm(form) {
  const hay = `${form.action} ${form.buttons.map((b) => b.text).join(' ')}`.toLowerCase();
  const kinds = form.fields.map((f) =>
    `${f.type} ${f.name} ${f.id} ${f.placeholder} ${f.label}`.toLowerCase()).join(' | ');
  let score = 0;
  if (/sign ?up|register|create|join|get started/.test(hay)) score += 40;
  if (/password/.test(kinds)) score += 15;
  if (/e-?mail/.test(kinds)) score += 12;
  if (/username|user name/.test(kinds)) score += 10;
  if (/\bname\b|full name/.test(kinds)) score += 6;
  if (/mobile|phone|otp|dob|birth/.test(kinds)) score += 6;
  score += Math.min(form.fields.length, 8) * 2;
  if (/log ?in|sign ?in/.test(hay) && !/sign ?up|register|create/.test(hay)) score -= 45;
  if (/search/.test(hay) || (form.fields.length === 1 && /search|query/.test(kinds))) score -= 60;
  if (/newsletter|subscribe|forgot|reset password/.test(hay)) score -= 40;
  return score;
}

function isLoginOnly(form) {
  const hay = `${form.action} ${form.buttons.map((b) => b.text).join(' ')}`.toLowerCase();
  return /log ?in|sign ?in/.test(hay) &&
    !/sign ?up|register|create( new)? account|join/.test(hay);
}

// Poora HTML parse: saare form + page-level ginti. Return shape
// inspectPage jaisa (fields/buttons/captcha/challenge/diag/directForm)
// + forms[] aur chuna hua form. Text sirf memory me rehta hai.
function parsePage(html, pageUrl) {
  const rawText = String(html || '');
  // Script/style ke andar likha "<form>" asal form nahi hai (SPA shell
  // me aisa hota hai) — parse se pehle hatao.
  const text = rawText
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const labels = labelMap(text);
  const forms = [];
  let fieldBase = 0, btnBase = 0;
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let m;
  while ((m = formRe.exec(text))) {
    const a = parseAttrs(m[1]);
    let action = pageUrl || '';
    try { action = new URL(a.action || pageUrl, pageUrl).toString(); } catch (_) {}
    const inner = parseFormInner(m[2], labels, fieldBase, btnBase);
    fieldBase += inner.fields.length;
    btnBase += inner.buttons.length;
    const form = {
      action,
      method: String(a.method || 'get').toLowerCase() === 'post' ? 'post' : 'get',
      enctype: String(a.enctype || 'application/x-www-form-urlencoded').toLowerCase(),
      fields: inner.fields, buttons: inner.buttons,
      hidden: inner.hidden, defaults: inner.defaults,
      captcha: detectCaptcha(m[2], pageUrl),
    };
    form.score = scoreForm(form);
    forms.push(form);
  }
  // Form ke bahar ke button/link sirf ginti ke liye (SPA pehchan).
  const pageButtons = (text.match(/<button\b/gi) || []).length;
  const links = (text.match(/<a\b[^>]*href=/gi) || []).length;
  const inputsTotal = (text.match(/<(input|select|textarea)\b/gi) || []).length;
  const bodyText = stripTags(text).slice(0, 1600);
  const title = stripTags((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(text) || [])[1] || '');
  const heading = stripTags((/<h[12][^>]*>([\s\S]*?)<\/h[12]>/i.exec(text) || [])[1] || '').slice(0, 120);
  const demoOtp = (bodyText.match(/demo otp:?\s*(\d{4,8})/i) || [])[1] || null;
  const captcha = (forms.find((f) => f.captcha) || {}).captcha ||
    detectCaptcha(text, pageUrl);
  const usable = forms.filter((f) => f.fields.length && !isLoginOnly(f));
  usable.sort((x, y) => y.score - x.score);
  const form = usable[0] || null;
  return {
    url: pageUrl || '', title, heading, bodyText, demoOtp,
    forms, form,
    fields: form ? form.fields : [],
    buttons: form ? form.buttons : [],
    captcha: form ? (form.captcha || captcha) : captcha,
    prefetchCaptcha: null,
    directForm: form ? {
      action: form.action, method: form.method, enctype: form.enctype,
      hidden: form.hidden.map((h) => h.name),
    } : null,
    challenge: {
      verifyHuman: /verify you are human|checking your browser|i'?m not a robot/i.test(bodyText),
      checkpoint: /we detected unusual activity|security checkpoint|unusual activity/i.test(bodyText),
      wasThisYou: /was this you/i.test(bodyText),
      videoVerification: /video verification|age verify karo/i.test(bodyText),
      accountsList: false,
      blocked: /access temporarily blocked|security block|too many (requests|attempts)|temporarily blocked/i.test(bodyText),
      cooldownMinutes: null, mathQuestion: null, grid: null, errText: '',
    },
    diag: {
      elements: (text.match(/<[a-z][^>]*>/gi) || []).length,
      inputs: inputsTotal,
      buttonsRaw: pageButtons + links,
      links, iframesSame: 0,
      iframesCross: (text.match(/<iframe\b/gi) || []).length,
      canvas: (text.match(/<canvas\b/gi) || []).length,
      textLen: bodyText.length,
      forms: forms.length,
    },
  };
}

// HTTP setup ke liye form pakka kaam ka hai ya nahi. Na ho to browser
// wala purana rasta chalega (SPA, file/grid, bina naam wale field...).
function formUsableForHttp(info) {
  const form = info && info.form;
  if (!form || !form.fields.length) return false;
  if (isLoginOnly(form)) return false;
  if (/text\/plain/i.test(form.enctype || '')) return false;
  if (form.fields.some((f) => !f.name)) return false;
  if (form.fields.some((f) => f.type === 'file')) return false;
  if (info.challenge && (info.challenge.verifyHuman || info.challenge.blocked)) return false;
  const cap = form.captcha || info.captcha;
  if (cap && !cap.sitekey) return false; // widget hai, key nahi — browser
  return true;
}

// Set-Cookie header(s) se Cookie header banao (session ke saath).
function cookiesFromHeaders(headers, existing) {
  const jar = new Map();
  const add = (pair) => {
    const i = pair.indexOf('=');
    if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  };
  if (existing) String(existing).split(';').forEach((p) => add(p.trim()));
  const h = headers || {};
  let raw = h['set-cookie'] || h['Set-Cookie'] || [];
  if (!Array.isArray(raw)) raw = [raw];
  for (const sc of raw) {
    // Ek string me kai cookie comma se jude ho sakte hain (expires me
    // bhi comma hota hai) — sirf pehla name=value hissa pakdo.
    const first = String(sc).split(';')[0].trim();
    if (first) add(first);
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function encodeBody(values, enctype) {
  const entries = Object.entries(values || {})
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => [k, String(v)]);
  if (/multipart\/form-data/i.test(enctype || '')) {
    const boundary = `----FormFillBoundary${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const body = entries.map(([k, v]) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${k.replace(/"/g, '')}"\r\n\r\n${v}\r\n`).join('') +
      `--${boundary}--\r\n`;
    return { body, contentType: `multipart/form-data; boundary=${boundary}` };
  }
  return {
    body: new URLSearchParams(entries).toString(),
    contentType: 'application/x-www-form-urlencoded',
  };
}

const SUCCESS_RE = /account created|successfully|thank you|congratulations|welcome to|registration (complete|successful)|check your (e-?mail|inbox)|verify your (e-?mail|account)|verification (e-?mail|link) (sent|bheja)|account ban gaya/i;
const ERROR_RE = /already (exists|registered|taken)|invalid|incorrect|error|required|captcha|otp (galat|wrong|expired|invalid)|wrong (password|otp|code)|password (too|weak|must)|please (enter|fill|complete)|try again|failed/i;

// Submit ke jawab ki qisam. Body text bahar kabhi nahi jata — sirf
// ye qisam aur ginti. 'next' = agla step form (OTP jaisa) mila.
function classifyResponse({ status, body, location, pageUrl }) {
  const text = String(body || '');
  const loc = String(location || '');
  if (status >= 300 && status < 400 && loc) {
    if (/success|welcome|dashboard|home|verify|check|thank/i.test(loc)) return 'success';
    if (/login|sign-?in|error/i.test(loc)) return 'ambiguous';
    return 'success'; // signup ke baad redirect aam taur par aage ka hai
  }
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const j = JSON.parse(trimmed);
      if (j && (j.ok === true || j.success === true || j.status === 'success')) return 'success';
      if (j && (j.ok === false || j.success === false || j.error || j.errors)) return 'error';
    } catch (_) {}
  }
  const info = parsePage(text, pageUrl);
  const plain = info.bodyText;
  if (SUCCESS_RE.test(plain)) return 'success';
  if (info.form && info.form.fields.length) {
    const hasOtp = info.form.fields.some((f) =>
      /otp|one.?time|verification code/i.test(`${f.name} ${f.label} ${f.placeholder}`));
    if (hasOtp && !/invalid|incorrect|galat/i.test(plain)) return 'next';
    if (ERROR_RE.test(plain)) return 'error';
    return 'next';
  }
  if (ERROR_RE.test(plain)) return 'error';
  if (status >= 400) return 'error';
  return 'ambiguous';
}

module.exports = {
  parsePage, formUsableForHttp, cookiesFromHeaders, encodeBody,
  classifyResponse, CAPTCHA_TOKEN_FIELDS, decodeEntities, stripTags,
};
