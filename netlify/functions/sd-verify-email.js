// netlify/functions/sd-verify-email.js — San Diego email code check (Christian, Nov 28 2026). No npm dependencies.
//
// POST { action: 'send' }                → emails a 6-digit code to the SIGNED-IN user's own email (San Diego families only)
// POST { action: 'verify', code: '123456' } → checks it; on success the family appears on the next load
// Header: Authorization: Bearer <Supabase access token>   (the page sends the session token)
//
// Who / which email: always taken from the verified session (GET /auth/v1/user), never from the request body, so
// a caller can only ever prove the email they are signed in with. IP comes from Netlify's x-nf-client-connection-ip
// and is stored only as a hash. Codes, attempts and rate limits live in the database (rb_sd_code_issue /
// rb_sd_code_verify, service_role only); the plain code exists only in this function's memory and in the email.
//
// Email path: the same Resend account and sender as send-email / rb-worker (RESEND_API_KEY + EMAIL_FROM), and the
// same EMAILS_LIVE gate, plus ONE narrow category switch:
//   EMAILS_LIVE=true              → send to the parent (like every other email)
//   SD_VERIFY_EMAILS_LIVE=true    → send verification codes (only) to the parent, while everything else stays paused
//   otherwise                     → allow-listed addresses (EMAIL_TEST_TO / EMAIL_ALLOWLIST / staff) get it; any other
//                                   address is redirected to EMAIL_TEST_TO with "[TEST → …]" or, with none, not sent
// KC emails never reach this point: the database refuses to issue a code for an email with no San Diego family.
// Every send is logged in rb_outbox (kind 'sd_verify_code', code REDACTED, sent_at set so rb-worker never re-sends it).
const crypto = require('crypto');
const { verifyUser, allowedOrigin, bearer } = require('./_auth');
const { recipientAllowed } = require('../lib/email-region');

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const svcKey = env => env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY;
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const splitAddrs = v => String(v || '').split(',').map(x => x.trim().toLowerCase()).filter(x => EMAIL_RE.test(x));

function sb(env, path, opt = {}) {
  return fetch(env.SUPABASE_URL + path, Object.assign({}, opt, {
    headers: Object.assign({ apikey: svcKey(env), Authorization: 'Bearer ' + svcKey(env), 'Content-Type': 'application/json' }, opt.headers || {})
  }));
}
async function rpc(env, fn, args) {
  const r = await sb(env, '/rest/v1/rpc/' + fn, { method: 'POST', body: JSON.stringify(args) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(fn + ' ' + r.status);
  return j || {};
}
async function isStaffAddr(env, email) {     // exact match only (no ilike wildcards)
  for (const t of ['app_admins', 'app_staff']) {
    try {
      const r = await sb(env, `/rest/v1/${t}?select=email&email=eq.${encodeURIComponent(email)}`);
      if (r.ok && ((await r.json().catch(() => [])) || []).length) return true;
    } catch (e) { /* fail safe: not staff */ }
  }
  return false;
}
// Decide where a verification-code email goes. Returns { action: 'send'|'redirect'|'skip', to, subject, note }.
async function routeVerify(env, to, subject) {
  const regionGate = await recipientAllowed(to, env);
  if (!regionGate.allow) return { action: 'skip', to: null, subject, note: regionGate.reason || 'blocked_region' };
  if (String(env.EMAILS_LIVE || '').trim() === 'true') return { action: 'send', to, subject, note: 'emails-live' };
  if (String(env.SD_VERIFY_EMAILS_LIVE || '').trim() === 'true') return { action: 'send', to, subject, note: 'sd-verify-category-live' };
  const testTo = splitAddrs(env.EMAIL_TEST_TO)[0] || null;
  const allow = new Set([...splitAddrs(env.EMAIL_TEST_TO), ...splitAddrs(env.EMAIL_ALLOWLIST)]);
  if (allow.has(to) || await isStaffAddr(env, to)) return { action: 'send', to, subject, note: 'prelaunch-allowlisted' };
  if (testTo) return { action: 'redirect', to: testTo, subject: '[TEST → ' + to + '] ' + subject, note: 'test-redirect: SD_VERIFY_EMAILS_LIVE and EMAILS_LIVE are not true' };
  return { action: 'skip', note: 'skipped: SD_VERIFY_EMAILS_LIVE and EMAILS_LIVE are not true and no EMAIL_TEST_TO' };
}
function codeEmail(code) {
  const c = esc(String(code).replace(/\D/g, '').slice(0, 6));
  return '<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#1a1f2b">'
    + '<h2 style="margin:0 0 12px">Confirm your email</h2>'
    + '<p>Use this code to open your Refine San Diego family account:</p>'
    + '<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:16px 0">' + c + '</p>'
    + '<p>It expires in 10 minutes and works once. If you did not ask for it, you can ignore this email; nobody can see your family\'s details without this code.</p>'
    + '<p style="color:#64748b;font-size:12px">Refine Soccer Training · San Diego</p></div>';
}
async function sendResend(env, to, subject, html) {
  const r = await fetch('https://api.resend.com/emails', { method: 'POST',
    headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, html }) });
  if (!r.ok) throw new Error('resend ' + r.status);
}
async function logOutbox(env, row) {
  try { await sb(env, '/rest/v1/rb_outbox', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(row) }); } catch (e) { /* log only */ }
}
const MSG = {
  not_required: 'No email check is needed for this account.',
  already_verified: 'Your email is already confirmed.',
  too_soon: 'A code was just sent. Please wait a minute before asking again.',
  rate_limited: 'Too many codes requested. Please try again later.',
  locked: 'Too many wrong codes. Please try again later or ask the front desk.',
  wrong_code: 'That code is not right.',
  expired: 'That code expired. Ask for a new one.',
  no_code: 'Ask for a new code.',
  too_many_attempts: 'Too many tries on that code. Ask for a new one.',
  email_paused: 'We could not send the email right now. Please ask the front desk to confirm your email.',
  bad_request: 'Please sign in again.'
};

async function handle(event, env) {
  if (event.httpMethod !== 'POST') return [405, { ok: false, code: 'method' }];
  if (!env.SUPABASE_URL || !svcKey(env)) return [503, { ok: false, code: 'not_configured' }];
  const user = await verifyUser(bearer(event));
  if (!user || !EMAIL_RE.test(user.email || '')) return [401, { ok: false, code: 'auth_required' }];
  let body; try { body = JSON.parse(event.body || '{}'); } catch (e) { return [400, { ok: false, code: 'bad_json' }]; }
  const h = event.headers || {};
  const ip = String(h['x-nf-client-connection-ip'] || '').trim() || String(h['x-forwarded-for'] || '').split(',')[0].trim();
  const ipHash = ip ? crypto.createHash('sha256').update('rb-sdv-ip|' + ip).digest('hex').slice(0, 32) : null;

  if (body.action === 'send') {
    const r = await rpc(env, 'rb_sd_code_issue', { p_user: user.id, p_email: user.email, p_ip_hash: ipHash });
    if (r.code !== 'issued') return [r.code === 'rate_limited' || r.code === 'too_soon' || r.code === 'locked' ? 429 : 200,
      { ok: !!r.ok, code: r.code, retry_after: r.retry_after || undefined, message: MSG[r.code] || '' }];
    const subject = 'Your Refine San Diego code';
    if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return [200, { ok: false, code: 'email_paused', message: MSG.email_paused }];
    const route = await routeVerify(env, user.email, subject);
    const log = { to_email: route.to || user.email, kind: 'sd_verify_code', subject: route.subject || subject,
                  body_html: '<p>(verification code redacted)</p>', sent_at: new Date().toISOString(), attempts: 1, last_error: route.note };
    if (route.action === 'skip') { await logOutbox(env, log); return [200, { ok: false, code: 'email_paused', message: MSG.email_paused }]; }
    try { await sendResend(env, route.to, route.subject, codeEmail(r.otp)); }
    catch (e) { await logOutbox(env, Object.assign(log, { sent_at: null, attempts: 5, last_error: 'send failed: ' + String(e.message || e).slice(0, 200) }));
                return [502, { ok: false, code: 'email_failed', message: MSG.email_paused }]; }
    await logOutbox(env, log);
    return [200, { ok: true, code: 'sent', expires_in: 600 }];
  }
  if (body.action === 'verify') {
    const code = String(body.code || '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) return [400, { ok: false, code: 'bad_code', message: 'Enter the 6-digit code.' }];
    const r = await rpc(env, 'rb_sd_code_verify', { p_user: user.id, p_email: user.email, p_code: code, p_ip_hash: ipHash });
    return [r.code === 'locked' ? 429 : 200, { ok: !!r.ok, code: r.code, attempts_left: r.attempts_left, message: r.ok ? '' : (MSG[r.code] || '') }];
  }
  return [400, { ok: false, code: 'bad_action' }];
}

exports.handler = async (event) => {
  const cors = { 'Access-Control-Allow-Origin': allowedOrigin(event), 'Access-Control-Allow-Headers': 'authorization, content-type',
                 'Access-Control-Allow-Methods': 'POST, OPTIONS', Vary: 'Origin', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors, body: '' };
  try {
    const [status, out] = await handle(event, process.env);
    return { statusCode: status, headers: cors, body: JSON.stringify(out) };
  } catch (e) {
    console.error('sd-verify-email', String(e.message || e));
    return { statusCode: 500, headers: cors, body: JSON.stringify({ ok: false, code: 'error' }) };
  }
};
exports._routeVerify = routeVerify; exports._codeEmail = codeEmail; exports._handle = handle;
