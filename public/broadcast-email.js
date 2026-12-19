/* Refine Soccer Training — branded Email Broadcast HTML.
   Used by staff-ops.js (KR.bcHtml / KR.bcText) and by npm test.
   All staff-typed content is escaped before any formatting is applied. */
(function (root) {
  'use strict';

  var SITE = 'https://booking.refinesoccer.com';
  var LOGO = SITE + '/logo.png';
  var HOME = 'https://refinesoccer.com';
  var NAVY = '#0A0B0D';
  var BLUE = '#2E7DFF';
  var SLATE = '#1e293b';
  var MUTED = '#64748b';
  var OUTER = '#f4f6f9';
  var CARD_BORDER = '#e2e8f0';
  var FONT = "Arial,Helvetica,sans-serif";

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"'`]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c];
    });
  }

  function safeHttpUrl(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    try {
      var u = new URL(s);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
      if (u.username || u.password) return '';
      return u.href;
    } catch (e) {
      return '';
    }
  }

  function displayUrl(href) {
    try {
      var u = new URL(href);
      var host = u.hostname.replace(/^www\./, '');
      var path = u.pathname || '';
      var extra = (u.search || '') + (u.hash || '');
      if (host === 'booking.refinesoccer.com' || host === 'refinesoccer.com') {
        if ((!path || path === '/') && !extra) return host;
        if (!path) path = '/';
        return host + path + extra;
      }
      return href.replace(/^https:\/\//i, '');
    } catch (e) {
      return href;
    }
  }

  function letterStats(line) {
    var letters = String(line || '').replace(/[^A-Za-z]/g, '');
    var upper = letters.replace(/[^A-Z]/g, '').length;
    return { letters: letters.length, upper: upper, ratio: letters.length ? upper / letters.length : 0 };
  }

  function isBullet(line) {
    return /^\s*(?:[-•]|\*)\s+\S/.test(line);
  }

  function bulletText(line) {
    return String(line || '').replace(/^\s*(?:[-•]|\*)\s+/, '');
  }

  function isHeading(line) {
    var t = String(line || '').trim();
    if (!t || isBullet(t) || /^https?:\/\//i.test(t)) return false;
    if (t.length < 12 || t.length > 140) return false;
    var st = letterStats(t);
    return st.letters >= 8 && st.ratio >= 0.75;
  }

  function isCallout(line) {
    var t = String(line || '').trim();
    return /!/.test(t) || /\b(FREE|NEW|IMPORTANT|REMINDER|JOINING)\b/.test(t);
  }

  function formatInline(escaped) {
    var slots = [];
    var hold = function (html) {
      slots.push(html);
      return '\u0000' + (slots.length - 1) + '\u0000';
    };
    var s = String(escaped || '');
    s = s.replace(/https:\/\/[^\s<]+/gi, function (raw) {
      var url = raw.replace(/[),.;:!?]+$/g, '');
      var trail = raw.slice(url.length);
      var href = safeHttpUrl(url.replace(/&amp;/g, '&'));
      if (!href) return raw;
      var label = esc(displayUrl(href)).replace(/([\/#?&=])/g, '$1<wbr>');
      return hold('<a href="' + esc(href) + '" style="color:' + BLUE + ';font-weight:700;text-decoration:underline;overflow-wrap:anywhere">' + label + '</a>') + trail;
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong style="font-weight:700;color:' + NAVY + '">$1</strong>');
    s = s.replace(/\u0000(\d+)\u0000/g, function (_, i) { return slots[Number(i)] || ''; });
    return s;
  }

  function pStyle() {
    return 'margin:0 0 14px;font-family:' + FONT + ';font-size:16px;line-height:1.65;color:' + SLATE + ';word-break:break-word';
  }

  function renderBody(raw) {
    var text = String(raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    var lines = text.split('\n');
    var html = [];
    var para = [];
    var bullets = [];

    function flushPara() {
      if (!para.length) return;
      var inner = para.map(function (ln) { return formatInline(esc(ln)); }).join('<br>');
      html.push('<p style="' + pStyle() + '">' + inner + '</p>');
      para = [];
    }
    function flushBullets() {
      if (!bullets.length) return;
      var items = bullets.map(function (ln) {
        return '<tr><td style="padding:0 0 8px">' +
          '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid ' + CARD_BORDER + ';border-radius:10px">' +
          '<tr><td style="width:10px;background:' + BLUE + ';border-radius:10px 0 0 10px;font-size:0;line-height:0">&nbsp;</td>' +
          '<td style="padding:10px 14px;font-family:' + FONT + ';font-size:15px;line-height:1.55;color:' + SLATE + '">' + formatInline(esc(ln)) + '</td></tr>' +
          '</table></td></tr>';
      }).join('');
      html.push('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px">' + items + '</table>');
      bullets = [];
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var trimmed = line.trim();
      if (!trimmed) {
        flushPara();
        flushBullets();
        continue;
      }
      if (isBullet(line)) {
        flushPara();
        bullets.push(bulletText(line));
        continue;
      }
      if (isHeading(trimmed) && !para.length) {
        flushBullets();
        if (isCallout(trimmed)) {
          html.push('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 16px"><tr><td style="background:#eef4ff;border:1px solid #c9dbff;border-left:4px solid ' + BLUE + ';border-radius:10px;padding:14px 16px;font-family:' + FONT + ';font-size:15px;line-height:1.45;font-weight:800;letter-spacing:.02em;color:' + NAVY + '">' + formatInline(esc(trimmed)) + '</td></tr></table>');
        } else {
          html.push('<p style="margin:18px 0 10px;font-family:' + FONT + ';font-size:13px;line-height:1.4;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:' + NAVY + '">' + formatInline(esc(trimmed)) + '</p>');
        }
        continue;
      }
      flushBullets();
      para.push(trimmed);
    }
    flushPara();
    flushBullets();
    if (!html.length) {
      html.push('<p style="' + pStyle() + '">&nbsp;</p>');
    }
    return html.join('');
  }

  function ctaBlock(opts) {
    opts = opts || {};
    var label = String(opts.ctaText || '').trim();
    var href = safeHttpUrl(opts.ctaUrl);
    if (!label || !href || !/^https:\/\//i.test(href)) return '';
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 22px"><tr><td align="center">' +
      '<a href="' + esc(href) + '" style="display:inline-block;background:' + BLUE + ';color:#ffffff;text-decoration:none;font-family:' + FONT + ';font-size:16px;font-weight:700;padding:14px 28px;border-radius:10px">' + esc(label) + '</a>' +
      '</td></tr></table>';
  }

  function preheader(opts, body) {
    var src = String((opts && opts.subject) || body || '').replace(/\s+/g, ' ').trim();
    return esc(src.slice(0, 110));
  }

  function html(body, opts) {
    opts = opts || {};
    var inner = renderBody(body);
    var cta = ctaBlock(opts);
    return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
      '<body style="margin:0;padding:0;background:' + OUTER + ';width:100%">' +
      '<div style="display:none;max-height:0;overflow:hidden;opacity:0">' + preheader(opts, body) + '</div>' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:' + OUTER + ';padding:24px 12px;width:100%"><tr><td align="center" style="padding:0">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid ' + CARD_BORDER + ';border-radius:16px;overflow:hidden">' +
      '<tr><td style="background:' + NAVY + ';padding:22px 28px 18px;font-family:' + FONT + '">' +
      '<img src="' + LOGO + '" alt="Refine Soccer Training" width="168" height="81" style="height:56px;width:auto;max-width:100%;display:block;border:0">' +
      '</td></tr>' +
      '<tr><td style="height:4px;background:' + BLUE + ';font-size:0;line-height:0">&nbsp;</td></tr>' +
      '<tr><td style="padding:28px 28px 8px;font-family:' + FONT + ';color:' + SLATE + '">' +
      inner + cta +
      '<p style="margin:8px 0 18px;font-family:' + FONT + ';font-size:15px;line-height:1.6;color:' + SLATE + '">See you on the pitch,<br><strong>Refine Soccer Training</strong></p>' +
      '</td></tr>' +
      '<tr><td style="background:' + NAVY + ';padding:18px 28px;font-family:' + FONT + ';color:#8A93A6;font-size:12px;line-height:1.6">' +
      'Refine Soccer Training<br>' +
      '<a href="' + HOME + '" style="color:#6E9BFF;text-decoration:none">refinesoccer.com</a>' +
      ' &nbsp;·&nbsp; <a href="' + SITE + '/#client" style="color:#6E9BFF;text-decoration:none">booking.refinesoccer.com</a>' +
      '</td></tr>' +
      '</table></td></tr></table></body></html>';
  }

  function text(body, opts) {
    opts = opts || {};
    var out = String(body || '').replace(/\*\*([^*]+)\*\*/g, '$1').trim();
    var label = String(opts.ctaText || '').trim();
    var href = safeHttpUrl(opts.ctaUrl);
    if (label && href && /^https:\/\//i.test(href)) out += '\n\n' + label + ': ' + href;
    out += '\n\nRefine Soccer Training\n' + HOME;
    return out;
  }

  var api = {
    esc: esc,
    html: html,
    text: text,
    renderBody: renderBody,
    safeHttpUrl: safeHttpUrl,
    LOGO: LOGO,
    SITE: SITE
  };

  root.RefineBroadcast = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
