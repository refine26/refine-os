// netlify/lib/activation.js — SD activation campaign helpers (Dec 1 2026, staged, not deployed).
//
// Link model (Christian, Dec 1 2026 12:19–1:20 PM PT):
//   * The signed token has NO expiry claim. It binds campaign_id + client_id + a per-recipient nonce
//     stored in public.rb_activation_recipients. iat is informational only and is never checked.
//   * Revocation: campaign.enabled=false kills every link; recipient.revoked_at kills one;
//     rotating ACTIVATION_LINK_SECRET kills all of them.
//   * Single use per family: once activation completes (password set, or first sign-in when
//     campaign.completion_rule='signed_in'), recipient.used_at is set and the link only shows
//     "Your account is already active, please sign in". Scanner GETs and button presses never set used_at.
//   * GET never mints. GET logs a click and shows a landing page whose button POSTs; only the POST
//     mints a fresh Supabase invite / magic link server-side.
'use strict';
const crypto = require('crypto');

const TOKEN_VERSION = 'v1';
const MIN_SECRET_LEN = 32;
const SITE_DEFAULT = 'https://booking.refinesoccer.com'; // was https://refinesoccer.netlify.app (still serves the same site; set SITE_URL to override)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NONCE_RE = /^[0-9a-f]{32}$/i;
// 1x1 transparent GIF (43 bytes)
const PIXEL_GIF = Buffer.from('47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b', 'hex');

function b64u(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64u(s) {
  const t = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(t + '='.repeat((4 - (t.length % 4)) % 4), 'base64');
}
function secretOk(secret) {
  return typeof secret === 'string' && secret.length >= MIN_SECRET_LEN;
}
function hmac(secret, msg) {
  return crypto.createHmac('sha256', secret).update(msg).digest();
}
function safeEq(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Payload is { v, k: campaign_id, c: client_id, n: nonce, iat }. There is deliberately no exp.
function signToken(p, secret) {
  if (!secretOk(secret)) throw new Error('ACTIVATION_LINK_SECRET missing or too short');
  if (!UUID_RE.test(p.campaign) || !UUID_RE.test(p.client) || !NONCE_RE.test(p.nonce)) throw new Error('bad token fields');
  const iat = Number.isFinite(p.iat) ? Math.floor(p.iat) : Math.floor(Date.now() / 1000);
  const body = b64u(JSON.stringify({ v: 1, k: p.campaign.toLowerCase(), c: p.client.toLowerCase(), n: p.nonce.toLowerCase(), iat }));
  const sig = b64u(hmac(secret, 'rb-act-' + TOKEN_VERSION + '.' + body));
  return TOKEN_VERSION + '.' + body + '.' + sig;
}

function verifyToken(token, secret) {
  if (!secretOk(secret)) return { ok: false, reason: 'no_secret' };
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION || parts[1].length > 400 || parts[2].length > 64) return { ok: false, reason: 'malformed' };
  const want = b64u(hmac(secret, 'rb-act-' + TOKEN_VERSION + '.' + parts[1]));
  if (!safeEq(want, parts[2])) return { ok: false, reason: 'bad_signature' };
  let p;
  try { p = JSON.parse(unb64u(parts[1]).toString('utf8')); } catch (e) { return { ok: false, reason: 'malformed' }; }
  if (!p || p.v !== 1 || !UUID_RE.test(p.k) || !UUID_RE.test(p.c) || !NONCE_RE.test(p.n)) return { ok: false, reason: 'malformed' };
  // No expiry check, by design. iat is returned for logging only.
  return { ok: true, campaign: p.k, client: p.c, nonce: p.n, iat: p.iat || null };
}

// Open pixel: separate derivation so the pixel URL never carries the activation token.
function pixelSig(recipientId, secret) {
  return hmac(secret, 'rb-act-open|' + String(recipientId).toLowerCase()).toString('hex').slice(0, 32);
}
function pixelSigOk(recipientId, sig, secret) {
  if (!secretOk(secret) || !UUID_RE.test(String(recipientId || '')) || !/^[0-9a-f]{32}$/.test(String(sig || ''))) return false;
  return safeEq(pixelSig(recipientId, secret), String(sig));
}

function siteOrigin(env) {
  const raw = String((env && env.SITE_URL) || '').trim() || SITE_DEFAULT;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.hostname !== 'localhost') return SITE_DEFAULT;
    return u.origin;
  } catch (e) { return SITE_DEFAULT; }
}
function activationUrl(env, token) { return siteOrigin(env) + '/.netlify/functions/activate?t=' + encodeURIComponent(token); }
function pixelUrl(env, recipientId, secret) {
  return siteOrigin(env) + '/.netlify/functions/o?r=' + encodeURIComponent(recipientId) + '&s=' + pixelSig(recipientId, secret);
}
function signinUrl(env) { return siteOrigin(env) + '/#client'; }

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function firstNameOf(s) {
  const t = String(s || '').trim().split(/\s+/)[0] || '';
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

const SUBJECT = 'Activate your Refine Soccer account';

// Approved copy: /workspace/refine-sd-activation/draft-email.html (Christian, Dec 1 2026 12:19 PM PT).
// Text is verbatim; only {{FIRST}}, {{LINK}} and the open pixel are filled in.
function renderEmailHtml(o) {
  const first = esc(firstNameOf(o.first) || 'there');
  const link = esc(o.link);
  const pixel = o.pixel ? `<img src="${esc(o.pixel)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">` : '';
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto">
  <div style="background:#0A0B0D;padding:20px 24px"><span style="color:#fff;font-weight:800;font-size:20px">REFINE<span style="color:#2E7DFF">.</span></span></div>
  <div style="padding:26px 24px;color:#1A1F2B;font-size:15px;line-height:1.6">
    <p>Hi ${first},</p>
    <p><strong>Your Refine Soccer Training account is ready.</strong></p>
    <p>We've set up your family's online account for Refine San Diego. Activate it in about a minute and you can book sessions, see your schedule and receipts, and manage your family, all in one place.</p>
    <p style="text-align:center;margin:26px 0"><a href="${link}" style="background:#2E7DFF;color:#fff;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:9px;display:inline-block">Activate my account</a></p>
    <p style="color:#6b7280;font-size:13px">The button takes you to a page to choose your password.<br>If the button doesn't work, copy this link into your browser:<br>${link}</p>
    <p style="font-size:14px">Questions? Just reply to this email.</p>
    <p>- Refine Soccer Training</p>
  </div>
  <div style="background:#0A0B0D;padding:16px 24px;color:#8A93A6;font-size:12px">Refine Soccer Training</div>
  ${pixel}
</div>`;
}

function renderEmailText(o) {
  const first = firstNameOf(o.first) || 'there';
  return [
    `Hi ${first},`, '',
    'Your Refine Soccer Training account is ready.', '',
    "We've set up your family's online account for Refine San Diego. Activate it in about a minute and you can book sessions, see your schedule and receipts, and manage your family, all in one place.", '',
    'Activate my account:', o.link, '',
    "The link takes you to a page to choose your password.", '',
    'Questions? Just reply to this email.', '',
    '- Refine Soccer Training'
  ].join('\n');
}

function page(title, inner, extraHead) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">${extraHead || ''}<title>${esc(title)}</title>
<style>body{margin:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#1A1F2B}
.w{max-width:440px;margin:40px auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.06)}
.h{background:#0A0B0D;padding:18px 22px;color:#fff;font-weight:800;font-size:20px}.h b{color:#2E7DFF}
.b{padding:24px 22px;font-size:15px;line-height:1.6}.btn{display:inline-block;width:100%;box-sizing:border-box;background:#2E7DFF;color:#fff;border:0;border-radius:9px;padding:14px 18px;font-weight:700;font-size:16px;text-align:center;text-decoration:none;cursor:pointer}
.m{color:#6b7280;font-size:13px}</style></head><body><div class="w"><div class="h">REFINE<b>.</b></div><div class="b">${inner}</div></div></body></html>`;
}

// GET landing. The button POSTs back; nothing is minted until it is pressed.
function landingPage(token) {
  return page('Activate your Refine Soccer account', `<p><strong>Activate your Refine Soccer account</strong></p>
<p>Tap the button to continue. You'll choose a password on the next screen.</p>
<form method="POST" action="/.netlify/functions/activate"><input type="hidden" name="t" value="${esc(token)}">
<button class="btn" type="submit">Activate my account</button></form>
<p class="m" style="margin-top:16px">Didn't ask for this? You can close this page.</p>`);
}
// POST success. A 200 page, NOT a 302/303: the landing page's CSP (form-action) is enforced by Chrome and iOS Safari on
// every redirect hop of a form submission, so a 303 to https://<project>.supabase.co/auth/v1/verify was blocked
// silently. Navigating by link / script / meta refresh is not governed by form-action. Exactly ONE automatic
// navigation fires (script, with <noscript> meta refresh as fallback) so the one-time link is never opened twice;
// the visible Continue link is always there.
function safeActionLink(env, link) {
  try {
    const u = new URL(String(link || ''));
    const base = new URL(String((env && env.SUPABASE_URL) || ''));
    if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null;
    if (u.origin !== base.origin) return null;
    if (u.pathname !== '/auth/v1/verify') return null;
    return u.toString();
  } catch (e) { return null; }
}
function continuePage(env, link, nonce) {
  const href = esc(link);
  const js = 'location.replace(' + JSON.stringify(link).replace(/</g, '\\u003c') + ');';
  return page('Continue to your Refine account', `<p><strong>You're almost there</strong></p>
<p>Taking you to choose your password…</p>
<p><a class="btn" id="go" href="${href}" rel="noreferrer">Continue</a></p>
<p class="m" style="margin-top:16px">If nothing happens, tap <em>Continue</em>.</p>
<script nonce="${nonce}">setTimeout(function(){${js}},50);</script>`,
  `<noscript><meta http-equiv="refresh" content="1;url=${href}"></noscript>`);
}
function alreadyActivePage(env) {
  const u = signinUrl(env);
  return page('Already active', `<p><strong>Your account is already active, please sign in.</strong></p>
<p><a class="btn" href="${esc(u)}">Sign in</a></p><p class="m">Taking you to sign in…</p>`,
  `<meta http-equiv="refresh" content="3;url=${esc(u)}">`);
}
function inactivePage(env) {
  const u = signinUrl(env);
  return page('Link not active', `<p><strong>This activation link is no longer active.</strong></p>
<p>Go to sign in, then tap <em>Forgot password?</em> and we'll email you a fresh link.</p>
<p><a class="btn" href="${esc(u)}">Go to sign in</a></p><p class="m">Questions? Email christian@refinesoccer.com.</p>`);
}
function busyPage(env) {
  const u = signinUrl(env || {});
  return page('Try again shortly', `<p><strong>Too many tries.</strong></p><p>Please wait a few minutes and tap the button in your email again.</p>
<p>Or go to sign in, tap <em>Forgot password?</em> and we'll email you a fresh link.</p><p><a class="btn" href="${esc(u)}">Go to sign in</a></p>`);
}
function errorPage(env) {
  const u = signinUrl(env);
  return page('Something went wrong', `<p><strong>We couldn't open your activation right now.</strong></p>
<p>Please try the button in your email again in a minute, or go to sign in and tap <em>Forgot password?</em>.</p>
<p><a class="btn" href="${esc(u)}">Go to sign in</a></p>`);
}

// Pure decision over the rb_activation_lookup() result. No side effects.
//   returns one of: not_found | bad_nonce | disabled | revoked | used | completed | rate_limited | ok
// Effective per-hour mint cap. The campaign value (default 6) is a floor of 10 so a family that cannot reach the
// first link (blocked browser, flaky network, double taps) can still retry; still bounded (abuse protection).
const MINT_CAP_FLOOR = 10;
function mintCap(look) { return Math.max(Number(look && look.max_mints_per_hour) || 6, MINT_CAP_FLOOR); }

function decide(look, verified, opts) {
  opts = opts || {};
  if (!look || !look.found) return 'not_found';
  if (!safeEq(String(look.nonce || ''), String(verified.nonce || ''))) return 'bad_nonce';
  if (!look.campaign_enabled) return 'disabled';
  if (look.revoked_at) return 'revoked';
  if (look.used_at) return 'used';
  if (look.password_set) return 'completed';
  if (look.completion_rule === 'signed_in' && look.signed_in) return 'completed';
  if (opts.mint && Number(look.mints_last_hour || 0) >= mintCap(look)) return 'rate_limited';
  return 'ok';
}

function ipHash(event) {
  const h = (event && event.headers) || {};
  const raw = String(h['x-nf-client-connection-ip'] || h['x-forwarded-for'] || h['client-ip'] || '').split(',')[0].trim();
  return raw ? crypto.createHash('sha256').update('rb-act-ip|' + raw).digest('hex').slice(0, 32) : null;
}
function userAgent(event) {
  const h = (event && event.headers) || {};
  return String(h['user-agent'] || h['User-Agent'] || '').slice(0, 200) || null;
}

// Svix (Resend webhooks) signature check. secret is "whsec_<base64>".
function svixVerify(rawBody, headers, secret, nowSec, toleranceSec) {
  const h = headers || {};
  const id = h['svix-id'] || h['Svix-Id'], ts = h['svix-timestamp'] || h['Svix-Timestamp'], sigs = h['svix-signature'] || h['Svix-Signature'];
  if (!secret || !id || !ts || !sigs) return { ok: false, reason: 'missing' };
  const now = Number.isFinite(nowSec) ? nowSec : Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(ts)) > (toleranceSec || 300)) return { ok: false, reason: 'stale' };
  const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  const want = crypto.createHmac('sha256', key).update(`${id}.${ts}.${rawBody}`).digest('base64');
  const ok = String(sigs).split(' ').some((part) => {
    const [ver, sig] = part.split(',');
    return ver === 'v1' && sig && safeEq(sig, want);
  });
  return ok ? { ok: true } : { ok: false, reason: 'bad_signature' };
}

module.exports = {
  TOKEN_VERSION, MIN_SECRET_LEN, PIXEL_GIF, SUBJECT, UUID_RE, NONCE_RE,
  signToken, verifyToken, pixelSig, pixelSigOk, secretOk,
  siteOrigin, activationUrl, pixelUrl, signinUrl,
  renderEmailHtml, renderEmailText, firstNameOf, esc,
  landingPage, alreadyActivePage, inactivePage, busyPage, errorPage, continuePage, safeActionLink, mintCap, MINT_CAP_FLOOR,
  decide, ipHash, userAgent, svixVerify, safeEq
};
