// STOP-499 fix test (2026-12-18): jawab ka intezaar kam se kam
// 10 minute, aadhe samay par reminder, timeout par kis sawaal ka
// jawab baki tha ye saaf — value/site kabhi nahi.
const fs = require('fs'); const assert = require('assert');
const src = fs.readFileSync('bot/create.js', 'utf8');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('ok', m); };

// ASK timeout ka floor 10 minute hai, env se kam nahi ho sakta
const m = src.match(/const ASK_TIMEOUT_MS = Math\.max\((\d+) \* 60 \* 1000/);
ok(m && Number(m[1]) >= 10, `ask timeout kam se kam 10 minute (${m && m[1]})`);
ok(/const ASK_REMINDER_MS = Math\.floor\(ASK_TIMEOUT_MS \/ 2\)/.test(src),
  'reminder aadhe samay par');
ok(src.includes('Yaad dilao: ${label} ka jawab abhi baki hai'),
  'text sawaal par reminder, prakar ke saath');
ok(src.includes('Yaad dilao: 🔘 Button chunna abhi baki hai'),
  'button sawaal par bhi reminder');
ok(src.includes('${label} ka jawab nahi aaya'),
  'timeout par saaf wajah: kis sawaal ka jawab baki tha');
ok(src.includes('Button nahi chuna gaya'),
  'button timeout par bhi saaf wajah');
ok(src.includes('Jawab ke liye ${ASK_MINUTES} minute hain'),
  'sawaal ke saath samay pehle se bataya jata hai');
ok(!src.includes('⏰ Jawab nahi aaya, run band kar diya. Dobara try karo.'),
  'purana bina-wajah wala timeout message gaya');
// Reminder timer har raaste par saaf hota hai (jawab/cancel/timeout)
ok((src.match(/clearWaiterTimers\(/g) || []).length >= 8,
  'waiter band hone par reminder timer bhi saaf');
// Overall setup cap har-sawaal 10 minute ke hisaab se bada hai
const s = src.match(/const SETUP_TIMEOUT_MS = Math\.max\((\d+) \* 60 \* 1000/);
ok(s && Number(s[1]) >= 45, `setup overall cap ${s && s[1]} minute`);
// Timeout/reminder message me value ya site nahi jata
ok(!/Yaad dilao:[^`]*\$\{(text|prompt|site)/.test(src), 'reminder me value/site nahi');
console.log(`ask-timeout ${n}/${n} PASS`);
