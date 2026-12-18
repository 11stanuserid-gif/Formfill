// Setup email jawab asal me pahunchta hai ya nahi — runtime mock test
// (2026-12-18: email bheja, bot tak pahuncha hi nahi laga, STOP-499).
// Jad thi clearWaiterTimers ki khud-ko-bulane wali galti: jawab aate
// hi handler gir jata tha, ack/resolve kabhi nahi hota tha.
const assert = require('assert');
const { setupCreate, clearWaiterTimers } = require('../bot/create');

let n = 0;
const ok = (c, m) => { assert(c, m); n++; console.log('ok', m); };

// 1) Timer saaf karna gire nahi, dono timer band hon
{
  let fired = 0;
  const w = { timer: setTimeout(() => fired++, 30),
    reminderTimer: setTimeout(() => fired++, 30) };
  clearWaiterTimers(w); clearWaiterTimers(null); clearWaiterTimers({});
  setTimeout(() => ok(fired === 0, 'clearWaiterTimers gire bina dono timer band karta hai'), 60);
}

// Fake bot: handler pakdo, asal setupCreate chalao
function fakeBot() {
  const handlers = { text: [], action: [] };
  return {
    handlers,
    on: (ev, fn) => { if (ev === 'text') handlers.text.push(fn); },
    action: (re, fn) => handlers.action.push({ re, fn }),
    hears: () => {}, command: () => {}, use: () => {},
  };
}
function fakeCtx(id, text, replies) {
  return {
    from: { id }, chat: { id },
    message: text != null ? { text } : undefined,
    reply: async (t) => { replies.push(String(t)); return { message_id: replies.length }; },
    deleteMessage: async () => {},
    answerCbQuery: async () => {},
  };
}

(async () => {
  const bot = fakeBot();
  const api = setupCreate(bot, {
    mainMenuKeyboard: () => ({}), isAdminUser: () => true,
  });
  ok(bot.handlers.text.length === 1, 'create text handler register hua');
  const textHandler = bot.handlers.text[0];
  const next = async () => { throw new Error('next nahi chalna chahiye tha'); };

  // 2) Setup email mange, email bhejo -> ack + jawab engine ko mile
  const replies = [];
  const askCtx = fakeCtx(111, null, replies);
  const answerP = api.makeAsk(askCtx)('Email bhejo:', { kind: 'email' });
  await new Promise((r) => setTimeout(r, 20));
  ok(replies.some((t) => t.includes('Email bhejo')), 'sawaal user tak gaya, waiter laga');

  // 3) Dusre user ka message jawab na bane (ID match pakka)
  const otherReplies = [];
  let resolved = false; answerP.then(() => { resolved = true; });
  await textHandler(fakeCtx(222, 'dusra@example.com', otherReplies), async () => {});
  await new Promise((r) => setTimeout(r, 20));
  ok(!resolved, 'dusre user ka email jawab nahi bana');

  // 4) Sahi user email bheje -> turant ack, engine ko wahi jawab
  const ansReplies = [];
  await textHandler(fakeCtx(111, 'mock@example.com', ansReplies), next);
  const answer = await Promise.race([
    answerP, new Promise((_, rej) => setTimeout(() => rej(new Error('jawab atka')), 2000)),
  ]);
  ok(answer === 'mock@example.com', 'email engine tak pahuncha');
  ok(ansReplies.some((t) => t.includes('mil gaya')), 'turant ack gaya');
  ok(!ansReplies.join(' ').includes('mock@example.com'), 'ack me email value nahi');

  // 4b) Screenshot wali haalat: email_or_mobile field, email bhejo
  const replies2 = [];
  const askCtx2 = fakeCtx(111, null, replies2);
  const answer2P = api.makeAsk(askCtx2)('Email/number bhejo:', { kind: 'email_or_mobile' });
  await new Promise((r) => setTimeout(r, 20));
  const ans2Replies = [];
  await textHandler(fakeCtx(111, 'mock2@example.com', ans2Replies), next);
  const answer2 = await Promise.race([
    answer2P, new Promise((_, rej) => setTimeout(() => rej(new Error('jawab atka')), 2000)),
  ]);
  ok(answer2 === 'mock2@example.com', 'email_or_mobile: email engine tak pahuncha');
  ok(ans2Replies.some((t) => t.includes('Email/number mil gaya')), 'email_or_mobile: turant ack gaya');
  ok(!ans2Replies.join(' ').includes('mock2@example.com'), 'email_or_mobile: ack me value nahi');

  // 5) Button waiter bhi timer-gadbad se na gire
  const btnReplies = [];
  const btnCtx = fakeCtx(111, null, btnReplies);
  const btnP = api.makeAskButton(btnCtx)([{ text: 'Aage' }], {});
  await new Promise((r) => setTimeout(r, 20));
  const crbtn = bot.handlers.action.find((a) => String(a.re).includes('crbtn'));
  ok(Boolean(crbtn), 'button handler register hua');
  const cbCtx = { from: { id: 111 }, match: [null, '1', '0'],
    answerCbQuery: async () => {}, reply: async () => {} };
  await crbtn.fn(cbCtx);
  const btn = await Promise.race([
    btnP, new Promise((_, rej) => setTimeout(() => rej(new Error('button atka')), 2000)),
  ]);
  ok(btn && btn.text === 'Aage', 'button jawab bhi engine tak pahuncha');

  await new Promise((r) => setTimeout(r, 80)); // timer wala check pura ho
  console.log(`ask-answer ${n}/${n} PASS`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e && e.message); process.exit(1); });
