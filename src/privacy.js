// Privacy Encryption (2026-12-17, Arbaz ki maang).
//
// Auto Create ki site details (site naam, signup URL, saved flow) DB me
// AES-256-GCM encrypted rehti hain — plain text DB/log/report me kahin
// nahi jata. Admin ek Privacy Passphrase set karta hai; usse key banti
// hai (scrypt), passphrase khud kahin save nahi hota. Bot restart ke
// baad site details tab tak band (locked) rehti hain jab tak admin
// passphrase de kar unlock na kare.
//
// Kaise kaam karta hai:
//   - Ek master key (MK, random 32 byte) site details encrypt karti hai.
//   - Passphrase set hone se pehle MK DB settings me rehti hai
//     (privacy_local_key) taaki nayi site ki details hamesha encrypted
//     hi save hon, Privacy Mode OFF ho tab bhi. Ye sirf "DB file khul
//     jaye to plain na dikhe" wali parat hai.
//   - Passphrase set hote hi MK passphrase se bani key se bandh (wrap)
//     kar di jati hai aur plain MK settings se hata di jati hai. Phir
//     MK sirf bot ki memory me rehti hai, unlock ke baad.
//   - Passphrase badalna: purana de kar MK kholo, naye se bandh do —
//     site details dobara encrypt nahi karni padti.
//   - Passphrase bhool gaye to site details wapas nahi milengi.
//
// Sach wali seema: isse aam halat me server par kaam karne wale ko site
// naam/details nahi dikhte, lekin bot jis server par chalta hai uska
// malik chahe to code badal sakta hai — ye poori guarantee nahi hai,
// majboot parat hai.
const crypto = require('crypto');
const db = require('./db');

const MIN_PASSPHRASE = 6;

// Unlock ke baad master key sirf memory me. Restart = locked.
let masterKey = null;

function privacyOn() {
  return db.getSetting('privacy_on', '0') === '1';
}

function passphraseSet() {
  return Boolean(db.getSetting('privacy_wrapped_key', ''));
}

// Local key (passphrase set hone se pehle wali halat). Passphrase set
// hote hi ye settings se hat jati hai.
function localKey() {
  let hex = db.getSetting('privacy_local_key', '');
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) {
    hex = crypto.randomBytes(32).toString('hex');
    db.setSetting('privacy_local_key', hex);
  }
  return Buffer.from(hex, 'hex');
}

// Abhi encrypt/decrypt karne ki key hai ya nahi.
//  - Passphrase set nahi: local key se hamesha khula (purana vyavhaar).
//  - Passphrase set hai: sirf unlock ke baad.
function currentKey() {
  if (!passphraseSet()) {
    if (!masterKey) masterKey = localKey();
    return masterKey;
  }
  return masterKey;
}

function isUnlocked() {
  return Boolean(currentKey());
}

function status() {
  return {
    on: privacyOn(),
    passphraseSet: passphraseSet(),
    unlocked: isUnlocked(),
  };
}

function deriveKey(passphrase, salt) {
  return crypto.scryptSync(String(passphrase), salt, 32, { N: 16384, r: 8, p: 1 });
}

function aesEncrypt(key, plainBuf) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function aesDecrypt(key, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('encrypted format galat hai');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64'));
  decipher.setAuthTag(Buffer.from(parts[2], 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(parts[3], 'base64')), decipher.final(),
  ]);
}

// Site details (object) encrypt karo. Locked ho to saaf error —
// plain save karne ka koi rasta nahi rakha gaya hai.
function encryptDetails(obj) {
  const key = currentKey();
  if (!key) {
    throw new Error('🔒 Privacy locked hai — pehle admin passphrase de kar unlock karo, tabhi site details save hongi.');
  }
  return aesEncrypt(key, Buffer.from(JSON.stringify(obj), 'utf8'));
}

function decryptDetails(stored) {
  const key = currentKey();
  if (!key || !stored) return null;
  try {
    return JSON.parse(aesDecrypt(key, stored).toString('utf8'));
  } catch (_) {
    return null;
  }
}

// Passphrase se master key bandh kar settings me rakho. Plain local
// key settings se hata do.
function wrapMasterKey(passphrase) {
  const salt = crypto.randomBytes(16);
  const kek = deriveKey(passphrase, salt);
  const wrapped = aesEncrypt(kek, masterKey);
  db.setSetting('privacy_salt', salt.toString('base64'));
  db.setSetting('privacy_wrapped_key', wrapped);
  db.setSetting('privacy_local_key', '');
}

// Pehli baar passphrase set karo. Jo master key abhi chal rahi hai
// (local key) wahi bandh jati hai, isliye pehle se encrypted site
// details waise hi khulti rehti hain.
function setPassphrase(passphrase) {
  const p = String(passphrase || '');
  if (p.length < MIN_PASSPHRASE) {
    return { ok: false, error: `Passphrase kam se kam ${MIN_PASSPHRASE} character ka rakho — lamba rakho, yahi site details ki chaabi hai.` };
  }
  if (passphraseSet()) {
    return { ok: false, error: 'Passphrase pehle se set hai. Badalna hai to purana passphrase de kar badlo.' };
  }
  currentKey(); // masterKey taiyaar karo (local key)
  wrapMasterKey(p);
  return { ok: true };
}

// Passphrase de kar unlock karo. Galat ho to saaf error, kuch nahi khulta.
function unlock(passphrase) {
  if (!passphraseSet()) return { ok: true, already: true };
  if (masterKey) return { ok: true, already: true };
  const salt = Buffer.from(db.getSetting('privacy_salt', ''), 'base64');
  const wrapped = db.getSetting('privacy_wrapped_key', '');
  try {
    const kek = deriveKey(String(passphrase || ''), salt);
    const mk = aesDecrypt(kek, wrapped);
    if (mk.length !== 32) throw new Error('key size galat');
    masterKey = mk;
    return { ok: true };
  } catch (_) {
    return { ok: false, error: '❌ Galat passphrase. Site details band hi rahengi — sahi passphrase de kar dobara try karo.' };
  }
}

// Dobara band karo (memory se key mita do). Passphrase set na ho to
// lock ka koi matlab nahi — local key se khula rehta hai.
function lock() {
  if (!passphraseSet()) return { ok: false, error: 'Passphrase set hi nahi hai — pehle passphrase set karo, phir lock kaam karega.' };
  if (masterKey) { masterKey.fill(0); masterKey = null; }
  return { ok: true };
}

// Passphrase badlo: purana sahi ho tabhi naya lagega.
function changePassphrase(oldPassphrase, newPassphrase) {
  const p = String(newPassphrase || '');
  if (p.length < MIN_PASSPHRASE) {
    return { ok: false, error: `Naya passphrase kam se kam ${MIN_PASSPHRASE} character ka rakho.` };
  }
  if (!passphraseSet()) return setPassphrase(p);
  // Purana verify karo (unlock ki koshish; pehle se khula ho to bhi
  // purana check karna zaroori hai).
  const salt = Buffer.from(db.getSetting('privacy_salt', ''), 'base64');
  const wrapped = db.getSetting('privacy_wrapped_key', '');
  let mk;
  try {
    mk = aesDecrypt(deriveKey(String(oldPassphrase || ''), salt), wrapped);
    if (mk.length !== 32) throw new Error('key size galat');
  } catch (_) {
    return { ok: false, error: '❌ Purana passphrase galat hai — passphrase nahi badla.' };
  }
  masterKey = mk;
  wrapMasterKey(p);
  return { ok: true };
}

// Privacy Mode ON/OFF. ON karne ke liye passphrase zaroori hai —
// bina passphrase ke masking sirf dikhawa hoti, details DB key se
// khul jati.
function setPrivacyOn(on) {
  if (on && !passphraseSet()) {
    return { ok: false, error: '🔒 Pehle Privacy Passphrase set karo, phir Privacy Mode ON hoga.' };
  }
  db.setSetting('privacy_on', on ? '1' : '0');
  return { ok: true, on: privacyOn() };
}

// Manual details masking (2026-12-17): Privacy Mode ON ho ya OFF,
// manual user ki email/username hisaab/admin khabar me hamesha masked.
// Poori details sirf account banane wale user ko result me milti hain;
// DB me username/email/name details_enc me AES-256-GCM encrypted rehte
// hain (passphrase wali master key se), columns me masked hi rehta hai.
function maskEmail(email) {
  const v = String(email || '').trim();
  const at = v.indexOf('@');
  if (at < 1) return v ? '•••' : null;
  const domain = v.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${v[0]}•••@•••${tld}`;
}

function maskUsername(username) {
  const v = String(username || '').trim().replace(/^@/, '');
  if (!v) return null;
  return `${v[0]}•••`;
}

function maskMobile(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  if (!digits) return null;
  return `••••••${digits.slice(-2)}`;
}

// Kisi text me se manual details aur aam secret pattern hata do.
// Exact values (password/OTP/naam jo user ne diye) pehle, phir email,
// mobile, labeled password/OTP/code/token aur URL pattern. Ye log,
// hisaab, admin khabar aur issue message — sab par lagta hai.
function scrubSensitive(text, values = []) {
  // Apna issue-code wala hissa scrub se bacha kar rakho — wo pehle se
  // saaf hai (sirf qisam + code), aur "code: OTP-401" ko OTP samajh
  // kar chhupana nahi hai.
  const issueParts = [];
  const protectedText = String(text == null ? '' : text).replace(
    /Issue: [^\n()]*\(code: [A-Z]+-\d{3}\)/g,
    (m) => { issueParts.push(m); return `\u0001ISSUE${issueParts.length - 1}\u0001`; });
  let t = scrub(protectedText, null);
  const exact = [...new Set((values || [])
    .map((v) => String(v == null ? '' : v).trim())
    .filter((v) => v.length >= 3))]
    .sort((a, b) => b.length - a.length);
  for (const v of exact) t = t.split(v).join('•••');
  t = t.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '•••@•••');
  t = t.replace(/\b(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, '••••••');
  t = t.replace(/\b(password|passwd|pwd|otp|code|token|secret|api[_ -]?key)\b\s*[:=]?\s*[^\s,;]+/gi, '$1: •••');
  t = t.replace(/\b\d{4,8}\b/g, (m) => (/^(19|20)\d{2}$/.test(m) ? m : '•••'));
  t = t.replace(/\u0001ISSUE(\d+)\u0001/g, (_, i) => issueParts[Number(i)] || '');
  return t;
}

// Issue message (2026-12-17): Arbaz issue paste karke bhej sake, isliye
// error me sirf issue ki qisam + chhota code jata hai — site ka naam,
// URL, email, username, password, OTP, token ya site se aaya text
// kabhi nahi. Asli wajah classify hoti hai, echo nahi hoti.
function issueFor(raw, fallbackCode) {
  const t = String(raw == null ? '' : raw).toLowerCase();
  const pick = (code, label) => ({ code, label, message: `Issue: ${label} (code: ${code})` });
  if (/privacy locked|locked hai|passphrase/.test(t)) return pick('LOCK-423', 'privacy locked hai, admin unlock kare');
  if (/run-timeout|run timeout|bahut der ho gayi|run atka/.test(t)) return pick('RUN-408', 'run me bahut der ho gayi, band kar diya — dobara try karo');
  if (/proxy-not-set|proxy set nahi/.test(t)) return pick('PROXY-503', 'proxy set nahi hai — admin panel me proxy key dalo, page direct nahi khulega');
  if (/form nahi mila|no form|empty-fields|khali fields/.test(t)) return pick('FORM-404', 'page par form nahi mila');
  if (/button nahi mila|submit button|button not found|no button/.test(t)) return pick('BTN-404', 'page par button nahi mila');
  if (/image challenge|grid|tile/.test(t)) return pick('GRID-422', 'image challenge pura nahi hua');
  if (/captcha|recaptcha|turnstile|hcaptcha|arkose/.test(t)) return pick('CAP-403', 'captcha solve nahi hua');
  if (/site-blocked|bot-blocked|access denied|403 forbidden|http 403|status 403/.test(t)) return pick('BLOCK-403', 'site ne bot ko roka hai, thodi der baad dobara try karo');
  if (/security block|blocked|cooldown|too many|rate limit|429/.test(t)) return pick('BLOCK-429', 'site ne security block lagaya hai, thodi der baad try karo');
  if (/blank-page|khali page|empty page|page khali/.test(t)) return pick('PAGE-204', 'page khali aaya, site ne kuch nahi bheja');
  if (/link-not-found|enotfound|err_name_not_resolved|dns|http 404|status 404|name not resolved/.test(t)) return pick('LINK-404', 'link nahi mila, link check karke dobara bhejo');
  if (/cert|ssl|tls|err_cert/.test(t)) return pick('LINK-495', 'site ke certificate me dikkat hai, link check karo');
  if (/otp|verification code|galat code|wrong code|code expire/.test(t)) return pick('OTP-401', 'OTP galat ya expire ho gaya');
  if (/timeout|timed out|page.*load|navigation|net::|err_|connection|network|fetch failed|socket|econn/.test(t)) return pick('PAGE-408', 'page load nahi hua');
  if (/chromium|browser.*connect|browser.*launch|websocket|cdp/.test(t)) return pick('BRW-503', 'browser service se connect nahi hua');
  if (/cancel|rok diya|band kar diya|stopped/.test(t)) return pick('STOP-499', 'run rok diya gaya');
  if (/bahut steps|aage badhne ka raasta|page par.*nahi mila|not found|404/.test(t)) return pick('PAGE-404', 'page par aage ka raasta nahi mila');
  if (/galat|invalid|reject|already|exists|taken|password.*weak|detail/.test(t)) return pick('FORM-422', 'site ne details accept nahi ki');
  if (fallbackCode) return pick(fallbackCode, 'kuch gadbad ho gayi, dobara try karo');
  return pick('GEN-500', 'kuch gadbad ho gayi, dobara try karo');
}

function issueMessage(raw, fallbackCode) {
  return issueFor(raw, fallbackCode).message;
}

// Masked label: Privacy ON par admin/website/hisaab/log me site ka
// asli naam nahi, sirf ye dikhega.
function maskedName(siteId) {
  return `Site-${siteId}`;
}

// Kisi text me se site naam/URL aur aam URL hata do (log/hisaab ke
// liye). Privacy ON ho ya details locked hon, ye chalana hai.
function scrub(text, site) {
  let t = String(text == null ? '' : text);
  if (site) {
    for (const secret of [site.url, site.name]) {
      if (secret && secret.length > 2 && !secret.startsWith('Site-')) {
        t = t.split(secret).join('•••');
      }
    }
  }
  // Koi bhi URL bacha ho to use bhi hatao.
  t = t.replace(/https?:\/\/[^\s"'<>]+/gi, '•••');
  return t;
}

module.exports = {
  MIN_PASSPHRASE,
  privacyOn, passphraseSet, isUnlocked, status,
  encryptDetails, decryptDetails,
  setPassphrase, unlock, lock, changePassphrase, setPrivacyOn,
  maskedName, scrub,
  maskEmail, maskUsername, maskMobile, scrubSensitive,
  issueFor, issueMessage,
};
