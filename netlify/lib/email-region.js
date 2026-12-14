// Shared parent-email region rule (Nov 30 2026).
// Behavioral mirror of Booking System claimRegionCheck in
// refine-booking/client-receipts/site/netlify/functions/_claim-mail.js
// (md5 62cddcacf1a10f4fcaf9be83e1b2f2da). Do not fork the rule.
//
// Order of checks:
//   1. Invalid email → block (bad_email)
//   2. Allowlist (christian@ and kaden@refinesoccer.com, EMAIL_TEST_TO, EMAIL_ALLOWLIST) → allow
//   3. Missing Supabase URL or key (or fetch) → block (lookup_unavailable)
//   4. Look up clients with email ilike, keep only exact trimmed-lowercase matches
//      (200 or more candidate rows → block lookup_ambiguous). Add holders (parent_id)
//      and all linked players, siblings included.
//   5. Region per row: /(san diego|refine sd|\bSD\b)/i is SD, other non-blank is KC,
//      blank is unknown (null). Same matcher as public.rb_region() for non-blank values.
//   6. Any KC row → block (kc_family). No SD row → block (no_sd_client).
//      Any lookup error → block (lookup_error). Otherwise send (sd_family).
//
// EMAIL_ALLOWED_REGIONS is not used; the allowlist and SD-only rule above are the policy.
// No env change is required. Preview only — do not publish until Christian says yes,
// and tell Booking first so neither deploy overwrites the other's functions.
'use strict';

// KC email pilot (staged Dec 7 2026): the only change to the region rule. See lib/email-pilot.js; fails closed.
const { pilotHit, pilotEmails } = require('./email-pilot');
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const CLAIM_EMAIL_RE = EMAIL_RE;
const CLAIM_SD_RE = /(san diego|refine sd|\bSD\b)/i;
const CLAIM_STAFF_ALLOW = ['christian@refinesoccer.com', 'kaden@refinesoccer.com'];

function normEmail(s) {
  return String(s || '').trim().toLowerCase();
}
function splitAddrs(v) {
  return String(v || '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => CLAIM_EMAIL_RE.test(x));
}

// Same as Booking System claimRegionOf.
function claimRegionOf(location) {
  const s = String(location == null ? '' : location).trim();
  if (!s) return null;
  return CLAIM_SD_RE.test(s) ? 'SD' : 'KC';
}
const regionFromLocation = claimRegionOf;

function claimAllowlist(env) {
  const out = new Set(CLAIM_STAFF_ALLOW);
  for (const v of [env && env.EMAIL_TEST_TO, env && env.EMAIL_ALLOWLIST]) {
    String(v || '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => CLAIM_EMAIL_RE.test(x)).forEach((x) => out.add(x));
  }
  return out;
}

// Exact mirror of Booking System claimRegionCheck(email, env, fetchImpl).
async function claimRegionCheck(email, env, fetchImpl) {
  const em = String(email || '').trim().toLowerCase();
  if (!CLAIM_EMAIL_RE.test(em)) return { allow: false, reason: 'bad_email', region: null };
  if (claimAllowlist(env).has(em)) return { allow: true, reason: 'allowlisted', region: null };
  const base = env && env.SUPABASE_URL, key = env && (env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY);
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!base || !key || !f) return { allow: false, reason: 'lookup_unavailable', region: null };
  const get = async (q) => {
    const r = await f(base + '/rest/v1/clients?' + q, { headers: { apikey: key, Authorization: 'Bearer ' + key } });
    if (!r || !r.ok) throw new Error('lookup ' + (r && r.status));
    const d = await r.json();
    if (!Array.isArray(d)) throw new Error('lookup shape');
    return d;
  };
  try {
    // Case-insensitive candidate search (wildcards in the address can only widen it, and * lets stray spaces
    // match); the exact trim+lower compare below decides. Too many candidates -> fail closed.
    const cand = await get('select=id,email,location,parent_id&email=ilike.' + encodeURIComponent('*' + em + '*') + '&limit=200');
    if (cand.length >= 200) return { allow: false, reason: 'lookup_ambiguous', region: null };
    const byEmail = cand
      .filter((c) => String(c.email || '').trim().toLowerCase() === em);
    if (!byEmail.length) return { allow: false, reason: 'no_sd_client', region: null };
    const ids = [...new Set(byEmail.map((c) => c.id).filter(Boolean))];
    const parents = [...new Set(byEmail.map((c) => c.parent_id).filter(Boolean))];
    const heads = [...new Set([...ids, ...parents])];   // the email's rows and their holders → all linked players (siblings too)
    const kids = heads.length ? await get('select=id,location&parent_id=in.(' + heads.join(',') + ')') : [];
    const ups = parents.length ? await get('select=id,location&id=in.(' + parents.join(',') + ')') : [];
    const regions = [...byEmail, ...kids, ...ups].map((c) => claimRegionOf(c.location));
    const hasSd = regions.includes('SD'), hasKc = regions.includes('KC');
    if (hasKc) {
      if (await pilotHit(env, { email: em }, f)) return { allow: true, reason: 'kc_pilot', region: hasSd ? 'MIXED' : 'KC' };   // KC pilot list
      return { allow: false, reason: 'kc_family', region: hasSd ? 'MIXED' : 'KC' };
    }
    if (!hasSd) return { allow: false, reason: 'no_sd_client', region: null };
    return { allow: true, reason: 'sd_family', region: 'SD' };
  } catch (e) {
    return { allow: false, reason: 'lookup_error', region: null };
  }
}

const recipientAllowed = claimRegionCheck;

// Staff / coach exception for send-email (and similar staff-UI notices), same idea as
// rb-worker's staffEmails: look up app_admins, app_staff, and coaches. Fail-closed per
// table (a failed or missing read adds no addresses). This is NOT part of claimRegionCheck,
// so activation / reset mail stays on the original allowlist only.
const STAFF_COACH_TABLES = ['app_admins', 'app_staff', 'coaches'];
async function loadStaffCoachAllowlist(env, fetchImpl) {
  const out = new Set();
  const base = env && env.SUPABASE_URL, key = env && (env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY);
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!base || !key || !f) return out;
  for (const t of STAFF_COACH_TABLES) {
    try {
      const r = await f(base + '/rest/v1/' + t + '?select=email', { headers: { apikey: key, Authorization: 'Bearer ' + key } });
      if (!r || !r.ok) continue;
      const d = await r.json();
      if (!Array.isArray(d)) continue;
      d.forEach((x) => {
        const e = String((x && x.email) || '').trim().toLowerCase();
        if (CLAIM_EMAIL_RE.test(e)) out.add(e);
      });
    } catch (e) { /* fail-closed: this table contributes nothing */ }
  }
  return out;
}

// Batched form of claimRegionCheck. Decisions must match calling claimRegionCheck once
// per address. One (paginated) ilike-OR query for all pending emails, then one holders
// query and one players/siblings query. Apply the same per-email 200-candidate cap.
async function claimRegionCheckBatch(emails, env, fetchImpl) {
  const list = Array.isArray(emails) ? emails : [];
  const results = new Array(list.length);
  const envAllow = claimAllowlist(env);
  const base = env && env.SUPABASE_URL, key = env && (env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY);
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const pending = [];
  for (let i = 0; i < list.length; i++) {
    const em = String(list[i] || '').trim().toLowerCase();
    if (!CLAIM_EMAIL_RE.test(em)) { results[i] = { allow: false, reason: 'bad_email', region: null }; continue; }
    if (envAllow.has(em)) { results[i] = { allow: true, reason: 'allowlisted', region: null }; continue; }
    if (!base || !key || !f) { results[i] = { allow: false, reason: 'lookup_unavailable', region: null }; continue; }
    pending.push({ index: i, em });
  }
  if (!pending.length) return results;

  const get = async (q, extraHeaders) => {
    const r = await f(base + '/rest/v1/clients?' + q, { headers: Object.assign({ apikey: key, Authorization: 'Bearer ' + key }, extraHeaders || {}) });
    if (!r || !r.ok) throw new Error('lookup ' + (r && r.status));
    const d = await r.json();
    if (!Array.isArray(d)) throw new Error('lookup shape');
    return d;
  };

  try {
    const uniqueEm = [...new Set(pending.map((p) => p.em))];
    const or = uniqueEm.map((em) => 'email.ilike.' + encodeURIComponent('*' + em + '*')).join(',');
    let cand = [];
    const page = 1000;
    let from = 0;
    for (;;) {
      const chunk = await get('select=id,email,location,parent_id&or=(' + or + ')', { Range: from + '-' + (from + page - 1) });
      cand = cand.concat(chunk);
      if (chunk.length < page) break;
      from += page;
      if (from > 20000) throw new Error('lookup too large');
    }

    const ilikeHits = (em) => cand.filter((c) => String(c.email || '').toLowerCase().includes(em));
    const ambiguous = new Set();
    const byEmailByEm = new Map();
    for (const em of uniqueEm) {
      const hits = ilikeHits(em);
      if (hits.length >= 200) { ambiguous.add(em); continue; }
      byEmailByEm.set(em, hits.filter((c) => String(c.email || '').trim().toLowerCase() === em));
    }

    const allByEmail = [];
    for (const em of uniqueEm) {
      if (!ambiguous.has(em)) allByEmail.push.apply(allByEmail, byEmailByEm.get(em) || []);
    }
    const ids = [...new Set(allByEmail.map((c) => c.id).filter(Boolean))];
    const parents = [...new Set(allByEmail.map((c) => c.parent_id).filter(Boolean))];
    const heads = [...new Set(ids.concat(parents))];
    // parent_id is requested so we can partition the bulk result per family; locations are unchanged.
    const kids = heads.length ? await get('select=id,location,parent_id&parent_id=in.(' + heads.join(',') + ')') : [];
    const ups = parents.length ? await get('select=id,location&id=in.(' + parents.join(',') + ')') : [];

    for (let p = 0; p < pending.length; p++) {
      const em = pending[p].em, index = pending[p].index;
      if (ambiguous.has(em)) { results[index] = { allow: false, reason: 'lookup_ambiguous', region: null }; continue; }
      const byEmail = byEmailByEm.get(em) || [];
      if (!byEmail.length) { results[index] = { allow: false, reason: 'no_sd_client', region: null }; continue; }
      const eIds = [...new Set(byEmail.map((c) => c.id).filter(Boolean))];
      const eParents = [...new Set(byEmail.map((c) => c.parent_id).filter(Boolean))];
      const eHeads = new Set(eIds.concat(eParents).map(String));
      const eParentSet = new Set(eParents.map(String));
      const eKids = kids.filter((c) => eHeads.has(String(c.parent_id)));
      const eUps = ups.filter((c) => eParentSet.has(String(c.id)));
      const regions = byEmail.concat(eKids, eUps).map((c) => claimRegionOf(c.location));
      const hasSd = regions.includes('SD'), hasKc = regions.includes('KC');
      if (hasKc) results[index] = { allow: false, reason: 'kc_family', region: hasSd ? 'MIXED' : 'KC' };
      else if (!hasSd) results[index] = { allow: false, reason: 'no_sd_client', region: null };
      else results[index] = { allow: true, reason: 'sd_family', region: 'SD' };
    }
    // KC pilot: one extra call, only for addresses the rule just held as kc_family. pilotEmails never throws (failure = empty set = still held).
    const kcHeld = pending.filter((p) => results[p.index] && results[p.index].reason === 'kc_family');
    if (kcHeld.length) {
      const pilot = await pilotEmails(env, kcHeld.map((p) => p.em), f);
      for (const p of kcHeld) if (pilot.has(p.em)) results[p.index] = { allow: true, reason: 'kc_pilot', region: results[p.index].region };
    }
    return results;
  } catch (e) {
    for (let p = 0; p < pending.length; p++) {
      if (!results[pending[p].index]) results[pending[p].index] = { allow: false, reason: 'lookup_error', region: null };
    }
    return results;
  }
}

function allowedRegionSet() {
  return new Set(['SD']);
}

function decideFromLocations(locations) {
  const regions = (locations || []).map((x) => {
    if (x && typeof x === 'object') return claimRegionOf(x.location);
    return claimRegionOf(x);
  });
  const hasSd = regions.includes('SD'), hasKc = regions.includes('KC');
  if (hasKc) return { allow: false, reason: 'kc_family', region: hasSd ? 'MIXED' : 'KC', hasSD: hasSd, hasKC: hasKc, regions };
  if (!hasSd) return { allow: false, reason: 'no_sd_client', region: null, hasSD: hasSd, hasKC: hasKc, regions };
  return { allow: true, reason: 'sd_family', region: 'SD', hasSD: hasSd, hasKC: hasKc, regions };
}

function isDryRun(event) {
  if (!event) return false;
  const q = event.queryStringParameters || event.query || {};
  if (String(q.dry_run || q.dryRun || '').toLowerCase() === 'true') return true;
  try {
    const p = typeof event.body === 'string' ? JSON.parse(event.body || '{}') : (event.body || {});
    return !!(p && (p.dry_run || p.dryRun));
  } catch (e) {
    return false;
  }
}

function policyProbe() {
  return {
    helper: 'netlify/lib/email-region.js',
    mirrors: 'claimRegionCheck in _claim-mail.js md5 62cddcac',
    allowedRegions: ['SD'],
    rule: 'skip if any KC holder/player or no SD client; allow christian@/kaden@ plus EMAIL_TEST_TO and EMAIL_ALLOWLIST, and KC families on the rb_email_pilot list (reason kc_pilot)',
    unknown: 'no_sd_client',
    reasons: ['bad_email', 'allowlisted', 'staff_or_coach', 'lookup_unavailable', 'lookup_ambiguous', 'no_sd_client', 'kc_family', 'lookup_error', 'sd_family', 'kc_pilot'],
    sendEmailAlsoAllows: 'app_admins, app_staff, and coaches (fail-closed if those tables cannot be read)'
  };
}

function redactEmail(email) {
  const e = normEmail(email);
  const at = e.indexOf('@');
  if (at < 1) return '[redacted]';
  return e.slice(0, 1) + '…' + e.slice(at);
}

async function filterRecipients(emails, env, opts) {
  opts = opts || {};
  const f = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const raw = [...new Set((emails || []).map((e) => String(e || '').trim()).filter(Boolean))];
  const staff = opts.includeStaffCoach ? await loadStaffCoachAllowlist(env, f) : new Set();
  const toLookup = [];
  const preset = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const em = String(raw[i] || '').trim().toLowerCase();
    if (!CLAIM_EMAIL_RE.test(em)) { preset[i] = { allow: false, reason: 'bad_email', region: null }; continue; }
    if (claimAllowlist(env).has(em)) { preset[i] = { allow: true, reason: 'allowlisted', region: null }; continue; }
    if (staff.has(em)) { preset[i] = { allow: true, reason: 'staff_or_coach', region: null }; continue; }
    toLookup.push({ index: i, email: raw[i] });
  }
  const looked = toLookup.length ? await claimRegionCheckBatch(toLookup.map((x) => x.email), env, f) : [];
  for (let j = 0; j < toLookup.length; j++) preset[toLookup[j].index] = looked[j];

  const allowed = [];
  const skipped = [];
  const decisions = [];
  for (let i = 0; i < raw.length; i++) {
    const em = String(raw[i] || '').trim().toLowerCase();
    const d = preset[i] || { allow: false, reason: 'lookup_error', region: null };
    decisions.push(Object.assign({ email: em }, d));
    if (d.allow) allowed.push(em);
    else skipped.push({ email: em, reason: d.reason, region: d.region || null });
  }
  return { allowed, skipped, decisions };
}

// Same region rule for a client id (review-requests): load the row, then if it has
// an email run claimRegionCheck; otherwise expand holder + linked players the same way.
async function clientIdAllowed(clientId, env, fetchImpl) {
  const id = String(clientId || '').trim();
  if (!id) return { allow: false, reason: 'bad_email', region: null };
  const base = env && env.SUPABASE_URL, key = env && (env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY);
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!base || !key || !f) return { allow: false, reason: 'lookup_unavailable', region: null };
  const get = async (q) => {
    const r = await f(base + '/rest/v1/clients?' + q, { headers: { apikey: key, Authorization: 'Bearer ' + key } });
    if (!r || !r.ok) throw new Error('lookup ' + (r && r.status));
    const d = await r.json();
    if (!Array.isArray(d)) throw new Error('lookup shape');
    return d;
  };
  try {
    const rows = await get('select=id,email,location,parent_id&id=eq.' + encodeURIComponent(id));
    const row = (rows || [])[0];
    if (!row) return { allow: false, reason: 'no_sd_client', region: null };
    const em = String(row.email || '').trim().toLowerCase();
    if (CLAIM_EMAIL_RE.test(em)) return claimRegionCheck(em, env, f);
    const ids = [row.id].filter(Boolean);
    const parents = [row.parent_id].filter(Boolean);
    const heads = [...new Set([...ids, ...parents])];
    const kids = heads.length ? await get('select=id,location&parent_id=in.(' + heads.join(',') + ')') : [];
    const ups = parents.length ? await get('select=id,location&id=in.(' + parents.join(',') + ')') : [];
    const regions = [row, ...kids, ...ups].map((c) => claimRegionOf(c.location));
    const hasSd = regions.includes('SD'), hasKc = regions.includes('KC');
    if (hasKc) {
      // no usable address on the row: the pilot list can still match by client id (family root)
      if (await pilotHit(env, { clientId: row.id }, f)) return { allow: true, reason: 'kc_pilot', region: hasSd ? 'MIXED' : 'KC' };
      return { allow: false, reason: 'kc_family', region: hasSd ? 'MIXED' : 'KC' };
    }
    if (!hasSd) return { allow: false, reason: 'no_sd_client', region: null };
    return { allow: true, reason: 'sd_family', region: 'SD' };
  } catch (e) {
    return { allow: false, reason: 'lookup_error', region: null };
  }
}

module.exports = {
  EMAIL_RE,
  CLAIM_EMAIL_RE,
  CLAIM_SD_RE,
  CLAIM_STAFF_ALLOW,
  normEmail,
  splitAddrs,
  claimRegionOf,
  claimAllowlist,
  claimRegionCheck,
  claimRegionCheckBatch,
  loadStaffCoachAllowlist,
  STAFF_COACH_TABLES,
  regionFromLocation,
  recipientAllowed,
  allowedRegionSet,
  decideFromLocations,
  isDryRun,
  policyProbe,
  redactEmail,
  filterRecipients,
  clientIdAllowed
};
