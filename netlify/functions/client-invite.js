// client-invite.js — client activation / passwordless login links (staff-only).
//
// Two modes (POST body):
//   { mode:"single", email:"a@b.com" }        -> one activation/login email
//   { mode:"all", offset:0, limit:100 }        -> batch invite every client with an email
//   { probe:true }                             -> { configured: bool }
//
// How it works: for each email we ask Supabase Auth (admin API, service role) to generate an
// action link — an INVITE link if the person has no account yet, otherwise a MAGIC-LINK so an
// existing user can sign in without a password. We then email that link via Resend.
//
// SAFETY: honors EMAILS_LIVE exactly like send-email. Until EMAILS_LIVE=true nothing reaches real
// clients — if EMAIL_TEST_TO is set every link is redirected there for testing, otherwise it's a
// dry run that reports who WOULD be invited without sending. So you can wire + preview this now.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE, RESEND_API_KEY, EMAIL_FROM, EMAILS_LIVE,
//      EMAIL_TEST_TO (optional), SITE_URL (optional, defaults to the request origin).

const { requireAuth } = require('./_auth');
const SB = process.env.SUPABASE_URL, SRV = process.env.SUPABASE_SERVICE_ROLE;

async function admin(path, opts = {}) {
  const r = await fetch(`${SB}${path}`, { ...opts, headers: { apikey: SRV, Authorization: `Bearer ${SRV}`, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { ok: r.ok, status: r.status, data: d };
}

// Generate an action link for an email. Invite if new; magic-link if already registered.
async function genLink(email, redirectTo) {
  const body = (type) => JSON.stringify({ type, email, ...(redirectTo ? { redirect_to: redirectTo } : {}) });
  let r = await admin('/auth/v1/admin/generate_link', { method: 'POST', body: body('invite') });
  if (!r.ok) {
    const msg = JSON.stringify(r.data || '').toLowerCase();
    if (/registered|already|exist/.test(msg)) r = await admin('/auth/v1/admin/generate_link', { method: 'POST', body: body('magiclink') });
  }
  if (!r.ok) return { error: (r.data && (r.data.msg || r.data.error_description || r.data.message)) || ('status ' + r.status) };
  const link = r.data && (r.data.action_link || (r.data.properties && r.data.properties.action_link));
  return link ? { link } : { error: 'no_link' };
}

function emailHtml(link) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto">
    <div style="background:#0A0B0D;padding:20px 24px"><span style="color:#fff;font-weight:800;font-size:20px">REFINE<span style="color:#2E7DFF">.</span></span></div>
    <div style="padding:26px 24px;color:#1A1F2B;font-size:15px;line-height:1.6">
      <p>Your Refine Soccer Training account is ready.</p>
      <p>Tap below to activate your account and set your password — then you can book sessions, manage your credits and your family, all in one place.</p>
      <p style="text-align:center;margin:26px 0"><a href="${link}" style="background:#2E7DFF;color:#fff;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:9px;display:inline-block">Activate my account</a></p>
      <p style="color:#6b7280;font-size:13px">If the button doesn't work, copy this link into your browser:<br>${link}</p>
    </div>
    <div style="background:#0A0B0D;padding:16px 24px;color:#8A93A6;font-size:12px">Refine Soccer Training</div>
  </div>`;
}

async function sendEmail(to, link, LIVE, TEST_TO, KEY, FROM) {
  // SAFETY gate identical to send-email.
  let rcpt = to, subject = 'Activate your Refine Soccer account';
  if (!LIVE) {
    if (!TEST_TO) return { sent: false, reason: 'dry_run' };           // would-send, nothing sent
    subject = '[TEST → ' + to + '] ' + subject; rcpt = TEST_TO;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: [rcpt], subject, html: emailHtml(link) })
  });
  if (!res.ok) { const e = await res.json().catch(() => ({})); return { sent: false, reason: e.message || 'send_failed' }; }
  return { sent: true };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };
  const KEY = process.env.RESEND_API_KEY, FROM = process.env.EMAIL_FROM;
  const LIVE = process.env.EMAILS_LIVE === 'true', TEST_TO = (process.env.EMAIL_TEST_TO || '').trim();
  let p; try { p = JSON.parse(event.body || '{}'); } catch { return { statusCode: 400, body: 'Bad JSON' }; }
  if (p.probe) return { statusCode: 200, body: JSON.stringify({ configured: !!(SB && SRV && KEY && FROM), live: LIVE, testTo: TEST_TO || null }) };

  // AUTH: staff/owner only.
  const gate = await requireAuth(event, { staff: true });
  if (!gate.ok) return { statusCode: gate.status, body: gate.body };
  if (!SB || !SRV) return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'supabase_not_configured' }) };
  if (!KEY || !FROM) return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'email_not_configured' }) };

  const origin = (event.headers && (event.headers.origin || (event.headers.referer || '').replace(/\/[^/]*$/, ''))) || process.env.SITE_URL || '';
  const redirectTo = (process.env.SITE_URL || origin || '').replace(/\/$/, '') + '/#client';

  async function inviteOne(email) {
    email = String(email || '').trim().toLowerCase();
    if (!email) return { email, ok: false, reason: 'no_email' };
    const g = await genLink(email, redirectTo);
    if (g.error) return { email, ok: false, reason: g.error };
    const s = await sendEmail(email, g.link, LIVE, TEST_TO, KEY, FROM);
    return { email, ok: s.sent || s.reason === 'dry_run', sent: !!s.sent, reason: s.reason || null };
  }

  if (p.mode === 'single') {
    const r = await inviteOne(p.email);
    return { statusCode: 200, body: JSON.stringify({ ok: r.ok, ...r, live: LIVE }) };
  }

  if (p.mode === 'all') {
    const offset = Math.max(0, Number(p.offset) || 0);
    const limit = Math.min(100, Math.max(1, Number(p.limit) || 100)); // cap per call (function timeout)
    // Pull a page of clients that have an email. Only account holders (no parent_id) get an invite;
    // family members share the parent's login.
    const q = `/rest/v1/clients?select=email,parent_id&email=not.is.null&parent_id=is.null&order=email&offset=${offset}&limit=${limit}`;
    const r = await admin(q);
    const rows = Array.isArray(r.data) ? r.data : [];
    let sent = 0, dry = 0, failed = 0; const errors = [];
    const seen = new Set();
    for (const row of rows) {
      const em = String(row.email || '').trim().toLowerCase();
      if (!em || seen.has(em)) continue; seen.add(em);
      const res = await inviteOne(em);
      if (res.sent) sent++; else if (res.reason === 'dry_run') dry++; else { failed++; if (errors.length < 10) errors.push({ email: em, reason: res.reason }); }
    }
    const done = rows.length < limit;
    return { statusCode: 200, body: JSON.stringify({ ok: true, processed: rows.length, sent, dry_run: dry, failed, errors, nextOffset: done ? null : offset + limit, live: LIVE }) };
  }

  return { statusCode: 400, body: JSON.stringify({ error: 'mode must be single or all' }) };
};
