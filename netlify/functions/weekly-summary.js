// Scheduled (see netlify.toml): emails owners a weekly business summary every Monday.
// Recipients: SUMMARY_TO env (comma-separated) if set, else every email in app_admins.
// Needs env: SUPABASE_URL, SUPABASE_SERVICE_ROLE, RESEND_API_KEY, EMAIL_FROM. Dormant until configured.
const SB = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;
const RESEND = process.env.RESEND_API_KEY;
const FROM = process.env.EMAIL_FROM;
const SITE = (process.env.APP_URL || '').replace(/\/$/, '');
const LOGO_URL = process.env.LOGO_URL || (SITE ? SITE + '/logo.png' : '');

async function sb(path, opts = {}) {
  const res = await fetch(`${SB}/rest/v1/${path}`, {
    ...opts,
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json',
      Prefer: opts.prefer || 'count=exact', ...(opts.headers || {}) }
  });
  const t = await res.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  const range = res.headers.get('content-range') || '';
  const total = range.includes('/') ? Number(range.split('/')[1]) : (Array.isArray(d) ? d.length : 0);
  if (!res.ok) throw new Error(`${res.status} ${t}`);
  return { data: d, total };
}
const money = n => '$' + (Number(n || 0)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function iso(d) { return d.toISOString().slice(0, 10); }

async function handler() {
  if (!SB || !KEY || !RESEND || !FROM) return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'not_configured' }) };
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 86400000);
  const wIso = iso(weekAgo), tIso = iso(now);
  const nextWeek = iso(new Date(now.getTime() + 7 * 86400000));

  // Recipients
  let to = (process.env.SUMMARY_TO || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!to.length) { try { const r = await sb('app_admins?select=email'); to = (r.data || []).map(a => a.email).filter(Boolean); } catch {} }
  if (!to.length) return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'no_recipients' }) };

  // Metrics (each guarded so one failure doesn't sink the email)
  const q = async (fn, d) => { try { return await fn(); } catch { return d; } };
  const newClients = await q(async () => (await sb(`clients?select=id&created_at=gte.${wIso}`)).total, 0);
  const totalClients = await q(async () => (await sb('clients?select=id&limit=1')).total, 0);
  const txWeek = await q(async () => (await sb(`transactions?select=amount,type&date=gte.${wIso}`)).data || [], []);
  const revWeek = txWeek.filter(t => !['refund', 'credit_spend'].includes(t.type)).reduce((s, t) => s + Number(t.amount || 0), 0);   // account credit: revenue counts at top-up; credit spends are history
  const bookingsWeek = await q(async () => (await sb(`bookings?select=id&class_date=gte.${wIso}&class_date=lte.${tIso}`)).total, 0);
  const upcoming = await q(async () => (await sb(`bookings?select=id&class_date=gt.${tIso}&class_date=lte.${nextWeek}`)).total, 0);
  const lowCred = await q(async () => (await sb('passes?select=id&credits_remaining=gt.0&credits_remaining=lte.2')).total, 0);
  const newLeads = await q(async () => (await sb(`web_leads?select=id&stage=eq.New`)).total, 0);
  const attendedWeek = await q(async () => (await sb(`bookings?select=id&status=eq.Attended&class_date=gte.${wIso}`)).total, 0);

  const row = (label, val, note) =>
    `<tr><td style="padding:10px 14px;border-bottom:1px solid #eef1f6;color:#5b6472">${label}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #eef1f6;text-align:right;font-weight:700;color:#14171f">${val}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #eef1f6;color:#8891a0;font-size:12px">${note || ''}</td></tr>`;

  const range = `${weekAgo.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:600px;margin:0 auto;background:#fff">
    <div style="background:#0a0b0d;padding:22px 24px">${LOGO_URL ? `<img src="${LOGO_URL}" alt="Refine" style="height:34px">` : `<span style="color:#fff;font-weight:800;font-size:20px">REFINE<span style="color:#2e7dff">.</span></span>`}</div>
    <div style="padding:26px 24px">
      <h1 style="font-size:20px;margin:0 0 4px;color:#14171f">Your week at Refine</h1>
      <div style="color:#8891a0;font-size:13px;margin-bottom:18px">${range}</div>
      <table style="width:100%;border-collapse:collapse;border:1px solid #eef1f6;border-radius:10px;overflow:hidden">
        ${row('Revenue this week', money(revWeek), `${txWeek.length} transaction${txWeek.length === 1 ? '' : 's'}`)}
        ${row('New clients', newClients, `${totalClients.toLocaleString()} total`)}
        ${row('Bookings this week', bookingsWeek, `${attendedWeek} checked in`)}
        ${row('Upcoming (next 7 days)', upcoming, 'booked sessions')}
        ${row('New web inquiries', newLeads, 'to follow up')}
        ${row('Clients low on credits', lowCred, 're-up opportunities')}
      </table>
      ${SITE ? `<div style="margin-top:22px"><a href="${SITE}" style="background:#2e7dff;color:#fff;text-decoration:none;padding:11px 20px;border-radius:9px;font-weight:700;display:inline-block">Open Refine OS →</a></div>` : ''}
      <div style="color:#8891a0;font-size:12px;margin-top:22px">Sent automatically every Monday morning. Reply to this email with any changes you'd like.</div>
    </div>
  </div>`;

  let sent = 0;
  for (const addr of to) {
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST', headers: { Authorization: 'Bearer ' + RESEND, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: FROM, to: [addr], subject: `Refine — your week (${range})`, html })
      });
      if (r.ok) sent++;
    } catch {}
  }
  return { statusCode: 200, body: JSON.stringify({ ok: true, sent, recipients: to.length, revWeek, newClients }) };
}
exports.handler = handler;
