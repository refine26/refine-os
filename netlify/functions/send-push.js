// Sends web push to a client's devices. Needs env: SUPABASE_URL, SUPABASE_SERVICE_ROLE,
// VAPID_PUBLIC, VAPID_PRIVATE, VAPID_SUBJECT (e.g. mailto:info@refinesoccer.com).
// Request body: { client_id: "...", title: "Refine Soccer", body: "...", url: "/" }
const webpush = require('web-push');
const { requireAuth } = require('./_auth');
const SB = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_ROLE;

async function sb(path, opts = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...opts, headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const t = await r.text(); try { return t ? JSON.parse(t) : []; } catch { return []; }
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };
  const PUB = process.env.VAPID_PUBLIC, PRIV = process.env.VAPID_PRIVATE, SUBJ = process.env.VAPID_SUBJECT || 'mailto:info@refinesoccer.com';
  let p; try { p = JSON.parse(event.body || '{}'); } catch { return { statusCode: 400, body: 'Bad JSON' }; }
  if (p.probe) return { statusCode: 200, body: JSON.stringify({ configured: !!(SB && KEY && PUB && PRIV) }) };
  if (!SB || !KEY || !PUB || !PRIV) return { statusCode: 200, body: JSON.stringify({ sent: false, reason: 'push_not_configured' }) };
  webpush.setVapidDetails(SUBJ, PUB, PRIV);
  if (!p.client_id) return { statusCode: 400, body: JSON.stringify({ error: 'client_id required' }) };
  // AUTH (report #2): require a signed-in caller. Staff/owner (or internal) may push to anyone;
  // a non-staff user may only push to their OWN client record.
  const gate = await requireAuth(event);
  if (!gate.ok) return { statusCode: gate.status, body: gate.body };
  if (!gate.internal && gate.user) {
    const { isStaffEmail } = require('./_auth');
    const staff = await isStaffEmail(gate.user.email);
    if (!staff) {
      const mine = await sb(`clients?email=ilike.${encodeURIComponent(gate.user.email)}&select=id`);
      const ok = Array.isArray(mine) && mine.some(r => String(r.id) === String(p.client_id));
      if (!ok) return { statusCode: 403, body: JSON.stringify({ error: 'not_your_client' }) };
    }
  }

  const subs = await sb(`push_subscriptions?client_id=eq.${p.client_id}&select=endpoint,subscription`);
  const payload = JSON.stringify({ title: p.title || 'Refine Soccer', body: p.body || '', url: p.url || '/' });
  let sent = 0;
  for (const row of (subs || [])) {
    try { await webpush.sendNotification(row.subscription, payload); sent++; }
    catch (e) {
      // 404/410 = expired subscription; clean it up
      if (e.statusCode === 404 || e.statusCode === 410) {
        try { await fetch(`${SB}/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(row.endpoint)}`, { method: 'DELETE', headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } }); } catch (_) {}
      }
    }
  }
  return { statusCode: 200, body: JSON.stringify({ sent: true, count: sent }) };
};
