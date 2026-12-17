'use strict';
// Site link ki chhoti galti khud theek karo (2026-12-17, PAGE-408 fix).
// Admin link dete waqt https:// bhool jaye, aage-peeche space aa jaye ya
// "https:/" jaisi chhoti galti ho to bot khud sudhaar le — setup sirf
// is wajah se na atke. Link kahin print/log nahi hota (privacy niyam).
function normalizeUrl(raw) {
  let u = String(raw == null ? '' : raw).trim();
  if (!u) return u;
  // Beech me galti se aaye space hata do (copy-paste me aksar hota hai),
  // lekin path ke andar ke asal space %20 ban jayein, link toote nahi.
  u = u.replace(/^["'<]+|["'>]+$/g, '').trim();
  if (/^\/\//.test(u)) u = 'https:' + u;
  u = u.replace(/^(https?):\/(?![/])/i, '$1://'); // https:/x -> https://x
  u = u.replace(/^(https?):\/\/+/i, '$1://'); // https:///x -> https://x
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u.replace(/^\/+/, '');
  // Host/path ke beech ka space encode karo, baaki trim pehle ho chuka.
  u = u.replace(/ /g, '%20');
  return u;
}

function looksLikeUrl(raw) {
  const u = normalizeUrl(raw);
  try {
    const parsed = new URL(u);
    return /^https?:$/.test(parsed.protocol) && parsed.hostname.includes('.') ||
      parsed.hostname === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(parsed.hostname);
  } catch (_) {
    return false;
  }
}

module.exports = { normalizeUrl, looksLikeUrl };
