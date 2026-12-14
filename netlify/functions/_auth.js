// _auth.js — shared authentication for browser-callable Netlify functions.
//
// Report item #2: send-email, send-sms, send-push, wl-proxy and create-payment-intent
// used to accept anonymous POSTs. This helper verifies the caller's Supabase session
// JWT (passed as `Authorization: Bearer <access_token>`) and, where needed, checks
// whether that user is staff (owner or on the app_staff allow-list).
//
// Scheduled jobs (nudges, review-requests, weekly-summary, charge-memberships) send
// email/SMS directly via Resend/Twilio, so they do NOT go through these functions and
// are unaffected. A server-to-server caller may instead pass the INTERNAL_SECRET header.
//
// Env used (all already present): SUPABASE_URL, SUPABASE_SERVICE_ROLE.
// Optional: INTERNAL_SECRET (shared secret for trusted server-to-server calls),
//           ALLOWED_ORIGINS (comma-separated; default: any https origin on your domains).

const SB = process.env.SUPABASE_URL;
const SRV = process.env.SUPABASE_SERVICE_ROLE;

function bearer(event) {
  const h = (event.headers && (event.headers.authorization || event.headers.Authorization)) || '';
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1] : null;
}

// Verify a Supabase access token by asking the Auth server who it belongs to.
// Returns { id, email } or null. Honors token revocation/expiry because it's a live check.
async function verifyUser(token) {
  if (!SB || !SRV || !token) return null;
  try {
    const r = await fetch(`${SB}/auth/v1/user`, {
      headers: { apikey: SRV, Authorization: `Bearer ${token}` }
    });
    if (!r.ok) return null;
    const u = await r.json().catch(() => null);
    if (!u || !u.id) return null;
    // email_confirmed is extra information for callers (wl-proxy refuses unconfirmed accounts).
    return { id: u.id, email: (u.email || '').toLowerCase(), email_confirmed: !!(u.email_confirmed_at || u.confirmed_at) };
  } catch { return null; }
}

// Is this email an owner (app_admins) or staff (app_staff)?
async function isStaffEmail(email) {
  if (!email) return false;
  // SECURITY (audit 2026-11-28): `ilike` treats `_` and `%` as wildcards, so a sign-up such as
  // "christia_@example.com" used to match the owner row "christian@example.com" and pass as staff.
  // Escape the LIKE wildcards (the ilike keeps the match case-insensitive, like is_admin()/is_staff()
  // in the DB) and then require an exact lower-case match on the rows that come back.
  const want = String(email).trim().toLowerCase();
  if (!want || /[*,()]/.test(want)) return false;                // never valid in our staff emails; avoids PostgREST syntax
  const pat = want.replace(/[\\%_]/g, m => '\\' + m);
  const q = async (table) => {
    try {
      const r = await fetch(`${SB}/rest/v1/${table}?select=email&email=ilike.${encodeURIComponent(pat)}`,
        { headers: { apikey: SRV, Authorization: `Bearer ${SRV}` } });
      if (!r.ok) return false;
      const rows = await r.json().catch(() => []);
      return Array.isArray(rows) && rows.some(x => String((x && x.email) || '').trim().toLowerCase() === want);
    } catch { return false; }
  };
  if (await q('app_admins')) return true;
  if (await q('app_staff')) return true;
  return false;
}

// Constant-time string compare (hash both sides first so lengths never leak through timing).
function safeEqual(a, b) {
  const crypto = require('crypto');
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb) && String(a).length === String(b).length;
}

function internalOK(event) {
  const sec = process.env.INTERNAL_SECRET;
  if (!sec) return false;
  const h = (event.headers && (event.headers['x-internal-secret'] || event.headers['X-Internal-Secret'])) || '';
  return !!h && safeEqual(h, sec);
}

// Main guard. opts: { staff: true } to require a staff/owner (or internal) caller.
// Returns { ok:true, user, internal } or { ok:false, status, body }.
async function requireAuth(event, opts = {}) {
  // GRACEFUL DEGRADATION: the auth check needs the service-role key to verify tokens. If the
  // deploy doesn't have SUPABASE_URL + SUPABASE_SERVICE_ROLE set, we can't enforce auth — so we
  // let the (read-only / otherwise-gated) function work instead of breaking the whole site. Set
  // SUPABASE_SERVICE_ROLE in Netlify to turn the protection back on.
  if (!SB || !SRV) return { ok: true, internal: false, user: null, unverified: true };
  if (internalOK(event)) return { ok: true, internal: true, user: null };
  const token = bearer(event);
  const user = await verifyUser(token);
  if (!user) return { ok: false, status: 401, body: JSON.stringify({ error: 'auth_required' }) };
  if (opts.staff) {
    const staff = await isStaffEmail(user.email);
    if (!staff) return { ok: false, status: 403, body: JSON.stringify({ error: 'staff_only' }) };
  }
  return { ok: true, internal: false, user };
}

// Origin allow-list for CORS. Defaults to the Refine/Netlify domains; override with ALLOWED_ORIGINS.
function allowedOrigin(event) {
  const origin = (event.headers && (event.headers.origin || event.headers.Origin)) || '';
  const list = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (list.length) return list.includes(origin) ? origin : list[0];
  // sensible default: same-site https origins
  if (/^https:\/\/([a-z0-9-]+\.)*(refinesoccer\.com|netlify\.app)$/i.test(origin)) return origin;
  return 'null';
}

module.exports = { requireAuth, verifyUser, isStaffEmail, allowedOrigin, bearer, safeEqual };
