// Server-side fulfilment after Airwallex reports SUCCEEDED. Used by pack-checkout confirm_payment
// and rb-worker. The webhook keeps its own copy of this path so a confirm change cannot skip it.
const SUR = require('./surcharge');
const { intentOutcome } = require('./payment-status');

const UUID = /^[0-9a-f-]{36}$/i;
const creditApplied = md => { const n = Number(md && md.credit_applied); return Number.isFinite(n) && n > 0; };

async function rpc(env, svc, fn, args) {
  const r = await fetch(env.SUPABASE_URL + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: { apikey: svc, Authorization: 'Bearer ' + svc, 'Content-Type': 'application/json' },
    body: JSON.stringify(args || {})
  });
  const out = await r.json().catch(() => ({}));
  return { ok: r.ok, out };
}

function cardOf(pi) {
  const att = pi.latest_payment_attempt || {};
  const pm = att.payment_method || pi.payment_method || {};
  const card = pm.card || {};
  return {
    consent: pi.payment_consent_id || att.payment_consent_id || null,
    customer: pi.customer_id || null,
    brand: card.brand ? String(card.brand).toLowerCase() : null,
    last4: card.last4 ? String(card.last4).slice(-4) : null
  };
}

async function recordSur(env, svc, table, id, pi) {
  const amount = Number(pi.captured_amount || pi.amount || 0);
  const sur = SUR.intentSurcharge(pi);
  const r = await rpc(env, svc, 'rb_record_surcharge', {
    p_table: table, p_id: id, p_paid: amount, p_surcharge: sur.surcharge,
    p_method: sur.method, p_funding: sur.funding, p_ref: pi.id
  });
  return r.ok || sur.surcharge === 0;
}

// Fulfil a pack or portal order only when the retrieved intent is SUCCEEDED and belongs to that order.
async function fulfillSucceededIntent(env, svc, pi, expect) {
  if (!pi || intentOutcome(pi.status) !== 'paid') return { ok: false, code: 'not_paid', outcome: intentOutcome(pi && pi.status) };
  const md = pi.metadata || {};
  const orderId = md.order_id || pi.merchant_order_id;
  if (!UUID.test(orderId || '')) return { ok: false, code: 'not_order' };
  if (expect && expect.order_id && expect.order_id !== orderId) return { ok: false, code: 'order_mismatch' };
  if (expect && expect.intent_id && expect.intent_id !== pi.id) return { ok: false, code: 'intent_mismatch' };
  const amount = Number(pi.captured_amount || pi.amount || 0);
  const card = cardOf(pi);

  if (md.kind === 'rb_pack') {
    if (!(await recordSur(env, svc, 'pack_orders', orderId, pi))) return { ok: false, code: 'surcharge_record_failed' };
    const save = md.recurring === '1' && card.consent;
    const r = creditApplied(md)
      ? await rpc(env, svc, 'rb_fulfill_with_credit', {
          p_table: 'pack_orders', p_order: orderId, p_provider: 'airwallex', p_ref: pi.id, p_card_paid: amount,
          p_consent: save ? card.consent : null, p_customer: save ? card.customer : null,
          p_brand: save ? card.brand : null, p_last4: save ? card.last4 : null
        })
      : await rpc(env, svc, 'fulfill_pack_order', {
          p_order: orderId, p_provider: 'airwallex', p_provider_ref: pi.id, p_amount: amount,
          p_consent: save ? card.consent : null, p_customer: save ? card.customer : null,
          p_card_brand: save ? card.brand : null, p_card_last4: save ? card.last4 : null
        });
    return { ok: r.ok && !(r.out && r.out.ok === false), code: (r.out && r.out.code) || (r.ok ? 'paid' : 'fulfil_failed'), out: r.out, order_id: orderId, kind: 'pack' };
  }

  if (md.kind === 'rb_order') {
    if (!(await recordSur(env, svc, 'portal_orders', orderId, pi))) return { ok: false, code: 'surcharge_record_failed' };
    const r = creditApplied(md)
      ? await rpc(env, svc, 'rb_fulfill_with_credit', { p_table: 'portal_orders', p_order: orderId, p_provider: 'airwallex', p_ref: pi.id, p_card_paid: amount })
      : await rpc(env, svc, 'fulfill_portal_order', { p_order: orderId, p_provider: 'airwallex', p_provider_ref: pi.id, p_amount: amount });
    return { ok: r.ok && !(r.out && r.out.ok === false), code: (r.out && r.out.code) || (r.ok ? 'paid' : 'fulfil_failed'), out: r.out, order_id: orderId, kind: 'portal' };
  }

  return { ok: false, code: 'not_ours' };
}

module.exports = { fulfillSucceededIntent, cardOf, creditApplied };
