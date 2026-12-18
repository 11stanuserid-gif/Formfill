// Live progress + route hisaab test (2026-12-18)
process.env.ROUTE_STATS_FILE = require('path').join(__dirname, 'route-stats-test.json');
const fs = require('fs');
try { fs.unlinkSync(process.env.ROUTE_STATS_FILE); } catch (_) {}
const assert = require('assert');
const { makeLiveProgress, scrubLive } = require('../src/live-progress');
const routeStats = require('../src/route-stats');

(async () => {
  let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('ok', m); };
  // scrub: link/email kabhi live me nahi
  ok(!scrubLive('page https://example.com/x khula a@b.com').includes('example.com'), 'link scrub');
  ok(!scrubLive('email a@b.com mila').includes('a@b.com'), 'email scrub');
  // ek hi message edit, har kadam samay ke saath
  const sent = []; const edits = [];
  const ctx = { chat: { id: 1 },
    reply: async (t) => { sent.push(t); return { message_id: 42 }; },
    telegram: { editMessageText: async (c, id, x, t) => { edits.push(t); } } };
  const progress = makeLiveProgress(ctx);
  await progress('🌐 US proxy se page khol raha hoon (koshish 1/4)...');
  await progress('✅ Page khul gaya — form me 3 field mile.');
  await progress('✍️ password bhar raha hoon...');
  await progress('🎉 Ho gaya — kul 6 second lage.');
  ok(sent.length === 1, 'ek hi message');
  ok(edits.length === 3, 'wahi message edit hota raha');
  const last = edits[edits.length - 1];
  ok(last.includes('LIVE') && last.includes('[0s]') && last.includes('password bhar raha'), 'kadam samay ke saath');
  ok(!/https?:|@/.test(last), 'value/link/email nahi');
  // route hisaab: 2 fail = bench, tez pehle, US main
  routeStats.record('us-desktop', false, 30000);
  routeStats.record('us-desktop', false, 30000);
  ok(routeStats.benched('us-desktop'), '2 fail par bench');
  routeStats.record('us-mobile', true, 20000);
  routeStats.record('proxy-desktop', true, 3000);
  const order = routeStats.orderRoutes([
    { id: 'us-desktop', kind: 'us' }, { id: 'us-mobile', kind: 'us' },
    { id: 'proxy-desktop', kind: 'in' }, { id: 'proxy-mobile', kind: 'in' }]).map((r) => r.id);
  ok(order[order.length - 1] === 'us-desktop', 'bench wali sabse peeche');
  ok(order[0] === 'us-mobile', 'US main, bench nahi wali pehle');
  routeStats.record('us-desktop', true, 4000);
  ok(!routeStats.benched('us-desktop'), 'success par bench khula');
  const kinds = routeStats.orderKinds(['us', 'in']);
  ok(kinds[0] === 'us', 'kind me US pehle');
  try { fs.unlinkSync(process.env.ROUTE_STATS_FILE); } catch (_) {}
  console.log(`live-speed ${n}/${n} PASS`);
})().catch((e) => { console.error(e); process.exit(1); });
