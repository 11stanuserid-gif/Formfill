// Live progress (2026-12-18, Arbaz: "bot me live dikhao kya kar
// raha hai"): ek hi message edit hota rehta hai, har kadam samay
// (second) ke saath line ban kar judta hai — page khul raha, koshish
// ginti/line, form mila kitne field, kya bhar raha (sirf prakar),
// captcha, OTP intezaar, submit, fail/retry, ho gaya + kul samay.
// Value/site naam/link/password/OTP isme kabhi nahi aata — engine
// sirf prakar/ginti bhejta hai, yahan bhi URL/email jaisi cheez
// saaf kar di jati hai suraksha ke liye.
const MAX_LINES = 14;

function scrubLive(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .trim();
}

function makeLiveProgress(ctx, keyboard) {
  let msgId = null;
  const lines = [];
  const startedAt = Date.now();
  let chain = Promise.resolve();
  const extra = keyboard ? { reply_markup: keyboard.reply_markup } : undefined;
  const render = () => {
    const secs = Math.round((Date.now() - startedAt) / 1000);
    return `🔴 LIVE — bot kaam kar raha hai (${secs} second)\n` +
      lines.slice(-MAX_LINES).join('\n');
  };
  return (text) => {
    const t = scrubLive(text);
    if (!t) return Promise.resolve();
    const secs = Math.round((Date.now() - startedAt) / 1000);
    const line = `[${secs}s] ${t}`;
    if (lines[lines.length - 1] === line) return Promise.resolve();
    lines.push(line);
    const step = async () => {
      const body = render();
      try {
        if (!msgId) {
          const m = await ctx.reply(body, extra);
          msgId = m.message_id;
        } else {
          await ctx.telegram.editMessageText(ctx.chat.id, msgId, undefined, body, extra);
        }
      } catch (_) {
        try {
          const m = await ctx.reply(body, extra);
          msgId = m.message_id;
        } catch (_) {}
      }
    };
    // Edit/reply atke to chain hamesha ke liye na ruke — 10s cap,
    // agla kadam phir bhi dikhega (chup hang nahi).
    chain = chain.then(() => Promise.race([
      step(), new Promise((r) => setTimeout(r, 10000)),
    ])).catch(() => {});
    return chain;
  };
}

module.exports = { makeLiveProgress, scrubLive };
