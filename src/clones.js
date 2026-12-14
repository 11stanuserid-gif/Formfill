// Clone bot registry (2026-12-15): admin panel se dusra bot token dalo,
// wahi code dusre bot par bhi chalega. bot/index.js start/stop register
// karta hai, bot/admin.js yahan se bulata hai (circular import se bache).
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
module.exports = { register, startClone, stopClone, listClones };
