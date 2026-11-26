// Sends SMS via Twilio. Dormant until TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM are set in Netlify env.
// Request body: { messages: [ { to: "+1913...", body: "..." }, ... ] }
const { requireAuth } = require('./_auth');
exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };
  const SID = process.env.TWILIO_SID, TOKEN = process.env.TWILIO_TOKEN, FROM = process.env.TWILIO_FROM;
  let payload; try { payload = JSON.parse(event.body || '{}'); } catch { return { statusCode: 400, body: 'Bad JSON' }; }
  const LIVE = process.env.EMAILS_LIVE === 'true';
  const TEST_TO = (process.env.SMS_TEST_TO || '').trim();
  if (payload.probe) return { statusCode: 200, body: JSON.stringify({ configured: !!(SID && TOKEN && FROM), live: LIVE, testTo: TEST_TO || null }) };
  // AUTH (report #2): only a signed-in staff/owner (or an internal server caller) may send SMS.
  const gate = await requireAuth(event, { staff: true });
  if (!gate.ok) return { statusCode: gate.status, body: gate.body };
  if (!SID || !TOKEN || !FROM) return { statusCode: 200, body: JSON.stringify({ sent: false, reason: 'sms_not_configured' }) };
  let msgs = (payload.messages || []).filter(m => m && m.to && m.body);
  // PRE-LAUNCH SAFETY: until EMAILS_LIVE=true, never text real clients. Redirect to SMS_TEST_TO if set, else drop.
  if (!LIVE) {
    if (!TEST_TO) return { statusCode: 200, body: JSON.stringify({ sent: false, reason: 'paused_prelaunch' }) };
    msgs = msgs.map(m => ({ to: TEST_TO, body: '[TEST→' + m.to + '] ' + m.body }));
  }
  if (!msgs.length) return { statusCode: 400, body: JSON.stringify({ error: 'no messages' }) };

  const auth = 'Basic ' + Buffer.from(`${SID}:${TOKEN}`).toString('base64');
  let sent = 0; const errors = [];
  for (const m of msgs) {
    const form = new URLSearchParams({ To: m.to, From: FROM, Body: m.body });
    try {
      const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`, {
        method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok) sent++;
      else errors.push({ to: m.to, code: data.code, message: data.message });
    } catch (e) { errors.push({ to: m.to, message: String(e) }); }
  }
  return { statusCode: 200, body: JSON.stringify({ sent: true, count: sent, errors }) };
};
