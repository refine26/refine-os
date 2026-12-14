// client-invite.js — client activation / login links (staff-only).
//
// POST body:
//   { mode:"single", email:"a@b.com" }  -> one activation / magic-link email
//   { mode:"status", email:"a@b.com" }  -> { last_sent_at, result, reason } (no send)
//   { mode:"all", offset:0, limit:100 } -> batch invite every client with an email
//   { mode:"bulk", region:"sd", dry_run:true, send_preview?:true, preview_to?:email }
//       -> SD-only recipient count / list. Never generate_link. Optional one preview
//          to EMAIL_TEST_TO, or to preview_to if that address is an approved staff
//          inbox (christian@ / kaden@). CLIENT_CLAIM_EMAILS_LIVE and EMAILS_LIVE cannot start this.
//   { mode:"bulk", region:"sd", confirm:"SEND_SD_ACTIVATION" }
//       -> real send, only if SD_BULK_ACTIVATION_EMAILS_LIVE=true. Throttled, idempotent.
//   { probe:true }                      -> { configured, live, claimLive, sdBulkLive, testTo }
//
// Single-client sends (Setup "Invite one client" and the profile "Send activation
// email" button) are gated on CLIENT_CLAIM_EMAILS_LIVE (or EMAILS_LIVE as a master
// switch), so staff can email one KC or SD family without turning on other client
// mail. Bulk "invite every client" stays on EMAILS_LIVE only — that is a mass send.
//
// Links and HTML come from _claim-mail.js (same template as the public claim flow;
// invite/magic-link wording matches the previous staff activation email).
// Single sends are logged to public.rb_claim_events (reason = staff).
// SD bulk sends are logged with reason = sd_bulk. Dry runs do not create auth users.
//
// KC HOLD (Nov 30 2026, San Diego only): single, all and SD bulk sends call claimRegionCheck() before
// generate_link. A KC / mixed / unknown / unmatched address (unless staff, EMAIL_TEST_TO or EMAIL_ALLOWLIST)
// is skipped: no auth user created, nothing sent, logged as dry_run, and the response is a neutral
// { ok:true, sent:false, reason:'held' }. Fails closed on lookup errors. Previews go only to allowlisted inboxes.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE, RESEND_API_KEY, EMAIL_FROM,
//      EMAILS_LIVE, CLIENT_CLAIM_EMAILS_LIVE, SD_BULK_ACTIVATION_EMAILS_LIVE,
//      EMAIL_TEST_TO, SITE_URL (optional).

const { requireAuth } = require('./_auth');
const { claimRoute, claimEmailHtml, claimSubject, claimRedirectTo, claimSendEmail, claimRegionCheck, claimLogHold } = require('./_claim-mail');
const SB = process.env.SUPABASE_URL, SRV = process.env.SUPABASE_SERVICE_ROLE;
const SD_BULK_CONFIRM = 'SEND_SD_ACTIVATION';
const SD_BULK_PAGE = 25;
const SD_BULK_GAP_MS = 400;
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function admin(path, opts = {}) {
  const r = await fetch(`${SB}${path}`, { ...opts, headers: { apikey: SRV, Authorization: `Bearer ${SRV}`, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { ok: r.ok, status: r.status, data: d };
}

async function rpc(fn, args) {
  return admin(`/rest/v1/rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
}

// Invite if new; magic-link if already registered (same as the live bulk send).
async function genLink(email, redirectTo) {
  const body = (type) => JSON.stringify({ type, email, ...(redirectTo ? { redirect_to: redirectTo } : {}) });
  let r = await admin('/auth/v1/admin/generate_link', { method: 'POST', body: body('invite') });
  let kind = 'invite';
  if (!r.ok) {
    const msg = JSON.stringify(r.data || '').toLowerCase();
    if (/registered|already|exist/.test(msg)) {
      r = await admin('/auth/v1/admin/generate_link', { method: 'POST', body: body('magiclink') });
      kind = 'magiclink';
    }
  }
  if (!r.ok) return { error: (r.data && (r.data.msg || r.data.error_description || r.data.message)) || ('status ' + r.status) };
  const link = r.data && (r.data.action_link || (r.data.properties && r.data.properties.action_link));
  return link ? { link, kind } : { error: 'no_link' };
}

function resultFor(kind, routed, sent) {
  if (!sent) return routed.action === 'skip' ? 'dry_run' : 'send_failed';
  if (routed.action === 'redirect') return 'redirected';
  if (kind === 'magiclink') return 'magiclink_sent';
  if (kind === 'recovery') return 'recovery_sent';
  return 'invite_sent';
}

async function lastSent(email) {
  const r = await rpc('rb_claim_last', { p_email: email });
  const d = r.ok ? r.data : null;
  if (!d || !d.ok) return { last_sent_at: null };
  return { last_sent_at: d.last_sent_at || null, last_result: d.result || null, last_reason: d.reason || null };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };
  const KEY = process.env.RESEND_API_KEY, FROM = process.env.EMAIL_FROM;
  const LIVE = process.env.EMAILS_LIVE === 'true';
  const CLAIM = (process.env.CLIENT_CLAIM_EMAILS_LIVE || '').trim();
  const TEST_TO = (process.env.EMAIL_TEST_TO || '').trim();
  let p; try { p = JSON.parse(event.body || '{}'); } catch { return { statusCode: 400, body: 'Bad JSON' }; }
  if (p.probe) {
    return { statusCode: 200, body: JSON.stringify({
      configured: !!(SB && SRV && KEY && FROM),
      live: LIVE,
      claimLive: CLAIM || null,
      sdBulkLive: process.env.SD_BULK_ACTIVATION_EMAILS_LIVE === 'true',
      testTo: TEST_TO || null
    }) };
  }

  const gate = await requireAuth(event, { staff: true });
  if (!gate.ok) return { statusCode: gate.status, body: gate.body };
  if (!SB || !SRV) return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'supabase_not_configured' }) };
  if (!KEY || !FROM) return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'email_not_configured' }) };

  const redirectTo = claimRedirectTo(event, process.env);

  async function inspect(email) {
    const r = await rpc('rb_claim_inspect', { p_email: email, p_ip_hash: '', p_skip_limit: true });
    return (r.ok && r.data) || {};
  }

  async function inviteOne(email, useClaimGate) {
    email = String(email || '').trim().toLowerCase();
    if (!email) return { email, ok: false, reason: 'no_email' };
    const info = await inspect(email);
    const region = info.region || null;
    const hasClient = !!info.has_client, hasAuth = !!info.has_auth;
    const held = await claimRegionCheck(email, process.env);
    if (!held.allow) {
      claimLogHold('client-invite', held, email);
      await rpc('rb_claim_log', { p_email: email, p_ip_hash: '', p_reason: 'staff', p_result: 'dry_run', p_region: held.region || region, p_has_client: hasClient, p_has_auth: hasAuth });
      return { email, ok: true, sent: false, reason: 'held' };
    }
    const g = await genLink(email, redirectTo);
    if (g.error) {
      await rpc('rb_claim_log', { p_email: email, p_ip_hash: '', p_reason: 'staff', p_result: 'error', p_region: region, p_has_client: hasClient, p_has_auth: hasAuth });
      return { email, ok: false, reason: g.error };
    }
    const routed = useClaimGate
      ? claimRoute(email, region, process.env)
      : (LIVE ? { action: 'send', to: email, note: 'emails-live' } : (TEST_TO ? { action: 'redirect', to: TEST_TO, note: 'test-redirect' } : { action: 'skip', to: null, note: 'dry_run' }));
    if (routed.action === 'skip') {
      await rpc('rb_claim_log', { p_email: email, p_ip_hash: '', p_reason: 'staff', p_result: 'dry_run', p_region: region, p_has_client: hasClient, p_has_auth: hasAuth });
      return { email, ok: true, sent: false, reason: 'dry_run', region };
    }
    const subjectBase = claimSubject(g.kind);
    const subject = routed.action === 'redirect' ? ('[TEST → ' + email + '] ' + subjectBase) : subjectBase;
    const s = await claimSendEmail(routed.to, subject, claimEmailHtml(g.link, g.kind), KEY, FROM);
    const result = resultFor(g.kind, routed, !!s.sent);
    await rpc('rb_claim_log', { p_email: email, p_ip_hash: '', p_reason: 'staff', p_result: result, p_region: region, p_has_client: hasClient, p_has_auth: hasAuth });
    return { email, ok: s.sent || result === 'dry_run', sent: !!s.sent, reason: s.sent ? (routed.action === 'redirect' ? 'redirected' : null) : (s.reason || result), region, kind: g.kind };
  }

  if (p.mode === 'status') {
    const email = String(p.email || '').trim().toLowerCase();
    if (!email) return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'no_email' }) };
    const last = await lastSent(email);
    return { statusCode: 200, body: JSON.stringify({ ok: true, email, ...last, claimLive: CLAIM || null, live: LIVE, testTo: TEST_TO || null }) };
  }

  if (p.mode === 'single') {
    const r = await inviteOne(p.email, true); // CLIENT_CLAIM_EMAILS_LIVE (or EMAILS_LIVE)
    const last = await lastSent(String(p.email || '').trim().toLowerCase());
    return { statusCode: 200, body: JSON.stringify({ ok: r.ok, ...r, ...last, live: LIVE, claimLive: CLAIM || null, testTo: TEST_TO || null }) };
  }

  if (p.mode === 'all') {
    const offset = Math.max(0, Number(p.offset) || 0);
    const limit = Math.min(100, Math.max(1, Number(p.limit) || 100));
    const q = `/rest/v1/clients?select=email,parent_id&email=not.is.null&parent_id=is.null&order=email&offset=${offset}&limit=${limit}`;
    const r = await admin(q);
    const rows = Array.isArray(r.data) ? r.data : [];
    let sent = 0, dry = 0, failed = 0, held = 0; const errors = [];
    const seen = new Set();
    for (const row of rows) {
      const em = String(row.email || '').trim().toLowerCase();
      if (!em || seen.has(em)) continue; seen.add(em);
      const res = await inviteOne(em, false); // EMAILS_LIVE only (mass send)
      if (res.sent) sent++; else if (res.reason === 'held') held++; else if (res.reason === 'dry_run') dry++; else { failed++; if (errors.length < 10) errors.push({ email: em, reason: res.reason }); }
    }
    const done = rows.length < limit;
    return { statusCode: 200, body: JSON.stringify({ ok: true, processed: rows.length, sent, dry_run: dry, held, failed, errors, nextOffset: done ? null : offset + limit, live: LIVE, claimLive: CLAIM || null }) };
  }


  if (p.mode === 'bulk') {
    if (String(p.region || '').toLowerCase() !== 'sd') {
      return { statusCode: 400, body: JSON.stringify({ ok: false, error: "bulk region must be 'sd'" }) };
    }
    const flag = process.env.SD_BULK_ACTIVATION_EMAILS_LIVE === 'true';
    const confirmed = p.confirm === SD_BULK_CONFIRM;
    const wantReal = flag && confirmed && p.dry_run !== true;
    const listed = await rpc('rb_sd_bulk_recipients', {});
    const all = Array.isArray(listed.data) ? listed.data : [];
    if (!listed.ok) {
      return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'recipients_rpc_failed', status: listed.status }) };
    }
    const remaining = [];
    let already = 0;
    for (const row of all) {
      const em = String(row.email || '').trim().toLowerCase();
      if (!em) continue;
      const last = await lastSent(em);
      const delivered = !!(last.last_sent_at && /^(invite_sent|magiclink_sent|recovery_sent)$/.test(last.last_result || ''));
      if (delivered) already++;
      else remaining.push(row);
    }

    const previewUrl = 'https://booking.refinesoccer.com/#client';
    const STAFF_PREVIEW_ALLOW = new Set(['christian@refinesoccer.com', 'kaden@refinesoccer.com']);
    async function sendPreview(to) {
      const rcpt = String(to || TEST_TO || '').trim().toLowerCase();
      if (!rcpt) return { sent: false, reason: 'no_test_to', to: null };
      const testTo = (TEST_TO || '').trim().toLowerCase();
      if (rcpt !== testTo && !STAFF_PREVIEW_ALLOW.has(rcpt)) {
        return { sent: false, reason: 'preview_to_not_allowed', to: rcpt };
      }
      const subject = '[PREVIEW — SD bulk activation] ' + claimSubject('invite');
      const s = await claimSendEmail(rcpt, subject, claimEmailHtml(previewUrl, 'invite'), KEY, FROM);
      return { sent: !!s.sent, reason: s.reason || null, id: s.id || null, to: rcpt };
    }

    // Dry run: no generate_link (that would create auth users). Claim/EMAILS_LIVE flags are ignored.
    if (!wantReal) {
      let preview = null;
      if (p.send_preview) preview = await sendPreview(p.preview_to);
      const reason = !flag ? 'flag_off' : (!confirmed ? 'confirm_required' : 'dry_run');
      return { statusCode: 200, body: JSON.stringify({
        ok: true,
        dry_run: true,
        reason,
        region: 'sd',
        recipients: remaining.length,
        already_sent: already,
        listed: all.length,
        flag,
        confirm_ok: confirmed,
        testTo: TEST_TO || null,
        preview_to: preview && preview.to || null,
        preview_sent: !!(preview && preview.sent),
        preview_id: preview && preview.id || null,
        preview_reason: preview && preview.reason || null,
        sample: remaining.slice(0, 10).map((r) => r.email)
      }) };
    }

    const offset = Math.max(0, Number(p.offset) || 0);
    const limit = Math.min(SD_BULK_PAGE, Math.max(1, Number(p.limit) || SD_BULK_PAGE));
    const page = remaining.slice(offset, offset + limit);
    const redirectTo = claimRedirectTo(event, process.env);
    let sent = 0, failed = 0, held = 0; const errors = [];
    for (const row of page) {
      const em = String(row.email || '').trim().toLowerCase();
      const hc = await claimRegionCheck(em, process.env);
      if (!hc.allow) {   // SD list row whose family also has KC rows, or lookup failed: never send
        held++; claimLogHold('client-invite:sd_bulk', hc, em);
        await rpc('rb_claim_log', { p_email: em, p_ip_hash: '', p_reason: 'sd_bulk', p_result: 'dry_run', p_region: hc.region || null, p_has_client: true, p_has_auth: false });
        continue;
      }
      const g = await genLink(em, redirectTo);
      if (g.error) {
        failed++; if (errors.length < 10) errors.push({ email: em, reason: g.error });
        await rpc('rb_claim_log', { p_email: em, p_ip_hash: '', p_reason: 'sd_bulk', p_result: 'error', p_region: 'SD', p_has_client: true, p_has_auth: false });
        await sleep(SD_BULK_GAP_MS);
        continue;
      }
      const subject = claimSubject(g.kind);
      const s = await claimSendEmail(em, subject, claimEmailHtml(g.link, g.kind), KEY, FROM);
      const result = s.sent ? (g.kind === 'magiclink' ? 'magiclink_sent' : 'invite_sent') : 'send_failed';
      await rpc('rb_claim_log', { p_email: em, p_ip_hash: '', p_reason: 'sd_bulk', p_result: result, p_region: 'SD', p_has_client: true, p_has_auth: false });
      if (s.sent) sent++; else { failed++; if (errors.length < 10) errors.push({ email: em, reason: s.reason || 'send_failed' }); }
      await sleep(SD_BULK_GAP_MS);
    }
    const next = offset + page.length;
    const done = next >= remaining.length;
    return { statusCode: 200, body: JSON.stringify({
      ok: true,
      dry_run: false,
      region: 'sd',
      processed: page.length,
      sent,
      held,
      failed,
      errors,
      already_sent: already,
      remaining: remaining.length,
      nextOffset: done ? null : next,
      flag: true,
      confirm_ok: true
    }) };
  }

  return { statusCode: 400, body: JSON.stringify({ error: 'mode must be single, status, all, or bulk' }) };
};
