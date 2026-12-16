// User language choice (2026-12-15): English / Hindi (Roman).
// Keyboard button labels stay English (routing), messages badalte hain.
const STRINGS = {
  en: {
    welcome: '👋 Welcome to FormFill Bot!\n\n⚡ ENTER MOBILE NUMBER 📍\n\n➡️ Enter your 10-digit mobile number:',
    maintenance: '🔧 Bot is under maintenance. Please try again later.',
    sending: 'Sending OTP...',
    otpSent: '✅ OTP sent! Please send the OTP here (6 digits). You have 5 minutes.',
    blocked: 'You are blocked from using this bot. Please contact the admin.',
    noPoints: '🪙 You have 0 points. Refer friends or claim the daily bonus to earn points.',
    langSet: '🌐 Language set to English.',
    chooseLang: '🌐 Choose your language / Apni bhasha chuno:',
    licenseRequired: '🔑 A license is required to use this bot.\n\nPlease get a license key from the admin, then send:\n/redeem YOUR-KEY\n\nYour points are safe — they will work as soon as your license is active.',
    licenseExpired: '🔑 Your license has expired.\n\nPlease get a new license key from the admin, then send:\n/redeem YOUR-KEY\n\nYour points are safe — they will work as soon as your license is active again.',
    redeemAsk: '🔑 Send your license key (like FF-XXXX-XXXX-XXXX):',
    redeemBad: '❌ This license key is not valid. Please check the key and try again, or contact the admin.',
    redeemUsed: '❌ This license key has already been used. Each key works only once. Please contact the admin for a new key.',
    redeemRevoked: '❌ This license key has been cancelled by the admin. Please contact the admin for a new key.',
  },
  hi: {
    welcome: '👋 FormFill Bot me swagat hai!\n\n⚡ MOBILE NUMBER DALO 📍\n\n➡️ Apna 10-digit mobile number bhejo:',
    maintenance: '🔧 Bot abhi maintenance par hai. Thodi der baad try karo.',
    sending: 'OTP bhej raha hoon...',
    otpSent: '✅ OTP bhej diya! OTP yahan bhejo (6 digit). 5 minute ka time hai.',
    blocked: 'Tumhe is bot se block kiya gaya hai. Admin se baat karo.',
    noPoints: '🪙 Tumhare paas 0 points hain. Dost ko refer karo ya daily bonus lo.',
    langSet: '🌐 Bhasha Hindi set ho gayi.',
    chooseLang: '🌐 Choose your language / Apni bhasha chuno:',
    licenseRequired: '🔑 Is bot ko chalane ke liye license chahiye.\n\nAdmin se license key lo, phir bhejo:\n/redeem APNI-KEY\n\nTumhare points surakshit hain — license lagte hi kaam karenge.',
    licenseExpired: '🔑 Tumhara license khatm ho gaya hai.\n\nAdmin se nayi license key lo, phir bhejo:\n/redeem APNI-KEY\n\nTumhare points surakshit hain — license lagte hi kaam karenge.',
    redeemAsk: '🔑 Apni license key bhejo (jaise FF-XXXX-XXXX-XXXX):',
    redeemBad: '❌ Ye license key sahi nahi hai. Key check karke dobara bhejo, ya admin se baat karo.',
    redeemUsed: '❌ Ye license key pehle hi use ho chuki hai. Har key sirf ek baar chalti hai. Nayi key ke liye admin se baat karo.',
    redeemRevoked: '❌ Ye license key admin ne band kar di hai. Nayi key ke liye admin se baat karo.',
  },
};
function t(lang, key) {
  const l = STRINGS[lang] ? lang : 'en';
  return STRINGS[l][key] || STRINGS.en[key] || key;
}
module.exports = { t, STRINGS };
