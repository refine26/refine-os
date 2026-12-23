// Branded HTML for automated reminders and low-credit nudges.
// Matches Refine OS Email Broadcast: navy header, electric blue stripe, hosted logo.
'use strict';

const SITE = 'https://booking.refinesoccer.com';
const LOGO = SITE + '/logo.png';
const HOME = 'https://refinesoccer.com';
const NAVY = '#0A0B0D';
const BLUE = '#2E7DFF';
const FONT = 'Arial,Helvetica,sans-serif';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"'`]/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]
  ));
}

function regionOf(loc) {
  const s = String(loc || '').toLowerCase();
  if (/san diego|\bsd\b|refine sd/.test(s)) return 'SD';
  return 'KC';
}

function locationLabel(loc) {
  return regionOf(loc) === 'SD' ? 'San Diego' : 'Kansas City';
}

function splitName(rec) {
  rec = rec || {};
  let first = String(rec.first_name || '').trim();
  let last = String(rec.last_name || '').trim();
  if (!first && rec.name) {
    const parts = String(rec.name).trim().split(/\s+/).filter(Boolean);
    first = parts[0] || '';
    if (!last) last = parts.slice(1).join(' ');
  }
  return { first, last };
}

function parentGreeting(rec) {
  const n = splitName(rec);
  return n.last ? ('Hi Mr./Mrs. ' + n.last) : 'Hi Refine Family';
}

function mergeValues(rec, extra) {
  rec = rec || {};
  extra = extra || {};
  const n = splitName(rec);
  const credits = extra.credits != null ? extra.credits : rec.credits;
  const nCred = credits == null || credits === '' ? '' : String(Math.max(0, Number(credits) || 0));
  const promo = String(extra.promo_code || rec.promo_code || '').trim();
  const promoBlurb = String(extra.promo_blurb || rec.promo_blurb || '').trim();
  let promoCallout = '';
  if (promo) {
    promoCallout = 'Use code ' + promo + (promoBlurb ? (' — ' + promoBlurb) : '') + ' at checkout.';
  }
  return {
    first_name: n.first || 'there',
    last_name: n.last || '',
    full_name: (n.first + ' ' + n.last).trim() || 'Refine Family',
    parent_greeting: parentGreeting(rec),
    email: String(rec.email || '').trim(),
    location: locationLabel(rec.location),
    credits: nCred,
    credits_plural: nCred === '1' ? '' : 's',
    session_name: extra.session_name || rec.session_name || 'Training session',
    session_when: extra.session_when || rec.session_when || '',
    session_location: extra.session_location || rec.session_location || locationLabel(rec.location),
    session_coach: extra.session_coach || rec.session_coach || 'Refine coach',
    promo_code: promo,
    promo_callout: promoCallout
  };
}

function applyMerge(text, rec, extra) {
  const v = mergeValues(rec, extra);
  return String(text == null ? '' : text).replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (all, key) => {
    const k = String(key || '').toLowerCase();
    return Object.prototype.hasOwnProperty.call(v, k) ? v[k] : all;
  });
}

function paragraphs(body) {
  const lines = String(body || '').replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let para = [];
  const flush = () => {
    if (!para.length) return;
    html.push('<p style="margin:0 0 14px;font-family:' + FONT + ';font-size:16px;line-height:1.65;color:#1e293b">' +
      para.map((ln) => esc(ln)).join('<br>') + '</p>');
    para = [];
  };
  for (const line of lines) {
    const t = line.trim();
    if (!t) { flush(); continue; }
    if (/^[-•]\s+\S/.test(t) || /^[A-Z0-9][A-Z0-9 /:&,'’-]{8,}$/.test(t)) {
      flush();
      html.push('<p style="margin:0 0 8px;font-family:' + FONT + ';font-size:15px;line-height:1.5;color:#1e293b">' + esc(t) + '</p>');
      continue;
    }
    para.push(t);
  }
  flush();
  return html.join('') || '<p style="margin:0 0 14px">&nbsp;</p>';
}

function wrapHtml(inner, preheader) {
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;padding:0;background:#f4f6f9;width:100%">' +
    '<div style="display:none;max-height:0;overflow:hidden;opacity:0">' + esc(String(preheader || '').slice(0, 110)) + '</div>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f9;padding:24px 12px;width:100%"><tr><td align="center">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden">' +
    '<tr><td style="background:' + NAVY + ';padding:22px 28px 18px;font-family:' + FONT + '">' +
    '<img src="' + LOGO + '" alt="Refine Soccer Training" width="168" height="81" style="height:56px;width:auto;max-width:100%;display:block;border:0">' +
    '</td></tr>' +
    '<tr><td style="height:4px;background:' + BLUE + ';font-size:0;line-height:0">&nbsp;</td></tr>' +
    '<tr><td style="padding:28px 28px 8px;font-family:' + FONT + ';color:#1e293b">' +
    inner +
    '<p style="margin:8px 0 18px;font-family:' + FONT + ';font-size:15px;line-height:1.6;color:#1e293b">See you on the pitch,<br><strong>Refine Soccer Training</strong></p>' +
    '</td></tr>' +
    '<tr><td style="background:' + NAVY + ';padding:18px 28px;font-family:' + FONT + ';color:#8A93A6;font-size:12px;line-height:1.6">' +
    'Refine Soccer Training<br>' +
    '<a href="' + HOME + '" style="color:#6E9BFF;text-decoration:none">refinesoccer.com</a>' +
    ' &nbsp;·&nbsp; <a href="' + SITE + '/#client" style="color:#6E9BFF;text-decoration:none">booking.refinesoccer.com</a>' +
    '</td></tr></table></td></tr></table></body></html>';
}

function sessionCard(extra) {
  extra = extra || {};
  const rows = [
    ['Session', extra.session_name],
    ['When', extra.session_when],
    ['Location', extra.session_location],
    ['Coach', extra.session_coach]
  ].filter((r) => r[1]);
  if (!rows.length) return '';
  return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#111827" style="margin:4px 0 16px;width:100%;border-radius:12px;overflow:hidden;border:1px solid #1E293B;background-color:#111827">' +
    '<tr><td bgcolor="#2E7DFF" style="height:3px;background-color:#2E7DFF;font-size:0;line-height:0">&nbsp;</td></tr>' +
    '<tr><td bgcolor="#0A0B0D" style="background-color:#0A0B0D;padding:16px 18px;font-family:' + FONT + ';color:#FFFFFF;font-size:13px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase">Tomorrow’s session</td></tr>' +
    '<tr><td bgcolor="#111827" style="background-color:#111827;padding:8px 16px 14px">' +
    rows.map((r, i) => {
      const border = i === rows.length - 1 ? '' : 'border-bottom:1px solid #1E293B;';
      return '<div style="padding:10px 2px;' + border + '">' +
        '<div style="font-family:' + FONT + ';font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#60A5FA">' + esc(r[0]) + '</div>' +
        '<div style="margin-top:4px;font-family:' + FONT + ';font-size:15px;font-weight:600;color:#F8FAFC">' + esc(r[1]) + '</div></div>';
    }).join('') +
    '</td></tr></table>';
}

function promoCard(code, blurb) {
  code = String(code || '').trim();
  if (!code) return '';
  return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 16px"><tr><td style="background:#eef4ff;border:1px solid #c9dbff;border-left:4px solid ' + BLUE + ';border-radius:10px;padding:14px 16px;font-family:' + FONT + ';font-size:15px;line-height:1.45;font-weight:800;color:' + NAVY + '">Use code ' + esc(code) + (blurb ? (' — ' + esc(blurb)) : '') + '</td></tr></table>';
}

function renderEmail(opts) {
  opts = opts || {};
  const rec = opts.recipient || {};
  const extra = opts.extra || {};
  const subject = applyMerge(opts.subject || '', rec, extra);
  const body = applyMerge(opts.body || '', rec, extra);
  let inner = paragraphs(body);
  if (opts.kind === 'reminder') inner += sessionCard(mergeValues(rec, extra));
  if (opts.kind === 'low_credit') inner += promoCard(extra.promo_code, extra.promo_blurb);
  inner += '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 22px"><tr><td align="center">' +
    '<a href="' + SITE + '/#client" style="display:inline-block;background:' + BLUE + ';color:#ffffff;text-decoration:none;font-family:' + FONT + ';font-size:16px;font-weight:700;padding:14px 28px;border-radius:10px">' +
    (opts.kind === 'low_credit' ? 'Buy a pack' : 'View my schedule') +
    '</a></td></tr></table>';
  return {
    subject,
    html: wrapHtml(inner, subject),
    text: body.replace(/\n{3,}/g, '\n\n').trim() + '\n\nRefine Soccer Training\n' + HOME
  };
}

const DEFAULTS = {
  master_enabled: false,
  reminders_enabled: false,
  low_credit_enabled: false,
  reminder_subject: 'See you tomorrow, {{first_name}}',
  reminder_body: '{{parent_greeting}},\n\nThis is a reminder that {{first_name}} is booked tomorrow.\n\nNeed to make a change? Open your account at https://booking.refinesoccer.com/#client',
  low_credit_subject: '{{first_name}} is down to {{credits}} session{{credits_plural}}',
  low_credit_body: '{{parent_greeting}},\n\n{{first_name}} has {{credits}} session credit{{credits_plural}} left. Re-up now so training stays on the calendar.\n\nBook or buy a pack: https://booking.refinesoccer.com/#client',
  promo_code: '',
  promo_blurb: ''
};

module.exports = {
  esc,
  regionOf,
  locationLabel,
  splitName,
  parentGreeting,
  mergeValues,
  applyMerge,
  renderEmail,
  DEFAULTS,
  SITE,
  LOGO
};
