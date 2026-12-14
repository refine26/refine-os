// client-claim.js — public (pre-auth) claim / password-reset for imported clients.
//
// POST { email, reason: "forgot"|"signup" }
// POST { probe: true } -> { configured, live, claimLive, testTo }
//
// For an email that already has a clients row and no auth user, generates a Supabase
// invite (creates the auth user) and emails the set-password link via Resend.
// For an email that already has an auth user, generates a recovery link instead.
// Unknown emails: nothing is sent. The HTTP body never says which case it was,
// except continue_signup=true when it is safe for the page to call signUp
// (no client row and no auth user). That flag is enumerable; the function is
// rate-limited (see rb_claim_inspect).
//
// Email gate (first match wins for "send to the parent"):
//   EMAILS_LIVE=true
//   CLIENT_CLAIM_EMAILS_LIVE=true|all   -> every region
//   CLIENT_CLAIM_EMAILS_LIVE=sd         -> SD and MIXED only
//   CLIENT_CLAIM_EMAILS_LIVE=kc         -> KC and MIXED only
// Otherwise: redirect to EMAIL_TEST_TO, or dry-run if that is unset.
// KC booking/marketing mail stays off until EMAILS_LIVE; this is a separate category.
//
// KC HOLD (Nov 30 2026, San Diego only): before generate_link, claimRegionCheck() must allow the address
// (SD family with no KC rows, or staff / EMAIL_TEST_TO / EMAIL_ALLOWLIST). Otherwise nothing is generated or
// sent, the attempt is logged (rb_claim_events result dry_run + a hashed console line), and the caller gets the
// same generic response as every other case. Fails closed on any lookup error.
//
// No staff JWT. Service role + Resend only. Does not read or log secrets.
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE, RESEND_API_KEY, EMAIL_FROM,
//      EMAILS_LIVE, CLIENT_CLAIM_EMAILS_LIVE, EMAIL_TEST_TO, SITE_URL (optional).

const SB = process.env.SUPABASE_URL, SRV = process.env.SUPABASE_SERVICE_ROLE;
const crypto = require('crypto');
const { claimRoute, claimEmailHtml, claimSubject, claimRedirectTo, claimSendEmail, claimRegionCheck, claimLogHold } = require('./_claim-mail');
// Client Portal (draft 6b0e6e59): probe metadata only. The send gate is claimRegionCheck above (same rule).
const { policyProbe } = require('../lib/email-region');

function json(status, body) {
  return { statusCode: status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) };
}

function generic(continueSignup) {
  return json(200, { ok: true, continue_signup: !!continueSignup });
}

async function admin(path, opts = {}) {
  const r = await fetch(`${SB}${path}`, {
    ...opts,
    headers: { apikey: SRV, Authorization: `Bearer ${SRV}`, 'Content-Type': 'application/json', ...(opts.headers || {}) }
  });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { ok: r.ok, status: r.status, data: d };
}

async function rpc(fn, args) {
  const r = await admin(`/rest/v1/rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
  return r;
}

function ipHash(event) {
  const h = event.headers || {};
  const raw = String(h['x-nf-client-connection-ip'] || h['x-forwarded-for'] || h['client-ip'] || '').split(',')[0].trim();
  if (!raw) return '';
  return crypto.createHash('sha256').update('rb-claim|' + raw).digest('hex');
}

async function genLink(email, type, redirectTo) {
  const body = JSON.stringify({ type, email, ...(redirectTo ? { redirect_to: redirectTo } : {}) });
  const r = await admin('/auth/v1/admin/generate_link', { method: 'POST', body });
  if (!r.ok) return { error: (r.data && (r.data.msg || r.data.error_description || r.data.message)) || ('status ' + r.status) };
  const link = r.data && (r.data.action_link || (r.data.properties && r.data.properties.action_link));
  return link ? { link } : { error: 'no_link' };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'method_not_allowed' });
  const KEY = process.env.RESEND_API_KEY, FROM = process.env.EMAIL_FROM;
  const LIVE = process.env.EMAILS_LIVE === 'true';
  const CLAIM = process.env.CLIENT_CLAIM_EMAILS_LIVE || '';
  const TEST_TO = (process.env.EMAIL_TEST_TO || '').trim();
  let p; try { p = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'bad_json' }); }

  if (p.probe) {
    return json(200, {
      configured: !!(SB && SRV && KEY && FROM),
      live: LIVE,
      claimLive: String(CLAIM || '').trim() || null,
      testTo: TEST_TO || null,
      region: policyProbe(process.env)
    });
  }

  const email = String(p.email || '').trim().toLowerCase();
  const reason = p.reason === 'signup' ? 'signup' : 'forgot';
  // Always-generic responses below. Never 404 an unknown email.
  if (!SB || !SRV) return generic(reason === 'signup');
  const ip = ipHash(event);

  const looked = await rpc('rb_claim_inspect', { p_email: email, p_ip_hash: ip });
  const info = looked.ok ? looked.data : null;
  // If the migration is not on yet, fail open for brand-new Create account and send nothing.
  if (!info) return generic(reason === 'signup');
  if (info.ok === false) return generic(false);
  if (info.code === 'rate_limited') {
    await rpc('rb_claim_log', { p_email: email, p_ip_hash: ip, p_reason: reason, p_result: 'rate_limited', p_region: info.region || null, p_has_client: null, p_has_auth: null });
    return generic(false);
  }

  const hasClient = !!info.has_client, hasAuth = !!info.has_auth, region = info.region || null;

  // Nothing on file: allow Create account to proceed (new Prospect). Forgot: silence.
  if (!hasClient && !hasAuth) {
    await rpc('rb_claim_log', { p_email: email, p_ip_hash: ip, p_reason: reason, p_result: 'no_match', p_region: region, p_has_client: false, p_has_auth: false });
    return generic(reason === 'signup');
  }

  const held = await claimRegionCheck(email, process.env);
  if (!held.allow) {
    claimLogHold('client-claim', held, email);
    await rpc('rb_claim_log', { p_email: email, p_ip_hash: ip, p_reason: reason, p_result: 'dry_run', p_region: held.region || region, p_has_client: hasClient, p_has_auth: hasAuth });
    return generic(false);
  }

  if (!KEY || !FROM) {
    await rpc('rb_claim_log', { p_email: email, p_ip_hash: ip, p_reason: reason, p_result: 'send_failed', p_region: region, p_has_client: hasClient, p_has_auth: hasAuth });
    return generic(false);
  }

  // (merge note) Client Portal's second caller-side gate (recipientAllowed) is not repeated here: claimRegionCheck
  // already ran above, before the KEY/FROM check, with the same rule, and logs a valid rb_claim_events result.

  const redirectTo = claimRedirectTo(event, process.env);
  const kind = hasAuth ? 'recovery' : 'invite';
  const g = await genLink(email, kind, redirectTo);
  if (g.error) {
    await rpc('rb_claim_log', { p_email: email, p_ip_hash: ip, p_reason: reason, p_result: 'error', p_region: region, p_has_client: hasClient, p_has_auth: hasAuth });
    return generic(false);
  }

  const routed = claimRoute(email, region, process.env);
  const subjectBase = claimSubject(kind);
  if (routed.action === 'skip') {
    await rpc('rb_claim_log', { p_email: email, p_ip_hash: ip, p_reason: reason, p_result: 'dry_run', p_region: region, p_has_client: hasClient, p_has_auth: hasAuth });
    return generic(false);
  }
  const subject = routed.action === 'redirect' ? ('[TEST → ' + email + '] ' + subjectBase) : subjectBase;
  const s = await claimSendEmail(routed.to, subject, claimEmailHtml(g.link, kind), KEY, FROM);
  await rpc('rb_claim_log', {
    p_email: email, p_ip_hash: ip, p_reason: reason,
    p_result: s.sent ? (routed.action === 'redirect' ? 'redirected' : (kind === 'invite' ? 'invite_sent' : 'recovery_sent')) : 'send_failed',
    p_region: region, p_has_client: hasClient, p_has_auth: hasAuth
  });
  return generic(false);
};
