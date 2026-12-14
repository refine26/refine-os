// Scheduled (see netlify.toml): after sessions, email attendees to rate the session & coach.
// Finds Attended bookings/appointments from the last 2 days not yet asked, emails the client,
// and flags them so they're only asked once.
// Needs env: SUPABASE_URL, SUPABASE_SERVICE_ROLE, RESEND_API_KEY, EMAIL_FROM.
const { clientIdAllowed, isDryRun, policyProbe, redactEmail } = require('../lib/email-region');
// KC email pilot (staged Dec 7 2026): the pilot list covers client mail, but these review requests carry the San Diego Google review link, so a pilot
// (KC) family is NOT mailed here. Only an SD family passes; the DB-side review requests (rb_rr_check) are SD-only for the same reason.
const reviewGate = async (clientId) => { const g = await clientIdAllowed(clientId, process.env); return g && g.allow && g.reason === 'kc_pilot' ? { allow: false, reason: 'review_requests_sd_only', region: g.region } : g; };
const SB = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;
const RESEND = process.env.RESEND_API_KEY;
const FROM = process.env.EMAIL_FROM;
const SITE = process.env.APP_URL || ''; // optional: your deployed URL for the review link
// Your Google review link. Best: Google Business Profile → "Get more reviews" (a g.page/r/... link). Set as env GOOGLE_REVIEW_URL.
const GOOGLE_REVIEW_URL = process.env.GOOGLE_REVIEW_URL || 'https://g.page/r/CYC3WHNVTjVLEBM/review';
// White Refine logo in /logo.png on the deployed site. Defaults to SITE/logo.png when APP_URL is set.
const LOGO_URL = process.env.LOGO_URL || (SITE ? SITE.replace(/\/$/,'') + '/logo.png' : '');

// Pre-launch safety flag — mirror of the gate used in the handler (see below).
const EMAILS_LIVE = process.env.EMAILS_LIVE === 'true';
async function sb(path, opts = {}) {
  const res = await fetch(`${SB}/rest/v1/${path}`, {
    ...opts,
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json',
      Prefer: opts.prefer || 'return=representation', ...(opts.headers || {}) }
  });
  const t = await res.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  if (!res.ok) throw new Error(`${res.status} ${t}`);
  return d;
}
async function sendEmail(to, subject, html) {
  if (!RESEND || !FROM) return;
  await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: 'Bearer ' + RESEND, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: [to], subject, html })
  }).catch(() => {});
}
function starRow(url) {
  return [1,2,3,4,5].map(() =>
    `<a href="${url}" style="text-decoration:none;color:#F5A623;font-size:36px;line-height:1;">&#9733;</a>`
  ).join('<span style="display:inline-block;width:6px;"></span>');
}
function reviewEmail(name, what, coach) {
  const rateUrl = (SITE || GOOGLE_REVIEW_URL) + (SITE ? '#rate' : '');
  return brandedEmail({
    preheader: 'How was your session? Rate it and your coach — earn 10 reward points.',
    heading: `Thanks for training, ${name || 'athlete'}!`,
    intro: `Thanks for coming out${what ? ' to <strong>' + what + '</strong>' : ''}${coach ? ' with <strong>' + coach + '</strong>' : ''}. We hope you crushed it. &#9917;`,
    body: `How was your session? Take a few seconds to rate your session and coach — your feedback helps our coaches keep leveling up, and you'll earn <strong>10 reward points</strong>.`,
    blocks: [
      { title: 'Rate your session', url: rateUrl, note: 'Opens your Refine account — earns you 10 points' },
      { title: 'Love training with us? Review us on Google', url: GOOGLE_REVIEW_URL, note: 'One tap to leave a Google review (and earn 10 more points!)' }
    ]
  });
}

// ---- Shared professional, table-based email template (renders in Gmail/Outlook/Apple Mail) ----
function brandedEmail(o) {
  const blocks = (o.blocks || []).map(b => `
    <tr><td style="padding:6px 0 2px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F8FC;border-radius:12px;">
        <tr><td style="padding:18px 20px;text-align:center;font-family:Arial,Helvetica,sans-serif;">
          <div style="font-size:15px;font-weight:700;color:#0A0B0D;margin-bottom:10px;">${b.title}</div>
          <div style="margin-bottom:8px;">${starRow(b.url)}</div>
          <a href="${b.url}" style="display:inline-block;background:#2F6BFF;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:11px 22px;border-radius:8px;font-family:Arial,Helvetica,sans-serif;">Leave your rating &rarr;</a>
          <div style="font-size:12px;color:#8A93A6;margin-top:10px;font-family:Arial,Helvetica,sans-serif;">${b.note || ''}</div>
        </td></tr>
      </table>
    </td></tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#EEF1F6;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${o.preheader || ''}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF1F6;padding:24px 12px;">
  <tr><td align="center">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 8px 30px rgba(10,20,40,0.08);">
      <tr><td style="background:#0A0B0D;padding:22px 28px 18px;font-family:Arial,Helvetica,sans-serif;">
        ${LOGO_URL ? `<img src="${LOGO_URL}" alt="Refine Soccer Training" height="56" style="height:56px;display:block;border:0;">`
          : `<span style="color:#ffffff;font-size:26px;font-weight:800;letter-spacing:.5px;">REFINE</span><span style="color:#2F6BFF;font-size:26px;font-weight:800;">.</span><div style="color:#8A93A6;font-size:11px;letter-spacing:3px;margin-top:3px;">SOCCER&nbsp;TRAINING</div>`}
      </td></tr>
      <tr><td style="height:4px;background:#2F6BFF;"></td></tr>
      <tr><td style="padding:28px 28px 8px;font-family:Arial,Helvetica,sans-serif;color:#1A1F2B;">
        <div style="font-size:20px;font-weight:800;margin-bottom:12px;">${o.heading || ''}</div>
        <div style="font-size:15px;line-height:1.6;margin-bottom:14px;">${o.intro || ''}</div>
        <div style="font-size:15px;line-height:1.6;margin-bottom:8px;">${o.body || ''}</div>
      </td></tr>
      <tr><td style="padding:6px 28px 20px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${blocks}</table>
      </td></tr>
      <tr><td style="padding:4px 28px 26px;font-family:Arial,Helvetica,sans-serif;color:#1A1F2B;font-size:15px;line-height:1.6;">
        See you on the pitch,<br><strong>Refine Soccer Training</strong>
      </td></tr>
      <tr><td style="background:#0A0B0D;padding:18px 28px;font-family:Arial,Helvetica,sans-serif;color:#8A93A6;font-size:12px;line-height:1.6;">
        Refine Soccer Training &bull; 9900 Pflumm Rd #44, Lenexa, KS 66215<br>
        <a href="https://refinesoccer.com" style="color:#6E9BFF;text-decoration:none;">refinesoccer.com</a>
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`;
}

exports.handler = async (event) => {
  const dry = isDryRun(event);
  // Pre-launch safety: no client emails until you set EMAILS_LIVE=true in Netlify.
  // dry_run inspects region decisions without sending or writing review_requested, even when flags are off.
  if (!dry && !EMAILS_LIVE) return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'paused_prelaunch' }) };
  // Scheduled post-session review requests stay off unless REVIEW_REQUESTS_LIVE=true.
  if (!dry && process.env.REVIEW_REQUESTS_LIVE !== 'true') return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'paused_review_requests' }) };
  if (!SB || !KEY) return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'not_configured' }) };
  const since = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
  let sent = 0, would = 0, skipped = 0; const reasons = {}; const samples = { allowed: [], skipped: [] };
  try {
    // group class / session attendees
    const bks = await sb(`bookings?status=eq.Attended&review_requested=eq.false&class_date=gte.${since}&select=id,client_id,class_name`);
    for (const b of (bks || [])) {
      if (b.client_id) {
        const gate = await reviewGate(b.client_id);
        const c = await sb(`clients?id=eq.${b.client_id}&select=email,first_name`);
        const em = c && c[0] && c[0].email;
        if (!gate.allow) {
          skipped++; reasons[gate.reason] = (reasons[gate.reason] || 0) + 1;
          if (samples.skipped.length < 3) samples.skipped.push({ email: em ? redactEmail(em) : null, reason: gate.reason });
        } else if (em && dry) {
          would++; reasons[gate.reason] = (reasons[gate.reason] || 0) + 1;
          if (samples.allowed.length < 3) samples.allowed.push({ email: redactEmail(em), reason: gate.reason });
        } else if (em) {
          await sendEmail(em, 'How was your Refine session?', reviewEmail(c[0].first_name, b.class_name, '')); sent++;
        }
      }
      if (!dry) await sb(`bookings?id=eq.${b.id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify({ review_requested: true }) });
    }
    // private lessons
    const appts = await sb(`appointments?status=eq.Attended&review_requested=eq.false&date=gte.${since}&select=id,client_id,lesson_type,coach`);
    for (const a of (appts || [])) {
      if (a.client_id) {
        const gate = await reviewGate(a.client_id);
        const c = await sb(`clients?id=eq.${a.client_id}&select=email,first_name`);
        const em = c && c[0] && c[0].email;
        const label = a.lesson_type === 'private_gk' ? 'Goalkeeper Lesson' : 'Private Lesson';
        if (!gate.allow) {
          skipped++; reasons[gate.reason] = (reasons[gate.reason] || 0) + 1;
          if (samples.skipped.length < 3) samples.skipped.push({ email: em ? redactEmail(em) : null, reason: gate.reason });
        } else if (em && dry) {
          would++; reasons[gate.reason] = (reasons[gate.reason] || 0) + 1;
          if (samples.allowed.length < 3) samples.allowed.push({ email: redactEmail(em), reason: gate.reason });
        } else if (em) {
          await sendEmail(em, 'How was your Refine session?', reviewEmail(c[0].first_name, label, a.coach)); sent++;
        }
      }
      if (!dry) await sb(`appointments?id=eq.${a.id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify({ review_requested: true }) });
    }
    return { statusCode: 200, body: JSON.stringify({ ok: true, dry_run: dry, sent, would_send: would, skipped_region: skipped, reasons, samples, region: policyProbe(process.env) }) };
  } catch (e) {
    return { statusCode: 500, body: JSON.stringify({ ok: false, error: String(e) }) };
  }
};
