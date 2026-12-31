// netlify/functions/pack-checkout.js — start an Airwallex payment for a credit pack. No npm dependencies (Node 18+ fetch).
//
// Flow (same Airwallex drop-in the app already uses in realCheckout(), but server-priced + server-fulfilled):
//   1. Browser (signed in) POSTs {product_id, player_id, shared?, return_url, after}.
//   2. create_pack_order RPC runs WITH THE USER'S TOKEN → Supabase checks family scope and sets the price.
//   3. An Airwallex PaymentIntent is created for exactly that amount (request_id = order id → idempotent),
//      with merchant_order_id + metadata.order_id = the pack order.
//   4. Browser mounts the Airwallex drop-in with {intent_id, client_secret}; airwallex-webhook.js grants the
//      credits when Airwallex reports payment_intent.succeeded. The browser never grants credits.
//
// Memberships (v4): when the product is recurring, the intent is created for the family's Airwallex Customer
// (one per family, kept in rb_billing_customers) and the response tells the drop-in to save the card as a
// merchant-initiated, scheduled payment consent. The webhook stores the consent id → rb-worker renews monthly.
//
// {order_kind, player_id, payload}: gift_card | private_booking | program | balance → create_portal_order (user's token,
// server-priced) → intent metadata.kind 'rb_order' → airwallex-webhook calls fulfill_portal_order. ($0 → fulfilled at once.)
//
// Account credit (Dec 2026, DRAFT — needs Christian's yes; server switches in acct_credit_settings decide):
//   order_kind 'account_credit' → parent top-up through the normal portal-order path (create_portal_order prices it,
//   Airwallex's Credit rule adds 3% for credit cards, the webhook → fulfill_portal_order posts the base as credit).
//   use_credit {amount, key} (portal kinds private_booking / program, and non-recurring packs) → rb_apply_credit with the
//   user's token (it enforces client_spend / client_partial). Covered in full → {fulfilled:true}. Otherwise the intent is
//   for the CARD PART only (surcharge on that part only) and carries metadata.credit_applied, which is the only thing
//   that routes the webhook to rb_fulfill_with_credit. A reused portal order is sized with rb_card_due (service role)
//   so earlier-applied credit is never charged again on the card. Before the credit SQL exists both RPCs 404:
//   use_credit → 400 (the page only sends it when client_partial is on); rb_card_due → ignored (card pays the full price).
//
// {action:'update_card', membership_id}: membership_card_check (user's token) → zero-amount intent for the
// family's Customer with the same consent options → the webhook swaps the saved card (and retries a missed payment).
//
// Saved cards (Dec 2026, STAGED — needs Christian's yes + sql/20261207_saved_cards.sql; server switch rb_settings.saved_cards_enabled):
//   switch off (default, and before the SQL exists) → exactly today's requests and responses.
//   switch on  → every signed-in pack / portal checkout is created for the family's Airwallex Customer (one per family root,
//     rb_billing_customers) and returns customer_id + save_default:false, so Drop-in lists the family's saved cards and shows an
//     UNTICKED "Save my card for future payments" box (customer-initiated; nothing is saved unless the parent ticks it).
//     Non-membership intents carry metadata.save_ok='1' + family_root; airwallex-webhook stores display-only card details
//     (brand, last 4, expiry, Airwallex ids) in payment_methods with the service role. Memberships keep their merchant-initiated
//     scheduled consent exactly as before. If the Customer can't be fetched/created, a one-time checkout carries on without it.
//   {action:'save_card', player_id?} → rb_card_family (user's token, family scope) → zero-amount intent for the family Customer +
//     a customer-initiated payment_consent (Billing tab "Add a card"; nothing is charged). The webhook stores the card.
//     Customer-initiated consent = {next_triggered_by:'customer'} ONLY (merchant_trigger_reason is for merchant-initiated consents).
//     The intent carries return_url (own origin only) + ?rb_save=<ms stamp>: after a 3-D Secure / redirect the page polls
//     payment_methods; the WEBHOOK is the source of truth that stores the card (the return only shows progress).
//   {action:'remove_card', card_id} (Round 2, behind the same switch) → rb_card_remove (user's token: family scope, marks the display
//     row disabled, returns the consent id) → this function disables the consent at Airwallex (a disabled consent no longer lists in
//     Drop-in or charges). If Airwallex can't be reached the row stays disabled and the reply is 502 remove_pending: tapping Remove
//     again retries (rb_card_remove is idempotent and returns the consent id again). payment_consent.disabled then confirms.
//   Make-default needs no Airwallex call: the page calls rpc rb_card_set_default with the user's token.
// Netlify env vars (names as already set on cute-kelpie-1fa830; values never in code):
//   AIRWALLEX_CLIENT_ID, AIRWALLEX_API_KEY, AIRWALLEX_ENV ('demo' | 'prod')
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE (or SUPABASE_SERVICE_ROLE_KEY)
//   SUPABASE_ANON_KEY (optional — otherwise the public key the browser sends in the `apikey` header is used)
//   APP_URL (or SITE_URL)  e.g. https://cute-kelpie-1fa830.netlify.app
//   CURRENCY (optional, default USD)

// Discount codes (Dec 2026, DRAFT — needs Christian's yes + sql/1-discount-codes.sql applied first). Packs, drop-ins and memberships
//   (first charge only; renewals bill list price). POST {…, code: 'BLACKFRIDAY26'} → create_pack_order(p_code) validates the code AS THE
//   SIGNED-IN USER (family scope, window, uses, product, location) and stores the DISCOUNTED price as pack_orders.amount
//   (list_amount / discount_amount / discount_code on the row). Order of operations: list price → discount → [account credit] →
//   surcharge on what the CARD still owes. So the card fee is 3% of the DISCOUNTED amount (Dec 1, 8:53 PM). A code the server refuses
//   stops checkout with {error, code:'discount_*'}: it is never dropped silently. No `code` in the request = exactly today's request
//   (p_code is not even sent). The redemption is NOT written here: fulfill_pack_order calls discount_redeem when the order is paid.
//   Airwallex metadata carries discount_code for reconciliation. A discounted membership saves the card with VARIABLE terms (the first
//   charge is less than later renewals); without a code and with surcharge off, terms stay FIXED as today.
// Card surcharge (staged Nov 29 2026): netlify/lib/surcharge.js. Server-priced from rb_settings; the browser never sets it.
//   surcharge off (default)        → exactly today's amounts and requests.
//   on + credit_only (default)     → intent is created for the base price; Airwallex's Surcharge rule (web app →
//                                     Payments → Surcharge, Card + Credit) adds the fee in Drop-in only once the card
//                                     is known to be CREDIT. The webhook records what was actually charged.
//   on + credit_only = false       → the fee is added here: amount = base + fee, order.surcharge.amount = fee.
// Drop-in is told methods: ['card'] (response field `methods`), so ACH / other methods activated later never appear.
const SUR = require('../lib/surcharge');
const { intentOutcome, canReuseIntent } = require('../lib/payment-status');
const { fulfillSucceededIntent } = require('../lib/payment-fulfill');
const json = (status, body) => ({ statusCode: status, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const awBase = env => (String(env.AIRWALLEX_ENV || 'demo').toLowerCase() === 'prod' ? 'https://api.airwallex.com' : 'https://api-demo.airwallex.com');
let tokenCache = null;   // { token, exp, key }
async function awToken(env) {
  const key = env.AIRWALLEX_CLIENT_ID + '|' + awBase(env);
  if (tokenCache && tokenCache.key === key && tokenCache.exp > Date.now() + 60e3) return tokenCache.token;
  const r = await fetch(awBase(env) + '/api/v1/authentication/login', {
    method: 'POST', headers: { 'x-client-id': env.AIRWALLEX_CLIENT_ID, 'x-api-key': env.AIRWALLEX_API_KEY, 'Content-Type': 'application/json' }, body: '{}' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) throw new Error('Airwallex login failed (' + r.status + ')');
  tokenCache = { token: j.token, key, exp: j.expires_at ? Date.parse(j.expires_at) : Date.now() + 25 * 60e3 };
  return j.token;
}
async function aw(env, path, body) {
  const token = await awToken(env);
  const res = await fetch(awBase(env) + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((j && j.message) || 'Airwallex error ' + res.status);
  return j;
}
async function sbRpc(env, key, auth, fn, args) {
  const r = await fetch(env.SUPABASE_URL + '/rest/v1/rpc/' + fn, { method: 'POST',
    headers: { apikey: key, Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) });
  const j = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, data: j };
}
// One Airwallex Customer per family (family root = parent's clients.id). request_id makes a retried create return the same one.
async function familyCustomer(env, svc, root) {
  const S = 'Bearer ' + svc;
  const got = await sbRpc(env, svc, S, 'rb_get_billing_customer', { p_root: root });
  if (got.ok && typeof got.data === 'string' && got.data) return got.data;
  const c = await aw(env, '/api/v1/pa/customers/create', { request_id: 'rb_cus_' + root, merchant_customer_id: 'rb_' + root });
  if (!c.id) throw new Error('Airwallex customer not created');
  const set = await sbRpc(env, svc, S, 'rb_set_billing_customer', { p_root: root, p_customer: c.id });   // first one wins
  return (set.ok && typeof set.data === 'string' && set.data) || c.id;
}
// Surcharge plan for one server-priced base amount. `charge` is what the PaymentIntent is created for.
function plan(base, st, region) {
  const q = SUR.quoteFor(base, st, region);
  if (!q.enabled) return { on: false, charge: base, order: {}, meta: {}, rid: '', quote: null, expected: 0 };
  if (st.credit_only) {   // fee unknown until the card is read → Airwallex's Credit rule adds it in Drop-in
    return { on: true, charge: base, order: {}, meta: { sur_mode: 'credit_only', sur_pct: String(q.pct) }, rid: '', quote: q, expected: 0 };
  }
  const c = SUR.compute(base, st, { method: 'card', funding: 'credit', region });
  return { on: true, charge: c.total, order: { order: { surcharge: { amount: c.surcharge } } }, meta: { sur_mode: 'all_cards', sur_pct: String(q.pct), sur_amount: String(c.surcharge) },
           rid: '_s' + Math.round(c.surcharge * 100), quote: q, expected: c.surcharge };
}
// Reuse an open intent only if it charges the same TOTAL: base + our fee (all-cards mode), or base + whatever fee
// Airwallex's Credit rule already put on it (credit-only mode; order.surcharge.amount is part of amount).
function sameCharge(old, base, p) {
  const c = x => Math.round(Number(x || 0) * 100);
  const theirs = c(old && old.order && old.order.surcharge && old.order.surcharge.amount);
  return p.on && !p.expected ? c(old.amount) - theirs === c(base) : c(old.amount) === c(p.charge);
}
// Expected split on the order row (service role). The webhook overwrites it with what was actually charged.
async function stampSplit(env, svc, table, id, base, p) {
  await fetch(env.SUPABASE_URL + '/rest/v1/' + table + '?id=eq.' + id + '&status=eq.pending', { method: 'PATCH',
    headers: { apikey: svc, Authorization: 'Bearer ' + svc, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ base_amount: base, surcharge_amount: p.expected, total: Math.round((base + p.expected) * 100) / 100 }) }).catch(() => {});
}
// Account credit (draft): apply credit with the user's token; returns {ok, fulfilled, credit, due, result} or {ok:false, status, error, code}
async function applyCredit(env, anon, auth, table, orderId, uc) {
  const amt = Math.round(Number(uc && uc.amount) * 100) / 100;
  if (!(amt > 0) || !/^[A-Za-z0-9_-]{8,80}$/.test(String((uc && uc.key) || ''))) return { ok: false, status: 400, error: 'Bad account credit request', code: 'bad_credit' };
  const ap = await sbRpc(env, anon, auth, 'rb_apply_credit', { p_table: table, p_order: orderId, p_amount: amt, p_key: String(uc.key) });
  if (!ap.ok || !ap.data || !ap.data.ok) return { ok: false, status: ap.status === 401 ? 401 : 400, error: (ap.data && (ap.data.message || ap.data.error)) || 'Could not use account credit', code: (ap.data && ap.data.code) || 'credit_failed' };
  return { ok: true, fulfilled: !!ap.data.fulfilled, credit: Math.round(Number(ap.data.credit_applied || 0) * 100) / 100,
           due: Math.round(Number(ap.data.card_due || 0) * 100) / 100, result: ap.data.result || null };
}
// what the card still owes on an order that may already carry credit (service role). null = unknown (pre-SQL) → caller keeps its amount.
async function cardDue(env, svc, table, orderId) {
  const r = await sbRpc(env, svc, 'Bearer ' + svc, 'rb_card_due', { p_table: table, p_order: orderId });
  if (!r.ok || r.data === null || r.data === undefined || r.data === '' || !Number.isFinite(Number(r.data))) return null;
  return Math.round(Number(r.data) * 100) / 100;
}
async function releaseCredit(env, svc, table, orderId) {
  await sbRpc(env, svc, 'Bearer ' + svc, 'rb_release_credit', { p_table: table, p_order: orderId }).catch(() => null);
}
async function sbGet(env, key, auth, path) {
  const r = await fetch(env.SUPABASE_URL + path, { headers: { apikey: key, Authorization: auth } });
  const j = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, data: j };
}
// Preview / pre-SQL: find the family's unpaid pack order from the last 30 minutes so a double-tap
// does not open a second Airwallex intent. After payment-failsafe.sql, create_pack_order does the same under a lock.
async function findOpenPackOrder(env, anon, auth, player, product, shared, code) {
  const since = new Date(Date.now() - 30 * 60e3).toISOString();
  const got = await sbGet(env, anon, auth, '/rest/v1/pack_orders?client_id=eq.' + encodeURIComponent(player)
    + '&product_id=eq.' + encodeURIComponent(product) + '&status=eq.pending&offer_id=is.null&created_at=gte.' + encodeURIComponent(since)
    + '&order=created_at.desc&limit=5&select=id,amount,provider_ref,shared,discount_code,created_at');
  const rows = Array.isArray(got.data) ? got.data : [];
  const wantShared = shared === undefined || shared === null ? null : !!shared;
  const wantCode = code ? String(code).trim().toUpperCase() : '';
  return rows.find(o => (wantShared === null || !!o.shared === wantShared)
    && String(o.discount_code || '').toUpperCase() === wantCode) || null;
}
async function loadOwnedOrder(env, anon, auth, table, orderId) {
  const got = await sbGet(env, anon, auth, '/rest/v1/' + table + '?id=eq.' + encodeURIComponent(orderId)
    + '&select=id,status,provider_ref,client_id,amount');
  const row = Array.isArray(got.data) ? got.data[0] : null;
  return row && row.id ? row : null;
}
async function confirmPayment(env, svc, anon, auth, input) {
  const orderId = String(input.order_id || '');
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return json(400, { error: 'Bad order', paid: false, booked: false });
  const table = input.order_table === 'portal' || input.order_kind ? 'portal_orders' : 'pack_orders';
  const row = await loadOwnedOrder(env, anon, auth, table, orderId);
  if (!row) return json(404, { error: 'Order not found', paid: false, booked: false, code: 'no_order' });
  if (row.status === 'paid') return json(200, { ok: true, paid: true, booked: false, status: 'paid', order_id: orderId, outcome: 'paid' });
  if (!row.provider_ref) return json(200, { ok: false, paid: false, booked: false, status: row.status, order_id: orderId, outcome: 'unpaid',
    error: 'The payment did not go through. You are not booked.' });
  let pi;
  try { pi = await aw(env, '/api/v1/pa/payment_intents/' + encodeURIComponent(row.provider_ref)); }
  catch (e) { return json(502, { error: 'Could not confirm the payment yet. You are not booked.', paid: false, booked: false, code: 'confirm_unavailable' }); }
  const outcome = intentOutcome(pi && pi.status);
  if (outcome !== 'paid') {
    return json(200, { ok: false, paid: false, booked: false, status: row.status, order_id: orderId, outcome,
      intent_status: pi && pi.status || null,
      error: outcome === 'processing'
        ? 'The payment is still processing. You are not booked yet.'
        : 'The payment did not go through. You are not booked.' });
  }
  const fulfilled = await fulfillSucceededIntent(env, svc, pi, { order_id: orderId, intent_id: row.provider_ref });
  if (!fulfilled.ok) return json(502, { error: 'Payment succeeded but credits are still being added. Refresh in a moment.', paid: true, booked: false, code: fulfilled.code, order_id: orderId });
  return json(200, { ok: true, paid: true, booked: false, status: 'paid', order_id: orderId, outcome: 'paid', result: fulfilled.out || null });
}
const CONSENT = { next_triggered_by: 'merchant', merchant_trigger_reason: 'scheduled' };
// Saved cards: Billing-tab saves register a customer-initiated (CIT) consent. Staff charging a saved card later needs a
// merchant-initiated consent and its own customer wording — a future step; payment_methods.next_triggered_by records which one we hold.
const SAVE_CONSENT = { next_triggered_by: 'customer' };
// Server switch (rb_settings.saved_cards_enabled). Missing column / row / error → off (today's behaviour).
async function savedCardsOn(env, svc) {
  try {
    const r = await fetch(env.SUPABASE_URL + '/rest/v1/rb_settings?id=eq.1&select=saved_cards_enabled', { headers: { apikey: svc, Authorization: 'Bearer ' + svc } });
    if (!r.ok) return false;
    const rows = await r.json().catch(() => []);
    return !!(Array.isArray(rows) && rows[0] && rows[0].saved_cards_enabled === true);
  } catch (e) { return false; }
}
// Family Customer for a one-time checkout: never blocks the payment (null → today's guest-style intent).
async function optionalCustomer(env, svc, root) {
  if (!/^[0-9a-f-]{36}$/i.test(String(root || ''))) return null;
  try { return await familyCustomer(env, svc, root); } catch (e) { return null; }
}
const header = (h, k) => h[k] || h[k.toLowerCase()] || h[Object.keys(h).find(x => x.toLowerCase() === k.toLowerCase())];

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  const env = process.env;
  const svc = env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY;
  const site = (env.APP_URL || env.SITE_URL || '').replace(/\/$/, '');
  const missing = [['AIRWALLEX_CLIENT_ID', env.AIRWALLEX_CLIENT_ID], ['AIRWALLEX_API_KEY', env.AIRWALLEX_API_KEY], ['SUPABASE_URL', env.SUPABASE_URL],
    ['SUPABASE_SERVICE_ROLE', svc], ['APP_URL', site]].filter(x => !x[1]).map(x => x[0]);
  if (missing.length) return json(500, { error: 'Checkout is not configured (' + missing.join(', ') + ' missing)', code: 'not_configured' });
  const headers = event.headers || {};
  const auth = header(headers, 'authorization') || '';
  if (!/^Bearer\s+\S+/.test(auth)) return json(401, { error: 'Sign in first' });
  const anon = env.SUPABASE_ANON_KEY || header(headers, 'apikey') || '';
  if (!anon) return json(400, { error: 'Bad request: apikey header missing', code: 'no_apikey' });   // Round 2: was 500 'SUPABASE_ANON_KEY missing' (a caller mistake, not a server fault)

  let input;
  try { input = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Bad JSON' }); }

  // Confirm a checkout with Airwallex before the page treats the payment as done. Never books a session.
  if (input.action === 'confirm_payment') return confirmPayment(env, svc, anon, auth, input);

  const { product_id, player_id, shared, after } = input;
  const rawCode = typeof input.code === 'string' ? input.code.trim().slice(0, 40) : '';   // discount code (packs only); the database normalises + validates it
  const uuid = /^[0-9a-f-]{36}$/i;
  const currency0 = (env.CURRENCY || 'USD').toUpperCase(), awEnv = String(env.AIRWALLEX_ENV || 'demo').toLowerCase() === 'prod' ? 'prod' : 'demo';

  // ---- save a card for the family without a purchase (Billing tab; nothing is charged) ----
  if (input.action === 'save_card') {
    if (!(await savedCardsOn(env, svc))) return json(403, { error: 'Saving a card isn’t available yet.', code: 'saved_cards_off' });
    const pl = input.player_id === undefined || input.player_id === null || input.player_id === '' ? null : String(input.player_id);
    if (pl !== null && !uuid.test(pl)) return json(400, { error: 'Bad player' });
    const fam = await sbRpc(env, anon, auth, 'rb_card_family', { p_player: pl });   // family scope (user's token; SD email gate applies)
    if (!fam.ok || !fam.data || !fam.data.ok || !uuid.test(fam.data.family_root || ''))
      return json(fam.status === 401 ? 401 : 400, { error: (fam.data && (fam.data.message || fam.data.error)) || 'Family not found', code: (fam.data && fam.data.code) || 'no_family' });
    const root = fam.data.family_root, stamp = Date.now();
    let backS = site + '/';   // own origin only (3-D Secure / redirect return)
    try { const u = new URL(input.return_url || backS); if (u.origin === new URL(site).origin) backS = u.origin + u.pathname; } catch (e) {}
    let pi, customer;
    try {
      customer = await familyCustomer(env, svc, root);
      pi = await aw(env, '/api/v1/pa/payment_intents/create', {
        request_id: 'rb_save_' + root + '_' + stamp, amount: 0, currency: currency0, customer_id: customer,
        merchant_order_id: 'save_' + root + '_' + stamp, descriptor: 'Refine card save',
        metadata: { kind: 'rb_save_card', family_root: root },
        return_url: backS + (backS.includes('?') ? '&' : '?') + 'rb_save=' + stamp + '#client' });
      if (!pi.id || !pi.client_secret) throw new Error('Airwallex error');
    } catch (e) { return json(502, { error: String(e.message || e) }); }
    return json(200, { action: 'save_card', id: pi.id, client_secret: pi.client_secret, currency: currency0, amount: 0, customer_id: customer, env: awEnv,
                       methods: SUR.DROPIN_METHODS, consent: Object.assign({}, SAVE_CONSENT) });
  }

  // ---- remove a saved card (Round 2): family-scoped local disable, then disable the consent at Airwallex ----
  if (input.action === 'remove_card') {
    if (!(await savedCardsOn(env, svc))) return json(403, { error: 'Saved cards aren’t available yet.', code: 'saved_cards_off' });
    if (!uuid.test(String(input.card_id || ''))) return json(400, { error: 'Bad card' });
    const rm = await sbRpc(env, anon, auth, 'rb_card_remove', { p_id: String(input.card_id) });   // user's token: family scope + SD email gate
    if (!rm.ok || !rm.data || !rm.data.ok) return json(rm.status === 401 ? 401 : (rm.data && rm.data.code === 'not_found' ? 404 : 400),
      { error: (rm.data && (rm.data.message || rm.data.error)) || 'Could not remove this card', code: (rm.data && rm.data.code) || 'remove_failed' });
    const consent = String(rm.data.consent_id || '');
    let off = false;
    if (/^[A-Za-z0-9_-]{4,80}$/.test(consent)) {
      try { await aw(env, '/api/v1/pa/payment_consents/' + encodeURIComponent(consent) + '/disable', { request_id: ('rb_dis_' + consent).slice(0, 64) }); off = true; }
      catch (e) { try { const c = await aw(env, '/api/v1/pa/payment_consents/' + encodeURIComponent(consent)); off = String(c && c.status || '').toUpperCase() === 'DISABLED'; } catch (e2) {} }
    }
    if (!off) return json(502, { error: 'The card was hidden here but couldn’t be switched off with the payment processor yet. Tap Remove again to retry.', code: 'remove_pending', card_id: rm.data.id });
    return json(200, { ok: true, removed: rm.data.id, new_default: rm.data.new_default || null });
  }

  // ---- update the saved card on an auto-renew membership (nothing is charged) ----
  if (input.action === 'update_card') {
    if (!uuid.test(input.membership_id || '')) return json(400, { error: 'Bad membership' });
    const chk = await sbRpc(env, anon, auth, 'membership_card_check', { p_membership: input.membership_id });   // family scope (user's token)
    if (!chk.ok || !chk.data || !chk.data.ok) return json(chk.status === 401 ? 401 : 400, { error: (chk.data && (chk.data.message || chk.data.error)) || 'Membership not found' });
    let pi, customer;
    try {
      customer = await familyCustomer(env, svc, chk.data.family_root);
      pi = await aw(env, '/api/v1/pa/payment_intents/create', {
        request_id: 'rb_card_' + input.membership_id + '_' + Date.now(), amount: 0, currency: currency0, customer_id: customer,
        merchant_order_id: 'card_' + input.membership_id, descriptor: 'Refine card update',
        metadata: { kind: 'rb_card', membership_id: input.membership_id } });
      if (!pi.id || !pi.client_secret) throw new Error('Airwallex error');
    } catch (e) { return json(502, { error: String(e.message || e) }); }
    return json(200, { membership_id: input.membership_id, id: pi.id, client_secret: pi.client_secret, currency: currency0, amount: 0,
                       customer_id: customer, env: awEnv,
                       consent: Object.assign({}, CONSENT, { terms_of_use: { payment_amount_type: 'VARIABLE', payment_schedule: { period: 1, period_unit: 'MONTH' } } }) });
  }

  // ---- portal orders (gift card, pay-when-booking private, camp, balance) — same shape as a pack, fulfilled by the webhook ----
  // create_portal_order (user's token) checks family scope, validates the slot/camp/amount and sets the price server-side.
  if (input.order_kind) {
    if (!['gift_card', 'private_booking', 'program', 'balance', 'account_credit'].includes(input.order_kind) || !uuid.test(player_id || '')) return json(400, { error: 'Bad order' });
    let backO = site + '/';
    try { const u = new URL(input.return_url || backO); if (u.origin === new URL(site).origin) backO = u.origin + u.pathname; } catch (e) {}
    const po = await sbRpc(env, anon, auth, 'create_portal_order', { p_kind: input.order_kind, p_player: player_id,
      p_payload: input.payload && typeof input.payload === 'object' ? input.payload : {} });
    if (!po.ok || !po.data || !po.data.ok) return json(po.status === 401 ? 401 : 400, { error: (po.data && (po.data.message || po.data.error)) || 'Could not create order', code: po.data && po.data.code });
    if (po.data.fulfilled) return json(200, { order_id: po.data.order_id, fulfilled: true, amount: 0, result: po.data.result });   // $0: nothing to charge
    // portal_discount_v1: a pay-per-lesson order may carry payload.code. create_portal_order prices it (discounted base, BEFORE the card fee) and echoes
    // list_amount / discount / discount_code. A code that was sent but not echoed means an older create_portal_order: refuse, never charge list price.
    const sentCodeO = input.payload && typeof input.payload.code === 'string' && input.payload.code.trim() !== '';
    const discO = Number(po.data.discount) > 0 && po.data.discount_code ? { code: po.data.discount_code, kind: po.data.discount_kind || null, percent: po.data.discount_pct == null ? null : Number(po.data.discount_pct),
                                              list_amount: Math.round(Number(po.data.list_amount) * 100) / 100, amount: Math.round(Number(po.data.discount) * 100) / 100,
                                              subtotal: Math.round(Number(po.data.amount) * 100) / 100 } : null;
    if (sentCodeO && !discO) return json(400, { error: 'That code couldn’t be applied.', code: 'discount_failed', order_id: po.data.order_id });
    let amt = Math.round(Number(po.data.amount || 0) * 100) / 100, creditO = 0;
    if (input.use_credit) {           // account credit (draft): only kinds rb_apply_credit allows; it re-checks everything
      if (!['private_booking', 'program'].includes(input.order_kind)) return json(400, { error: 'Account credit can\'t be used for this item.', code: 'not_spendable' });
      const ac = await applyCredit(env, anon, auth, 'portal_orders', po.data.order_id, input.use_credit);
      if (!ac.ok) return json(ac.status, { error: ac.error, code: ac.code, order_id: po.data.order_id });
      if (ac.fulfilled) return json(200, { order_id: po.data.order_id, fulfilled: true, amount: 0, credit_applied: ac.credit, result: ac.result });
      creditO = ac.credit; amt = ac.due;
    } else if (po.data.reused) {      // B2(b): a reused order may still hold credit from an earlier split → charge only what's due
      const due = await cardDue(env, svc, 'portal_orders', po.data.order_id);
      if (due !== null && due < amt) { creditO = Math.round((amt - due) * 100) / 100; amt = due; }
    }
    if (!(amt > 0)) return json(400, { error: 'Nothing to charge' });
    const stO = await SUR.loadSettings(env);
    const feeO = plan(amt, stO, stO.enabled ? await SUR.playerRegion(env, player_id) : null);
    const custO = (await savedCardsOn(env, svc)) ? await optionalCustomer(env, svc, po.data.family_root) : null;   // saved cards (switch off → null → today)
    let pio = null;
    // the buyer's own retry (same slot/camp within 30 min) returns the same order → hand back its open intent if it is still payable
    if (po.data.reused && po.data.provider_ref) {
      try { const old = await aw(env, '/api/v1/pa/payment_intents/' + encodeURIComponent(po.data.provider_ref));
        if (old && old.status === 'SUCCEEDED') return json(409, { error: 'This was already paid — refresh in a moment.', code: 'already_paid', order_id: po.data.order_id });
        if (old && old.client_secret && /^REQUIRES_/.test(old.status || '') && sameCharge(old, amt, feeO) && (old.customer_id || null) === custO) pio = old;
      } catch (e) { /* fall through: new intent for the same order */ }
    }
    try {
      if (!pio) pio = await aw(env, '/api/v1/pa/payment_intents/create', {
        request_id: 'rb_ord_' + po.data.order_id + (po.data.reused ? '_' + Date.now() : '') + (creditO > 0 ? '_c' + Math.round(creditO * 100) : '') + feeO.rid + (custO ? '_cu' : ''), amount: feeO.charge, currency: currency0, merchant_order_id: po.data.order_id,
        descriptor: 'Refine Soccer', metadata: Object.assign({ order_id: po.data.order_id, kind: 'rb_order', order_kind: input.order_kind, item: String(po.data.name || '').slice(0, 80) },
                                                             creditO > 0 ? { credit_applied: creditO.toFixed(2) } : {}, feeO.meta,
                                                             discO ? { discount_code: String(discO.code).slice(0, 30), list_amount: discO.list_amount.toFixed(2), discount_amount: discO.amount.toFixed(2) } : {},
                                                             custO ? { save_ok: '1', family_root: po.data.family_root } : {}),
        ...feeO.order,
        ...(custO ? { customer_id: custO } : {}),
        return_url: backO + (backO.includes('?') ? '&' : '?') + 'rb_porder=' + po.data.order_id + '#client' });
      if (!pio.id || !pio.client_secret) throw new Error('Airwallex error');
    } catch (e) {   // probably no intent → release the slot/camp hold. If Airwallex did create one and it gets paid anyway,
                    // fulfill_portal_order still delivers a full payment on a cancelled order (never kept silently).
      if (!po.data.reused) await fetch(env.SUPABASE_URL + '/rest/v1/portal_orders?id=eq.' + po.data.order_id + '&status=eq.pending', { method: 'PATCH',
        headers: { apikey: svc, Authorization: 'Bearer ' + svc, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ status: 'cancelled' }) }).catch(() => {});
      if (creditO > 0) await releaseCredit(env, svc, 'portal_orders', po.data.order_id);   // B2(c): no intent → the credit goes back
      return json(502, { error: String(e.message || e) });
    }
    if (pio.id !== po.data.provider_ref) await fetch(env.SUPABASE_URL + '/rest/v1/portal_orders?id=eq.' + po.data.order_id + '&status=eq.pending', { method: 'PATCH',
      headers: { apikey: svc, Authorization: 'Bearer ' + svc, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ provider: 'airwallex', provider_ref: pio.id }) }).catch(() => {});
    if (feeO.on) await stampSplit(env, svc, 'portal_orders', po.data.order_id, amt, feeO);
    return json(200, { order_id: po.data.order_id, order_kind: input.order_kind, id: pio.id, client_secret: pio.client_secret, currency: currency0, amount: feeO.charge, env: awEnv,
                       methods: SUR.DROPIN_METHODS, fee: feeO.quote, ...(creditO > 0 ? { credit_applied: creditO } : {}), ...(discO ? { discount: discO } : {}),
                       ...(custO ? { customer_id: custO, save_default: false } : {}) });
  }

  // Staff-pushed offer (Dec 2026 DRAFT): {offer_id, return_url} → rb_offer_start_order (family's token) instead of create_pack_order.
  // The offer fixes the package, the player and final_price (list − discount, BEFORE the card surcharge); the browser's product_id /
  // player_id / shared are ignored. Everything below (account credit, surcharge on what the card still owes, intent, webhook) is unchanged.
  const offerId = input.offer_id === undefined || input.offer_id === null ? null : String(input.offer_id);
  if (offerId !== null && !uuid.test(offerId)) return json(400, { error: 'Bad offer' });
  if (rawCode && offerId) return json(400, { error: 'Offers can\'t be combined with a discount code.', code: 'offer_no_code' });
  if (offerId === null && (!uuid.test(product_id || '') || !uuid.test(player_id || ''))) return json(400, { error: 'Bad product or player' });

  // Only ever send people back to our own site (3-D Secure redirects use return_url)
  let back = site + '/';
  try { const u = new URL(input.return_url || back); if (u.origin === new URL(site).origin) back = u.origin + u.pathname; } catch (e) {}

  // 1) Order as the signed-in user (RLS + RPC check family scope + price)
  let r, order;
  if (offerId) {
    r = await fetch(env.SUPABASE_URL + '/rest/v1/rpc/rb_offer_start_order', {
      method: 'POST', headers: { apikey: anon, Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_offer: offerId }) });
    order = await r.json().catch(() => null);
    if (r.status === 401 || r.status === 403 || (order && order.code === '42501')) return json(r.status === 401 ? 401 : 403, { error: 'This offer belongs to a different account. Sign in with the email it was sent to.', code: 'not_yours' });
    if (!r.ok || !order || !order.ok) return json(400, { error: (order && (order.message || order.error)) || 'Could not start this offer', code: order && order.code });
  } else {
    const open = await findOpenPackOrder(env, anon, auth, player_id, product_id, shared, rawCode);
    if (open && open.id) {
      const pr = await sbGet(env, svc, 'Bearer ' + svc, '/rest/v1/products?id=eq.' + encodeURIComponent(product_id) + '&select=id,name,sessions,price,recurring,family_shareable');
      const prod = Array.isArray(pr.data) ? pr.data[0] : null;
      const root = await sbRpc(env, anon, auth, 'rb_family_root', { p_client: player_id }).catch(() => ({ ok: false }));
      order = { ok: true, order_id: open.id, amount: open.amount, name: (prod && prod.name) || 'Pack', sessions: prod && prod.sessions,
                shared: open.shared, recurring: !!(prod && prod.recurring), family_root: (root.ok && root.data) || player_id,
                reused: true, provider_ref: open.provider_ref, discount_code: open.discount_code || null };
    } else {
      r = await fetch(env.SUPABASE_URL + '/rest/v1/rpc/create_pack_order', {
        method: 'POST',
        headers: { apikey: anon, Authorization: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ p_product: product_id, p_player: player_id, p_shared: shared === undefined || shared === null ? null : !!shared },   // null → family-shared default
                                           rawCode ? { p_code: rawCode } : {}))   // p_code only when a code was typed: without one the request is today's
      });
      order = await r.json().catch(() => null);
      if (rawCode && !r.ok && order && order.code === 'PGRST202') return json(400, { error: 'Discount codes aren’t available yet.', code: 'discounts_off' });   // SQL not applied yet
      if (!r.ok || !order || !order.ok) return json(r.status === 401 ? 401 : 400, { error: (order && (order.message || order.error)) || 'Could not create order', ...(order && order.code ? { code: order.code } : {}) });
    }
  }
  // Discount-code result. Offers never carry a code (the staff price is fixed), so an offer order is never a 'discount code' order here
  // even though rb_offer_start_order also returns discount/list_amount for display.
  // a code was sent, so the order must carry its discount. Anything else means an old create_pack_order: refuse rather than charge list price under a "code applied" screen
  const disc = !offerId && Number(order.discount) > 0 ? { code: order.discount_code, kind: order.discount_kind || null, percent: order.discount_pct == null ? null : Number(order.discount_pct),
                                              list_amount: Math.round(Number(order.list_amount) * 100) / 100, amount: Math.round(Number(order.discount) * 100) / 100,
                                              subtotal: Math.round(Number(order.amount) * 100) / 100 } : null;
  if (rawCode && !disc) return json(400, { error: 'That code couldn’t be applied.', code: 'discount_failed', order_id: order.order_id });
  const pid = offerId ? order.player_id : player_id;   // the offer's player, never the browser's
  let amount = Math.round(Number(order.amount || 0) * 100) / 100, creditP = 0;
  if (!(amount > 0)) return json(400, { error: 'This pack has no price' });
  if (offerId && order.reused && !input.use_credit) {   // Pay tapped again on an open offer order: it may already hold credit from an earlier split → card owes only what's due
    const due = await cardDue(env, svc, 'pack_orders', order.order_id);
    if (due !== null && due < amount) { creditP = Math.round((amount - due) * 100) / 100; amount = due; }
    if (!(amount > 0)) return json(409, { error: 'This was already paid — refresh in a moment.', code: 'already_paid', order_id: order.order_id });
  }
  if (input.use_credit) {             // account credit (draft): non-recurring packs only (rb_apply_credit refuses memberships too)
    if (order.recurring) return json(400, { error: 'Account credit can\'t be used for memberships.', code: 'not_spendable' });
    const ac = await applyCredit(env, anon, auth, 'pack_orders', order.order_id, input.use_credit);
    if (!ac.ok) return json(ac.status, { error: ac.error, code: ac.code, order_id: order.order_id });
    if (ac.fulfilled) return json(200, { order_id: order.order_id, fulfilled: true, amount: 0, credit_applied: ac.credit, result: ac.result, ...(disc ? { discount: disc } : {}) });
    creditP = ac.credit; amount = ac.due;
    if (!(amount > 0)) return json(400, { error: 'Nothing to charge' });
  }
  const currency = (env.CURRENCY || 'USD').toUpperCase();
  const stP = await SUR.loadSettings(env);
  const feeP = plan(amount, stP, stP.enabled ? await SUR.playerRegion(env, pid) : null);

  // 2) Airwallex PaymentIntent (request_id = order id → retries never create a second intent)
  let customer = null;
  if (order.recurring) {
    try { customer = await familyCustomer(env, svc, order.family_root || pid); }
    catch (e) { return json(502, { error: String(e.message || e) }); }
  } else if (await savedCardsOn(env, svc)) {
    customer = await optionalCustomer(env, svc, order.family_root);   // saved cards: one-time pack, CIT; only with a real family root
  }
  const oneTimeCust = !!(customer && !order.recurring);
  const afterQ = after && /^[\w-]+\|\d{4}-\d{2}-\d{2}\|[0-9a-f-]{36}$/i.test(after) ? '&rb_after=' + encodeURIComponent(after) : '';
  let pi = null;
  if (order.reused && order.provider_ref) {
    try {
      const old = await aw(env, '/api/v1/pa/payment_intents/' + encodeURIComponent(order.provider_ref));
      if (old && old.status === 'SUCCEEDED') return json(409, { error: 'This was already paid — refresh in a moment.', code: 'already_paid', order_id: order.order_id, paid: true, booked: false });
      if (old && old.client_secret && canReuseIntent(old.status) && sameCharge(old, amount, feeP) && (old.customer_id || null) === (customer || null)) pi = old;
    } catch (e) { /* fall through: new intent for the same order */ }
  }
  try {
    if (pi) { /* reused payable intent */ }
    else {
    const token = await awToken(env);
    const res = await fetch(awBase(env) + '/api/v1/pa/payment_intents/create', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request_id: 'rb_pack_' + order.order_id + (order.reused ? '_' + Date.now() : '') + feeP.rid + (oneTimeCust ? '_cu' : ''),
        amount: feeP.charge, currency,
        ...feeP.order,
        merchant_order_id: order.order_id,
        descriptor: 'Refine pack',
        metadata: Object.assign({ order_id: order.order_id, kind: 'rb_pack', product: String(order.name || '').slice(0, 80), recurring: order.recurring ? '1' : '0' },
                                creditP > 0 ? { credit_applied: creditP.toFixed(2) } : {}, feeP.meta, offerId ? { offer_id: offerId } : {},
                                disc ? { discount_code: String(disc.code).slice(0, 30), list_amount: disc.list_amount.toFixed(2), discount_amount: disc.amount.toFixed(2) } : {},
                                oneTimeCust ? { save_ok: '1', family_root: order.family_root } : {}),
        ...(customer ? { customer_id: customer } : {}),
        return_url: back + (back.includes('?') ? '&' : '?') + 'rb_order=' + order.order_id + afterQ + '#client'
      }) });
    pi = await res.json().catch(() => ({}));
    if (!res.ok || !pi.id || !pi.client_secret) throw new Error((pi && pi.message) || 'Airwallex error ' + res.status);
    }
  } catch (e) {
    if (creditP > 0) await releaseCredit(env, svc, 'pack_orders', order.order_id);   // B2(c): no intent → the credit goes back
    return json(502, { error: String(e.message || e) });
  }

  // 3) Remember the intent on the order (service role; clients can't write pack_orders)
  if (pi.id !== order.provider_ref) await fetch(env.SUPABASE_URL + '/rest/v1/pack_orders?id=eq.' + order.order_id + '&status=eq.pending', {
    method: 'PATCH',
    headers: { apikey: svc, Authorization: 'Bearer ' + svc, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ provider: 'airwallex', provider_ref: pi.id })
  }).catch(() => {});
  if (feeP.on) await stampSplit(env, svc, 'pack_orders', order.order_id, amount, feeP);

  // With a surcharge on, renewals may be base (debit) or base + fee (credit), so the saved-card terms become VARIABLE.
  // A discounted first month is also cheaper than later renewals (memberships.price is the LIST price), so those terms are VARIABLE too.
  const terms = (feeP.on || disc) ? { payment_amount_type: 'VARIABLE', payment_currency: currency, payment_schedule: { period: 1, period_unit: 'MONTH' } }
                        : { payment_amount_type: 'FIXED', fixed_payment_amount: amount, payment_currency: currency, payment_schedule: { period: 1, period_unit: 'MONTH' } };
  return json(200, { order_id: order.order_id, id: pi.id, client_secret: pi.client_secret, currency, amount: feeP.charge, env: awEnv,
                     methods: SUR.DROPIN_METHODS, fee: feeP.quote, ...(creditP > 0 ? { credit_applied: creditP } : {}), ...(offerId ? { offer_id: offerId } : {}), ...(disc ? { discount: disc } : {}),
                     ...(customer && order.recurring ? { save_card: true, customer_id: customer, consent: Object.assign({}, CONSENT, { terms_of_use: terms }) } : {}),
                     ...(oneTimeCust ? { customer_id: customer, save_default: false } : {}) });
};
exports._reset = () => { tokenCache = null; };
exports._plan = plan;
