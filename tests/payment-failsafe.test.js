'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { intentOutcome, canReuseIntent } = require('../netlify/lib/payment-status');
const { fulfillSucceededIntent } = require('../netlify/lib/payment-fulfill');

assert.strictEqual(intentOutcome('SUCCEEDED'), 'paid');
assert.strictEqual(intentOutcome('REQUIRES_PAYMENT_METHOD'), 'unpaid');
assert.strictEqual(intentOutcome('CANCELLED'), 'cancelled');
assert.strictEqual(intentOutcome('REQUIRES_CUSTOMER_ACTION'), 'processing');
assert.strictEqual(intentOutcome('PENDING'), 'processing');
assert.strictEqual(canReuseIntent('REQUIRES_PAYMENT_METHOD'), true);
assert.strictEqual(canReuseIntent('SUCCEEDED'), false);

const html = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
assert.ok(html.includes("action: 'confirm_payment'"), 'client confirms payment server-side');
assert.ok(html.includes("window.addEventListener('onError'"), 'client listens for Airwallex declines');
assert.ok(html.includes('you are not booked'), 'client tells the parent they are not booked');
assert.ok(html.includes('RB.checkoutBusy'), 'client blocks a second checkout tap');
assert.ok(!html.includes("rbToast('⏳', 'Payment processing', 'Your credits will appear in a minute"), 'unconfirmed pack checkout no longer looks successful');

const checkout = fs.readFileSync(path.join(__dirname, '..', 'netlify/functions/pack-checkout.js'), 'utf8');
assert.ok(checkout.includes("input.action === 'confirm_payment'"), 'pack-checkout confirms with Airwallex');
assert.ok(checkout.includes('findOpenPackOrder'), 'pack-checkout reuses an open unpaid order');

const worker = fs.readFileSync(path.join(__dirname, '..', 'netlify/functions/rb-worker.js'), 'utf8');
assert.ok(worker.includes('settlePendingOrders'), 'worker settles abandoned pending orders');

const sql = fs.readFileSync(path.join(__dirname, '..', 'database/payment-failsafe.sql'), 'utf8');
const down = fs.readFileSync(path.join(__dirname, '..', 'database/payment-failsafe.down.sql'), 'utf8');
assert.ok(sql.includes('rb:pk|'), 'SQL serialises pack checkout per family');
assert.ok(sql.includes("o.status not in ('pending', 'cancelled')"), 'late successful payment still fulfils a cancelled order');
assert.ok(down.includes("if o.status <> 'pending'"), 'down migration restores pending-only fulfilment');
assert.ok(sql.includes('DO NOT RUN on production until approved'));

function mockRes(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}

async function withEnv(fn) {
  const prev = { ...process.env };
  Object.assign(process.env, {
    AIRWALLEX_CLIENT_ID: 'cid', AIRWALLEX_API_KEY: 'key', AIRWALLEX_ENV: 'demo',
    SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE: 'svc',
    SUPABASE_ANON_KEY: 'anon', APP_URL: 'https://booking.refinesoccer.com', CURRENCY: 'USD'
  });
  try { return await fn(); } finally {
    for (const k of Object.keys(process.env)) if (!(k in prev)) delete process.env[k];
    Object.assign(process.env, prev);
  }
}

async function testConfirmDeclinedDoesNotFulfil() {
  await withEnv(async () => {
    const calls = [];
    const orig = global.fetch;
    global.fetch = async (url, opt) => {
      calls.push({ url: String(url), method: (opt && opt.method) || 'GET', body: opt && opt.body });
      if (String(url).includes('/pack_orders?')) return mockRes(200, [{ id: '11111111-1111-4111-8111-111111111111', status: 'pending', provider_ref: 'int_declined', client_id: 'p', amount: 40 }]);
      if (String(url).includes('/authentication/login')) return mockRes(200, { token: 'tok', expires_at: new Date(Date.now() + 600000).toISOString() });
      if (String(url).includes('/payment_intents/int_declined')) return mockRes(200, { id: 'int_declined', status: 'REQUIRES_PAYMENT_METHOD', metadata: { kind: 'rb_pack', order_id: '11111111-1111-4111-8111-111111111111' } });
      throw new Error('unexpected ' + url);
    };
    try {
      const checkout = require('../netlify/functions/pack-checkout');
      checkout._reset();
      const res = await checkout.handler({
        httpMethod: 'POST',
        headers: { authorization: 'Bearer user', apikey: 'anon' },
        body: JSON.stringify({ action: 'confirm_payment', order_id: '11111111-1111-4111-8111-111111111111' })
      });
      const body = JSON.parse(res.body);
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(body.paid, false);
      assert.strictEqual(body.booked, false);
      assert.strictEqual(body.outcome, 'unpaid');
      assert.ok(/not booked/i.test(body.error));
      assert.ok(!calls.some(c => String(c.url).includes('/rpc/fulfill_pack_order')), 'declined payment must not grant credits');
    } finally { global.fetch = orig; }
  });
}

async function testConfirmSucceededFulfils() {
  await withEnv(async () => {
    const calls = [];
    const orig = global.fetch;
    global.fetch = async (url, opt) => {
      calls.push({ url: String(url), method: (opt && opt.method) || 'GET' });
      if (String(url).includes('/pack_orders?')) return mockRes(200, [{ id: '11111111-1111-4111-8111-111111111111', status: 'pending', provider_ref: 'int_ok', client_id: 'p', amount: 40 }]);
      if (String(url).includes('/authentication/login')) return mockRes(200, { token: 'tok', expires_at: new Date(Date.now() + 600000).toISOString() });
      if (String(url).includes('/payment_intents/int_ok')) return mockRes(200, {
        id: 'int_ok', status: 'SUCCEEDED', amount: 40, currency: 'USD', merchant_order_id: '11111111-1111-4111-8111-111111111111',
        metadata: { kind: 'rb_pack', order_id: '11111111-1111-4111-8111-111111111111' }
      });
      if (String(url).includes('/rpc/rb_record_surcharge')) return mockRes(200, { ok: true });
      if (String(url).includes('/rpc/fulfill_pack_order')) return mockRes(200, { ok: true, code: 'paid' });
      throw new Error('unexpected ' + url);
    };
    try {
      const checkout = require('../netlify/functions/pack-checkout');
      checkout._reset();
      const res = await checkout.handler({
        httpMethod: 'POST',
        headers: { authorization: 'Bearer user', apikey: 'anon' },
        body: JSON.stringify({ action: 'confirm_payment', order_id: '11111111-1111-4111-8111-111111111111' })
      });
      const body = JSON.parse(res.body);
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(body.paid, true);
      assert.strictEqual(body.booked, false);
      assert.ok(calls.some(c => String(c.url).includes('/rpc/fulfill_pack_order')));
    } finally { global.fetch = orig; }
  });
}

async function testFulfillHelperRejectsUnpaid() {
  const r = await fulfillSucceededIntent({}, 'svc', { id: 'int_x', status: 'REQUIRES_PAYMENT_METHOD', metadata: { kind: 'rb_pack', order_id: '11111111-1111-4111-8111-111111111111' } });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'not_paid');
}

(async () => {
  await testConfirmDeclinedDoesNotFulfil();
  await testConfirmSucceededFulfils();
  await testFulfillHelperRejectsUnpaid();
  console.log('payment-failsafe.test.js ok');
})().catch(err => { console.error(err); process.exit(1); });
