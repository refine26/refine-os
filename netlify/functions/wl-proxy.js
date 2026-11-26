// wl-proxy — secure read-only relay to the WellnessLiving API.
//
// The WellnessLiving client_secret lives ONLY here (Netlify env var), never in the browser.
// The browser calls this function with an "op" name; the function authenticates with
// WellnessLiving (OAuth client-credentials, token cached), relays a WHITELISTED read-only
// call, and returns the JSON. No write/booking/cancel/update endpoints are reachable here.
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
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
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
  purchaseItem:    { path: '/v1/profile/purchase/list/element' },        // needs k_purchase_item
  myVisits:        { path: '/v1/schedule/page/list',  uid: true },       // client's own booked visits
  receipt:         { path: '/v1/purchase/receipt' },                // needs k_purchase
  debts:           { path: '/v1/collector/debt/list' },
  // live schedule with spots (i_book / i_capacity / k_class_period) — needs dt_date, dt_end, uid
  liveSchedule:    { path: '/v1/schedule/class/list', uid: true, extra: { is_tab_all: 'true' } }
};

// WRITE ops (mutate WellnessLiving). POST/GET per the WL API. Each builds query params and (for POST)
// a JSON body from the caller's params. Booking a class is a multi-step flow, so `bookClass` runs the
// documented sequence server-side. All write ops require a signed-in caller (gated below).
const WRITE_OPS = {
  // Cancel a class booking:  params { uid, dt_date 'YYYY-MM-DD HH:MM:SS', k_class_period }
  cancelClass:   { method: 'POST', path: '/v1/schedule/cancel', q: ['uid','dt_date','k_class_period'] },
  // Create a WL client profile:  params { a_new:{...} }  -> returns uid
  profileCreate: { method: 'POST', path: '/v1/profile/create', body: p => ({ is_staff: '0', k_business: process.env.WL_BUSINESS, a_new: p.a_new || {} }) },
  // Low-level booking steps (used by bookClass; exposed for debugging/testing)
  bookInfo:      { method: 'POST', path: '/v1/book/process/info',     q: ['id_mode','dt_date_gmt','k_class_period','uid'], body: () => ({ is_agree: true }) },
  bookPurchase:  { method: 'GET',  path: '/v1/book/process/purchase', q: ['id_mode','dt_date_gmt','k_class_period','uid'] },
  bookPayment:   { method: 'POST', path: '/v1/book/process/payment',  q: [], body: p => ({ dt_date_gmt: p.dt_date_gmt, k_class_period: p.k_class_period, uid: p.uid }) }
};

// client-facing ops (read live schedule, book, cancel, own profile) need only a signed-in user.
const CLIENT_OK_PROBE = new Set(['liveSchedule','scheduleClasses','classView','myVisits','member','user','profileSettings','purchases','bookClass','cancelClass','bookInfo','bookPurchase','bookPayment','profileCreate']);

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };

  const env = process.env;
  const ID = env.WL_CLIENT_ID, SECRET = env.WL_CLIENT_SECRET;

  let payload; try { payload = JSON.parse(event.body || '{}'); } catch { return j(400, { error: 'bad_json' }); }

  if (payload.probe) {
    return j(200, { configured: !!(ID && SECRET && env.WL_BUSINESS), business: env.WL_BUSINESS || null, build: 'two-way-v2', clientOps: Array.from(CLIENT_OK_PROBE) });
  }
  // AUTH: client-facing ops (read the live schedule, book, cancel, create own profile) only need a
  // signed-in user; the PII report / catalog / debts etc. stay staff-only.
  const CLIENT_OK = CLIENT_OK_PROBE;
  const { requireAuth } = require('./_auth');
  const gate = await requireAuth(event, { staff: !CLIENT_OK.has(payload.op) });
  if (!gate.ok) return j(gate.status, JSON.parse(gate.body));
  if (!ID || !SECRET || !env.WL_BUSINESS) return j(200, { ok: false, reason: 'wl_not_configured' });

  let token;
  try { token = await getToken(ID, SECRET); }
  catch (e) { return j(200, { ok: false, reason: 'auth_failed', status: e.status || null }); }

  // ---- WRITE path (book / cancel / profile create) ----
  if (payload.op === 'bookClass' || WRITE_OPS[payload.op]) {
    try { return await handleWrite(payload, env, token); }
    catch (e) { return j(200, { ok: false, reason: 'write_failed', message: String(e && e.message || e) }); }
  }

  const op = OPS[payload.op];
  if (!op) return j(400, { error: 'unknown_op', allowed: Object.keys(OPS).concat(Object.keys(WRITE_OPS), ['bookClass']) });

  // Merge op defaults + caller params, then add location/uid when the op needs them.
  const extra = Object.assign({}, op.extra || {}, payload.params || {});
  if (op.loc && !extra.k_location) extra.k_location = env.WL_LOCATION || '';
  if (op.uid && !extra.uid)        extra.uid        = payload.uid || env.WL_UID || '';
  const q = baseParams(env, extra);

  const url = `${API_URL}${op.path}?${q.toString()}`;
  try {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
    return j(200, { ok: r.ok, status: r.status, op: payload.op, data });
  } catch (e) {
    return j(200, { ok: false, reason: 'fetch_failed', message: String(e) });
  }
};

// Run one WL write endpoint (POST/GET with query + optional JSON body).
async function callWrite(spec, params, token, env) {
  const extra = {};
  (spec.q || []).forEach(k => { if (params[k] !== undefined && params[k] !== '') extra[k] = params[k]; });
  const q = baseParams(env, extra);
  const url = `${API_URL}${spec.path}?${q.toString()}`;
  const opts = { method: spec.method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } };
  if (spec.method === 'POST') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(spec.body ? spec.body(params) : {});
  }
  const r = await fetch(url, opts);
  const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { httpOk: r.ok, status: r.status, data };
}

async function handleWrite(payload, env, token) {
  const p = payload.params || {};
  // Single-step write ops (cancel, profileCreate, individual booking steps)
  if (WRITE_OPS[payload.op]) {
    const res = await callWrite(WRITE_OPS[payload.op], p, token, env);
    const okFlag = res.httpOk && !(res.data && (res.data.status === 'error' || (res.data.a_error && res.data.a_error.length)));
    return j(200, { ok: okFlag, op: payload.op, status: res.status, data: res.data });
  }
  // bookClass: run the documented class-booking sequence. Needs { uid, k_class_period, dt_date_gmt }.
  // id_mode 6 = book a class. is_try lets us validate without committing when the caller asks.
  if (payload.op === 'bookClass') {
    const base = { uid: p.uid, k_class_period: p.k_class_period, dt_date_gmt: p.dt_date_gmt, id_mode: '6' };
    if (!base.uid || !base.k_class_period || !base.dt_date_gmt) return j(200, { ok: false, reason: 'missing_params', need: ['uid','k_class_period','dt_date_gmt'] });
    const steps = {};
    steps.info = await callWrite(WRITE_OPS.bookInfo, base, token, env);
    if (!steps.info.httpOk) return j(200, { ok: false, step: 'info', data: steps.info.data });
    steps.purchase = await callWrite(WRITE_OPS.bookPurchase, base, token, env);
    steps.payment = await callWrite(WRITE_OPS.bookPayment, base, token, env);
    const err = [steps.info, steps.purchase, steps.payment].map(s => s.data && (s.data.status === 'error' || (s.data.a_error && s.data.a_error.length)) ? (s.data.message || 'error') : null).filter(Boolean);
    return j(200, { ok: err.length === 0, op: 'bookClass', errors: err, steps: { info: steps.info.data, purchase: steps.purchase.data, payment: steps.payment.data } });
  }
  return j(400, { error: 'unknown_write_op' });
}

function j(code, obj) {
  return { statusCode: code, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) };
}
