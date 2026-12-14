// Refine OS — Airwallex PaymentIntent creator (Netlify Function)
// Creates a PaymentIntent server-side so the browser never sees your API key.
// Env vars (set in Netlify → Site settings → Environment variables):
//   AIRWALLEX_CLIENT_ID   (your Airwallex client ID)
//   AIRWALLEX_API_KEY     (your Airwallex API key — use DEMO/sandbox keys for testing)
//   AIRWALLEX_ENV         "demo" (default) or "prod"
const BASE = (process.env.AIRWALLEX_ENV || 'demo') === 'prod'
  ? 'https://api.airwallex.com'
  : 'https://api-demo.airwallex.com';

const { requireAuth, allowedOrigin } = require('./_auth');
exports.handler = async (event) => {
  const cors = {
    // Report #2: no more wildcard CORS — only our own origins may call this.
    'Access-Control-Allow-Origin': allowedOrigin(event),
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
    'Content-Type': 'application/json',
  };
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: cors, body: '' };
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers: cors, body: JSON.stringify({ error: 'POST only' }) };

  try {
    // AUTH (report #2): require a signed-in caller before creating a PaymentIntent.
    const gate = await requireAuth(event);
    if (!gate.ok) return { statusCode: gate.status, headers: cors, body: gate.body };
    // RETIRED (staged Nov 29 2026, security finding SF-1). This endpoint created a PaymentIntent for whatever `amount` the
    // browser sent, for ANY signed-in user (clients included), with no metadata.kind, so the webhook never recorded it and no
    // surcharge could be priced server-side. No page calls it: client checkout and the future staff POS use pack-checkout,
    // which prices from the database (create_pack_order / create_portal_order) and adds the card surcharge server-side.
    return { statusCode: 410, headers: cors, body: JSON.stringify({ error: 'This checkout is retired. Use pack-checkout.', code: 'retired' }) };
    // eslint-disable-next-line no-unreachable
    if (!process.env.AIRWALLEX_CLIENT_ID || !process.env.AIRWALLEX_API_KEY) {
      return { statusCode: 500, headers: cors, body: JSON.stringify({ error: 'Airwallex keys not configured on the server' }) };
    }
    const { amount, currency = 'USD', order = 'Refine order' } = JSON.parse(event.body || '{}');
    if (!amount || Number(amount) <= 0) {
      return { statusCode: 400, headers: cors, body: JSON.stringify({ error: 'amount required' }) };
    }

    // 1) Authenticate -> bearer token
    const authRes = await fetch(BASE + '/api/v1/authentication/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-client-id': process.env.AIRWALLEX_CLIENT_ID,
        'x-api-key': process.env.AIRWALLEX_API_KEY,
      },
    });
    const auth = await authRes.json();
    if (!auth.token) {
      return { statusCode: 502, headers: cors, body: JSON.stringify({ error: 'Airwallex auth failed', detail: auth }) };
    }

    // 2) Create the PaymentIntent
    const rid = 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const intentRes = await fetch(BASE + '/api/v1/pa/payment_intents/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth.token },
      body: JSON.stringify({
        request_id: rid,
        amount: Number(amount),
        currency,
        merchant_order_id: 'rfo_' + Date.now(),
        descriptor: 'Refine Soccer',
        metadata: { order: String(order).slice(0, 120) },
      }),
    });
    const intent = await intentRes.json();
    if (!intent.client_secret) {
      return { statusCode: 502, headers: cors, body: JSON.stringify({ error: 'Create intent failed', detail: intent }) };
    }

    return {
      statusCode: 200,
      headers: cors,
      body: JSON.stringify({
        id: intent.id,
        client_secret: intent.client_secret,
        currency,
        env: process.env.AIRWALLEX_ENV || 'demo',
      }),
    };
  } catch (e) {
    return { statusCode: 500, headers: cors, body: JSON.stringify({ error: e.message }) };
  }
};
