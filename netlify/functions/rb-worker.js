// netlify/functions/rb-worker.js — scheduled background worker (every 5 minutes). No npm dependencies.
//   1. rb_expire_credits()   → zero out expired pack credits (+ ledger 'expire' rows)
//   2. rb_process_waitlist() → expired holds move to the next waitlisted player (new hold + email queued)
//   3. renewals (v4)         → charge due auto-renew memberships on their saved Airwallex card
//                              (only when rb_settings.renewals_enabled = true; legacy rows are never touched)
//   4. drain rb_outbox       → send waitlist offers, receipts, booking confirmations, and staff copies
//
// Staff copies (kind staff_notify / staff_alert) always go to the real staff address, even when
// EMAILS_LIVE is off and even for KC events. Recipients come from rb_settings.notify_emails*
// (Back Office 016) or rb_staff_alert (app_admins). Client-facing kinds still honour EMAILS_LIVE,
// plus rb_settings.client_emails_sd / client_emails_kc (defaults: SD on, KC off) once the client
// booking-email migration is applied. Missing columns → no region filter (pre-migration behaviour).
//
// CLIENT RECEIPTS (client_receipts_v1, staged Nov 30 2026). Kinds booking_confirmation and pack_receipt
// (queued by book_session / rb_book_private_core / fulfill_pack_order) have their own gate on top of
// EMAILS_LIVE, so they never send just because EMAILS_LIVE=true:
//   CLIENT_RECEIPTS_LIVE unset/false → held: marked done with a note, except rows whose every recipient is
//                                      staff / EMAIL_TEST_TO / EMAIL_ALLOWLIST (lets the Test SD account test)
//   CLIENT_RECEIPTS_LIVE=preview     → a copy goes to EMAIL_TEST_TO only ("[PREVIEW → parent] ..."), parent gets nothing
//   CLIENT_RECEIPTS_LIVE=true        → real SD parents, only while EMAILS_LIVE=true and rb_settings.client_emails_sd
// They are San Diego only: a row without region='SD' is never sent, whatever the flags (KC policy).
// Held rows are marked done, so flipping the flag later never sends a backlog.
//
// KC HOLD (all client kinds, Nov 30 2026): with EMAILS_LIVE=true, a client-facing row for a client whose
// location is not San Diego (KC or blank) is held unless rb_settings.client_emails_kc=true. If those
// columns do not exist yet, KC is held (fail safe), SD is allowed.
//
// KC EMAIL PILOT (staged Dec 7 2026): a client-facing row whose every recipient is on public.rb_email_pilot (m.pilot, set by attachPilot
// through the service-role RPC rb_email_pilot_hit) passes the KC row hold below and the receipts SD-only hold, with client_emails_kc still false.
// Everything else is unchanged: a KC row that is not pilot is held exactly as before, SD rows never consult the pilot list, and any lookup
// problem means not pilot (held). The recipient check below honours the same list through claimRegionCheck (reason 'kc_pilot').
// MIXED (SD + KC rows on one address): an SD-located row needs no pilot for the row gate; its recipient check passes only if the address is pilot.
//
// RECIPIENT REGION CHECK (Nov 30 2026, on top of the row-region gate above): before any parent-facing row
// (every kind except staff_notify / staff_alert: waitlist offers, payment-failed / past-due, gift codes, receipts,
// confirmations, and any kind added later) is sent to its real recipient, every address in to_email must pass
// claimRegionCheck from _claim-mail.js, the same rule as activation / reset mail: allowlisted (christian@, kaden@,
// EMAIL_TEST_TO, EMAIL_ALLOWLIST, plus app_admins / app_staff) or an SD family with no KC rows. KC, mixed, unknown, bad address, or a lookup
// error → the row is closed (sent_at set, last_error 'held: recipient region <reason>') and never retried into a
// send. Copies redirected to EMAIL_TEST_TO (prelaunch / preview) go to the test inbox only, so they are not checked.
// One lookup per address per run.
//
// Do not add notify_emails* to the general prelaunch allowlist: that would also deliver
// payment_receipt / waitlist_offer / booking_confirmation to any address later put on the staff
// list, while EMAILS_LIVE is still off.
//
// Renewal safety: one rb_membership_charges row per membership per period (unique); the PaymentIntent is
// created with request_id = charge id and confirmed with request_id = charge id + attempt, so a crash or a
// second worker can never charge twice. An intent left in flight is re-read next run before anything else.
// Airwallex env: AIRWALLEX_CLIENT_ID, AIRWALLEX_API_KEY, AIRWALLEX_ENV (only needed once renewals are on).
//
// Schedule it in netlify.toml (see README):
//   [functions."rb-worker"]
//     schedule = "*/5 * * * *"
//
// Env vars — the names already set on cute-kelpie-1fa830 (values never in code):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE                (required; SUPABASE_SERVICE_ROLE_KEY also accepted)
//   RESEND_API_KEY + EMAIL_FROM                        (Resend — the site's existing key + sender address)
//   RB_SEND_EMAIL_URL [+ RB_SEND_EMAIL_TOKEN]          (fallback only: POST {to:[…], subject, html} elsewhere)
// With no email option, emails stay queued in rb_outbox (nothing is lost) and the in-app banner still shows the hold.
//
// PRE-LAUNCH SAFETY (audit 2026-11-28, I4): honours EMAILS_LIVE exactly like send-email / client-invite.
//   EMAILS_LIVE=true  → send to the real recipient (unchanged behaviour).
//   otherwise         → a row goes to its real recipient ONLY if every address is staff (app_admins /
//                       app_staff, e.g. rb_staff_alert) or listed in EMAIL_TEST_TO / EMAIL_ALLOWLIST.
//                       Any other row is redirected to EMAIL_TEST_TO with "[TEST → original] " in the
//                       subject, or, with no EMAIL_TEST_TO, not sent at all. Either way the row is
//                       marked done (sent_at set, last_error says why) so nothing floods real clients
//                       when EMAILS_LIVE is switched on later.

const MAX_ATTEMPTS = 5, BATCH = 25;
// Card surcharge on renewals (Nov 29 2026). credit_only (default): the MIT intent is created for the BASE amount
// only, with no order.surcharge, so Airwallex's Credit rule can add the fee if it applies to merchant-initiated
// charges. recordRenewalSur / the webhook then record whatever order.surcharge Airwallex returns. If the rule does
// not apply to MIT, the renewal succeeds at the base with surcharge 0 — never fail, never invent a fee.
// all-cards (credit_only=false): the worker still adds order.surcharge.amount and charges the total itself.
const SUR = require('../lib/surcharge');
const { intentOutcome } = require('../lib/payment-status');
const { fulfillSucceededIntent } = require('../lib/payment-fulfill');
const { claimRegionCheck, claimLogHold } = require('./_claim-mail');
const { pilotHit } = require('../lib/email-pilot');   // KC email pilot (staged Dec 7 2026)

const svcKey = env => env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY;
function sbFetch(env, path, opt = {}) {
  return fetch(env.SUPABASE_URL + path, Object.assign({}, opt, {
    headers: Object.assign({ apikey: svcKey(env), Authorization: 'Bearer ' + svcKey(env),
      'Content-Type': 'application/json' }, opt.headers || {})
  }));
}
async function rpc(env, fn, args) {
  const r = await sbFetch(env, '/rest/v1/rpc/' + fn, { method: 'POST', body: JSON.stringify(args || {}) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(fn + ' ' + r.status + ' ' + JSON.stringify(j));
  return j;
}
function provider(env) {
  if (env.RESEND_API_KEY) return 'resend';
  if (env.RB_SEND_EMAIL_URL) return 'endpoint';
  return null;
}
async function sendEmail(env, to, subject, html, text) {
  const list = String(to || '').split(',').map(s => s.trim()).filter(s => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s));
  if (!list.length) throw new Error('no valid recipient');
  let r;
  if (env.RESEND_API_KEY) {
    r = await fetch('https://api.resend.com/emails', { method: 'POST',
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ from: env.EMAIL_FROM || env.RB_EMAIL_FROM || 'Refine <onboarding@resend.dev>', to: list, subject, html },
                                          text ? { text } : {})) });
  } else {
    r = await fetch(env.RB_SEND_EMAIL_URL, { method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, env.RB_SEND_EMAIL_TOKEN ? { Authorization: 'Bearer ' + env.RB_SEND_EMAIL_TOKEN } : {}),
      body: JSON.stringify({ to: list, subject, html }) });
  }
  if (!r.ok) throw new Error('send ' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 200));
}
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const splitAddrs = v => String(v || '').split(',').map(x => x.trim().toLowerCase()).filter(x => EMAIL_RE.test(x));
const STAFF_KINDS = new Set(['staff_notify', 'staff_alert']);
const isStaffKind = kind => STAFF_KINDS.has(String(kind || ''));
const RECEIPT_KINDS = new Set(['booking_confirmation', 'pack_receipt']);
const isReceiptKind = kind => RECEIPT_KINDS.has(String(kind || ''));
function receiptsMode(env) {
  const v = String((env && env.CLIENT_RECEIPTS_LIVE) || '').trim().toLowerCase();
  if (v === 'true' || v === 'sd') return 'live';
  if (v === 'preview') return 'preview';
  return 'off';
}
// Same rule as public.rb_region(text): San Diego → SD, everything else → KC (unknown / missing → KC).
function regionOf(location) {
  return /(san diego|refine sd|\bSD\b)/i.test(String(location || '')) ? 'SD' : 'KC';
}
// Staff addresses (owner + app_staff). Any failure → empty set, i.e. fail safe (redirect / skip).
async function staffEmails(env) {
  const out = new Set();
  for (const t of ['app_admins', 'app_staff']) {
    try {
      const r = await sbFetch(env, `/rest/v1/${t}?select=email`);
      if (!r.ok) continue;
      ((await r.json().catch(() => [])) || []).forEach(x => { const e = String((x && x.email) || '').trim().toLowerCase(); if (EMAIL_RE.test(e)) out.add(e); });
    } catch (e) { /* fail safe */ }
  }
  return out;
}
// Region flags from rb_settings. If the columns are not there yet, do not filter (pre-migration).
// If the read fails after the columns exist, hold KC and allow SD (the staged defaults).
async function clientEmailFlags(env) {
  try {
    const r = await sbFetch(env, '/rest/v1/rb_settings?id=eq.1&select=client_emails_kc,client_emails_sd');
    const txt = await r.text().catch(() => '');
    if (!r.ok) {
      // columns not there yet (pre-migration) or read failed: hold KC, allow SD (KC policy, fail safe)
      return { kc: false, sd: true, sourced: false };
    }
    const s = (JSON.parse(txt || '[]') || [])[0] || {};
    if (!('client_emails_kc' in s) && !('client_emails_sd' in s)) return { kc: false, sd: true, sourced: false };
    return { kc: !!s.client_emails_kc, sd: s.client_emails_sd !== false, sourced: true };
  } catch (e) {
    return { kc: false, sd: true, sourced: true };
  }
}
// Decide what to do with one outbox row. Returns { action:'send'|'redirect'|'skip', to, subject, note }.
// m.region is attached by the drain loop (SD or KC). Staff kinds ignore EMAILS_LIVE and region,
// so Kaden still gets copies when EMAILS_LIVE is off and even if he leaves app_admins.
function routeEmail(m, gate) {
  const rcpt = splitAddrs(m.to_email);
  if (isStaffKind(m.kind)) {
    if (!rcpt.length) return { action: 'skip', note: 'skipped: staff notify has no valid recipient' };
    return { action: 'send', to: rcpt.join(','), subject: m.subject, note: 'staff-notify' };
  }
  if (isReceiptKind(m.kind)) return routeReceipt(m, gate, rcpt);
  if (gate.live) {
    const region = m.region === 'SD' ? 'SD' : 'KC';
    const allowed = region === 'SD' ? gate.clientSd !== false : (!!gate.clientKc || m.pilot === true);   // KC: location-wide switch OR the per-client pilot list
    if (!allowed) return { action: 'skip', note: 'skipped: client emails for ' + region + ' are off (rb_settings.client_emails_' + region.toLowerCase() + ')' };
    return { action: 'send', to: m.to_email, subject: m.subject };
  }
  if (rcpt.length && rcpt.every(a => gate.allow.has(a))) return { action: 'send', to: rcpt.join(','), subject: m.subject, note: 'prelaunch-allowlisted' };
  if (gate.testTo) return { action: 'redirect', to: gate.testTo, subject: '[TEST → ' + rcpt.join(', ') + '] ' + (m.subject || ''),
    note: 'test-redirect: EMAILS_LIVE is not true; sent to EMAIL_TEST_TO instead of the client' };
  return { action: 'skip', note: 'skipped: EMAILS_LIVE is not true and no EMAIL_TEST_TO; never sent to the client' };
}
function routeReceipt(m, gate, rcpt) {
  if (!rcpt.length) return { action: 'skip', note: 'skipped: no valid recipient' };
  const pilotKc = m.row_region === 'KC' && m.pilot === true;   // KC pilot family: the row was stamped KC by rb_cr_queue and every recipient is on the pilot list
  if (m.row_region !== 'SD' && !pilotKc) return { action: 'skip', note: 'skipped: client receipts are San Diego only (row region ' + (m.row_region || 'none') + ')' };
  const allow = gate.allow || new Set();
  const mode = gate.receipts || 'off';
  if (mode === 'live' && gate.live) {
    if (!pilotKc && gate.clientSd === false) return { action: 'skip', note: 'skipped: rb_settings.client_emails_sd is off' };
    return { action: 'send', to: rcpt.join(','), subject: m.subject, note: pilotKc ? 'kc-pilot' : null };
  }
  if (mode === 'preview') {
    if (gate.testTo) return { action: 'redirect', to: gate.testTo, subject: '[PREVIEW → ' + rcpt.join(', ') + '] ' + (m.subject || ''),
      note: 'receipts-preview: CLIENT_RECEIPTS_LIVE=preview; copy sent to EMAIL_TEST_TO, not the parent' };
    return { action: 'skip', note: 'skipped: CLIENT_RECEIPTS_LIVE=preview but no EMAIL_TEST_TO' };
  }
  if (rcpt.every(a => allow.has(a))) return { action: 'send', to: rcpt.join(','), subject: m.subject, note: 'receipts-allowlisted' };
  if (mode === 'live') {   // CLIENT_RECEIPTS_LIVE=true but EMAILS_LIVE is off: same as the rest of client mail
    if (gate.testTo) return { action: 'redirect', to: gate.testTo, subject: '[TEST → ' + rcpt.join(', ') + '] ' + (m.subject || ''),
      note: 'test-redirect: EMAILS_LIVE is not true; sent to EMAIL_TEST_TO instead of the client' };
    return { action: 'skip', note: 'skipped: EMAILS_LIVE is not true and no EMAIL_TEST_TO; never sent to the client' };
  }
  return { action: 'skip', note: 'held: CLIENT_RECEIPTS_LIVE is not true; never sent to the client' };
}
async function emailGate(env) {
  const flags = await clientEmailFlags(env);
  const live = String(env.EMAILS_LIVE || '').trim() === 'true';
  const receipts = receiptsMode(env);
  const testTo = splitAddrs(env.EMAIL_TEST_TO)[0] || null;
  const allow = await staffEmails(env);
  splitAddrs(env.EMAIL_TEST_TO).forEach(a => allow.add(a));
  splitAddrs(env.EMAIL_ALLOWLIST).forEach(a => allow.add(a));
  // When live, testTo / allow are used only by the client-receipt kinds (routeReceipt); other kinds send as before.
  return { live, allow, testTo, receipts, clientKc: flags.kc, clientSd: flags.sd, regionGate: flags.sourced };
}
async function attachRegions(env, rows) {
  const ids = [...new Set((rows || []).filter(x => !isStaffKind(x.kind) && x.client_id).map(x => String(x.client_id)))];
  const map = new Map();
  if (ids.length) {
    try {
      const r = await sbFetch(env, '/rest/v1/clients?select=id,location&id=in.(' + ids.join(',') + ')');
      if (r.ok) ((await r.json().catch(() => [])) || []).forEach(c => map.set(String(c.id), regionOf(c.location)));
    } catch (e) { /* unknown → KC, fail safe */ }
  }
  // row_region = region stamped on the row when it was queued (client receipts); region = from the client's location.
  return (rows || []).map(m => Object.assign({}, m, {
    row_region: m.region === 'SD' || m.region === 'KC' ? m.region : null,
    region: isStaffKind(m.kind) ? null : (map.get(String(m.client_id)) || 'KC') }));
}

// KC email pilot: m.pilot = true only for a non-staff row that is KC (client location, or stamped KC) and whose EVERY recipient address is on the
// pilot list. SD rows are never looked up. One RPC per distinct address per run (cache); any failure → false (held).
async function attachPilot(env, rows, cache) {
  const out = [];
  for (const m of rows || []) {
    let pilot = false;
    const kcRow = !isStaffKind(m.kind) && (m.region !== 'SD' || m.row_region === 'KC');
    if (kcRow) {
      const rcpt = splitAddrs(m.to_email);
      const raw = String(m.to_email || '').split(',').map(x => x.trim()).filter(Boolean);
      if (rcpt.length && rcpt.length === raw.length) {
        pilot = true;
        for (const a of rcpt) {
          let p = cache && cache.get(a);
          if (!p) { p = pilotHit(env, { email: a }).catch(() => false); if (cache) cache.set(a, p); }
          let ok = false; try { ok = (await p) === true; } catch (e) { ok = false; }
          if (!ok) { pilot = false; break; }
        }
      }
    }
    out.push(Object.assign({}, m, { pilot }));
  }
  return out;
}

// Every recipient of a parent-facing row must pass claimRegionCheck. Returns { allow, reason, region }.
// cache: Map(email → Promise<check>) for this run. Any throw → held (fail closed).
// staffAllow: the drain's allow set (app_admins / app_staff + EMAIL_TEST_TO / EMAIL_ALLOWLIST), treated like the allowlist.
async function recipientGate(env, m, to, cache, staffAllow) {
  if (isStaffKind(m.kind)) return { allow: true, reason: 'staff_kind', region: null };
  const rcpt = splitAddrs(to);
  const raw = String(to || '').split(',').map(x => x.trim()).filter(Boolean);
  if (!rcpt.length || rcpt.length !== raw.length) return { allow: false, reason: 'bad_email', region: null };
  for (const a of rcpt) {
    if (staffAllow && staffAllow.has(a)) continue;
    let p = cache && cache.get(a);
    if (!p) { p = claimRegionCheck(a, env).catch(() => ({ allow: false, reason: 'lookup_error', region: null })); if (cache) cache.set(a, p); }
    let c; try { c = await p; } catch (e) { c = null; }
    if (!c || !c.allow) return { allow: false, reason: (c && c.reason) || 'lookup_error', region: (c && c.region) || null, email: a };
  }
  return { allow: true, reason: 'sd_family', region: 'SD' };
}

async function patchOutbox(env, id, body) {
  await sbFetch(env, '/rest/v1/rb_outbox?id=eq.' + id, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(body) });
}

// ---------- Airwallex (renewals) ----------
const awBase = env => (String(env.AIRWALLEX_ENV || 'demo').toLowerCase() === 'prod' ? 'https://api.airwallex.com' : 'https://api-demo.airwallex.com');
let awTok = null;
async function aw(env, path, body) {
  if (!awTok || awTok.exp < Date.now() + 60e3) {
    const l = await fetch(awBase(env) + '/api/v1/authentication/login', { method: 'POST',
      headers: { 'x-client-id': env.AIRWALLEX_CLIENT_ID, 'x-api-key': env.AIRWALLEX_API_KEY, 'Content-Type': 'application/json' }, body: '{}' });
    const lj = await l.json().catch(() => ({}));
    if (!l.ok || !lj.token) throw new Error('Airwallex login ' + l.status);
    awTok = { token: lj.token, exp: lj.expires_at ? Date.parse(lj.expires_at) : Date.now() + 25 * 60e3 };
  }
  const r = await fetch(awBase(env) + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + awTok.token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j };
}
const DEAD = ['CANCELLED'];                                   // intent can never succeed → start a fresh one
const RETRYABLE = ['REQUIRES_PAYMENT_METHOD', 'REQUIRES_CUSTOMER_ACTION'];   // declined / needs 3DS → counts as a failed attempt
async function renewalFee(env, c, st) {
  if (!st || !st.enabled) return SUR.compute(c.amount, st);
  // the funding type saved with the card (memberships.card_funding) is the fallback if the consent can't be read now
  let card = c.card_funding ? { method: 'card', funding: String(c.card_funding).toLowerCase() } : { method: null, funding: 'unknown' };
  try { const g = await aw(env, '/api/v1/pa/payment_consents/' + encodeURIComponent(c.consent_id));
        if (g.ok) { const k = SUR.consentCard(g.j); if (k.method) card = k; } } catch (e) { /* keep fallback / no fee */ }
  const f = SUR.compute(c.amount, st, { method: card.method || 'unknown', funding: card.funding, region: c.region });
  f.method = card.method; f.funding = card.funding; return f;
}
async function recordRenewalSur(env, c, j, fee) {
  const s = SUR.intentSurcharge(j);
  // Only fall back to our computed fee when we actually added it to the intent (all-cards mode).
  // In credit_only, inventing a fee that Airwallex did not charge would make rb_renewal_result
  // fail amount_mismatch (paid = base, recorded fee > 0). A $0 Airwallex fee → record nothing, succeed at base.
  const addedOurs = !!(fee && fee.applied && fee.added_by_worker);
  const amt = s.surcharge > 0 ? s.surcharge : (addedOurs ? fee.surcharge : 0);
  if (!(amt > 0)) return;                                            // nothing to record; renewal still proceeds at base
  await rpc(env, 'rb_record_surcharge', { p_table: 'rb_membership_charges', p_id: c.charge_id, p_paid: Number(j.captured_amount || j.amount || 0),
    p_surcharge: amt, p_method: s.method || (fee && fee.method) || null, p_funding: s.funding || (fee && fee.funding) || null, p_ref: j.id || null });
}
async function renewOne(env, c, sset) {
  if (!c.consent_id || !c.customer_id) return rpc(env, 'rb_renewal_result', { p_charge: c.charge_id, p_ok: false, p_error: 'no_card' });
  let intentId = c.intent_id;
  if (intentId) {                                              // something already in flight for this period
    const g = await aw(env, '/api/v1/pa/payment_intents/' + encodeURIComponent(intentId));
    if (!g.ok) throw new Error('retrieve ' + g.status);
    const st = g.j.status;
    if (st === 'SUCCEEDED') { await recordRenewalSur(env, c, g.j, null);
      return rpc(env, 'rb_renewal_result', { p_charge: c.charge_id, p_ok: true, p_intent: intentId, p_amount: Number(g.j.captured_amount || g.j.amount || 0) }); }
    if (st === 'PENDING' || st === 'REQUIRES_CAPTURE') return { code: 'in_flight' };   // lease expires; re-read next run
    if (DEAD.includes(st)) intentId = null;
  }
  let fee = null;
  if (!intentId) {
    fee = await renewalFee(env, c, sset);
    const addOurs = !!(fee.applied && sset && sset.credit_only === false);   // credit_only: charge base, Airwallex may add the fee
    if (fee) fee.added_by_worker = addOurs;
    const cr = await aw(env, '/api/v1/pa/payment_intents/create', {
      request_id: 'rb_renew_' + c.charge_id + (c.intent_id ? '_' + c.attempts : '') + (addOurs ? '_s' + Math.round(fee.surcharge * 100) : ''),
      amount: addOurs ? fee.total : Number(c.amount), currency: c.currency || 'USD',
      ...(addOurs ? { order: { surcharge: { amount: fee.surcharge } } } : {}),
      customer_id: c.customer_id, merchant_order_id: 'renew_' + c.charge_id, descriptor: 'Refine membership',
      metadata: Object.assign({ kind: 'rb_renewal', charge_id: c.charge_id, membership_id: c.membership_id, period: String(c.period_start) },
                              addOurs ? { sur_mode: 'renewal', sur_amount: String(fee.surcharge) }
                                      : (sset && sset.enabled && sset.credit_only ? { sur_mode: 'credit_only', sur_pct: String(sset.pct) } : {})) });
    if (!cr.ok || !cr.j.id) throw new Error('create intent ' + cr.status + ' ' + ((cr.j && cr.j.message) || ''));
    const saved = await rpc(env, 'rb_renewal_intent', { p_charge: c.charge_id, p_intent: cr.j.id, p_replace: !!c.intent_id });
    intentId = (saved && saved.intent_id) || cr.j.id;
  }
  const cf = await aw(env, '/api/v1/pa/payment_intents/' + encodeURIComponent(intentId) + '/confirm', {
    // one confirm per (charge, attempt, card): Airwallex replays a reused request_id, so a new card / new attempt needs a new one
    request_id: 'rb_conf_' + require('crypto').createHash('sha256').update(c.charge_id + '|' + (c.attempts || 0) + '|' + c.consent_id).digest('hex').slice(0, 48),
    customer_id: c.customer_id, payment_consent_id: c.consent_id });
  const st = cf.j && cf.j.status;
  if (cf.ok && st === 'SUCCEEDED') { await recordRenewalSur(env, c, cf.j, fee);
    return rpc(env, 'rb_renewal_result', { p_charge: c.charge_id, p_ok: true, p_intent: intentId, p_amount: Number(cf.j.captured_amount || cf.j.amount || 0) }); }
  if (cf.ok && (st === 'PENDING' || st === 'REQUIRES_CAPTURE')) return { code: 'in_flight' };
  if (!cf.ok && cf.status >= 500) throw new Error('confirm ' + cf.status);   // Airwallex hiccup: no attempt counted, retried next run
  const why = (cf.j && (cf.j.code || cf.j.message)) || (st && RETRYABLE.includes(st) ? st.toLowerCase() : 'declined');
  return rpc(env, 'rb_renewal_result', { p_charge: c.charge_id, p_ok: false, p_intent: intentId, p_error: String(why).slice(0, 200) });
}
async function renewals(env) {
  const claim = await rpc(env, 'rb_renewals_claim', { p_limit: 20 });
  const res = { enabled: !!(claim && claim.enabled), charged: 0, failed: 0, in_flight: 0, errors: 0, cards_off: 0 };
  if (!res.enabled) return res;
  if (!env.AIRWALLEX_CLIENT_ID || !env.AIRWALLEX_API_KEY) { res.errors = (claim.due || []).length; res.note = 'Airwallex env missing'; return res; }
  for (const e of claim.ended || []) {                        // cancelled memberships: switch the saved card off at Airwallex
    try { const d = await aw(env, '/api/v1/pa/payment_consents/' + encodeURIComponent(e.consent_id) + '/disable', { request_id: 'rb_dis_' + e.consent_id });
          if (d.ok || d.status === 400) { await rpc(env, 'rb_consent_disabled', { p_membership: e.membership_id }); res.cards_off++; } } catch (x) { res.errors++; }
  }
  const st = (claim.due || []).length ? await SUR.loadSettings(env) : null;
  for (const c of claim.due || []) {
    try { const r = await renewOne(env, c, st);
          if (r && r.code === 'paid') res.charged++; else if (r && r.code === 'in_flight') res.in_flight++; else if (r && r.code !== 'already_paid') res.failed++; }
    catch (x) { res.errors++; console.error('renewal', c.charge_id, String(x.message || x)); }
  }
  return res;
}

// Abandoned checkouts: after 2 hours, re-read Airwallex. SUCCEEDED still grants credits.
// Anything still unpaid has its intent cancelled first, then the order is marked cancelled.
// Never books a session. A missing Airwallex key leaves the rows pending.
async function settlePendingOrders(env) {
  const out = { checked: 0, fulfilled: 0, cancelled: 0, left: 0, errors: 0 };
  if (!env.AIRWALLEX_CLIENT_ID || !env.AIRWALLEX_API_KEY) { out.note = 'Airwallex env missing'; return out; }
  const cutoff = new Date(Date.now() - 2 * 3600e3).toISOString();
  const svc = svcKey(env);
  for (const table of ['pack_orders', 'portal_orders']) {
    const r = await sbFetch(env, '/rest/v1/' + table + '?status=eq.pending&created_at=lt.' + encodeURIComponent(cutoff)
      + '&select=id,provider_ref,status&order=created_at.asc&limit=25');
    const rows = r.ok ? ((await r.json().catch(() => [])) || []) : [];
    for (const row of rows) {
      out.checked++;
      try {
        if (!row.provider_ref) {
          await sbFetch(env, '/rest/v1/' + table + '?id=eq.' + row.id + '&status=eq.pending', {
            method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: 'cancelled' }) });
          out.cancelled++; continue;
        }
        const g = await aw(env, '/api/v1/pa/payment_intents/' + encodeURIComponent(row.provider_ref));
        if (!g.ok) { out.errors++; continue; }
        const outcome = intentOutcome(g.j && g.j.status);
        if (outcome === 'paid') {
          const f = await fulfillSucceededIntent(env, svc, g.j, { order_id: row.id, intent_id: row.provider_ref });
          if (f.ok) out.fulfilled++; else out.errors++;
          continue;
        }
        if (outcome === 'processing') { out.left++; continue; }
        if (String(g.j.status || '').toUpperCase() !== 'CANCELLED') {
          const c = await aw(env, '/api/v1/pa/payment_intents/' + encodeURIComponent(row.provider_ref) + '/cancel', {
            request_id: ('rb_cxl_' + row.id).slice(0, 64), cancellation_reason: 'abandoned checkout' });
          if (!c.ok) {
            const again = await aw(env, '/api/v1/pa/payment_intents/' + encodeURIComponent(row.provider_ref));
            if (again.ok && intentOutcome(again.j && again.j.status) === 'paid') {
              const f = await fulfillSucceededIntent(env, svc, again.j, { order_id: row.id, intent_id: row.provider_ref });
              if (f.ok) out.fulfilled++; else out.errors++;
              continue;
            }
            if (!(again.ok && String(again.j.status || '').toUpperCase() === 'CANCELLED')) { out.errors++; continue; }
          }
        }
        await sbFetch(env, '/rest/v1/' + table + '?id=eq.' + row.id + '&status=eq.pending', {
          method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: 'cancelled' }) });
        out.cancelled++;
      } catch (e) { out.errors++; }
    }
  }
  return out;
}

async function run(env) {
  const out = { expired: null, waitlist: null, renewals: null, pending_orders: null, sent: 0, skipped: 0, failed: 0, queued: 0, provider: provider(env) };
  out.expired = await rpc(env, 'rb_expire_credits');
  out.waitlist = await rpc(env, 'rb_process_waitlist');
  try { out.pending_orders = await settlePendingOrders(env); } catch (e) { out.pending_orders = { error: String(e.message || e) }; }
  try { out.renewals = await renewals(env); } catch (e) { out.renewals = { error: String(e.message || e) }; }
  try { out.review_requests = await rpc(env, 'rb_rr_enqueue'); } catch (e) { out.review_requests = { error: String(e.message || e) }; }
  if (!out.provider) {
    const r = await sbFetch(env, '/rest/v1/rb_outbox?select=id&sent_at=is.null', { headers: { Prefer: 'count=exact', Range: '0-0' } });
    out.queued = +((r.headers && r.headers.get && r.headers.get('content-range') || '').split('/')[1] || 0);
    return out;
  }
  const r = await sbFetch(env, `/rest/v1/rb_outbox?select=*&sent_at=is.null&attempts=lt.${MAX_ATTEMPTS}&order=created_at.asc&limit=${BATCH}`);
  let rows = (await r.json().catch(() => [])) || [];
  // only send hold emails whose hold is still live
  const wids = rows.filter(x => x.kind === 'waitlist_offer' && x.waitlist_id).map(x => x.waitlist_id);
  let live = new Set();
  if (wids.length) {
    const w = await sbFetch(env, `/rest/v1/waitlist?select=id&status=eq.offered&offer_expires_at=gt.${encodeURIComponent(new Date().toISOString())}&id=in.(${wids.join(',')})`);
    live = new Set(((await w.json().catch(() => [])) || []).map(x => String(x.id)));
  }
  const gate = rows.length ? await emailGate(env) : { live: String(env.EMAILS_LIVE || '').trim() === 'true', clientKc: false, clientSd: true, receipts: receiptsMode(env) };
  rows = rows.length ? await attachRegions(env, rows) : rows;
  rows = rows.length ? await attachPilot(env, rows, new Map()) : rows;
  out.emails_live = !!gate.live; out.client_receipts = gate.receipts || receiptsMode(env); out.redirected = 0; out.prelaunch_skipped = 0; out.region_held = 0;
  const rcache = new Map();
  for (const m of rows) {
    if (m.kind === 'waitlist_offer' && m.waitlist_id && !live.has(String(m.waitlist_id))) {
      await patchOutbox(env, m.id, { sent_at: new Date().toISOString(), last_error: 'skipped: hold no longer active' }); out.skipped++; continue;
    }
    const route = routeEmail(m, gate);
    if (route.action === 'skip') {
      await patchOutbox(env, m.id, { sent_at: new Date().toISOString(), last_error: route.note }); out.prelaunch_skipped++; continue;
    }
    if (route.action === 'send' && !isStaffKind(m.kind)) {
      let rg;
      try { rg = await recipientGate(env, m, route.to, rcache, gate.allow); } catch (e) { rg = { allow: false, reason: 'lookup_error', region: null }; }
      if (!rg.allow) {
        claimLogHold('rb-worker:' + m.kind, rg, rg.email || m.to_email);
        await patchOutbox(env, m.id, { sent_at: new Date().toISOString(), last_error: 'held: recipient region ' + rg.reason + (rg.region ? ' (' + rg.region + ')' : '') + '; never sent to the client' });
        out.region_held++; continue;
      }
    }
    try {
      await sendEmail(env, route.to, route.subject, m.body_html, m.body_text || null);
      await patchOutbox(env, m.id, { sent_at: new Date().toISOString(), attempts: (m.attempts || 0) + 1, last_error: route.action === 'redirect' ? route.note : null });
      if (route.action === 'redirect') out.redirected++; else out.sent++;
      if (m.pilot === true && route.action === 'send') out.pilot_sent = (out.pilot_sent || 0) + 1;
    } catch (e) {
      await patchOutbox(env, m.id, { attempts: (m.attempts || 0) + 1, last_error: String(e.message || e).slice(0, 500) }); out.failed++;
    }
  }
  return out;
}

exports.handler = async () => {
  const env = process.env;
  if (!env.SUPABASE_URL || !svcKey(env)) return { statusCode: 500, body: 'rb-worker not configured' };
  try {
    const res = await run(env);
    console.log('rb-worker', JSON.stringify(res));
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(res) };
  } catch (e) {
    console.error('rb-worker failed', e);
    return { statusCode: 500, body: String(e.message || e) };
  }
};
exports._run = run;
exports._routeEmail = routeEmail;
exports._isStaffKind = isStaffKind;
exports._regionOf = regionOf;
exports._attachRegions = attachRegions;
exports._attachPilot = attachPilot;
exports._clientEmailFlags = clientEmailFlags;
exports._receiptsMode = receiptsMode;
exports._routeReceipt = routeReceipt;
exports._emailGate = emailGate;
exports._recipientGate = recipientGate;
exports._reset = () => { awTok = null; };
exports._settlePendingOrders = settlePendingOrders;
exports._intentOutcome = intentOutcome;
