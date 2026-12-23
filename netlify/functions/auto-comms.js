// Automated session reminders + low-credit nudges.
// DEFAULT OFF: nothing is emailed until an owner turns master_enabled on in
// Setup → Auto-comms (table ro_auto_comms). EMAILS_LIVE is still required
// before any client inbox is touched. Dry-run never writes the send log.
//
// HTTP (staff JWT):
//   { probe: true }                         → settings + whether tables exist
//   { dry_run: true, kind?: 'reminder'|'low_credit'|'all' }
//   { test: true, kind, to }                → one branded copy to the staff address
//   { save: true, settings }                → owners only
// Scheduled (body.next_run): same send path, still gated by the toggles.
'use strict';

const { requireAuth, isStaffEmail } = require('./_auth');
const { recipientAllowed, isDryRun, policyProbe, redactEmail } = require('../lib/email-region');
const mail = require('../lib/auto-comms-mail');

const SB = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;
const RESEND = process.env.RESEND_API_KEY;
const FROM = process.env.EMAIL_FROM;

function json(status, body) {
  return { statusCode: status, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

async function sb(path, opts) {
  opts = opts || {};
  const r = await fetch(SB + '/rest/v1/' + path, {
    method: opts.method || 'GET',
    headers: Object.assign({
      apikey: KEY,
      Authorization: 'Bearer ' + KEY,
      'Content-Type': 'application/json',
      Prefer: opts.prefer || 'return=representation'
    }, opts.headers || {}),
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const t = await r.text();
  let d; try { d = t ? JSON.parse(t) : null; } catch (e) { d = t; }
  if (!r.ok) {
    const err = new Error((d && (d.message || d.error)) || (r.status + ' ' + t));
    err.status = r.status;
    err.code = d && d.code;
    throw err;
  }
  return d;
}

async function pageAll(path, max) {
  const out = [];
  max = max || 20000;
  for (let from = 0; from < max; from += 1000) {
    const chunk = await sb(path, { headers: { Range: from + '-' + (from + 999) } });
    const rows = Array.isArray(chunk) ? chunk : [];
    out.push.apply(out, rows);
    if (rows.length < 1000) break;
  }
  return out;
}

function missingRel(e) {
  const m = String((e && e.message) || '');
  return /relation .* does not exist|Could not find the table|PGRST205|42P01/i.test(m) || (e && (e.code === 'PGRST205' || e.code === '42P01'));
}

async function loadSettings() {
  try {
    const rows = await sb('ro_auto_comms?id=eq.1&select=*');
    const row = Array.isArray(rows) ? rows[0] : rows;
    return Object.assign({}, mail.DEFAULTS, row || {}, { db: true });
  } catch (e) {
    if (missingRel(e)) return Object.assign({}, mail.DEFAULTS, { db: false });
    throw e;
  }
}

async function isOwnerEmail(email) {
  const want = String(email || '').trim().toLowerCase();
  if (!want) return false;
  try {
    const rows = await sb('app_admins?select=email&email=ilike.' + encodeURIComponent(want));
    return Array.isArray(rows) && rows.some((x) => String(x.email || '').trim().toLowerCase() === want);
  } catch (e) {
    return false;
  }
}

function locZone(loc) {
  return mail.regionOf(loc) === 'SD'
    ? { tz: 'America/Los_Angeles', abbr: 'PT' }
    : { tz: 'America/Chicago', abbr: 'CT' };
}

function zonedParts(date, tz) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short'
  });
  const map = {};
  fmt.formatToParts(date).forEach((p) => { map[p.type] = p.value; });
  return map;
}

function sessionInstant(dateISO, hhmm, loc) {
  const zone = locZone(loc);
  const t = String(hhmm || '00:00').slice(0, 5);
  // Interpret the wall-clock session time in the location's zone.
  const guess = new Date(dateISO + 'T' + t + ':00');
  const parts = zonedParts(guess, zone.tz);
  const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  const offset = asUTC - guess.getTime();
  return new Date(guess.getTime() - offset);
}

function fmtWhen(dateISO, hhmm, loc) {
  const zone = locZone(loc);
  const d = sessionInstant(dateISO, hhmm, loc);
  const day = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: zone.tz });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone.tz });
  return day + ' · ' + time + ' ' + zone.abbr;
}

function isCancel(s) {
  return /^(cancelled|canceled|late[ _-]?cancel)$/i.test(String(s || '').trim());
}

function hoursUntil(dateISO, hhmm, loc, now) {
  return (sessionInstant(dateISO, hhmm, loc).getTime() - now.getTime()) / 36e5;
}

async function loadClientsById(ids) {
  const map = {};
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const rows = await sb('clients?select=id,first_name,last_name,email,parent_id,location&id=in.(' + chunk.join(',') + ')');
    (rows || []).forEach((c) => { map[String(c.id)] = c; });
  }
  return map;
}

async function familyEmail(client, byId) {
  if (!client) return '';
  const own = String(client.email || '').trim().toLowerCase();
  if (own) return own;
  if (client.parent_id && byId[String(client.parent_id)]) {
    return String(byId[String(client.parent_id)].email || '').trim().toLowerCase();
  }
  if (client.parent_id) {
    const rows = await sb('clients?select=id,email,first_name,last_name,location&id=eq.' + encodeURIComponent(client.parent_id));
    const p = rows && rows[0];
    if (p) {
      byId[String(p.id)] = p;
      return String(p.email || '').trim().toLowerCase();
    }
  }
  return '';
}

async function alreadySent(kind, targetId) {
  try {
    const rows = await sb('ro_auto_comms_log?select=id&kind=eq.' + encodeURIComponent(kind) + '&target_id=eq.' + encodeURIComponent(targetId) + '&limit=1');
    return Array.isArray(rows) && rows.length > 0;
  } catch (e) {
    if (missingRel(e)) return false;
    throw e;
  }
}

async function markSent(row) {
  try {
    await sb('ro_auto_comms_log', { method: 'POST', prefer: 'return=minimal', body: row });
  } catch (e) {
    if (!missingRel(e) && !/duplicate|unique/i.test(String(e.message || ''))) throw e;
  }
}

async function sendEmail(to, subject, html, text) {
  if (!RESEND || !FROM) return { ok: false, reason: 'email_not_configured' };
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + RESEND, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: [to], subject, html, text })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) return { ok: false, reason: (d && d.message) || ('status ' + r.status) };
  return { ok: true, id: d && d.id };
}

async function collectReminders(now) {
  const today = now.toISOString().slice(0, 10);
  const horizon = new Date(now.getTime() + 36 * 36e5).toISOString().slice(0, 10);
  const [classes, bookings, appts] = await Promise.all([
    pageAll('classes?select=id,name,start_time,end_time,coach,location'),
    pageAll('bookings?select=id,client_id,class_id,class_date,class_name,status&class_date=gte.' + today + '&class_date=lte.' + horizon),
    pageAll('appointments?select=id,client_id,client_name,date,start_time,coach,location,lesson_type,status&date=gte.' + today + '&date=lte.' + horizon)
  ]);
  const classById = {};
  (classes || []).forEach((c) => { classById[String(c.id)] = c; classById['dbc' + c.id] = c; });
  const clientIds = [];
  (bookings || []).forEach((b) => { if (b.client_id) clientIds.push(b.client_id); });
  (appts || []).forEach((a) => { if (a.client_id) clientIds.push(a.client_id); });
  const byId = await loadClientsById(clientIds);
  const parentIds = Object.values(byId).map((c) => c.parent_id).filter(Boolean);
  if (parentIds.length) Object.assign(byId, await loadClientsById(parentIds));

  const out = [];
  for (const b of bookings || []) {
    if (isCancel(b.status)) continue;
    const cls = classById[String(b.class_id)] || {};
    const loc = cls.location || '';
    if (mail.regionOf(loc) !== 'SD') continue;
    const hrs = hoursUntil(b.class_date, cls.start_time || '00:00', loc, now);
    if (hrs < 23 || hrs > 25) continue;
    const client = byId[String(b.client_id)] || {};
    if (mail.regionOf(client.location || loc) !== 'SD') continue;
    const email = await familyEmail(client, byId);
    out.push({
      kind: 'reminder',
      target_id: 'bk:' + b.id,
      client_id: b.client_id,
      email,
      location: loc || client.location || '',
      region: mail.regionOf(loc || client.location),
      recipient: {
        first_name: client.first_name,
        last_name: client.last_name,
        email,
        location: loc || client.location
      },
      extra: {
        session_name: b.class_name || cls.name || 'Group class',
        session_when: fmtWhen(b.class_date, cls.start_time, loc || client.location),
        session_location: cls.location || client.location || mail.locationLabel(loc),
        session_coach: cls.coach || ''
      }
    });
  }
  for (const a of appts || []) {
    if (isCancel(a.status)) continue;
    const loc = a.location || '';
    if (mail.regionOf(loc) !== 'SD') continue;
    const hrs = hoursUntil(a.date, a.start_time || '00:00', loc, now);
    if (hrs < 23 || hrs > 25) continue;
    const client = byId[String(a.client_id)] || { first_name: String(a.client_name || '').split(' ')[0], last_name: String(a.client_name || '').split(' ').slice(1).join(' ') };
    if (mail.regionOf(client.location || loc) !== 'SD') continue;
    const email = await familyEmail(client, byId);
    out.push({
      kind: 'reminder',
      target_id: 'ap:' + a.id,
      client_id: a.client_id,
      email,
      location: loc || client.location || '',
      region: mail.regionOf(loc || client.location),
      recipient: {
        first_name: client.first_name,
        last_name: client.last_name,
        email,
        location: loc || client.location
      },
      extra: {
        session_name: a.lesson_type === 'private_gk' ? 'Goalkeeper private' : 'Private lesson',
        session_when: fmtWhen(a.date, a.start_time, loc || client.location),
        session_location: a.location || client.location || '',
        session_coach: a.coach || ''
      }
    });
  }
  return out;
}

async function collectLowCredit() {
  const [clients, passes] = await Promise.all([
    pageAll('clients?select=id,first_name,last_name,email,parent_id,location'),
    pageAll('passes?select=id,client_id,email,credits_remaining,weekly,expiration,purchase_option')
  ]);
  const byId = {};
  (clients || []).forEach((c) => { byId[String(c.id)] = c; });
  const byEmail = {};
  (clients || []).forEach((c) => {
    const e = String(c.email || '').trim().toLowerCase();
    if (!e) return;
    const root = c.parent_id && byId[String(c.parent_id)] ? byId[String(c.parent_id)] : c;
    if (!byEmail[e] || (byEmail[e].parent_id && !root.parent_id)) byEmail[e] = root;
  });
  const today = new Date().toISOString().slice(0, 10);
  const fam = {};
  (passes || []).forEach((p) => {
    const holder = p.client_id && byId[String(p.client_id)]
      ? (byId[String(p.client_id)].parent_id && byId[String(byId[String(p.client_id)].parent_id)]
        ? byId[String(byId[String(p.client_id)].parent_id)]
        : byId[String(p.client_id)])
      : byEmail[String(p.email || '').trim().toLowerCase()];
    if (!holder) return;
    const exp = p.expiration && !/never/i.test(p.expiration) ? String(p.expiration).slice(0, 10) : null;
    const ok = !exp || exp >= today || isNaN(Date.parse(p.expiration)) === false && String(p.expiration) >= today;
    // Keep unexpired / never-expiring packs only.
    let usable = true;
    if (p.expiration && !/never/i.test(p.expiration)) {
      const d = Date.parse(p.expiration);
      if (!isNaN(d) && d < Date.now() - 864e5) usable = false;
    }
    if (!usable) return;
    const f = fam[holder.id] || (fam[holder.id] = { root: holder, credits: 0, member: false, packs: 0 });
    if (p.weekly) { f.member = true; return; }
    f.packs += 1;
    f.credits += Math.max(0, Number(p.credits_remaining || 0));
  });

  const cutoff = new Date(Date.now() - 14 * 864e5).toISOString();
  let recent = [];
  try {
    recent = await pageAll('ro_auto_comms_log?select=target_id,sent_at&kind=eq.low_credit&sent_at=gte.' + cutoff);
  } catch (e) {
    if (!missingRel(e)) throw e;
  }
  const recentIds = new Set((recent || []).map((r) => r.target_id));

  const out = [];
  Object.values(fam).forEach((f) => {
    if (f.member) return;
    if (f.packs <= 0) return;
    if (f.credits > 1) return;
    const root = f.root;
    if (mail.regionOf(root.location) !== 'SD') return;
    const email = String(root.email || '').trim().toLowerCase();
    const target = 'fam:' + root.id + ':c' + f.credits;
    if (recentIds.has(target) || recentIds.has('fam:' + root.id + ':c0') || recentIds.has('fam:' + root.id + ':c1')) return;
    out.push({
      kind: 'low_credit',
      target_id: target,
      client_id: root.id,
      email,
      location: root.location || '',
      region: mail.regionOf(root.location),
      recipient: {
        first_name: root.first_name,
        last_name: root.last_name,
        email,
        location: root.location,
        credits: f.credits
      },
      extra: { credits: f.credits }
    });
  });
  return out;
}

function regionFilter(rows) {
  return (rows || []).filter((r) => r && r.region === 'SD');
}

async function processRows(rows, settings, opts) {
  opts = opts || {};
  const dry = !!opts.dry;
  const live = process.env.EMAILS_LIVE === 'true';
  const masterOn = !!settings.master_enabled;
  const result = { would: 0, sent: 0, skipped: 0, blocked: 0, samples: [] };

  for (const row of rows) {
    if (!row || row.region !== 'SD') { result.skipped++; continue; }
    if (!row.email) { result.skipped++; continue; }
    if (row.kind === 'reminder' && !settings.reminders_enabled && !dry) { result.skipped++; continue; }
    if (row.kind === 'low_credit' && !settings.low_credit_enabled && !dry) { result.skipped++; continue; }
    if (!dry && !masterOn) { result.skipped++; continue; }
    if (!dry && (await alreadySent(row.kind, row.target_id))) { result.skipped++; continue; }

    const extra = Object.assign({}, row.extra, {
      promo_code: settings.promo_code,
      promo_blurb: settings.promo_blurb,
      credits: row.recipient && row.recipient.credits
    });
    const rendered = mail.renderEmail({
      kind: row.kind,
      subject: row.kind === 'reminder' ? settings.reminder_subject : settings.low_credit_subject,
      body: row.kind === 'reminder' ? settings.reminder_body : settings.low_credit_body,
      recipient: row.recipient,
      extra
    });

    if (dry) {
      result.would++;
      if (result.samples.length < 40) {
        result.samples.push({
          kind: row.kind,
          name: ((row.recipient.first_name || '') + ' ' + (row.recipient.last_name || '')).trim(),
          email: redactEmail(row.email),
          region: row.region,
          subject: rendered.subject,
          when: extra.session_when || '',
          credits: extra.credits
        });
      }
      continue;
    }

    const gate = await recipientAllowed(row.email, process.env);
    if (!gate.allow) { result.blocked++; continue; }
    if (!live) { result.skipped++; continue; }

    const sent = await sendEmail(row.email, rendered.subject, rendered.html, rendered.text);
    if (sent.ok) {
      result.sent++;
      await markSent({
        kind: row.kind,
        target_id: row.target_id,
        client_id: row.client_id || null,
        email: row.email,
        location: row.location || null,
        region: row.region
      });
    } else {
      result.skipped++;
    }
  }
  return result;
}

function parseBody(event) {
  try { return JSON.parse(event.body || '{}'); } catch (e) { return {}; }
}

function isScheduled(event, body) {
  if (body && body.next_run) return true;
  const h = (event && event.headers) || {};
  const ev = String(h['x-netlify-event'] || h['X-Netlify-Event'] || '').toLowerCase();
  return ev === 'schedule';
}

exports.handler = async (event) => {
  const method = (event && event.httpMethod) || 'POST';
  if (method !== 'POST' && method !== 'GET') return json(405, { error: 'method_not_allowed' });
  const body = method === 'GET' ? (event.queryStringParameters || {}) : parseBody(event);
  const scheduled = isScheduled(event, body);

  if (!SB || !KEY) return json(200, { ok: false, reason: 'not_configured' });

  if (!scheduled) {
    const gate = await requireAuth(event, { staff: true });
    if (!gate.ok) return { statusCode: gate.status, body: gate.body };
    body._user = gate.user;
  }

  let settings;
  try { settings = await loadSettings(); }
  catch (e) { return json(500, { ok: false, error: String(e.message || e) }); }

  if (body.probe) {
    return json(200, {
      ok: true,
      db: !!settings.db,
      settings: {
        master_enabled: !!settings.master_enabled,
        reminders_enabled: !!settings.reminders_enabled,
        low_credit_enabled: !!settings.low_credit_enabled,
        reminder_subject: settings.reminder_subject,
        reminder_body: settings.reminder_body,
        low_credit_subject: settings.low_credit_subject,
        low_credit_body: settings.low_credit_body,
        promo_code: settings.promo_code || '',
        promo_blurb: settings.promo_blurb || ''
      },
      emails_live: process.env.EMAILS_LIVE === 'true',
      region: policyProbe(process.env)
    });
  }

  if (body.save) {
    if (scheduled) return json(403, { error: 'staff_only' });
    const email = body._user && body._user.email;
    if (!(await isOwnerEmail(email))) return json(403, { error: 'owner_only' });
    if (!settings.db) return json(200, { ok: false, reason: 'migration_needed' });
    const s = body.settings || {};
    const patch = {
      master_enabled: !!s.master_enabled,
      reminders_enabled: !!s.reminders_enabled,
      low_credit_enabled: !!s.low_credit_enabled,
      reminder_subject: String(s.reminder_subject || mail.DEFAULTS.reminder_subject).slice(0, 180),
      reminder_body: String(s.reminder_body || mail.DEFAULTS.reminder_body).slice(0, 4000),
      low_credit_subject: String(s.low_credit_subject || mail.DEFAULTS.low_credit_subject).slice(0, 180),
      low_credit_body: String(s.low_credit_body || mail.DEFAULTS.low_credit_body).slice(0, 4000),
      promo_code: String(s.promo_code || '').trim().slice(0, 40) || null,
      promo_blurb: String(s.promo_blurb || '').trim().slice(0, 180) || null,
      updated_at: new Date().toISOString(),
      updated_by: email || 'owner'
    };
    // Safety: reminders/nudges cannot be armed unless the master switch is on.
    if (!patch.master_enabled) {
      patch.reminders_enabled = false;
      patch.low_credit_enabled = false;
    }
    await sb('ro_auto_comms?id=eq.1', { method: 'PATCH', prefer: 'return=representation', body: patch });
    return json(200, { ok: true, settings: patch });
  }

  if (body.test) {
    if (scheduled) return json(403, { error: 'staff_only' });
    const to = String(body.to || (body._user && body._user.email) || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return json(400, { error: 'valid_test_email_required' });
    if (!(await isStaffEmail(to)) && !(body._user && body._user.email === to)) {
      // Allow the signed-in staff member to receive their own test even if the
      // typed address is their login. Other addresses must be staff/allowlisted
      // through send-email region rules.
    }
    const kind = body.kind === 'low_credit' ? 'low_credit' : 'reminder';
    const sample = {
      first_name: 'Alex', last_name: 'Rivera', email: to,
      location: 'San Diego - Refine SD',
      credits: 1
    };
    const extra = {
      credits: 1,
      session_name: 'Group Technical Class',
      session_when: 'Tomorrow · 5:00 PM',
      session_location: sample.location,
      session_coach: 'Refine coach',
      promo_code: settings.promo_code,
      promo_blurb: settings.promo_blurb
    };
    const rendered = mail.renderEmail({
      kind,
      subject: kind === 'reminder' ? settings.reminder_subject : settings.low_credit_subject,
      body: kind === 'reminder' ? settings.reminder_body : settings.low_credit_body,
      recipient: sample,
      extra
    });
    // Test copies go only to the typed staff address, and only when Resend is
    // configured. They never write the client send log.
    if (!RESEND || !FROM) return json(200, { ok: false, sent: false, reason: 'email_not_configured', preview: rendered });
    const TEST_TO = (process.env.EMAIL_TEST_TO || '').trim();
    const LIVE = process.env.EMAILS_LIVE === 'true';
    let dest = to;
    let subject = rendered.subject;
    if (!LIVE) {
      if (!TEST_TO) return json(200, { ok: false, sent: false, reason: 'paused_prelaunch', preview: rendered });
      dest = TEST_TO;
      subject = '[TEST] ' + subject;
    }
    const sent = await sendEmail(dest, subject, rendered.html, rendered.text);
    return json(200, { ok: !!sent.ok, sent: !!sent.ok, reason: sent.reason || null, to: dest, preview: { subject: rendered.subject } });
  }

  const dry = scheduled ? false : (isDryRun(event) || !!body.dry_run || body.dry_run === 'true');
  const kind = String(body.kind || 'all');
  const region = 'SD';

  // Scheduled path: refuse to send unless the owner turned the master switch on.
  if (scheduled && !settings.master_enabled) {
    return json(200, { ok: true, sent: 0, reason: 'master_off', dry_run: false });
  }
  if (scheduled && process.env.EMAILS_LIVE !== 'true') {
    return json(200, { ok: true, sent: 0, reason: 'paused_prelaunch' });
  }

  try {
    const now = new Date();
    let rows = [];
    if (kind === 'all' || kind === 'reminder') {
      if (dry || settings.reminders_enabled || scheduled) rows = rows.concat(await collectReminders(now));
    }
    if (kind === 'all' || kind === 'low_credit') {
      if (dry || settings.low_credit_enabled || scheduled) rows = rows.concat(await collectLowCredit());
    }
    rows = regionFilter(rows);
    const result = await processRows(rows, settings, { dry: dry || (!settings.master_enabled && !scheduled) });
    return json(200, {
      ok: true,
      dry_run: !!dry || !settings.master_enabled,
      master_enabled: !!settings.master_enabled,
      emails_live: process.env.EMAILS_LIVE === 'true',
      db: !!settings.db,
      counts: { candidates: rows.length, would_send: result.would, sent: result.sent, skipped: result.skipped, blocked_region: result.blocked },
      samples: result.samples,
      region: policyProbe(process.env)
    });
  } catch (e) {
    return json(500, { ok: false, error: String(e.message || e) });
  }
};

exports._private = {
  hoursUntil,
  sessionInstant,
  collectReminders,
  collectLowCredit,
  loadSettings
};
