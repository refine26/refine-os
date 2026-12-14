// KC email pilot lookup (STAGED Dec 7 2026, kc-email-pilot). Asks the database whether an address / client family is on the
// per-client pilot list (public.rb_email_pilot, via the service-role-only RPCs rb_email_pilot_hit / rb_email_pilot_emails).
//
// The pilot can only ever ADD an allow for a family that the region rule would otherwise hold as 'kc_family'
// (claimRegionCheck, claimRegionCheckBatch, rb-worker's KC skip and KC receipts). It never changes an SD decision.
//
// FAIL CLOSED: missing Supabase config, no fetch, a timeout, a non-2xx (including 404 when the SQL is not applied yet), a
// network or parse error, or any answer that is not the literal JSON `true` => NOT pilot (the family stays blocked).
// These helpers never throw.
'use strict';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const TIMEOUT_MS = 5000;

function cfg(env, fetchImpl) {
  const base = env && env.SUPABASE_URL, key = env && (env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY);
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  return base && key && f ? { base, key, f } : null;
}

async function rpc(c, fn, args) {
  const init = { method: 'POST', headers: { apikey: c.key, Authorization: 'Bearer ' + c.key, 'Content-Type': 'application/json' }, body: JSON.stringify(args) };
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) init.signal = AbortSignal.timeout(TIMEOUT_MS);
  const r = await c.f(c.base + '/rest/v1/rpc/' + fn, init);
  if (!r || !r.ok) throw new Error('rpc ' + fn + ' ' + (r && r.status));
  return r.json();
}

// One address and/or one client id. true only on a literal `true` from rb_email_pilot_hit.
async function pilotHit(env, args, fetchImpl) {
  try {
    const a = args || {};
    const em = String(a.email || '').trim().toLowerCase();
    const cid = a.clientId ? String(a.clientId).trim() : '';
    if (!em && !cid) return false;
    if (em && !EMAIL_RE.test(em)) return false;
    const c = cfg(env, fetchImpl);
    if (!c) return false;
    return (await rpc(c, 'rb_email_pilot_hit', { p_client_id: cid || null, p_email: em || null })) === true;
  } catch (e) {
    return false;
  }
}

// Many addresses in one call. Returns a Set of the lowercase addresses that are on the pilot list (empty Set on any failure).
async function pilotEmails(env, emails, fetchImpl) {
  try {
    const list = [...new Set((emails || []).map((e) => String(e || '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))];
    if (!list.length) return new Set();
    const c = cfg(env, fetchImpl);
    if (!c) return new Set();
    const d = await rpc(c, 'rb_email_pilot_emails', { p_emails: list });
    if (!Array.isArray(d)) return new Set();
    const asked = new Set(list);
    return new Set(d.map((e) => String(e || '').trim().toLowerCase()).filter((e) => asked.has(e)));   // never allow an address we did not ask about
  } catch (e) {
    return new Set();
  }
}

module.exports = { pilotHit, pilotEmails };
