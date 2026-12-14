// wl-proxy — secure read-only relay to the WellnessLiving API.
//
// The WellnessLiving client_secret lives ONLY here (Netlify env var), never in the browser.
// The browser calls this function with an "op" name; the function authenticates with
// WellnessLiving (OAuth client-credentials, token cached), relays a WHITELISTED read-only
// call, and returns the JSON. No write/booking/cancel/update endpoints are reachable here
// (enforced by the READ_ONLY_OPS allowlist below; the write ops were removed on 2026-11-28).
//
// Env vars (set in Netlify → Site settings → Environment variables):
//   WL_CLIENT_ID      e.g. 5og8205lr7b1de7sn37ba55j82
//   WL_CLIENT_SECRET  e.g. 8stj...   (SECRET — never commit, never send to the browser)
//   WL_BUSINESS       374630
//   WL_LOCATION       264720
//   WL_REGION         1
//   WL_AUTH_URL       (optional) default https://access.api.wellnessliving.io
//   WL_API_URL        (optional) default https://api.wellnessliving.io
//
// Request body: { op: "clients", params: { ... } }    // params are optional per-op overrides
// Probe:        { probe: true }  ->  { configured: true|false }

const AUTH_URL = process.env.WL_AUTH_URL || 'https://access.api.wellnessliving.io';
const API_URL  = process.env.WL_API_URL  || 'https://api.wellnessliving.io';

// Cache the bearer token across warm invocations so we don't re-auth on every call.
let TOKEN_CACHE = { token: null, exp: 0 };

async function getToken(id, secret) {
  const now = Date.now();
  if (TOKEN_CACHE.token && now < TOKEN_CACHE.exp - 60000) return TOKEN_CACHE.token;
  const form = new URLSearchParams({ client_id: id, client_secret: secret, grant_type: 'client_credentials' });
  const r = await fetch(`${AUTH_URL}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) {
    const err = new Error('wl_auth_failed'); err.detail = data; err.status = r.status; throw err;
  }
  TOKEN_CACHE = { token: data.access_token, exp: now + (data.expires_in || 3600) * 1000 };
  return TOKEN_CACHE.token;
}

// Build the query string every WL call needs (region/business/location) plus op-specific params.
function baseParams(env, extra) {
  const q = new URLSearchParams();
  q.set('id_region', env.WL_REGION || '1');
  q.set('k_business', env.WL_BUSINESS || '');
  for (const [k, v] of Object.entries(extra || {})) {
    if (Array.isArray(v)) { v.forEach((x, i) => { if (x !== undefined && x !== null && x !== '') q.set(`${k}[${i}]`, String(x)); }); }   // WL array params: a_staff[0]=...
    else if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  }
  return q;
}

// Whitelist: op name -> { path, needsLocation, needsUid, builder(params,env) }
// GET-only. Nothing here mutates WellnessLiving data.
const OPS = {
  // ---- business / reference ----
  business:        { path: '/v1/business' },
  locations:       { path: '/v1/location/list' },
  staff:           { path: '/v1/staff/list',          loc: true },
  staffView:       { path: '/v1/staff/view' },         // needs k_staff — a coach's weekly schedule
  // ---- clients ----
  // Full client/member report. id_report 33 = client list style report.
  clients:         { path: '/v1/report/data',         extra: { id_report: 33 } },
  member:          { path: '/v1/member/info',         uid: true },
  user:            { path: '/v1/user',                uid: true },
  profileSettings: { path: '/v1/profile/setting',     uid: true },
  // ---- classes & schedule ----
  classes:         { path: '/v1/classes/list',        loc: true },
  scheduleTabs:    { path: '/v1/schedule/tab' },
  scheduleClasses: { path: '/v1/schedule/class/list', uid: true },  // needs dt_date, dt_end in params
  classView:       { path: '/v1/schedule/class/view' },             // needs dt_date, k_class_period
  attendance:      { path: '/v1/login/attendance/list' },           // needs dt_date_local, k_class_period
  // ---- store / catalog ----
  catalog:         { path: '/v1/catalog/list',        loc: true },
  shopCategory:    { path: '/v1/shop/category' },
  promotions:      { path: '/v1/classes/promotion' },
  // ---- purchases / money (per client) ----
  purchases:       { path: '/v1/profile/purchase/list', uid: true },
  purchaseItem:    { path: '/v1/profile/purchase/list/element', uid: true }, // needs k_purchase_item; uid is required so we can check ownership
  myVisits:        { path: '/v1/schedule/page/list',  uid: true },       // client's own booked visits
  receipt:         { path: '/v1/purchase/receipt' },                // needs k_purchase
  debts:           { path: '/v1/collector/debt/list' },
  // ---- appointment / private-lesson availability (STAFF ONLY; GET-only; added for the KC coach import) ----
  // Paths follow WL's Wl/Appointment/Book/... and Wl/Schedule/WorkingTime/... API classes; verify with one probe call after deploy.
  apptStaffList:     { path: '/v1/appointment/book/staff/list',            loc: true },   // needs k_service
  apptServices:      { path: '/v1/appointment/book/service/list',          loc: true },   // needs a_class_tab[], a_service_filter[], a_staff[], a_uid[]
  apptDayTime:       { path: '/v1/appointment/book/schedule/day-time',     loc: true },   // needs k_service, dt_date (YYYY-MM-DD 00:00:00)
  apptStaffWorking:  { path: '/v1/schedule/working-time/staff-working',    loc: true },   // needs k_service, dl_start, dl_end, uid_staff (working hours with booked time cut out)
  // live schedule with spots (i_book / i_capacity / k_class_period) — needs dt_date, dt_end, uid
  liveSchedule:    { path: '/v1/schedule/class/list', uid: true, extra: { is_tab_all: 'true' } }
};

// ---------------------------------------------------------------------------------------------
// SECURITY (audit 2026-11-28, items I1 / I2 / SEC1)
//  * WellnessLiving stays READ-ONLY. The old WRITE_OPS (cancelClass, profileCreate, bookInfo,
//    bookPurchase, bookPayment) and the bookClass sequence are REMOVED. Only the GET ops in OPS
//    above can run, every upstream request is a GET, and any other op name -> 400 unknown_op.
//  * Who may call what:
//      SIGNED_IN_OPS   any signed-in user. uid is the business default (WL_UID) unless the caller
//                      is staff, or the uid is one of the caller's own linked WL clients.
//      OWN_CLIENT_OPS  signed-in user, ONLY for a uid that belongs to the caller's own family
//                      (clients.email = verified auth email, plus children by parent_id; the same
//                      rule as public.current_client_ids()), or staff for any uid.
//      every other op  staff only (owner / app_staff, via _auth.isStaffEmail).
//  * A caller can no longer smuggle `uid` (or k_business / id_region) through params.
// ---------------------------------------------------------------------------------------------
const SIGNED_IN_OPS  = new Set(['liveSchedule', 'scheduleClasses']);
const OWN_CLIENT_OPS = new Set(['member', 'user', 'profileSettings', 'purchases', 'myVisits', 'purchaseItem']);
// IDs a purchase-item call may mention. The element endpoint is keyed only by k_purchase_item
// (no uid in the WL spec), so for non-staff we first GET /v1/profile/purchase/list?uid=… and
// require every ID the caller sent to appear on that list.
const PURCHASE_ID_KEYS = ['k_purchase_item', 'k_purchase', 'k_id', 'k_login_promotion'];

function idsFromPurchaseList(data) {
  const rows = data && (data.a_purchase || data.a_item || data.a_result);
  const list = Array.isArray(rows) ? rows : (rows && typeof rows === 'object' ? Object.values(rows) : []);
  const ids = new Set();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    for (const k of PURCHASE_ID_KEYS) {
      if (row[k] != null && String(row[k]).trim() !== '') ids.add(String(row[k]).trim());
    }
  }
  return ids;
}

const READ_ONLY_OPS  = new Set(Object.keys(OPS));            // explicit allowlist = the GET ops above
const UID_RE = /^[0-9]{1,20}$/;                              // WL user ids are numeric

const SB  = () => process.env.SUPABASE_URL;
const SRV = () => process.env.SUPABASE_SERVICE_ROLE || process.env.SUPABASE_SERVICE_ROLE_KEY;

// WL user ids linked to this verified email: the holder's own client row(s) plus their children
// (parent_id). Mirrors public.current_client_ids(). Service-role read with an exact email match.
async function ownWlUids(email) {
  const want = String(email || '').trim().toLowerCase();
  if (!want || /[*,()]/.test(want) || !SB() || !SRV()) return new Set();
  const h = { apikey: SRV(), Authorization: `Bearer ${SRV()}` };
  const pat = want.replace(/[\\%_]/g, m => '\\' + m);       // escape LIKE wildcards
  const get = async (path) => {
    const r = await fetch(`${SB()}/rest/v1/${path}`, { headers: h });
    if (!r.ok) throw new Error('lookup_failed_' + r.status);
    const rows = await r.json().catch(() => []);
    return Array.isArray(rows) ? rows : [];
  };
  const me = (await get(`clients?select=id,email,wl_user_id&email=ilike.${encodeURIComponent(pat)}`))
    .filter(c => String(c.email || '').trim().toLowerCase() === want);
  const out = new Set(me.map(c => String(c.wl_user_id || '').trim()).filter(Boolean));
  const ids = me.map(c => String(c.id)).filter(id => /^[0-9a-f-]{36}$/i.test(id));
  if (ids.length) {
    const kids = await get(`clients?select=wl_user_id&parent_id=in.(${ids.join(',')})`);
    kids.forEach(k => { const u = String(k.wl_user_id || '').trim(); if (u) out.add(u); });
  }
  return out;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };

  const env = process.env;
  const ID = env.WL_CLIENT_ID, SECRET = env.WL_CLIENT_SECRET;

  let payload; try { payload = JSON.parse(event.body || '{}'); } catch { return j(400, { error: 'bad_json' }); }
  if (!payload || typeof payload !== 'object') return j(400, { error: 'bad_json' });

  if (payload.probe) {
    return j(200, { configured: !!(ID && SECRET && env.WL_BUSINESS), business: env.WL_BUSINESS || null, build: 'read-only-v3' });
  }

  // 1) Explicit read-only allowlist, checked before auth or WellnessLiving are touched.
  const opName = String(payload.op || '');
  if (!READ_ONLY_OPS.has(opName) || !Object.prototype.hasOwnProperty.call(OPS, opName)) {
    return j(400, { error: 'unknown_op', allowed: Array.from(READ_ONLY_OPS) });
  }
  const op = OPS[opName];

  // 2) Auth: signed-in for SIGNED_IN_OPS / OWN_CLIENT_OPS, staff for everything else.
  const { requireAuth, isStaffEmail } = require('./_auth');
  const clientCallable = SIGNED_IN_OPS.has(opName) || OWN_CLIENT_OPS.has(opName);
  const gate = await requireAuth(event, { staff: !clientCallable });
  if (!gate.ok) return j(gate.status, JSON.parse(gate.body));
  if (gate.unverified) return j(503, { error: 'auth_unavailable' });   // fail closed: never relay WL data unauthenticated

  // 3) Which uid may this caller use?
  const reqUid = payload.uid == null || payload.uid === '' ? '' : String(payload.uid).trim();
  if (reqUid && !UID_RE.test(reqUid)) return j(400, { error: 'bad_uid' });
  let staff = !!gate.internal || !clientCallable;           // staff-only ops already passed the staff gate
  if (!staff && op.uid && gate.user) staff = await isStaffEmail(gate.user.email);   // only needed when a uid is involved
  let uid = '';
  if (op.uid) {
    if (staff) {
      uid = reqUid || env.WL_UID || '';
    } else if (OWN_CLIENT_OPS.has(opName) || reqUid) {
      if (!reqUid) return j(400, { error: 'uid_required' });
      if (gate.user && gate.user.email_confirmed === false) return j(403, { error: 'email_not_confirmed' });
      let mine;
      try { mine = await ownWlUids(gate.user && gate.user.email); }
      catch (e) { return j(503, { error: 'lookup_failed' }); }
      if (!mine.has(reqUid)) return j(403, { error: 'not_your_client' });
      uid = reqUid;
    } else {
      uid = env.WL_UID || '';                                 // plain schedule view
    }
  }

  if (!ID || !SECRET || !env.WL_BUSINESS) return j(200, { ok: false, reason: 'wl_not_configured' });

  let token;
  try { token = await getToken(ID, SECRET); }
  catch (e) { return j(200, { ok: false, reason: 'auth_failed', status: e.status || null }); }

  // Op defaults + caller params (never uid / k_business / id_region from the caller), then
  // location / uid when the op needs them.
  const params = Object.assign({}, (payload.params && typeof payload.params === 'object') ? payload.params : {});
  delete params.uid; delete params.k_business; delete params.id_region;

  // purchaseItem: the WL element endpoint is GET /v1/profile/purchase/list/element?k_purchase_item=
  // with no uid. A client who already passed the family-uid check could still read another family's
  // remaining sessions by guessing an item id. For non-staff, fetch that uid's purchase list first
  // (GET only) and require every purchase id the caller sent to appear on it. Only k_purchase_item
  // is forwarded (the documented key). Staff may use any id.
  if (opName === 'purchaseItem') {
    const kpi = params.k_purchase_item != null && params.k_purchase_item !== '' ? String(params.k_purchase_item).trim() : '';
    if (!kpi || !UID_RE.test(kpi)) return j(400, { error: 'k_purchase_item_required' });
    const otherIds = [];
    for (const k of PURCHASE_ID_KEYS) {
      if (k === 'k_purchase_item') continue;
      if (params[k] == null || params[k] === '') continue;
      const v = String(params[k]).trim();
      if (!UID_RE.test(v)) return j(400, { error: 'bad_id', field: k });
      otherIds.push(v);
    }
    if (!staff) {
      let list;
      try {
        const listUrl = `${API_URL}/v1/profile/purchase/list?${baseParams(env, { uid }).toString()}`;
        const lr = await fetch(listUrl, { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
        const text = await lr.text();
        let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
        list = { ok: lr.ok, data };
      } catch (e) {
        return j(200, { ok: false, reason: 'fetch_failed', message: String(e) });
      }
      if (!list.ok) return j(200, { ok: false, reason: 'purchase_list_failed', op: 'purchaseItem' });
      const mine = idsFromPurchaseList(list.data);
      if (!mine.has(kpi) || otherIds.some(v => !mine.has(v))) return j(403, { error: 'not_your_purchase' });
    }
    Object.keys(params).forEach(k => { delete params[k]; });
    params.k_purchase_item = kpi;
  }

  const extra = Object.assign({}, op.extra || {}, params);
  if (op.loc && !extra.k_location) extra.k_location = env.WL_LOCATION || '';
  if (op.uid) extra.uid = uid;
  const q = baseParams(env, extra);

  const url = `${API_URL}${op.path}?${q.toString()}`;
  try {
    const r = await fetch(url, { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
    return j(200, { ok: r.ok, status: r.status, op: opName, data });
  } catch (e) {
    return j(200, { ok: false, reason: 'fetch_failed', message: String(e) });
  }
};

exports._internals = { SIGNED_IN_OPS, OWN_CLIENT_OPS, READ_ONLY_OPS, ownWlUids, idsFromPurchaseList, reset: () => { TOKEN_CACHE = { token: null, exp: 0 }; } };

function j(code, obj) {
  return { statusCode: code, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) };
}
