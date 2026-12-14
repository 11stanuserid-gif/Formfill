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
  },
};
function t(lang, key) {
  const l = STRINGS[lang] ? lang : 'en';
  return STRINGS[l][key] || STRINGS.en[key] || key;
}
module.exports = { t, STRINGS };
