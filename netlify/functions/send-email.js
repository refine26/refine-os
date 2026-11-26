// Sends transactional email via Resend.
// Stays dormant until RESEND_API_KEY + EMAIL_FROM are set in Netlify env.
// Request body: { to: ["a@x.com", ...], subject: "...", html: "<p>...</p>" }
const { requireAuth } = require('./_auth');
exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };
  const KEY = process.env.RESEND_API_KEY;
  const FROM = process.env.EMAIL_FROM; // e.g. "Refine Soccer <notifications@refinesoccer.com>"
  let payload;
  try { payload = JSON.parse(event.body || '{}'); } catch { return { statusCode: 400, body: 'Bad JSON' }; }
  const LIVE = process.env.EMAILS_LIVE === 'true';            // master go-live switch
  const TEST_TO = (process.env.EMAIL_TEST_TO || '').trim();   // when not live, redirect here (safe staff testing)
  if (payload.probe) return { statusCode: 200, body: JSON.stringify({ configured: !!(KEY && FROM), from: FROM ? true : false, live: LIVE, testTo: TEST_TO || null }) };
  // AUTH (report #2): only a signed-in staff/owner (or an internal server caller) may send email.
  const gate = await requireAuth(event, { staff: true });
  if (!gate.ok) return { statusCode: gate.status, body: gate.body };
  // Not configured yet — succeed quietly so the app never breaks before you're ready.
  if (!KEY || !FROM) return { statusCode: 200, body: JSON.stringify({ sent: false, reason: 'email_not_configured' }) };
  let to = (payload.to || []).filter(Boolean);
  if (!to.length || !payload.subject) return { statusCode: 400, body: JSON.stringify({ error: 'to and subject required' }) };

  // PRE-LAUNCH SAFETY: until EMAILS_LIVE=true, never send to real recipients.
  // If EMAIL_TEST_TO is set, redirect everything there (so staff can test); otherwise drop silently.
  let subject = payload.subject;
  if (!LIVE) {
    if (!TEST_TO) return { statusCode: 200, body: JSON.stringify({ sent: false, reason: 'paused_prelaunch' }) };
    subject = '[TEST → ' + to.join(', ') + '] ' + subject;
    to = [TEST_TO];
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to, subject, html: payload.html || '' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { statusCode: res.status, body: JSON.stringify({ sent: false, error: data.message || 'send_failed' }) };
    return { statusCode: 200, body: JSON.stringify({ sent: true, id: data.id }) };
  } catch (e) {
    return { statusCode: 500, body: JSON.stringify({ sent: false, error: String(e) }) };
  }
};
