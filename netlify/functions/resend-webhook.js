// resend-webhook.js — Resend delivery events → rb_activation_recipients (SD activation). STAGED Dec 1 2026.
// None of the 18 existing functions handled Resend webhooks, so this is new.
// Resend dashboard → Webhooks → Add endpoint:
//   URL    https://refinesoccer.netlify.app/.netlify/functions/resend-webhook
//   Events email.delivered, email.bounced, email.complained, email.delivery_delayed
//   Copy the signing secret (whsec_...) into Netlify env RESEND_WEBHOOK_SECRET.
// Verifies the Svix signature on the raw body (5-minute tolerance). Unknown email ids are ignored (200).
'use strict';
const A = require('../lib/activation');
const { rpc } = require('../lib/activation-db');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'method_not_allowed' };
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return { statusCode: 503, body: 'not_configured' };
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  const headers = {};
  Object.keys(event.headers || {}).forEach((k) => { headers[k.toLowerCase()] = event.headers[k]; });
  const v = A.svixVerify(raw, headers, secret);
  if (!v.ok) return { statusCode: 400, body: 'invalid_signature' };
  let evt; try { evt = JSON.parse(raw); } catch (e) { return { statusCode: 400, body: 'bad_json' }; }
  const type = String(evt && evt.type || '');
  const d = (evt && evt.data) || {};
  const id = d.email_id || d.id || null;
  if (!id || !/^email\.(delivered|bounced|complained|delivery_delayed)$/.test(type)) return { statusCode: 200, body: 'ignored' };
  const bounce = d.bounce || {};
  const meta = { bounce_type: bounce.type || bounce.subType || null, message: bounce.message ? String(bounce.message).slice(0, 200) : null, svix_id: headers['svix-id'] || null };
  const r = await rpc(process.env, 'rb_activation_webhook', { p_resend_id: String(id), p_type: type, p_at: evt.created_at || d.created_at || null, p_meta: meta });
  if (!r.ok) return { statusCode: 500, body: 'db_error' };   // Resend retries
  return { statusCode: 200, body: r.data ? 'ok' : 'unknown_email' };
};
