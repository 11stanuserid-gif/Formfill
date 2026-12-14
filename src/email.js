// Pluggable email provider for formfill-bot.
//
// PRIMARY (2026-12-10, user instruction "Email ke liye random nhi balki
// iska use karega"): Coinivo Random Email API — no key, just the URL.
//   GET https://coinivo-gen.11stanuserid.workers.dev/new
//   -> {"ok":true,"email":"g9pn09zt4q@coinivo.bond","inbox":"https://mail.coinivo.bond","ms":0}
// Every address is catch-all and live at once — mail goes straight to the
// Coinivo inbox (https://mail.coinivo.bond), no database involved.
// If the Coinivo API is unreachable, fall back to the old generated address
// (and, if configured, the legacy EMAIL_API_BASE provider) so a form fill
// never fails just because the email API is down.
const COINIVO_EMAIL_API = (process.env.COINIVO_EMAIL_API || 'https://coinivo-gen.11stanuserid.workers.dev/new').trim();

async function getCoinivoEmail() {
  const res = await fetch(COINIVO_EMAIL_API, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`coinivo email API ${res.status}`);
  const j = await res.json();
  const email = j && (j.email || j.address);
  if (!email || !/@/.test(email)) throw new Error('coinivo email API returned no address');
  return email;
}

const PROVIDERS = {
  generic: {
    createInbox: async (base, key) => {
      const res = await fetch(`${base.replace(/\/$/, '')}/inbox`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error(`email API ${res.status}`);
      const j = await res.json();
      return j.address || j.email || j.inbox || null;
    },
  },
};

function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '') || 'user';
}

// Name-based email (2026-12-10, user instruction): the email is built from
// the SAME random name used in the form (e.g. "Ishani Sapru" ->
// "ishani.sapru@gmail.com"). 90% gmail.com, sometimes outlook / yahoo /
// hotmail / icloud. Coinivo is DISABLED for now (user: "mere wale band kro
// abhi") — getCoinivoEmail stays below for re-enabling later.
function pickDomain() {
  if (Math.random() < 0.9) return 'gmail.com';
  const others = ['outlook.com', 'yahoo.com', 'hotmail.com', 'icloud.com'];
  return others[Math.floor(Math.random() * others.length)];
}

async function getEmailAddress(nameRecord) {
  const first = slug(nameRecord && nameRecord.first_name);
  const last = slug(nameRecord && nameRecord.last_name);
  const domain = pickDomain();
  const r = Math.random();
  let local;
  if (r < 0.45) {
    local = `${first}.${last}`;
  } else if (r < 0.75) {
    local = `${first}${last}`;
  } else {
    local = `${first}.${last}${Math.floor(100 + Math.random() * 900)}`;
  }
  // Add a small number half the time for uniqueness (still looks personal).
  if (Math.random() < 0.5 && !/\d$/.test(local)) {
    local += String(Math.floor(10 + Math.random() * 90));
  }
  return { address: `${local}@${domain}`, via: 'name-based' };
}

// Optional: read messages from an inbox (only if the provider supports it).
// Returns an array of {subject, body} or [] when unsupported/unconfigured.
async function readInbox(_address) {
  const base = (process.env.EMAIL_API_BASE || '').trim();
  const key = (process.env.EMAIL_API_KEY || '').trim();
  if (!base || !key) return [];
  try {
    const res = await fetch(`${base.replace(/\/$/, '')}/inbox/messages`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    if (!res.ok) return [];
    const j = await res.json();
    return Array.isArray(j) ? j : (j.messages || []);
  } catch {
    return [];
  }
}

function configured() {
  return Boolean((process.env.EMAIL_API_BASE || '').trim() && (process.env.EMAIL_API_KEY || '').trim());
}

module.exports = { getEmailAddress, readInbox, configured };
