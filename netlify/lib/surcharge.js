// netlify/lib/surcharge.js (bundled into each function by esbuild; not a function itself) — card surcharge math + settings (shared by pack-checkout, rb-worker,
// airwallex-webhook, create-payment-intent). Staged Nov 29 2026, NOT live. No npm dependencies.
//
// One shared design (Booking System + Back Office):
//   rb_settings.surcharge_enabled boolean default false   — master switch (off = today's behaviour, no deploy needed)
//   rb_settings.surcharge_pct     numeric default 3       — 0 also disables; DB check caps it at 3 (Visa US cap)
//   rb_settings.credit_only       boolean default true    — only CREDIT cards are surcharged (US network rule)
//   rb_settings.surcharge_kc / surcharge_sd boolean default true — per-region switch (e.g. SD off for California SB 478)
// The fee is keyed off the CARD payment method: anything that is not `card` (ach_direct_debit, bank transfer,
// wallets we have not reviewed, cash/check, credits, gift cards) is never surcharged. Drop-in is locked to ['card'].
// Math: cents = round(base_cents * pct / 100), half-up; total = base + fee. $0 / negative base → no fee.
// The browser never sends or sets a fee; every amount here comes from the DB price + rb_settings.

const toCents = n => Math.round((Number(n) || 0) * 100 + Number.EPSILON * 100);
const fromCents = c => Math.round(c) / 100;

function normSettings(s) {
  s = s || {};
  if (s._norm) return s;                                        // already normalised (idempotent)
  let pct = Number(s.surcharge_pct);
  if (!Number.isFinite(pct)) pct = 0;
  pct = Math.max(0, Math.min(3, pct));                         // never above 3% even if the DB check were bypassed
  const enabled = s.surcharge_enabled === true && pct > 0;
  return { _norm: true, enabled, pct, credit_only: s.credit_only !== false && s.surcharge_credit_only !== false,   // missing → credit-only (safe default)
           kc: s.surcharge_kc !== false, sd: s.surcharge_sd !== false };
}

// funding: 'credit' | 'debit' | 'prepaid' | 'unknown' (as Airwallex card.card_type, any case). method: Airwallex
// payment_method.type ('card', 'ach_direct_debit', …). Returns { base, surcharge, total, pct, applied, reason }.
function compute(base, settings, opt) {
  opt = opt || {};
  const st = normSettings(settings);
  const bc = toCents(base);
  const out = { base: fromCents(bc), surcharge: 0, total: fromCents(bc), pct: st.enabled ? st.pct : 0, applied: false, reason: null };
  if (!st.enabled) { out.reason = 'disabled'; return out; }
  const region = String(opt.region || '').toUpperCase();
  if ((region === 'SD' && !st.sd) || (region === 'KC' && !st.kc)) { out.reason = 'region_off'; return out; }
  if (!(bc > 0)) { out.reason = 'zero_amount'; return out; }
  const method = String(opt.method || 'card').toLowerCase();
  if (method !== 'card') { out.reason = 'not_card'; return out; }
  const funding = String(opt.funding || 'unknown').toLowerCase();
  if (st.credit_only && funding !== 'credit') { out.reason = funding === 'unknown' ? 'funding_unknown' : 'not_credit'; return out; }
  const sc = Math.round(bc * st.pct / 100);
  out.surcharge = fromCents(sc); out.total = fromCents(bc + sc); out.applied = sc > 0;
  return out;
}

// Largest fee we would accept on `base` (used to sanity-check a surcharge Airwallex reports back).
function maxFee(base, settings) {
  const st = normSettings(settings);
  if (!st.enabled) return 0;
  return fromCents(Math.round(toCents(base) * st.pct / 100));
}

// Proportional refund: refunding `refundBase` of an order whose base was `base` and fee `fee`
// returns the fee share to refund (full refund → the whole fee; never more than the fee).
function refundSplit(base, fee, refundBase) {
  const bc = toCents(base), fc = toCents(fee), rc = Math.min(toCents(refundBase), bc);
  if (!(bc > 0) || !(fc > 0) || !(rc > 0)) return { base: fromCents(Math.max(rc, 0)), surcharge: 0, total: fromCents(Math.max(rc, 0)) };
  const s = rc === bc ? fc : Math.min(fc, Math.round(fc * rc / bc));
  return { base: fromCents(rc), surcharge: fromCents(s), total: fromCents(rc + s) };
}

// Read rb_settings with the service role. Before the migration the columns don't exist → PostgREST 400 → OFF.
async function loadSettings(env) {
  const svc = env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!env.SUPABASE_URL || !svc) return normSettings(null);
  try {
    const r = await fetch(env.SUPABASE_URL + '/rest/v1/rb_settings?id=eq.1&select=surcharge_enabled,surcharge_pct,credit_only,surcharge_kc,surcharge_sd',
      { headers: { apikey: svc, Authorization: 'Bearer ' + svc } });
    if (!r.ok) return normSettings(null);
    const rows = await r.json().catch(() => []);
    return normSettings(Array.isArray(rows) ? rows[0] : null);
  } catch (e) { return normSettings(null); }
}

// What the checkout sheet shows before Pay. Display only; the charge itself is priced on the server.
function quoteFor(base, settings, region) {
  const st = normSettings(settings);
  const credit = compute(base, st, { method: 'card', funding: 'credit', region });
  return { enabled: st.enabled && credit.applied, pct: st.pct, credit_only: st.credit_only, label: 'Card surcharge (' + fmtPct(st.pct) + ')',
           base_amount: credit.base, surcharge_amount: credit.surcharge, total: credit.total };
}
const fmtPct = p => (Math.round(p * 100) / 100) + '%';

// From a retrieved PaymentIntent: payment method type, card funding, and the surcharge Airwallex recorded.
function intentSurcharge(pi) {
  pi = pi || {};
  const att = pi.latest_payment_attempt || {};
  const pm = att.payment_method || pi.payment_method || {};
  const type = String(pm.type || (pm.card ? 'card' : '') || '').toLowerCase() || null;
  const funding = pm.card && pm.card.card_type ? String(pm.card.card_type).toLowerCase() : null;
  const s = pi.order && pi.order.surcharge && pi.order.surcharge.amount;
  return { method: type, funding, surcharge: fromCents(toCents(s || 0)) };
}

// Saved card on a PaymentConsent (renewals): type + funding, read before the merchant-initiated charge.
function consentCard(consent) {
  const pm = (consent && consent.payment_method) || {};
  return { method: String(pm.type || (pm.card ? 'card' : '') || '').toLowerCase() || null,
           funding: pm.card && pm.card.card_type ? String(pm.card.card_type).toLowerCase() : 'unknown' };
}

// Same rule as SQL rb_region(location): 'San Diego - Refine SD' (or any "San Diego"/"SD" location) → SD, else KC.
const regionOf = loc => (/(san diego|refine sd|\bSD\b)/i.test(String(loc || '')) ? 'SD' : 'KC');
async function playerRegion(env, id) {
  const svc = env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY;
  try { const r = await fetch(env.SUPABASE_URL + '/rest/v1/clients?id=eq.' + encodeURIComponent(id) + '&select=location', { headers: { apikey: svc, Authorization: 'Bearer ' + svc } });
        const j = r.ok ? await r.json().catch(() => []) : []; return regionOf(j && j[0] && j[0].location); } catch (e) { return 'KC'; }
}
module.exports = { regionOf, playerRegion, compute, maxFee, refundSplit, loadSettings, quoteFor, normSettings, intentSurcharge, consentCard, toCents, fromCents, DROPIN_METHODS: ['card'] };
