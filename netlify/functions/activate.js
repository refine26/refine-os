// activate.js — non-expiring, single-use-per-family activation link (SD activation campaign).
// Dec 1 2026. v2 (form-action fix, Dec 1 7:30 PM PT).
//
//   GET  /.netlify/functions/activate?t=<token>
//        Verify HMAC → look up campaign + recipient → log 'click' → landing page with an
//        "Activate my account" button (form POST). NEVER mints and NEVER marks the link used,
//        so mail-scanner prefetches cannot burn a one-time Supabase link.
//   POST /.netlify/functions/activate   (form: t=<token>)
//        Same checks, plus mint rate limit and claimRegionCheck (KC families can never get a link),
//        then mints a FRESH Supabase invite / magic link server-side and answers 200 with a
//        'Continue' page (link + one script navigation, noscript meta refresh). NOT a 303: Chrome and iOS Safari
//        enforce the landing page's CSP form-action on redirect hops and silently blocked the 303 to supabase.co.
//   HEAD → 200, no logging.
//
// Blocked: bad signature / unknown / nonce mismatch / campaign disabled / recipient revoked
//          → "This activation link is no longer active" page.
// Used:    recipient.used_at set, or the auth user already has a password (or has signed in when
//          campaign.completion_rule='signed_in') → "Your account is already active, please sign in"
//          page that forwards to /#client in 3 s. No mint.
// used_at is only ever set by completion (auth.users trigger / password check), never here on a click.
//
// Env: ACTIVATION_LINK_SECRET (new, ≥32 chars), SUPABASE_URL, SUPABASE_SERVICE_ROLE, SITE_URL (optional).
'use strict';
const A = require('../lib/activation');
const { rpc, mintLink } = require('../lib/activation-db');
const { claimRegionCheck, claimLogHold } = require('./_claim-mail');

const HDR = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY'
};
// form-action: 'self' alone blocked the Activate button (a 303 to the Supabase verify URL is a form-action
// navigation as far as Chrome / iOS Safari are concerned). Defense in depth: also allow the Supabase project origin
// and both site hosts. The POST itself now answers 200 (continuePage), so the redirect hop no longer exists.
function csp(env, nonce) {
  let sbo = '';
  try { sbo = new URL(String((env && env.SUPABASE_URL) || '')).origin; } catch (e) { sbo = ''; }
  const fa = ["'self'", sbo, 'https://booking.refinesoccer.com', 'https://refinesoccer.netlify.app'].filter(Boolean).join(' ');
  return "default-src 'none'; style-src 'unsafe-inline'; " + (nonce ? "script-src 'nonce-" + nonce + "'; " : '') +
    'form-action ' + fa + "; base-uri 'none'; frame-ancestors 'none'";
}
const html = (status, body, extra, nonce) => ({ statusCode: status, headers: Object.assign({}, HDR, { 'Content-Security-Policy': csp(process.env, nonce) }, extra || {}), body });

function readToken(event) {
  if (event.httpMethod === 'GET' || event.httpMethod === 'HEAD') {
    return String((event.queryStringParameters || {}).t || '');
  }
  let raw = event.body || '';
  if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
  const ct = String((event.headers && (event.headers['content-type'] || event.headers['Content-Type'])) || '');
  if (/json/i.test(ct)) { try { return String(JSON.parse(raw).t || ''); } catch (e) { return ''; } }
  return String(new URLSearchParams(raw).get('t') || '');
}

exports.handler = async (event) => {
  const env = process.env;
  const method = event.httpMethod;
  if (method === 'HEAD') return { statusCode: 200, headers: Object.assign({}, HDR, { 'Content-Security-Policy': csp(env) }), body: '' };
  if (method !== 'GET' && method !== 'POST') return html(405, A.inactivePage(env), { Allow: 'GET, POST, HEAD' });

  const token = readToken(event);
  const v = A.verifyToken(token, env.ACTIVATION_LINK_SECRET);
  if (!v.ok) return html(v.reason === 'no_secret' ? 503 : 400, A.inactivePage(env));

  const look = await rpc(env, 'rb_activation_lookup', { p_campaign: v.campaign, p_client: v.client });
  if (!look.ok || !look.data) return html(503, A.errorPage(env));
  const L = look.data;
  const isPost = method === 'POST';
  const d = A.decide(L, v, { mint: isPost });
  const ip = A.ipHash(event), ua = A.userAgent(event);
  const track = (kind, meta) => (L.found ? rpc(env, 'rb_activation_track', { p_recipient: L.id, p_kind: kind, p_ip_hash: ip, p_user_agent: ua, p_meta: meta || {} }) : null);

  if (d === 'not_found') return html(410, A.inactivePage(env));
  if (d === 'bad_nonce') { await track('bad_nonce'); return html(410, A.inactivePage(env)); }
  if (d === 'disabled') { await track('blocked_disabled'); return html(410, A.inactivePage(env)); }
  if (d === 'revoked') { await track('blocked_revoked'); return html(410, A.inactivePage(env)); }
  if (d === 'used' || d === 'completed') {
    // Completion seen via auth.users but the trigger has not stamped it yet (e.g. activated before the
    // campaign existed): stamp it now. This is a completion check, not a click side effect.
    if (d === 'completed') await rpc(env, 'rb_activation_mark_used', { p_recipient: L.id, p_via: 'landing_check' });
    await track('already_active', { method });
    return html(200, A.alreadyActivePage(env));
  }
  if (d === 'rate_limited') { await track('rate_limited'); return html(429, A.busyPage(env)); }

  if (!isPost) {
    await track('click', { iat: v.iat || null });
    return html(200, A.landingPage(token));
  }

  // POST: the person pressed the button. KC guard first (before generate_link creates any auth user).
  await track('activate');
  const gate = await claimRegionCheck(L.email, env);
  if (!gate || !gate.allow) {
    claimLogHold('activate', gate, L.email);
    await track('blocked_region', { reason: gate && gate.reason, region: (gate && gate.region) || null });
    return html(403, A.inactivePage(env));
  }
  const m = await mintLink(env, L.email, A.siteOrigin(env) + '/'); // trailing slash: Supabase's redirect allow-list accepts 'https://booking.refinesoccer.com/' but not the bare origin
  if (m.error) { await track('mint_error', { error: String(m.error).slice(0, 200) }); return html(502, A.errorPage(env)); }
  const link = A.safeActionLink(env, m.link);
  if (!link) { await track('mint_error', { error: 'unexpected_link_origin' }); return html(502, A.errorPage(env)); }
  await track('mint', { kind: m.kind });
  const nonce = require('crypto').randomBytes(16).toString('base64');
  return html(200, A.continuePage(env, link, nonce), { 'Referrer-Policy': 'no-referrer' }, nonce);
};
