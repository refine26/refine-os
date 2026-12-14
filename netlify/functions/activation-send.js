// activation-send.js — SD activation campaign sender (staff JWT or X-Internal-Secret only).
// STAGED Dec 1 2026. Not deployed. Copy: /workspace/refine-sd-activation/draft-email.html (approved 12:19 PM PT).
//
// POST { mode, slug?, ... }   slug defaults to ACTIVATION_CAMPAIGN_SLUG or 'sd-activation-2026-12'
//   status                        → campaign summary (read-only)
//   dry_run                       → cohort count, KC check over the cohort, gates, next batch size (read-only, no claim)
//   init      confirm:'INIT_SD_ACTIVATION'   → create campaign (enabled=false) + snapshot rb_sd_bulk_recipients()
//   sample    confirm:'SEND_SD_SAMPLE'  only?:email  → one REAL working link to owners (or only the listed allowlisted owner)
//   batch     confirm:'SEND_SD_ACTIVATION'   → claim + send ONE batch (1st = 25, then ≤50, gap + bounce gate in SQL)
//             override_bounce:true          → skip the bounce gate for this batch (explicit)
//   summary                       → email the owners the current numbers now (use after the post-batch wait)
//   revoke    recipient_id | email           → kill one family's link
//   disable   reason                         → campaign.enabled=false (kills every link)
//
// Real family mail needs ALL of: EMAILS_LIVE=true, SD_BULK_ACTIVATION_EMAILS_LIVE=true, confirm, campaign.enabled,
// rb_settings.client_emails_sd=true, ACTIVATION_LINK_SECRET, and every address passing BOTH claimRegionCheckBatch
// (lib) and claimRegionCheck (_claim-mail) — KC or mixed families are held, never sent. CLIENT_CLAIM_EMAILS_LIVE
// alone can never start this. One batch per invocation (Resend batch API, Idempotency-Key per batch), so no
// function-timeout risk; an interrupted batch is resumed with the same rows and the same key.
// Family mail has no cc/bcc; reply_to = campaign.reply_to (christian@refinesoccer.com).
'use strict';
const crypto = require('crypto');
const A = require('../lib/activation');
const { sb, rpc } = require('../lib/activation-db');
const { claimRegionCheckBatch } = require('../lib/email-region');
const { requireAuth } = require('./_auth');
const { claimRegionCheck, claimLogHold } = require('./_claim-mail');

const OWNERS = ['christian@refinesoccer.com', 'kaden@refinesoccer.com'];
const SAMPLE_NAMES = { 'christian@refinesoccer.com': 'Christian', 'kaden@refinesoccer.com': 'Kaden' };
const CONFIRM = { init: 'INIT_SD_ACTIVATION', sample: 'SEND_SD_SAMPLE', batch: 'SEND_SD_ACTIVATION' };
const json = (status, body) => ({ statusCode: status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });

function gates(env) {
  return {
    emails_live: env.EMAILS_LIVE === 'true',
    sd_bulk_live: env.SD_BULK_ACTIVATION_EMAILS_LIVE === 'true',
    secret: A.secretOk(env.ACTIVATION_LINK_SECRET),
    resend: !!(env.RESEND_API_KEY && env.EMAIL_FROM),
    supabase: !!(env.SUPABASE_URL && (env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY))
  };
}

async function getCampaign(env, slug) {
  const r = await sb(env, '/rest/v1/rb_activation_campaigns?slug=eq.' + encodeURIComponent(slug) + '&select=*');
  return r.ok && Array.isArray(r.data) ? (r.data[0] || null) : null;
}
async function clientEmailsSd(env) {
  const r = await sb(env, '/rest/v1/rb_settings?id=eq.1&select=client_emails_sd,client_emails_kc');
  const s = r.ok && Array.isArray(r.data) ? r.data[0] : null;
  return { sd: !!(s && s.client_emails_sd === true), kc: !!(s && s.client_emails_kc === true), read: !!s };
}

// Both region checks must allow. Batched lib check first, then the original per-address check.
async function regionGate(env, emails) {
  const batch = await claimRegionCheckBatch(emails, env);
  const out = new Array(emails.length);
  let i = 0;
  const worker = async () => {
    while (i < emails.length) {
      const k = i++;
      const b = batch[k];
      if (!b || !b.allow) { out[k] = b || { allow: false, reason: 'lookup_error' }; continue; }
      let c; try { c = await claimRegionCheck(emails[k], env); } catch (e) { c = { allow: false, reason: 'lookup_error' }; }
      out[k] = c && c.allow ? c : (c || { allow: false, reason: 'lookup_error' });
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, emails.length || 1) }, worker));
  return out;
}

function buildMessage(env, camp, row, opts) {
  const token = A.signToken({ campaign: camp.id, client: row.client_id, nonce: row.nonce, iat: Number(row.iat) }, env.ACTIVATION_LINK_SECRET);
  const link = A.activationUrl(env, token);
  const pixel = A.pixelUrl(env, row.id, env.ACTIVATION_LINK_SECRET);
  const first = row.first_name || '';
  return {
    from: env.EMAIL_FROM,
    to: [row.email],
    reply_to: camp.reply_to || 'christian@refinesoccer.com',
    subject: (opts && opts.subjectPrefix ? opts.subjectPrefix : '') + (camp.subject || A.SUBJECT),
    html: A.renderEmailHtml({ first, link, pixel }),
    text: A.renderEmailText({ first, link }),
    tags: [{ name: 'campaign', value: String(camp.slug).replace(/[^A-Za-z0-9_-]/g, '-') }, { name: 'kind', value: 'sd_activation' }]
  };
}

async function resendBatch(env, messages, idemKey) {
  try {
    const r = await fetch('https://api.resend.com/emails/batch', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
      body: JSON.stringify(messages)
    });
    const d = await r.json().catch(() => ({}));
    const list = Array.isArray(d) ? d : (Array.isArray(d && d.data) ? d.data : null);
    if (r.ok && list && list.length === messages.length) return { ok: true, ids: list.map((x) => x && x.id) };
    return { ok: false, status: r.status, retryable: r.status === 409 || r.status === 429 || r.status >= 500 || (r.ok && !list), message: (d && (d.message || d.name)) || ('status ' + r.status) };
  } catch (e) {
    return { ok: false, status: 0, retryable: true, message: 'network' };
  }
}
async function resendOne(env, msg) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(msg)
  });
  const d = await r.json().catch(() => ({}));
  return r.ok ? { ok: true, id: d.id || null } : { ok: false, message: d.message || ('status ' + r.status) };
}

function summaryHtml(slug, s, note) {
  const row = (k, v) => `<tr><td style="padding:4px 12px 4px 0;color:#6b7280">${A.esc(k)}</td><td style="padding:4px 0;font-weight:700">${A.esc(v == null ? 0 : v)}</td></tr>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1A1F2B">
<p><strong>SD activation — ${A.esc(slug)}</strong></p>${note ? `<p>${A.esc(note)}</p>` : ''}
<table>${row('Families in cohort', s.total)}${row('Sent', s.sent)}${row('Failed', s.failed)}${row('Held (region check)', s.held)}
${row('Skipped (already active / revoked)', s.skipped)}${row('Bounced', s.bounced)}${row('Complaints', s.complained)}${row('Delivered', s.delivered)}
${row('Opened (approx.)', s.opened)}${row('Clicked', s.clicked)}${row('Activated', s.activated)}${row('Still to send', s.pending)}${row('Batches', s.batches)}</table>
<p style="color:#6b7280;font-size:12px">Opens are approximate (image proxies). Bounces arrive over the next minutes; send mode "summary" after the wait for updated numbers.</p></div>`;
}
async function sendOwnerSummary(env, camp, note, final) {
  const s = await rpc(env, 'rb_activation_summary', { p_campaign: camp.id });
  const data = (s.ok && s.data) || {};
  const subj = (final ? 'SD activation FINAL — ' : 'SD activation — ') + `sent ${data.sent || 0}, failed ${data.failed || 0}, bounced ${data.bounced || 0}, opened ${data.opened || 0}`;
  const r = await resendOne(env, { from: env.EMAIL_FROM, to: OWNERS, subject: subj, html: summaryHtml(camp.slug, data, note) });
  return { sent: r.ok, id: r.id || null, error: r.ok ? null : r.message, summary: data };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'method_not_allowed' });
  const env = process.env;
  const gate = await requireAuth(event, { staff: true });
  if (!gate.ok) return { statusCode: gate.status, body: gate.body };
  if (gate.unverified) return json(503, { error: 'auth_unavailable' });   // never run unauthenticated
  let p; try { p = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'bad_json' }); }
  const mode = String(p.mode || 'status');
  const slug = String(p.slug || env.ACTIVATION_CAMPAIGN_SLUG || 'sd-activation-2026-12');
  const G = gates(env);
  if (!G.supabase) return json(503, { error: 'supabase_not_configured' });

  if (mode === 'dry_run') {
    const camp = await getCampaign(env, slug);
    const coh = await rpc(env, 'rb_sd_bulk_recipients', {});
    const rows = Array.isArray(coh.data) ? coh.data : [];
    const emails = rows.map((r) => String(r.email || '').trim().toLowerCase());
    const checks = emails.length ? await claimRegionCheckBatch(emails, env) : [];
    const blocked = [];
    checks.forEach((c, i) => { if (!c || !c.allow) blocked.push({ email: A.esc(emails[i]).replace(/^(.).*@/, '$1…@'), reason: c && c.reason }); });
    const settings = await clientEmailsSd(env);
    const summary = camp ? (await rpc(env, 'rb_activation_summary', { p_campaign: camp.id })).data : null;
    const dup = emails.length - new Set(emails).size;
    return json(200, { ok: true, dry_run: true, slug, campaign: camp ? { id: camp.id, enabled: camp.enabled, sample_sent_at: camp.sample_sent_at } : null,
      cohort: rows.length, duplicates: dup, kc_check_blocked: blocked.length, blocked: blocked.slice(0, 50),
      gates: Object.assign({}, G, { client_emails_sd: settings.sd, client_emails_kc: settings.kc }),
      next_batch_size: !summary || !summary.batches ? (camp ? camp.first_batch_size : 25) : (camp ? camp.batch_size : 50), summary });
  }

  const camp0 = await getCampaign(env, slug);
  if (mode === 'init') {
    if (p.confirm !== CONFIRM.init) return json(400, { error: 'confirm_required', confirm: CONFIRM.init });
    let camp = camp0;
    if (!camp) {
      const ins = await sb(env, '/rest/v1/rb_activation_campaigns', { method: 'POST', headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ slug, region: 'SD', enabled: false, created_by: (gate.user && gate.user.email) || 'internal' }) });
      camp = ins.ok && Array.isArray(ins.data) ? ins.data[0] : null;
      if (!camp) return json(500, { error: 'campaign_create_failed', status: ins.status });
    }
    const pop = await rpc(env, 'rb_activation_populate', { p_campaign: camp.id });
    return json(200, { ok: pop.ok, campaign_id: camp.id, enabled: camp.enabled, populate: pop.data });
  }
  if (!camp0) return json(404, { error: 'campaign_not_found', slug });
  const camp = camp0;

  if (mode === 'status') {
    const s = await rpc(env, 'rb_activation_summary', { p_campaign: camp.id });
    return json(200, { ok: s.ok, slug, gates: G, summary: s.data });
  }
  if (mode === 'revoke') {
    let id = String(p.recipient_id || '');
    if (!id && p.email) {
      const r = await sb(env, '/rest/v1/rb_activation_recipients?campaign_id=eq.' + camp.id + '&email=eq.' + encodeURIComponent(String(p.email).trim().toLowerCase()) + '&select=id');
      id = r.ok && Array.isArray(r.data) && r.data[0] ? r.data[0].id : '';
    }
    if (!A.UUID_RE.test(id)) return json(404, { error: 'recipient_not_found' });
    const r = await rpc(env, 'rb_activation_revoke', { p_recipient: id, p_reason: String(p.reason || 'staff').slice(0, 200) });
    return json(200, { ok: r.ok && r.data === true, recipient_id: id });
  }
  if (mode === 'disable') {
    const r = await rpc(env, 'rb_activation_set_enabled', { p_campaign: camp.id, p_enabled: false, p_reason: String(p.reason || 'staff').slice(0, 200) });
    return json(200, { ok: r.ok && r.data === true, enabled: false });
  }
  if (mode === 'summary') {
    if (!G.resend) return json(503, { error: 'email_not_configured' });
    const s = await sendOwnerSummary(env, camp, p.note ? String(p.note).slice(0, 300) : 'Status check.', !!p.final);
    return json(200, Object.assign({ ok: s.sent }, s));
  }

  if (mode === 'sample') {
    if (p.confirm !== CONFIRM.sample) return json(400, { error: 'confirm_required', confirm: CONFIRM.sample });
    if (!G.secret) return json(503, { error: 'activation_secret_missing' });
    if (!G.resend) return json(503, { error: 'email_not_configured' });
    if (!camp.enabled) return json(409, { error: 'campaign_disabled', hint: 'enable the campaign first so the sample link works' });
    // optional only: 'christian@refinesoccer.com' (or an array). Still allowlisted to OWNERS.
    const rawOnly = p.only == null ? OWNERS : (Array.isArray(p.only) ? p.only : [p.only]);
    const targets = [...new Set(rawOnly.map((e) => String(e || '').trim().toLowerCase()).filter((e) => OWNERS.includes(e)))];
    if (!targets.length) return json(400, { error: 'no_allowed_sample_recipients' });
    const out = [];
    for (const em of targets) {
      const add = await rpc(env, 'rb_activation_add_sample', { p_campaign: camp.id, p_email: em, p_first: SAMPLE_NAMES[em] });
      if (!add.ok || !add.data) { out.push({ email: em, sent: false, error: 'add_sample_failed' }); continue; }
      const row = add.data;
      const msg = buildMessage(env, camp, row, { subjectPrefix: '[SAMPLE] ' });
      const r = await resendOne(env, msg);
      await rpc(env, 'rb_activation_record_batch', { p_campaign: camp.id, p_results: [r.ok
        ? { id: row.id, status: 'sent', resend_id: r.id } : { id: row.id, status: 'failed', error: r.message }] });
      out.push({ email: em, sent: r.ok, resend_id: r.id || null, error: r.ok ? null : r.message });
    }
    return json(200, { ok: out.every((x) => x.sent), samples: out });
  }

  if (mode === 'batch') {
    const settings = await clientEmailsSd(env);
    const blockers = [];
    if (p.confirm !== CONFIRM.batch) blockers.push('confirm_required');
    if (!G.emails_live) blockers.push('EMAILS_LIVE_not_true');
    if (!G.sd_bulk_live) blockers.push('SD_BULK_ACTIVATION_EMAILS_LIVE_not_true');
    if (!G.secret) blockers.push('ACTIVATION_LINK_SECRET_missing');
    if (!G.resend) blockers.push('email_not_configured');
    if (!settings.sd) blockers.push('rb_settings.client_emails_sd_not_true');
    if (!camp.enabled) blockers.push('campaign_disabled');
    if (blockers.length) return json(409, { ok: false, sent: 0, blockers });

    const claim = await rpc(env, 'rb_activation_claim_batch', { p_campaign: camp.id, p_limit: Number(p.limit) || 50, p_override_bounce: p.override_bounce === true });
    const c = claim.data || {};
    if (!claim.ok) return json(500, { ok: false, error: 'claim_failed', status: claim.status });
    if (!c.ok) return json(409, { ok: false, sent: 0, code: c.code, detail: c });
    const rows = Array.isArray(c.rows) ? c.rows : [];
    if (!rows.length) {
      const s = await sendOwnerSummary(env, camp, 'All families have been processed.', true);
      return json(200, { ok: true, done: true, code: c.code, owner_summary: { sent: s.sent, id: s.id }, summary: s.summary });
    }

    const checks = await regionGate(env, rows.map((r) => r.email));
    const results = [], sendRows = [];
    rows.forEach((r, i) => {
      if (checks[i] && checks[i].allow) sendRows.push(r);
      else { claimLogHold('activation-send', checks[i], r.email); results.push({ id: r.id, status: 'held', reason: (checks[i] && checks[i].reason) || 'lookup_error' }); }
    });
    let sendRes = { ok: true, ids: [] };
    if (sendRows.length) {
      const messages = sendRows.map((r) => buildMessage(env, camp, r));
      const idem = 'rb-act-' + camp.id + '-b' + c.batch_no + '-' + crypto.createHash('sha256').update(sendRows.map((r) => r.id).join(',')).digest('hex').slice(0, 16);
      sendRes = await resendBatch(env, messages, idem);
      if (!sendRes.ok && sendRes.retryable) {
        // leave rows 'claimed'; the next call resumes this exact batch with the same Idempotency-Key
        if (results.length) await rpc(env, 'rb_activation_record_batch', { p_campaign: camp.id, p_results: results });
        return json(503, { ok: false, retry: true, batch_no: c.batch_no, error: sendRes.message, status: sendRes.status });
      }
      sendRows.forEach((r, i) => results.push(sendRes.ok
        ? { id: r.id, status: 'sent', resend_id: sendRes.ids[i] || null }
        : { id: r.id, status: 'failed', error: sendRes.message }));
    }
    await rpc(env, 'rb_activation_record_batch', { p_campaign: camp.id, p_results: results });
    const sent = results.filter((x) => x.status === 'sent').length;
    const failed = results.filter((x) => x.status === 'failed').length;
    const held = results.filter((x) => x.status === 'held').length;
    const after = await rpc(env, 'rb_activation_summary', { p_campaign: camp.id });
    const final = !!(after.data && Number(after.data.pending) === 0 && Number(after.data.claimed) === 0);
    const owner = await sendOwnerSummary(env, camp, `Batch ${c.batch_no}${c.resumed ? ' (resumed)' : ''}: ${sent} sent, ${failed} failed, ${held} held.`, final);
    return json(200, { ok: failed === 0, batch_no: c.batch_no, resumed: !!c.resumed, processed: rows.length, sent, failed, held,
      final, owner_summary: { sent: owner.sent, id: owner.id, error: owner.error }, summary: owner.summary });
  }

  return json(400, { error: 'unknown_mode', modes: ['status', 'dry_run', 'init', 'sample', 'batch', 'summary', 'revoke', 'disable'] });
};
