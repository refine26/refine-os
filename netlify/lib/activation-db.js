// Service-role REST helpers for the activation functions. Fail closed when config is missing.
'use strict';
function cfg(env) {
  const base = env && env.SUPABASE_URL, key = env && (env.SUPABASE_SERVICE_ROLE || env.SUPABASE_SERVICE_ROLE_KEY);
  return base && key ? { base: String(base).replace(/\/$/, ''), key } : null;
}
async function sb(env, path, opts) {
  const c = cfg(env);
  if (!c) return { ok: false, status: 0, data: { error: 'supabase_not_configured' } };
  opts = opts || {};
  const r = await fetch(c.base + path, Object.assign({}, opts, {
    headers: Object.assign({ apikey: c.key, Authorization: 'Bearer ' + c.key, 'Content-Type': 'application/json' }, opts.headers || {})
  }));
  const t = await r.text();
  let d; try { d = t ? JSON.parse(t) : null; } catch (e) { d = t; }
  return { ok: r.ok, status: r.status, data: d };
}
function rpc(env, fn, args) {
  return sb(env, '/rest/v1/rpc/' + fn, { method: 'POST', body: JSON.stringify(args || {}) });
}
// Fresh one-time Supabase link: invite (creates the auth user) or, if the user exists, magiclink.
async function mintLink(env, email, redirectTo) {
  const body = (type) => JSON.stringify({ type, email, redirect_to: redirectTo });
  let r = await sb(env, '/auth/v1/admin/generate_link', { method: 'POST', body: body('invite') });
  let kind = 'invite';
  if (!r.ok) {
    const msg = JSON.stringify(r.data || '').toLowerCase();
    if (/registered|already|exist/.test(msg)) {
      r = await sb(env, '/auth/v1/admin/generate_link', { method: 'POST', body: body('magiclink') });
      kind = 'magiclink';
    }
  }
  if (!r.ok) return { error: (r.data && (r.data.msg || r.data.error_description || r.data.message)) || ('status ' + r.status) };
  const link = r.data && (r.data.action_link || (r.data.properties && r.data.properties.action_link));
  return link ? { link, kind } : { error: 'no_link' };
}
module.exports = { cfg, sb, rpc, mintLink };
