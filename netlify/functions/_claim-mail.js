// Shared Resend template + CLIENT_CLAIM_EMAILS_LIVE routing for
// client-claim.js (public) and client-invite.js (staff).
// Invite / magic-link copy matches the live staff "Client Activation" email
// (client-invite.js on deploy 6b0ce666). Recovery is the self-serve reset variant.

function claimRoute(to, region, env) {
  const LIVE = String((env && env.EMAILS_LIVE) || '').trim() === 'true';
  const CLAIM = String((env && env.CLIENT_CLAIM_EMAILS_LIVE) || '').trim().toLowerCase();
  const TEST_TO = String((env && env.EMAIL_TEST_TO) || '').trim();
  const r = String(region || '');
  let allowed = LIVE;
  if (CLAIM === 'true' || CLAIM === 'all') allowed = true;
  else if (CLAIM === 'sd' && (r === 'SD' || r === 'MIXED')) allowed = true;
  else if (CLAIM === 'kc' && (r === 'KC' || r === 'MIXED')) allowed = true;
  if (allowed) return { action: 'send', to, note: 'live', testTo: TEST_TO || null };
  if (TEST_TO) return { action: 'redirect', to: TEST_TO, note: 'test-redirect', testTo: TEST_TO };
  return { action: 'skip', to: null, note: 'dry_run', testTo: null };
}

function claimEmailHtml(link, kind) {
  const recovery = kind === 'recovery';
  const heading = recovery ? 'Reset your Refine Soccer password.' : 'Your Refine Soccer Training account is ready.';
  const body = recovery
    ? 'Tap below to choose a new password for your Refine Soccer account.'
    : 'Tap below to activate your account and set your password — then you can book sessions, manage your credits and your family, all in one place.';
  const cta = recovery ? 'Set a new password' : (kind === 'magiclink' ? 'Sign in' : 'Activate my account');
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto">
    <div style="background:#0A0B0D;padding:20px 24px"><span style="color:#fff;font-weight:800;font-size:20px">REFINE<span style="color:#2E7DFF">.</span></span></div>
    <div style="padding:26px 24px;color:#1A1F2B;font-size:15px;line-height:1.6">
      <p>${heading}</p>
      <p>${body}</p>
      <p style="text-align:center;margin:26px 0"><a href="${link}" style="background:#2E7DFF;color:#fff;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:9px;display:inline-block">${cta}</a></p>
      <p style="color:#6b7280;font-size:13px">If the button doesn't work, copy this link into your browser:<br>${link}</p>
    </div>
    <div style="background:#0A0B0D;padding:16px 24px;color:#8A93A6;font-size:12px">Refine Soccer Training</div>
  </div>`;
}

function claimSubject(kind) {
  if (kind === 'recovery') return 'Reset your Refine Soccer password';
  if (kind === 'magiclink') return 'Sign in to your Refine Soccer account';
  return 'Activate your Refine Soccer account';
}

// Bare site origin, no path and no hash (client_receipts_v1 / Client Portal, Nov 30 2026). Supabase appends
// #access_token=... to redirect_to; a '#client' already there produced '#client#access_token=...', which the
// page could not parse. The request Origin / Referer is no longer used (it must never pick the redirect).
const CLAIM_SITE_DEFAULT = 'https://booking.refinesoccer.com'; // was https://refinesoccer.netlify.app (still serves the same site; set SITE_URL to override)
function claimRedirectTo(event, env) {
  const raw = String((env && env.SITE_URL) || '').trim() || CLAIM_SITE_DEFAULT;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.hostname !== 'localhost') return CLAIM_SITE_DEFAULT + '/';
    return u.origin + '/'; // trailing slash required by the Supabase allow-list (bare origin falls back to Site URL)
  } catch (e) {
    return CLAIM_SITE_DEFAULT + '/';
  }
}

// ---------------------------------------------------------------------------------------------
// KC HOLD for activation / reset / claim / magic-link mail (Christian, Nov 30 2026: San Diego only).
// Same region rule as public.rb_region() and the receipts migration (rb_cr_region_ok):
//   location ~* '(san diego|refine sd|\mSD\M)'  -> SD;  any other non-blank location -> KC;  blank -> unknown.
// A recipient may be emailed only if it is allowlisted, OR every client row reachable from the email
// (rows with that email, their parent/holder rows, and every player linked to either via parent_id) has no KC
// location AND at least one of them is SD. Fail closed: no Supabase config, any non-2xx, a network or
// parse error, or no SD row -> do not send. Callers must check this BEFORE generate_link (which would
// create an auth user) and must answer the requester with their usual neutral response.
// Allowlist: christian@refinesoccer.com, kaden@refinesoccer.com, EMAIL_TEST_TO, EMAIL_ALLOWLIST.
// ---------------------------------------------------------------------------------------------
// KC email pilot (staged Dec 7 2026): an address on public.rb_email_pilot is allowed past the 'kc_family' hold (reason 'kc_pilot'), and only that hold.
// 'kc_family' covers both a KC-only family (region KC) and a mixed SD+KC family (region MIXED); a non-pilot MIXED address stays held, SD-only is never looked up.
const { pilotHit } = require('../lib/email-pilot');
const CLAIM_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const CLAIM_SD_RE = /(san diego|refine sd|\bSD\b)/i;
const CLAIM_STAFF_ALLOW = ['christian@refinesoccer.com', 'kaden@refinesoccer.com'];
function claimRegionOf(location) {
  const s = String(location == null ? '' : location).trim();
  if (!s) return null;
  return CLAIM_SD_RE.test(s) ? 'SD' : 'KC';
}
function claimAllowlist(env) {
  const out = new Set(CLAIM_STAFF_ALLOW);
  for (const v of [env && env.EMAIL_TEST_TO, env && env.EMAIL_ALLOWLIST]) {
    String(v || '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => CLAIM_EMAIL_RE.test(x)).forEach((x) => out.add(x));
  }
  return out;
}
async function claimRegionCheck(email, env, fetchImpl) {
  const em = String(email || '').trim().toLowerCase();
  if (!CLAIM_EMAIL_RE.test(em)) return { allow: false, reason: 'bad_email', region: null };
  if (claimAllowlist(env).has(em)) return { allow: true, reason: 'allowlisted', region: null };
  const base = env && env.SUPABASE_URL, key = env && (env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY);
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!base || !key || !f) return { allow: false, reason: 'lookup_unavailable', region: null };
  const get = async (q) => {
    const r = await f(base + '/rest/v1/clients?' + q, { headers: { apikey: key, Authorization: 'Bearer ' + key } });
    if (!r || !r.ok) throw new Error('lookup ' + (r && r.status));
    const d = await r.json();
    if (!Array.isArray(d)) throw new Error('lookup shape');
    return d;
  };
  try {
    // Case-insensitive candidate search (wildcards in the address can only widen it, and * lets stray spaces
    // match); the exact trim+lower compare below decides. Too many candidates -> fail closed.
    const cand = await get('select=id,email,location,parent_id&email=ilike.' + encodeURIComponent('*' + em + '*') + '&limit=200');
    if (cand.length >= 200) return { allow: false, reason: 'lookup_ambiguous', region: null };
    const byEmail = cand
      .filter((c) => String(c.email || '').trim().toLowerCase() === em);
    if (!byEmail.length) return { allow: false, reason: 'no_sd_client', region: null };
    const ids = [...new Set(byEmail.map((c) => c.id).filter(Boolean))];
    const parents = [...new Set(byEmail.map((c) => c.parent_id).filter(Boolean))];
    const heads = [...new Set([...ids, ...parents])];   // the email's rows and their holders → all linked players (siblings too)
    const kids = heads.length ? await get('select=id,location&parent_id=in.(' + heads.join(',') + ')') : [];
    const ups = parents.length ? await get('select=id,location&id=in.(' + parents.join(',') + ')') : [];
    const regions = [...byEmail, ...kids, ...ups].map((c) => claimRegionOf(c.location));
    const hasSd = regions.includes('SD'), hasKc = regions.includes('KC');
    if (hasKc) {
      // KC pilot: only an address on the per-client pilot list (rb_email_pilot) passes; any lookup problem = still held (pilotHit never throws).
      if (await pilotHit(env, { email: em }, f)) return { allow: true, reason: 'kc_pilot', region: hasSd ? 'MIXED' : 'KC' };
      return { allow: false, reason: 'kc_family', region: hasSd ? 'MIXED' : 'KC' };
    }
    if (!hasSd) return { allow: false, reason: 'no_sd_client', region: null };
    return { allow: true, reason: 'sd_family', region: 'SD' };
  } catch (e) {
    return { allow: false, reason: 'lookup_error', region: null };
  }
}
// Log a hold without the plain address (sha256 prefix only).
function claimLogHold(where, check, email) {
  try {
    const h = require('crypto').createHash('sha256').update('rb-claim-hold|' + String(email || '').trim().toLowerCase()).digest('hex').slice(0, 12);
    console.log(JSON.stringify({ event: 'claim_email_held', where, reason: check && check.reason, region: (check && check.region) || null, email_hash: h }));
  } catch (e) { /* never throw from logging */ }
}

async function claimSendEmail(rcpt, subject, html, key, from) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [rcpt], subject, html })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { sent: false, reason: data.message || 'send_failed', id: null };
  return { sent: true, id: data.id || null };
}

module.exports = { claimRoute, claimEmailHtml, claimSubject, claimRedirectTo, claimSendEmail,
  claimRegionCheck, claimRegionOf, claimAllowlist, claimLogHold };
