'use strict';
// Privacy + broadcast tests for send-email. Mocks Resend and Supabase; never sends real mail.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FN = path.join(ROOT, 'netlify/functions/send-email.js');
const AUTH = path.join(ROOT, 'netlify/functions/_auth.js');

function emails(n, prefix) {
  return Array.from({ length: n }, (_, i) => (prefix || 'family') + i + '@example.com');
}

function jsonRes(status, body, headers) {
  const h = headers || {};
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => h[k] || h[String(k).toLowerCase()] || null },
    json: async () => body
  };
}

function loadHandler() {
  delete require.cache[require.resolve(FN)];
  delete require.cache[require.resolve(AUTH)];
  delete require.cache[require.resolve(path.join(ROOT, 'netlify/lib/email-region.js'))];
  delete require.cache[require.resolve(path.join(ROOT, 'netlify/lib/email-pilot.js'))];
  return require(FN);
}

function installEnv(extra) {
  const saved = { ...process.env };
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.EMAIL_FROM = 'Refine Soccer <notifications@refinesoccer.com>';
  process.env.EMAILS_LIVE = 'true';
  delete process.env.EMAIL_TEST_TO;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE;
  Object.assign(process.env, extra || {});
  return () => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  };
}

function mockFetch(handler) {
  const calls = [];
  const orig = global.fetch;
  global.fetch = async (url, opts) => {
    const rec = { url: String(url), opts: opts || {}, body: null };
    try { rec.body = opts && opts.body ? JSON.parse(opts.body) : null; } catch (e) { rec.body = opts && opts.body; }
    calls.push(rec);
    return handler(rec, calls);
  };
  return {
    calls,
    restore() { global.fetch = orig; }
  };
}

function resendCalls(calls) {
  return calls.filter((c) => /api\.resend\.com\/emails/.test(c.url));
}

function assertPrivateResend(calls) {
  const sends = resendCalls(calls);
  assert.ok(sends.length, 'expected at least one Resend call');
  for (const c of sends) {
    if (c.url.endsWith('/emails/batch')) {
      assert.ok(Array.isArray(c.body), 'batch body must be an array of email objects');
      assert.ok(c.body.length >= 1 && c.body.length <= 100, 'batch size must be 1..100');
      for (const msg of c.body) {
        assert.ok(Array.isArray(msg.to), 'each batch email must use a to array');
        assert.strictEqual(msg.to.length, 1, 'each batch email must address exactly one recipient, got ' + JSON.stringify(msg.to));
        assert.ok(!msg.cc, 'broadcast must not use cc');
        assert.ok(!msg.bcc, 'broadcast must not use bcc');
      }
    } else {
      assert.ok(c.url.endsWith('/emails'), 'unexpected Resend URL ' + c.url);
      const to = c.body && c.body.to;
      const list = Array.isArray(to) ? to : [to];
      assert.strictEqual(list.length, 1, 'single send must address exactly one recipient, got ' + JSON.stringify(to));
    }
  }
  return sends;
}

async function invoke(handler, payload, headers) {
  return handler.handler({
    httpMethod: 'POST',
    headers: headers || {},
    body: JSON.stringify(payload)
  });
}

function parse(res) {
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

async function testSingleRecipientCompat() {
  const restoreEnv = installEnv({ EMAIL_ALLOWLIST: 'parent@example.com' });
  const mock = mockFetch(async (rec) => {
    if (rec.url === 'https://api.resend.com/emails') return jsonRes(200, { id: 'msg_single' });
    throw new Error('unexpected ' + rec.url);
  });
  try {
    const mod = loadHandler();
    const res = parse(await invoke(mod, { to: ['parent@example.com'], subject: 'Booked', html: '<p>Hi</p>' }));
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.sent, true);
    assert.strictEqual(res.body.id, 'msg_single');
    assert.strictEqual(res.body.sent_count, 1);
    const sends = assertPrivateResend(mock.calls);
    assert.strictEqual(sends.length, 1);
    assert.strictEqual(sends[0].url, 'https://api.resend.com/emails');
    assert.deepStrictEqual(sends[0].body.to, ['parent@example.com']);
    assert.strictEqual(sends[0].body.from, process.env.EMAIL_FROM);
    assert.strictEqual(sends[0].body.subject, 'Booked');
  } finally {
    mock.restore();
    restoreEnv();
  }
}

async function testMultiRecipientNeverSharesTo() {
  const list = emails(3);
  const restoreEnv = installEnv({ EMAIL_ALLOWLIST: list.join(',') });
  const mock = mockFetch(async (rec) => {
    if (rec.url === 'https://api.resend.com/emails/batch') {
      return jsonRes(200, { data: rec.body.map((_, i) => ({ id: 'b' + i })) });
    }
    throw new Error('unexpected ' + rec.url);
  });
  try {
    const mod = loadHandler();
    const res = parse(await invoke(mod, {
      to: list,
      subject: 'Camp week',
      html: '<p>Hello</p>',
      text: 'Hello',
      reply_to: 'christian@refinesoccer.com'
    }));
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.sent, true);
    assert.strictEqual(res.body.sent_count, 3);
    assert.strictEqual(res.body.failed_count, 0);
    const sends = assertPrivateResend(mock.calls);
    assert.strictEqual(sends.length, 1);
    assert.strictEqual(sends[0].url, 'https://api.resend.com/emails/batch');
    assert.deepStrictEqual(sends[0].body.map((m) => m.to[0]).sort(), list.slice().sort());
    for (const msg of sends[0].body) {
      assert.strictEqual(msg.subject, 'Camp week');
      assert.strictEqual(msg.html, '<p>Hello</p>');
      assert.strictEqual(msg.text, 'Hello');
      assert.strictEqual(msg.reply_to, 'christian@refinesoccer.com');
      assert.strictEqual(msg.from, process.env.EMAIL_FROM);
    }
  } finally {
    mock.restore();
    restoreEnv();
  }
}

async function testBroadcast341() {
  const list = emails(341);
  const restoreEnv = installEnv({ EMAIL_ALLOWLIST: list.join(',') });
  const mock = mockFetch(async (rec) => {
    if (rec.url === 'https://api.resend.com/emails/batch') {
      return jsonRes(200, { data: rec.body.map((_, i) => ({ id: 'id_' + i + '_' + rec.body[0].to[0] })) });
    }
    throw new Error('unexpected ' + rec.url);
  });
  try {
    const mod = loadHandler();
    const res = parse(await invoke(mod, { to: list, subject: 'Season update', html: '<p>Go</p>' }));
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.sent_count, 341);
    assert.strictEqual(res.body.failed_count, 0);
    const sends = assertPrivateResend(mock.calls);
    assert.strictEqual(sends.length, 4, '341 recipients should be 100+100+100+41 batch calls');
    assert.deepStrictEqual(sends.map((s) => s.body.length), [100, 100, 100, 41]);
    const delivered = sends.flatMap((s) => s.body.map((m) => m.to[0]));
    assert.strictEqual(delivered.length, 341);
    assert.strictEqual(new Set(delivered).size, 341);
  } finally {
    mock.restore();
    restoreEnv();
  }
}

async function testPartialFailureCounts() {
  const list = emails(2);
  const restoreEnv = installEnv({ EMAIL_ALLOWLIST: list.join(',') });
  const mock = mockFetch(async (rec) => {
    if (rec.url === 'https://api.resend.com/emails/batch') {
      return jsonRes(422, { message: 'invalid to' });
    }
    if (rec.url === 'https://api.resend.com/emails') {
      if (rec.body.to[0] === list[0]) return jsonRes(200, { id: 'ok1' });
      return jsonRes(422, { message: 'mailbox missing' });
    }
    throw new Error('unexpected ' + rec.url);
  });
  try {
    const mod = loadHandler();
    const res = parse(await invoke(mod, { to: list, subject: 'Hi', html: '<p>x</p>' }));
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.sent, true);
    assert.strictEqual(res.body.sent_count, 1);
    assert.strictEqual(res.body.failed_count, 1);
    assert.ok(res.body.errors && res.body.errors.length);
    assertPrivateResend(mock.calls);
  } finally {
    mock.restore();
    restoreEnv();
  }
}

async function testAuthStillEnforced() {
  const restoreEnv = installEnv({
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE: 'service-role-test',
    EMAIL_ALLOWLIST: 'parent@example.com'
  });
  const mock = mockFetch(async (rec) => {
    if (/\/auth\/v1\/user/.test(rec.url)) return jsonRes(401, { error: 'bad token' });
    throw new Error('send must not happen without auth: ' + rec.url);
  });
  try {
    const mod = loadHandler();
    const anon = await invoke(mod, { to: ['parent@example.com'], subject: 'Hi', html: '<p>x</p>' });
    assert.strictEqual(anon.statusCode, 401);
    const staffMiss = await invoke(mod, { to: ['parent@example.com'], subject: 'Hi', html: '<p>x</p>' }, { authorization: 'Bearer nope' });
    assert.strictEqual(staffMiss.statusCode, 401);
    assert.strictEqual(resendCalls(mock.calls).length, 0);
  } finally {
    mock.restore();
    restoreEnv();
  }
}

async function testStaffGate() {
  const restoreEnv = installEnv({
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE: 'service-role-test',
    EMAIL_ALLOWLIST: 'parent@example.com'
  });
  const mock = mockFetch(async (rec) => {
    if (/\/auth\/v1\/user/.test(rec.url)) {
      return jsonRes(200, { id: 'u1', email: 'parent@example.com', email_confirmed_at: '2026-01-01' });
    }
    if (/\/rest\/v1\/app_admins/.test(rec.url) || /\/rest\/v1\/app_staff/.test(rec.url)) return jsonRes(200, []);
    throw new Error('unexpected ' + rec.url);
  });
  try {
    const mod = loadHandler();
    const res = await invoke(mod, { to: ['parent@example.com'], subject: 'Hi', html: '<p>x</p>' }, { authorization: 'Bearer client-token' });
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(resendCalls(mock.calls).length, 0);
  } finally {
    mock.restore();
    restoreEnv();
  }
}

async function testProbeAndPausedUnchanged() {
  const restoreEnv = installEnv({ EMAILS_LIVE: 'false', EMAIL_ALLOWLIST: 'parent@example.com' });
  const mock = mockFetch(async () => { throw new Error('paused send must not call Resend'); });
  try {
    const mod = loadHandler();
    const probe = parse(await invoke(mod, { probe: true }));
    assert.strictEqual(probe.status, 200);
    assert.strictEqual(probe.body.configured, true);
    assert.strictEqual(probe.body.live, false);
    const paused = parse(await invoke(mod, { to: ['parent@example.com'], subject: 'Hi', html: '<p>x</p>' }));
    assert.strictEqual(paused.body.sent, false);
    assert.strictEqual(paused.body.reason, 'paused_prelaunch');
  } finally {
    mock.restore();
    restoreEnv();
  }
}

async function testPersonalizedMessagesStayPrivate() {
  const restoreEnv = installEnv({ EMAIL_ALLOWLIST: 'a@example.com,b@example.com' });
  const mock = mockFetch(async (rec) => {
    if (rec.url === 'https://api.resend.com/emails/batch') {
      return jsonRes(200, [{ id: 'p1' }, { id: 'p2' }]);
    }
    throw new Error('unexpected ' + rec.url);
  });
  try {
    const mod = loadHandler();
    const res = parse(await invoke(mod, {
      to: ['a@example.com', 'b@example.com'],
      subject: 'Hello {{first_name}}',
      html: '<p>Hi</p>',
      messages: [
        { to: 'a@example.com', subject: 'Hello Alex', html: '<p>Hi Alex</p>', text: 'Hi Alex' },
        { to: 'b@example.com', subject: 'Hello Sam', html: '<p>Hi Sam</p>', text: 'Hi Sam' }
      ]
    }));
    assert.strictEqual(res.body.sent, true);
    assert.strictEqual(res.body.sent_count, 2);
    const sends = assertPrivateResend(mock.calls);
    const batch = sends.find((c) => c.url.endsWith('/emails/batch'));
    assert.ok(batch, 'personalized broadcast should still use the private batch path');
    assert.strictEqual(batch.body[0].subject, 'Hello Alex');
    assert.strictEqual(batch.body[1].subject, 'Hello Sam');
    assert.deepStrictEqual(batch.body[0].to, ['a@example.com']);
    assert.deepStrictEqual(batch.body[1].to, ['b@example.com']);
  } finally {
    mock.restore();
    restoreEnv();
  }
}

async function testBroadcastTestFlag() {
  const restoreEnv = installEnv({ EMAIL_ALLOWLIST: 'coach@example.com,other@example.com' });
  const mock = mockFetch(async (rec) => {
    if (rec.url === 'https://api.resend.com/emails') return jsonRes(200, { id: 'test1' });
    throw new Error('unexpected ' + rec.url);
  });
  try {
    const mod = loadHandler();
    const bad = parse(await invoke(mod, { to: ['coach@example.com', 'other@example.com'], subject: 'Hi', html: '<p>x</p>', test: true }));
    assert.strictEqual(bad.status, 400);
    const ok = parse(await invoke(mod, {
      to: ['coach@example.com'],
      subject: 'Camp week',
      html: '<div>Hello<br>there</div>',
      text: 'Hello\nthere',
      test: true
    }));
    assert.strictEqual(ok.body.sent, true);
    assert.strictEqual(ok.body.id, 'test1');
    const sends = assertPrivateResend(mock.calls);
    assert.strictEqual(sends.length, 1);
    assert.deepStrictEqual(sends[0].body.to, ['coach@example.com']);
    assert.strictEqual(sends[0].body.subject, 'Camp week');
    assert.strictEqual(sends[0].body.html, '<div>Hello<br>there</div>');
    assert.strictEqual(sends[0].body.text, 'Hello\nthere');
  } finally {
    mock.restore();
    restoreEnv();
  }
}

function testUiComposer() {
  const ops = fs.readFileSync(path.join(ROOT, 'public/staff-ops.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  assert.ok(ops.includes('Send test email'), 'composer must include Send test email');
  assert.ok(ops.includes('id="krBcTestTo"'), 'composer must include a test address input');
  assert.ok(ops.includes('KR.bcTest='), 'composer must define KR.bcTest');
  assert.ok(ops.includes('to:[to]'), 'test send must address only the typed test email');
  assert.ok(ops.includes('test:true'), 'test send must flag the request as a test');
  assert.ok(!/insert\(\{subject:c\.subject[\s\S]{0,80}test/.test(ops), 'test send must not write a broadcast log');
  assert.ok(ops.includes('sent_count'), 'broadcast UI must use accurate sent_count');
  assert.ok(ops.includes('KR.bcHtml'), 'test and live broadcast must share HTML formatting');
  assert.ok(ops.includes('id="krBcPreview"'), 'composer must include a live HTML preview');
  assert.ok(ops.includes('id="krBcCtaText"') && ops.includes('id="krBcCtaUrl"'), 'composer must include optional CTA fields');
  assert.ok(html.includes('staff-ops.js?v=kr1630-7'), 'cache buster must pick up the new composer');
  assert.ok(html.includes('broadcast-email.js?v=kr1630-7'), 'branded broadcast template helper must load');
  assert.ok(!/JSON\.stringify\(\{to:chunk,subject,html\}\)/.test(html), 'legacy Growth sender must not ignore send results');
}

async function main() {
  const tests = [
    ['single recipient stays compatible', testSingleRecipientCompat],
    ['multi-recipient never shares to', testMultiRecipientNeverSharesTo],
    ['341 recipients batch privately', testBroadcast341],
    ['partial failure counts', testPartialFailureCounts],
    ['unauthenticated send is rejected', testAuthStillEnforced],
    ['non-staff send is rejected', testStaffGate],
    ['probe and prelaunch pause still work', testProbeAndPausedUnchanged],
    ['personalized messages stay private', testPersonalizedMessagesStayPrivate],
    ['test flag sends one private copy', testBroadcastTestFlag],
    ['composer has test email UI', testUiComposer]
  ];
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('ok  ' + name);
    } catch (e) {
      failed++;
      console.error('FAIL  ' + name);
      console.error(e && e.stack || e);
    }
  }
  if (failed) {
    console.error('\n' + failed + ' failed');
    process.exit(1);
  }
  console.log('\n' + tests.length + ' passed');
}

main();
