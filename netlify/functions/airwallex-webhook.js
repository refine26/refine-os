// netlify/functions/airwallex-webhook.js — Airwallex payment events → Supabase. No npm dependencies.
//
// Airwallex web app → Developer → Webhooks → New webhook:
//   URL:    https://<site>/.netlify/functions/airwallex-webhook
//   Events: payment_intent.succeeded   (payment_consent.disabled optional)
//   Copy the webhook's secret into the Netlify env var AIRWALLEX_WEBHOOK_SECRET.
// Verification: x-signature = hex HMAC-SHA256(secret, x-timestamp + raw body); x-timestamp is Unix ms (5 min tolerance).
// The intent is then re-read from the Airwallex API (status, amount, currency, ids) — the event body is never trusted.
//
// metadata.kind on the intent decides what happens (all calls are idempotent, so Airwallex retries are safe):
//   rb_pack     → fulfill_pack_order(order, …, consent, customer, brand, last4)
//                 (a membership bought with a saved card becomes an auto-renew row; packs never save a card)
//   rb_card     → rb_set_membership_card(membership, consent, customer, brand, last4); the old consent is disabled
//   rb_renewal  → rb_renewal_result(charge, ok)  (rb-worker normally records it first; a repeat is a no-op)
//   rb_order    → fulfill_portal_order(order, …, amount)  gift card / pay-when-booking private / camp / balance payment
// Account credit (Dec 2026, DRAFT — needs Christian's yes):
//   * rb_pack / rb_order with metadata.credit_applied > 0 (set ONLY by pack-checkout on split intents) →
//     rb_fulfill_with_credit (card + applied credit; card details passed through). Every other payment keeps today's call.
//   * refund.accepted / refund.settled / refund.failed whose request_id is 'rb_acrf_<acct_refunds.id>' → the refund is
//     re-read from Airwallex and acct_refund_result(id, ok) settles it (accepted/settled = ok, failed = not ok; RECEIVED
//     or anything else = wait). Needs the refund events added to the Airwallex webhook subscription; until then it is inert.
// Saved cards (Dec 2026, STAGED — needs Christian's yes + sql/20261207_saved_cards.sql):
//   * rb_pack (one-time) / rb_order intents that pack-checkout created for the family Customer carry metadata.save_ok='1' +
//     family_root. AFTER the normal fulfilment, if the parent ticked "save my card" (the intent has a payment_consent_id),
//     rb_save_payment_method stores display-only details in payment_methods. Best effort: a failure never fails the payment.
//   * rb_save_card (Billing tab zero-amount intent) → rb_save_payment_method; a failure returns 500 so Airwallex retries.
//   * payment_consent.disabled → the consent is re-read from Airwallex; if DISABLED, rb_disable_payment_method marks the row
//     disabled. Needs the event added to the webhook subscription; until then it is inert.
//   rb_save_payment_method refuses a customer id that is not the family's own rb_billing_customers row.
// Only Airwallex ids and the card brand + last 4 (+ expiry month/year) are stored. Card numbers and CVC never reach this site.
// Env: AIRWALLEX_WEBHOOK_SECRET, AIRWALLEX_CLIENT_ID, AIRWALLEX_API_KEY, AIRWALLEX_ENV, SUPABASE_URL, SUPABASE_SERVICE_ROLE, CURRENCY
const crypto = require('crypto');
// Card surcharge (staged Nov 29 2026): before fulfilling, the surcharge Airwallex actually charged (order.surcharge.amount),
// the payment method type and the card funding are sent to rb_record_surcharge, which stamps base / surcharge / total on
// the order and alerts staff if a fee landed on a non-card method, a non-credit card (credit_only) or above the cap.
// It is called for every pack / portal / renewal payment (so card_funding is stored even with no fee). Before the
// migration the RPC doesn't exist: a fee-free payment carries on exactly as today; a payment WITH a fee is retried.
const SUR = require('../lib/surcharge');
const awBase = env => (String(env.AIRWALLEX_ENV || 'demo').toLowerCase() === 'prod' ? 'https://api.airwallex.com' : 'https://api-demo.airwallex.com');
const header = (h, k) => h[k] || h[Object.keys(h).find(x => x.toLowerCase() === k)];
const UUID = /^[0-9a-f-]{36}$/i;

function verify(raw, ts, sig, secret, toleranceMs = 5 * 60e3) {
  if (!raw || !ts || !sig || !secret) return false;
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(Date.now() - t) > toleranceMs) return false;
  const expected = crypto.createHmac('sha256', secret).update(String(ts) + raw, 'utf8').digest('hex');
  const a = Buffer.from(String(sig).trim().toLowerCase()), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function awLogin(env) {
  const l = await fetch(awBase(env) + '/api/v1/authentication/login', { method: 'POST',
    headers: { 'x-client-id': env.AIRWALLEX_CLIENT_ID, 'x-api-key': env.AIRWALLEX_API_KEY, 'Content-Type': 'application/json' }, body: '{}' });
  const lj = await l.json().catch(() => ({}));
  if (!l.ok || !lj.token) throw new Error('login ' + l.status);
  return lj.token;
}
async function fetchIntent(env, id, token) {
  const r = await fetch(awBase(env) + '/api/v1/pa/payment_intents/' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + token } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('retrieve ' + r.status);
  return j;
}
async function disableConsent(env, token, id) {
  const r = await fetch(awBase(env) + '/api/v1/pa/payment_consents/' + encodeURIComponent(id) + '/disable', { method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ request_id: 'rb_dis_' + id }) });
  return r.ok;
}
// saved-card details from a retrieved intent (consent id, customer, brand, last 4 — nothing else)
function cardOf(pi) {
  const att = pi.latest_payment_attempt || {};
  const pm = att.payment_method || pi.payment_method || {};
  const card = pm.card || {};
  return { consent: pi.payment_consent_id || att.payment_consent_id || null, customer: pi.customer_id || null,
           brand: card.brand ? String(card.brand).toLowerCase() : null, last4: card.last4 ? String(card.last4).slice(-4) : null,
           funding: card.card_type ? String(card.card_type).toLowerCase() : null };   // CREDIT / DEBIT / PREPAID → renewals' surcharge rule
}
// display-only saved-card details for payment_methods (no PAN, no CVC, no fingerprint/bin)
function savedCardOf(pi) {
  const att = pi.latest_payment_attempt || {};
  const pm = att.payment_method || pi.payment_method || {};
  const card = pm.card || {};
  const int = (v, lo, hi) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
  const yr = int(card.expiry_year, 0, 9999);
  return { consent: pi.payment_consent_id || att.payment_consent_id || null, customer: pi.customer_id || null,
           pm: pm.id ? String(pm.id) : null,
           brand: card.brand ? String(card.brand).toLowerCase().slice(0, 20) : null,
           last4: card.last4 && /^\d{4}$/.test(String(card.last4).slice(-4)) ? String(card.last4).slice(-4) : null,
           exp_month: int(card.expiry_month, 1, 12), exp_year: yr === null ? null : (yr < 100 ? 2000 + yr : yr),
           funding: card.card_type ? String(card.card_type).toLowerCase().slice(0, 20) : null };
}
// store the card when the intent was ours to save (server-set metadata, re-read from Airwallex). {ok, skipped?}
async function storeCard(env, svc, pmd, pi) {
  if (pmd.kind !== 'rb_save_card' && pmd.save_ok !== '1') return { ok: true, skipped: 'not a save intent' };
  if (!UUID.test(pmd.family_root || '')) return { ok: true, skipped: 'no family' };
  const c = savedCardOf(pi);
  if (!c.consent || !c.customer) return { ok: true, skipped: 'card not saved' };   // parent left "save my card" unticked
  const r = await rpc(env, svc, 'rb_save_payment_method', { p_root: pmd.family_root, p_customer: c.customer, p_consent: c.consent,
    p_payment_method: c.pm, p_brand: c.brand, p_last4: c.last4, p_exp_month: c.exp_month, p_exp_year: c.exp_year,
    p_funding: c.funding, p_next_triggered_by: 'customer' });
  return { ok: r.ok && !(r.out && r.out.ok === false), out: r.out };
}
async function fetchConsent(env, id, token) {
  const r = await fetch(awBase(env) + '/api/v1/pa/payment_consents/' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + token } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('consent retrieve ' + r.status);
  return j;
}
async function fetchRefund(env, id, token) {
  const r = await fetch(awBase(env) + '/api/v1/pa/refunds/' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + token } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('refund retrieve ' + r.status);
  return j;
}
const creditApplied = md => { const n = Number(md && md.credit_applied); return Number.isFinite(n) && n > 0; };
async function rpc(env, svc, fn, args) {
  const r = await fetch(env.SUPABASE_URL + '/rest/v1/rpc/' + fn, { method: 'POST',
    headers: { apikey: svc, Authorization: 'Bearer ' + svc, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  const out = await r.json().catch(() => ({}));
  return { ok: r.ok, out };
}
const done = (code, body) => ({ statusCode: code, body: typeof body === 'string' ? body : JSON.stringify(body) });

exports.verify = verify;
exports.cardOf = cardOf;
exports.savedCardOf = savedCardOf;
exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return done(405, 'POST only');
  const env = process.env, h = event.headers || {};
  const svc = env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY;
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  if (!env.AIRWALLEX_WEBHOOK_SECRET) return done(500, 'AIRWALLEX_WEBHOOK_SECRET missing');
  if (!verify(raw, header(h, 'x-timestamp'), header(h, 'x-signature'), env.AIRWALLEX_WEBHOOK_SECRET)) return done(400, 'Bad signature');

  let evt; try { evt = JSON.parse(raw); } catch (e) { return done(400, 'Bad JSON'); }
  // account credit refunds to card (draft). Only our own refunds (request_id rb_acrf_<uuid>); the event body is not trusted.
  if (/^refund\.(accepted|settled|failed)$/.test(String(evt.name || ''))) {
    const ro = (evt.data && evt.data.object) || {};
    const m = /^rb_acrf_([0-9a-f-]{36})$/i.exec(String(ro.request_id || ''));
    if (!m || !ro.id) return done(200, 'not ours');
    let ref; try { ref = await fetchRefund(env, ro.id, await awLogin(env)); } catch (e) { return done(502, 'could not confirm refund'); }   // Airwallex retries
    if (String(ref.request_id || '') !== 'rb_acrf_' + m[1]) return done(200, 'refund mismatch');
    const st = String(ref.status || '').toUpperCase();
    const ok = st === 'ACCEPTED' || st === 'SETTLED', failed = st === 'FAILED';
    if (!ok && !failed) return done(200, 'refund pending');                // RECEIVED etc.: never settle a failure early
    const r = await rpc(env, svc, 'acct_refund_result', { p_refund: m[1], p_ok: ok, p_provider_refund_id: ref.id || null,
      p_error: failed ? String(ref.failure_reason || (ref.failure_details && ref.failure_details.message) || 'refund failed').slice(0, 300) : null });
    if (!r.ok) return done(500, 'refund record failed');
    return done(200, { received: true, result: r.out && r.out.status });
  }
  // saved cards: a disabled consent can't be charged any more → mark the display row disabled (re-read; the event body is not trusted)
  if (evt.name === 'payment_consent.disabled') {
    const co = (evt.data && evt.data.object) || {};
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(String(co.id || ''))) return done(200, 'bad consent');
    let cons; try { cons = await fetchConsent(env, co.id, await awLogin(env)); } catch (e) { return done(502, 'could not confirm consent'); }   // Airwallex retries
    if (String(cons.status || '').toUpperCase() !== 'DISABLED' || cons.id !== co.id) return done(200, 'consent not disabled');
    const r = await rpc(env, svc, 'rb_disable_payment_method', { p_consent: cons.id });
    return done(200, { received: true, result: r.ok ? (r.out && r.out.code) : 'not stored' });
  }
  if (evt.name !== 'payment_intent.succeeded') return done(200, 'ignored');
  const o = (evt.data && evt.data.object) || {};
  const md = o.metadata || {};
  if (!['rb_pack', 'rb_card', 'rb_renewal', 'rb_order', 'rb_save_card'].includes(md.kind)) return done(200, 'not ours');

  // Trust, but verify: read the intent back from Airwallex
  let pi, token;
  try { token = await awLogin(env); pi = await fetchIntent(env, o.id, token); } catch (e) { return done(502, 'could not confirm intent'); }   // Airwallex retries
  const pmd = pi.metadata || {};
  if (pi.status !== 'SUCCEEDED' || pmd.kind !== md.kind) return done(200, 'intent not succeeded');
  if (String(pi.currency || '').toUpperCase() !== String(env.CURRENCY || 'USD').toUpperCase()) return done(200, 'wrong currency');
  const card = cardOf(pi);
  const amount = Number(pi.captured_amount || pi.amount || 0);
  const sur = SUR.intentSurcharge(pi);
  const recordSur = async (table, id) => {
    const r = await rpc(env, svc, 'rb_record_surcharge', { p_table: table, p_id: id, p_paid: amount, p_surcharge: sur.surcharge,
      p_method: sur.method, p_funding: sur.funding, p_ref: pi.id });
    return r.ok || sur.surcharge === 0;     // before the migration: only a fee-free payment may continue
  };

  if (pmd.kind === 'rb_pack') {
    const orderId = pmd.order_id || pi.merchant_order_id;
    if (!UUID.test(orderId || '')) return done(200, 'not a pack order');
    const save = pmd.recurring === '1' && card.consent;        // packs never keep a card
    if (!(await recordSur('pack_orders', orderId))) return done(500, 'surcharge record failed');
    const r = creditApplied(pmd)      // B1: split intents only; everything else keeps today's exact call
      ? await rpc(env, svc, 'rb_fulfill_with_credit', { p_table: 'pack_orders', p_order: orderId, p_provider: 'airwallex', p_ref: pi.id, p_card_paid: amount,
          p_consent: save ? card.consent : null, p_customer: save ? card.customer : null, p_brand: save ? card.brand : null, p_last4: save ? card.last4 : null })
      : await rpc(env, svc, 'fulfill_pack_order', { p_order: orderId, p_provider: 'airwallex', p_provider_ref: pi.id, p_amount: amount,
          p_consent: save ? card.consent : null, p_customer: save ? card.customer : null, p_card_brand: save ? card.brand : null, p_card_last4: save ? card.last4 : null });
    if (!r.ok) return done(500, 'fulfil failed');
    if (pmd.recurring !== '1') await storeCard(env, svc, pmd, pi).catch(() => null);   // saved cards: best effort, after fulfilment
    return done(200, { received: true, result: r.out && r.out.code });
  }
  if (pmd.kind === 'rb_order') {
    const orderId = pmd.order_id || pi.merchant_order_id;
    if (!UUID.test(orderId || '')) return done(200, 'not a portal order');
    if (!(await recordSur('portal_orders', orderId))) return done(500, 'surcharge record failed');
    const r = creditApplied(pmd)      // B1: split intents only
      ? await rpc(env, svc, 'rb_fulfill_with_credit', { p_table: 'portal_orders', p_order: orderId, p_provider: 'airwallex', p_ref: pi.id, p_card_paid: amount })
      : await rpc(env, svc, 'fulfill_portal_order', { p_order: orderId, p_provider: 'airwallex', p_provider_ref: pi.id, p_amount: amount });
    if (!r.ok) return done(500, 'fulfil failed');   // Airwallex retries; fulfil is idempotent
    await storeCard(env, svc, pmd, pi).catch(() => null);   // saved cards: best effort, after fulfilment
    return done(200, { received: true, result: r.out && r.out.code });
  }
  if (pmd.kind === 'rb_save_card') {   // Billing tab: zero-amount save (nothing captured)
    const s = await storeCard(env, svc, pmd, pi).catch(() => ({ ok: false }));
    if (!s.ok) return done(500, 'card save failed');   // Airwallex retries; the upsert is idempotent on the consent id
    return done(200, { received: true, result: s.skipped || (s.out && s.out.code) });
  }
  if (pmd.kind === 'rb_card') {
    if (!UUID.test(pmd.membership_id || '') || !card.consent || !card.customer) return done(200, 'no consent on intent');
    const r = await rpc(env, svc, 'rb_set_membership_card', { p_membership: pmd.membership_id, p_consent: card.consent, p_customer: card.customer,
      p_brand: card.brand, p_last4: card.last4 });
    if (!r.ok) return done(500, 'card update failed');
    if (card.funding) await rpc(env, svc, 'rb_set_membership_funding', { p_membership: pmd.membership_id, p_funding: card.funding }).catch(() => null);
    if (r.out && r.out.ok && r.out.old_consent_id && r.out.old_consent_id !== card.consent) {
      await disableConsent(env, token, r.out.old_consent_id).catch(() => false);   // old card can't be charged any more
    }
    return done(200, { received: true, result: r.out && r.out.code });
  }
  // rb_renewal
  if (!UUID.test(pmd.charge_id || '')) return done(200, 'no charge id');
  if (!(await recordSur('rb_membership_charges', pmd.charge_id))) return done(500, 'surcharge record failed');
  const r = await rpc(env, svc, 'rb_renewal_result', { p_charge: pmd.charge_id, p_ok: true, p_intent: pi.id, p_amount: amount });
  if (!r.ok) return done(500, 'renewal record failed');
  return done(200, { received: true, result: r.out && r.out.code });
};
