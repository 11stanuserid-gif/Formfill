// Email jawab par turant ack + live hang cap test (2026-12-18)
const fs=require('fs'); const assert=require('assert');
const src=fs.readFileSync('bot/create.js','utf8');
let n=0; const ok=(c,m)=>{assert(c,m);n++;console.log('ok',m);};
ok(src.includes('mil gaya — agla kadam kar raha hoon'),'waiter jawab par turant ack');
ok(src.includes("adminInput.has(ctx.from.id) && !waiters.has(ctx.from.id)"),'waiter ko adminInput se pehle haq (email wahi flow lega)');
ok(!/kindLabel[\s\S]{0,400}ctx\.reply\(`[^`]*\$\{text\}/.test(src),'ack me value nahi');
const {makeLiveProgress}=require('../src/live-progress');
(async()=>{
  // reply hamesha atka rahe to bhi progress chain 10s cap par aage badhe
  const ctx={chat:{id:1},reply:()=>new Promise(()=>{}),telegram:{editMessageText:async()=>{}}};
  const t0=Date.now(); await makeLiveProgress(ctx)('kadam');
  ok(Date.now()-t0>=9000 && Date.now()-t0<15000,'live edit hang par cap, chup atkan nahi');
  console.log(`ask-ack ${n}/${n} PASS`);
})().catch(e=>{console.error(e);process.exit(1);});
