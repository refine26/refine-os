// o.js — first-party open pixel for the SD activation campaign. STAGED Dec 1 2026, not deployed.
//   GET /.netlify/functions/o?r=<recipient uuid>&s=<hmac>
// Always returns the same 1x1 GIF. Logs an 'open' only when the HMAC matches (ACTIVATION_LINK_SECRET,
// separate derivation from the activation token, so the pixel URL never carries a usable link).
// No link rewriting / click tracking here. Image proxies (Gmail, Apple MPP) make opens approximate.
'use strict';
const A = require('../lib/activation');
const { rpc } = require('../lib/activation-db');

const GIF_HEADERS = {
  'Content-Type': 'image/gif',
  'Content-Length': String(A.PIXEL_GIF.length),
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  Pragma: 'no-cache',
  Expires: '0',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex'
};
const gif = () => ({ statusCode: 200, headers: GIF_HEADERS, body: A.PIXEL_GIF.toString('base64'), isBase64Encoded: true });

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET' && event.httpMethod !== 'HEAD') return gif();
  const q = event.queryStringParameters || {};
  const r = String(q.r || '').toLowerCase(), s = String(q.s || '').toLowerCase();
  if (event.httpMethod === 'GET' && A.pixelSigOk(r, s, process.env.ACTIVATION_LINK_SECRET)) {
    try {
      await Promise.race([
        rpc(process.env, 'rb_activation_track', { p_recipient: r, p_kind: 'open', p_ip_hash: A.ipHash(event), p_user_agent: A.userAgent(event), p_meta: {} }),
        new Promise((res) => setTimeout(res, 2500))
      ]);
    } catch (e) { /* never fail the image */ }
  }
  return gif();
};
