// Clone bot registry (2026-12-15): admin panel se dusra bot token dalo,
// wahi code dusre bot par bhi chalega. bot/index.js start/stop register
// karta hai, bot/admin.js yahan se bulata hai (circular import se bache).
// 2026-12-16: web admin panel ke liye restartMainBot bhi yahin se milta
// hai — website se bot token change karne par main bot naye token se
// live restart hota hai, bina server restart kiye.
let impl = null;
function register(fn) { impl = fn; }
async function startClone(token) {
  if (!impl) throw new Error('clone system not ready');
  return impl.startClone(token);
}
async function stopClone(username) {
  if (!impl) throw new Error('clone system not ready');
  return impl.stopClone(username);
}
function listClones() {
  return impl ? impl.listClones() : [];
}
async function restartMainBot(newToken) {
  if (!impl || typeof impl.restartMainBot !== 'function') {
    throw new Error('bot system not ready');
  }
  return impl.restartMainBot(newToken);
}
function isReady() { return Boolean(impl); }
module.exports = { register, startClone, stopClone, listClones, restartMainBot, isReady };
