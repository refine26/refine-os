// Sends transactional email via Resend.
// Stays dormant until RESEND_API_KEY + EMAIL_FROM are set in Netlify env.
// Request body: { to: ["a@x.com", ...], subject: "...", html: "<p>...</p>" }
// Region: San Diego parents only (netlify/lib/email-region.js). KC / unknown
// families are skipped. Hard allowlist (christian@, kaden@, EMAIL_TEST_TO,
// EMAIL_ALLOWLIST) plus app_admins / app_staff / coaches (fail-closed if those
// tables cannot be read) still receive staff notices, including KC coaches
// who are not SD clients. Parent mail stays SD-only.
const { requireAuth } = require('./_auth');
const region = require('../lib/email-region');
exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };
  const KEY = process.env.RESEND_API_KEY;
  const FROM = process.env.EMAIL_FROM; // e.g. "Refine Soccer <notifications@refinesoccer.com>"
  let payload;
  try { payload = JSON.parse(event.body || '{}'); } catch { return { statusCode: 400, body: 'Bad JSON' }; }
  const LIVE = process.env.EMAILS_LIVE === 'true';            // master go-live switch
  const TEST_TO = (process.env.EMAIL_TEST_TO || '').trim();   // when not live, redirect here (safe staff testing)
  if (payload.probe) return { statusCode: 200, body: JSON.stringify({ configured: !!(KEY && FROM), from: FROM ? true : false, live: LIVE, testTo: TEST_TO || null, region: region.policyProbe(process.env) }) };
  // Unauthenticated matcher probe only: pass locations (not emails), never looks up or sends.
  if (payload.region_probe) {
    const cases = Array.isArray(payload.cases) ? payload.cases : [{ name: 'default', locations: payload.locations || [] }];
    const results = cases.map((c) => {
      const d = region.decideFromLocations(c.locations || [], process.env);
      return { name: c.name || null, locations: c.locations || [], allow: d.allow, reason: d.reason, hasSD: d.hasSD, hasKC: d.hasKC };
    });
    return { statusCode: 200, body: JSON.stringify({ ok: true, sent: false, dry_run: true, region: region.policyProbe(process.env), results }) };
  }
  // AUTH (report #2): only a signed-in staff/owner (or an internal server caller) may send email.
  const gate = await requireAuth(event, { staff: true });
  if (!gate.ok) return { statusCode: gate.status, body: gate.body };
  // Not configured yet — succeed quietly so the app never breaks before you're ready.
  if (!KEY || !FROM) return { statusCode: 200, body: JSON.stringify({ sent: false, reason: 'email_not_configured' }) };
  let to = (payload.to || []).filter(Boolean);
  if (!to.length || !payload.subject) return { statusCode: 400, body: JSON.stringify({ error: 'to and subject required' }) };

  const dry = !!payload.dry_run;
  let filtered;
  try { filtered = await region.filterRecipients(to, process.env, { includeStaffCoach: true }); }
  catch (e) {
    return { statusCode: 200, body: JSON.stringify({ sent: false, reason: 'region_lookup_failed', error: String(e.message || e).slice(0, 200) }) };
  }
  const skipped = filtered.skipped.map((s) => ({ email: s.email, reason: s.reason }));
  to = filtered.allowed;
  if (!to.length) {
    return { statusCode: 200, body: JSON.stringify({ sent: false, reason: 'blocked_region', dry_run: dry, skipped }) };
  }

  // PRE-LAUNCH SAFETY: until EMAILS_LIVE=true, never send to real recipients.
  // If EMAIL_TEST_TO is set, redirect everything there (so staff can test); otherwise drop silently.
  let subject = payload.subject;
  if (!LIVE) {
    if (!TEST_TO) return { statusCode: 200, body: JSON.stringify({ sent: false, reason: 'paused_prelaunch', skipped }) };
    subject = '[TEST → ' + to.join(', ') + '] ' + subject;
    to = [TEST_TO];
  }

  if (dry) {
    return { statusCode: 200, body: JSON.stringify({ sent: false, dry_run: true, would_send_to: to, subject, skipped }) };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to, subject, html: payload.html || '' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { statusCode: res.status, body: JSON.stringify({ sent: false, error: data.message || 'send_failed', skipped }) };
    return { statusCode: 200, body: JSON.stringify({ sent: true, id: data.id, skipped }) };
  } catch (e) {
    return { statusCode: 500, body: JSON.stringify({ sent: false, error: String(e) }) };
  }
};
