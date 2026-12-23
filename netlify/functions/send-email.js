// Sends transactional email via Resend.
// Stays dormant until RESEND_API_KEY + EMAIL_FROM are set in Netlify env.
// Request body: { to: ["a@x.com", ...], subject: "...", html: "<p>...</p>" }
// Optional: text, reply_to. Multi-recipient calls are delivered as one private
// email per address (Resend /emails/batch, max 100 per request). A recipient
// never sees anyone else's address in To/Cc/Bcc.
// Region: San Diego parents only (netlify/lib/email-region.js). KC / unknown
// families are skipped. Hard allowlist (christian@, kaden@, EMAIL_TEST_TO,
// EMAIL_ALLOWLIST) plus app_admins / app_staff / coaches (fail-closed if those
// tables cannot be read) still receive staff notices, including KC coaches
// who are not SD clients. Parent mail stays SD-only.
const { requireAuth } = require('./_auth');
const region = require('../lib/email-region');

const RESEND_SINGLE = 'https://api.resend.com/emails';
const RESEND_BATCH = 'https://api.resend.com/emails/batch';
const BATCH_SIZE = 100;          // Resend batch API maximum
const MAX_RECIPIENTS = 500;      // one function invocation; UI still chunks
const INDIVIDUAL_CONCURRENCY = 4;
const MAX_RETRIES = 3;

function json(status, body) {
  return { statusCode: status, body: JSON.stringify(body) };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeTo(payload) {
  const raw = payload && payload.to;
  if (Array.isArray(raw)) return raw.map((x) => String(x || '').trim()).filter(Boolean);
  if (typeof raw === 'string' && raw.trim()) return [raw.trim()];
  return [];
}

function replyToOf(payload) {
  const v = payload && (payload.reply_to || payload.replyTo);
  if (!v) return '';
  if (Array.isArray(v)) return String(v[0] || '').trim();
  return String(v).trim();
}

// Always a single address in `to`. Never put a second recipient on the same email.
function buildMessage(from, addr, subject, html, text, replyTo) {
  const msg = { from, to: [addr], subject, html: html || '' };
  if (text) msg.text = text;
  if (replyTo) msg.reply_to = replyTo;
  return msg;
}

function retryWaitMs(res, attempt) {
  const raw = res && res.headers && (res.headers.get('retry-after') || res.headers.get('Retry-After'));
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) return Math.min(sec * 1000, 4000);
  return Math.min(250 * Math.pow(2, attempt), 2000);
}

async function resendPost(url, key, body) {
  let last = { ok: false, status: 0, data: {}, retryable: true, message: 'network' };
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) return { ok: true, status: res.status, data, retryable: false };
      const retryable = res.status === 409 || res.status === 429 || res.status >= 500;
      last = { ok: false, status: res.status, data, retryable, message: (data && (data.message || data.name)) || ('status ' + res.status) };
      if (!retryable || attempt === MAX_RETRIES) return last;
      await sleep(retryWaitMs(res, attempt));
    } catch (e) {
      last = { ok: false, status: 0, data: {}, retryable: true, message: String(e && e.message || e) };
      if (attempt === MAX_RETRIES) return last;
      await sleep(retryWaitMs(null, attempt));
    }
  }
  return last;
}

async function sendOne(key, message) {
  const r = await resendPost(RESEND_SINGLE, key, message);
  if (r.ok) return { ok: true, id: (r.data && r.data.id) || null };
  return { ok: false, status: r.status, error: r.message || 'send_failed' };
}

function batchIds(data, expected) {
  const list = Array.isArray(data) ? data : (Array.isArray(data && data.data) ? data.data : null);
  if (!list || list.length !== expected) return null;
  return list.map((x) => (x && x.id) || null);
}

async function sendBatch(key, messages) {
  const r = await resendPost(RESEND_BATCH, key, messages);
  if (r.ok) {
    const ids = batchIds(r.data, messages.length);
    if (ids) return { ok: true, ids };
    return { ok: false, status: r.status, error: 'batch_shape', retryable: true };
  }
  return { ok: false, status: r.status, error: r.message || 'batch_failed', retryable: r.retryable };
}

async function mapPool(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await worker(items[i], i);
    }
  };
  const n = Math.max(1, Math.min(limit, items.length || 1));
  await Promise.all(Array.from({ length: n }, run));
  return out;
}

// Deliver one private email per recipient. Uses /emails for a single address
// (same contract as before) and /emails/batch for 2+ so each object has to:[one].
function payloadFor(addr, subject, html, text, byAddr) {
  const custom = byAddr && byAddr[String(addr || '').trim().toLowerCase()];
  if (!custom) return { subject, html, text };
  return {
    subject: custom.subject || subject,
    html: custom.html != null ? custom.html : html,
    text: custom.text != null ? custom.text : text
  };
}

async function sendPrivate(key, from, recipients, subject, html, text, replyTo, byAddr) {
  const ids = [];
  const errors = [];
  let sentCount = 0;
  let failedCount = 0;

  if (recipients.length === 1) {
    const p = payloadFor(recipients[0], subject, html, text, byAddr);
    const one = await sendOne(key, buildMessage(from, recipients[0], p.subject, p.html, p.text, replyTo));
    if (one.ok) return { sentCount: 1, failedCount: 0, ids: one.id ? [one.id] : [], errors: [], lastStatus: 200 };
    return { sentCount: 0, failedCount: 1, ids: [], errors: [{ email: recipients[0], error: one.error }], lastStatus: one.status || 500 };
  }

  for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
    const chunk = recipients.slice(i, i + BATCH_SIZE);
    const messages = chunk.map((addr) => {
      const p = payloadFor(addr, subject, html, text, byAddr);
      return buildMessage(from, addr, p.subject, p.html, p.text, replyTo);
    });
    // Privacy invariant: every batch object addresses exactly one recipient.
    if (messages.some((m) => !Array.isArray(m.to) || m.to.length !== 1)) {
      failedCount += chunk.length;
      errors.push({ error: 'privacy_guard' });
      continue;
    }
    const batch = await sendBatch(key, messages);
    if (batch.ok) {
      sentCount += chunk.length;
      ids.push.apply(ids, batch.ids);
      continue;
    }
    // Batch is atomic: one bad address fails the whole request. Fall back to
    // individual /emails sends so the rest of the chunk can still go out.
    const results = await mapPool(chunk, INDIVIDUAL_CONCURRENCY, async (addr) => {
      const p = payloadFor(addr, subject, html, text, byAddr);
      const one = await sendOne(key, buildMessage(from, addr, p.subject, p.html, p.text, replyTo));
      return { addr, one };
    });
    for (const row of results) {
      if (row.one.ok) {
        sentCount += 1;
        if (row.one.id) ids.push(row.one.id);
      } else {
        failedCount += 1;
        errors.push({ email: row.addr, error: row.one.error || batch.error || 'send_failed' });
      }
    }
  }

  const lastStatus = failedCount && !sentCount ? 502 : 200;
  return { sentCount, failedCount, ids, errors, lastStatus };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };
  const KEY = process.env.RESEND_API_KEY;
  const FROM = process.env.EMAIL_FROM; // e.g. "Refine Soccer <notifications@refinesoccer.com>"
  let payload;
  try { payload = JSON.parse(event.body || '{}'); } catch { return { statusCode: 400, body: 'Bad JSON' }; }
  const LIVE = process.env.EMAILS_LIVE === 'true';            // master go-live switch
  const TEST_TO = (process.env.EMAIL_TEST_TO || '').trim();   // when not live, redirect here (safe staff testing)
  if (payload.probe) return { statusCode: 200, body: JSON.stringify({ configured: !!(KEY && FROM), from: FROM ? true : false, live: LIVE, testTo: TEST_TO || null, region: region.policyProbe(process.env) }) };
  // Unauthenticated matcher probe only: pass locations (not emails), never looks up or sends.
  if (payload.region_probe) {
    const cases = Array.isArray(payload.cases) ? payload.cases : [{ name: 'default', locations: payload.locations || [] }];
    const results = cases.map((c) => {
      const d = region.decideFromLocations(c.locations || [], process.env);
      return { name: c.name || null, locations: c.locations || [], allow: d.allow, reason: d.reason, hasSD: d.hasSD, hasKC: d.hasKC };
    });
    return { statusCode: 200, body: JSON.stringify({ ok: true, sent: false, dry_run: true, region: region.policyProbe(process.env), results }) };
  }
  // AUTH (report #2): only a signed-in staff/owner (or an internal server caller) may send email.
  const gate = await requireAuth(event, { staff: true });
  if (!gate.ok) return { statusCode: gate.status, body: gate.body };
  // Not configured yet — succeed quietly so the app never breaks before you're ready.
  if (!KEY || !FROM) return { statusCode: 200, body: JSON.stringify({ sent: false, reason: 'email_not_configured' }) };
  const personalized = Array.isArray(payload.messages) ? payload.messages : null;
  const byAddr = {};
  if (personalized && personalized.length) {
    personalized.forEach((m) => {
      const addr = String((m && (m.to || m.email)) || '').trim();
      if (!addr) return;
      byAddr[addr.toLowerCase()] = {
        subject: m.subject || payload.subject,
        html: m.html != null ? m.html : payload.html,
        text: m.text != null ? m.text : payload.text
      };
    });
    payload.to = Object.keys(byAddr);
    if (!payload.subject) payload.subject = (personalized[0] && personalized[0].subject) || '';
  }
  let to = normalizeTo(payload);
  if (!to.length || !payload.subject) return { statusCode: 400, body: JSON.stringify({ error: 'to and subject required' }) };
  if (payload.test && to.length !== 1) return json(400, { error: 'test_requires_one_recipient', sent: false });
  if (to.length > MAX_RECIPIENTS) return json(400, { error: 'too_many_recipients', max: MAX_RECIPIENTS, sent: false });

  const dry = !!payload.dry_run;
  let filtered;
  try { filtered = await region.filterRecipients(to, process.env, { includeStaffCoach: true }); }
  catch (e) {
    return { statusCode: 200, body: JSON.stringify({ sent: false, reason: 'region_lookup_failed', error: String(e.message || e).slice(0, 200) }) };
  }
  const skipped = filtered.skipped.map((s) => ({ email: s.email, reason: s.reason }));
  to = filtered.allowed;
  if (!to.length) {
    return { statusCode: 200, body: JSON.stringify({ sent: false, sent_count: 0, failed_count: 0, reason: 'blocked_region', dry_run: dry, skipped }) };
  }

  // PRE-LAUNCH SAFETY: until EMAILS_LIVE=true, never send to real recipients.
  // If EMAIL_TEST_TO is set, redirect everything there (so staff can test); otherwise drop silently.
  let subject = payload.subject;
  if (!LIVE) {
    if (!TEST_TO) return { statusCode: 200, body: JSON.stringify({ sent: false, sent_count: 0, failed_count: 0, reason: 'paused_prelaunch', skipped }) };
    subject = '[TEST → ' + to.join(', ') + '] ' + subject;
    if (byAddr[String(to[0] || '').toLowerCase()]) {
      byAddr[String(TEST_TO).toLowerCase()] = byAddr[String(to[0]).toLowerCase()];
    }
    to = [TEST_TO];
  }

  if (dry) {
    return { statusCode: 200, body: JSON.stringify({ sent: false, dry_run: true, would_send_to: to, subject, skipped }) };
  }

  const html = payload.html || '';
  const text = payload.text ? String(payload.text) : '';
  const replyTo = replyToOf(payload);

  try {
    const result = await sendPrivate(KEY, FROM, to, subject, html, text, replyTo, byAddr);
    const body = {
      sent: result.sentCount > 0,
      sent_count: result.sentCount,
      failed_count: result.failedCount,
      skipped,
      ids: result.ids
    };
    if (result.ids.length === 1) body.id = result.ids[0];
    if (result.errors.length) body.errors = result.errors.slice(0, 25);
    if (result.failedCount && !result.sentCount) {
      body.error = (result.errors[0] && result.errors[0].error) || 'send_failed';
      return json(result.lastStatus || 502, body);
    }
    return json(200, body);
  } catch (e) {
    return { statusCode: 500, body: JSON.stringify({ sent: false, sent_count: 0, failed_count: to.length, error: String(e) }) };
  }
};

// Test-only exports. Netlify invokes `handler`; these helpers let the privacy
// suite assert that every Resend payload addresses a single recipient.
exports._private = { buildMessage, normalizeTo, BATCH_SIZE, MAX_RECIPIENTS, sendPrivate, payloadFor };
