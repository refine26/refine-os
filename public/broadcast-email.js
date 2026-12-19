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

  function formatInline(escaped, theme) {
    var dark = theme === 'dark';
    var linkColor = dark ? '#93C5FD' : BLUE;
    var boldColor = dark ? '#FFFFFF' : NAVY;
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
      return hold('<a href="' + esc(href) + '" style="color:' + linkColor + ';font-weight:700;text-decoration:underline;overflow-wrap:anywhere">' + label + '</a>') + trail;
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong style="font-weight:700;color:' + boldColor + '">$1</strong>');
    s = s.replace(/\u0000(\d+)\u0000/g, function (_, i) { return slots[Number(i)] || ''; });
    return s;
  }

  function darkInline(text) {
    return formatInline(esc(text), 'dark');
  }

  function parseLabelValue(text) {
    var m = String(text || '').match(/^([^:]{1,28}):\s+(.+)$/);
    if (!m) return null;
    var label = m[1].trim();
    var value = m[2].trim();
    if (!label || !value) return null;
    return { label: label, value: value };
  }

  function splitHeadingBadge(heading) {
    var t = String(heading || '').trim();
    var m = t.match(/^(.*\S)\s*\(([^)]+)\)\s*$/);
    if (!m || !m[1].trim() || !m[2].trim()) return { title: t, badge: '' };
    return { title: m[1].trim(), badge: m[2].trim() };
  }

  function nextContentIndex(lines, from) {
    var j = from;
    while (j < lines.length && !String(lines[j] || '').trim()) j++;
    return j;
  }

  function collectBulletBlock(lines, start) {
    var items = [];
    var i = start;
    while (i < lines.length && isBullet(lines[i])) {
      items.push(bulletText(lines[i]));
      i++;
    }
    return { items: items, next: i };
  }

  function scheduleStatTile(item) {
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#1A2332" style="background-color:#1A2332;border:1px solid #2A384F;border-top:2px solid #2E7DFF;border-radius:8px">' +
      '<tr><td bgcolor="#1A2332" style="background-color:#1A2332;padding:12px 10px;font-family:' + FONT + '">' +
      '<div style="font-family:' + FONT + ';font-size:11px;line-height:1.3;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#60A5FA">' + darkInline(item.label) + '</div>' +
      '<div style="margin-top:6px;font-family:' + FONT + ';font-size:15px;line-height:1.35;font-weight:800;color:#FFFFFF;white-space:nowrap">' + darkInline(item.value) + '</div>' +
      '</td></tr></table>';
  }

  function renderScheduleCard(heading, items) {
    var parsed = (items || []).map(function (ln) {
      var lv = parseLabelValue(ln);
      return lv ? { type: 'kv', label: lv.label, value: lv.value, raw: ln } : { type: 'bullet', raw: ln };
    });
    var useTiles = parsed.length >= 2 &&
      parsed[0].type === 'kv' && parsed[1].type === 'kv' &&
      parsed[0].value.length <= 24 && parsed[1].value.length <= 24;
    var start = 0;
    var body = [];

    if (useTiles) {
      body.push(
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#111827" style="margin:0 0 4px;background-color:#111827">' +
        '<tr>' +
        '<td width="50%" valign="top" bgcolor="#111827" style="width:50%;background-color:#111827;padding:0 4px 12px 0">' + scheduleStatTile(parsed[0]) + '</td>' +
        '<td width="50%" valign="top" bgcolor="#111827" style="width:50%;background-color:#111827;padding:0 0 12px 4px">' + scheduleStatTile(parsed[1]) + '</td>' +
        '</tr></table>'
      );
      start = 2;
    }

    var rest = parsed.slice(start);
    if (rest.length) {
      var rows = rest.map(function (item, idx) {
        var last = idx === rest.length - 1;
        var border = last ? '' : 'border-bottom:1px solid #1E293B;';
        if (item.type === 'kv') {
          return '<tr><td bgcolor="#111827" style="background-color:#111827;padding:12px 2px;' + border + 'color:#F8FAFC">' +
            '<div style="font-family:' + FONT + ';font-size:11px;line-height:1.3;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#60A5FA">' + darkInline(item.label) + '</div>' +
            '<div style="margin-top:4px;font-family:' + FONT + ';font-size:15px;line-height:1.45;font-weight:600;color:#F8FAFC">' + darkInline(item.value) + '</div>' +
            '</td></tr>';
        }
        return '<tr><td bgcolor="#111827" style="background-color:#111827;padding:10px 2px;' + border + 'color:#F1F5F9">' +
          '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#111827" style="background-color:#111827"><tr>' +
          '<td width="16" valign="top" bgcolor="#111827" style="width:16px;background-color:#111827;padding:1px 0 0;font-family:' + FONT + ';font-size:16px;line-height:1.45;color:#2E7DFF">&#8226;</td>' +
          '<td valign="top" bgcolor="#111827" style="background-color:#111827;padding:0 0 0 8px;font-family:' + FONT + ';font-size:15px;line-height:1.5;color:#F1F5F9">' + darkInline(item.raw) + '</td>' +
          '</tr></table></td></tr>';
      }).join('');
      body.push('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#111827" style="background-color:#111827">' + rows + '</table>');
    }

    var header = '';
    if (heading) {
      var split = splitHeadingBadge(heading);
      header = '<tr><td bgcolor="#0A0B0D" style="background-color:#0A0B0D;padding:16px 18px 15px;font-family:' + FONT + ';color:#FFFFFF">' +
        '<div style="font-family:' + FONT + ';font-size:13px;line-height:1.4;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;color:#FFFFFF">' + darkInline(split.title) + '</div>' +
        (split.badge
          ? '<div style="display:inline-block;margin-top:8px;padding:3px 10px;border-radius:999px;background-color:#172554;border:1px solid #2E7DFF;color:#93C5FD;font-family:' + FONT + ';font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase">' + darkInline(split.badge) + '</div>'
          : '') +
        '</td></tr>';
    }

    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#111827" style="margin:4px 0 16px;width:100%;border-radius:12px;overflow:hidden;border:1px solid #1E293B;background-color:#111827">' +
      '<tr><td bgcolor="#2E7DFF" style="height:3px;background-color:#2E7DFF;font-size:0;line-height:0;color:#2E7DFF">&nbsp;</td></tr>' +
      header +
      '<tr><td bgcolor="#111827" style="background-color:#111827;padding:14px 12px 10px;font-family:' + FONT + ';color:#F8FAFC">' + body.join('') + '</td></tr>' +
      '</table>';
  }

  function pStyle() {
    return 'margin:0 0 14px;font-family:' + FONT + ';font-size:16px;line-height:1.65;color:' + SLATE + ';word-break:break-word';
  }

  function renderBody(raw) {
    var text = String(raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    var lines = text.split('\n');
    var html = [];
    var para = [];

    function flushPara() {
      if (!para.length) return;
      var inner = para.map(function (ln) { return formatInline(esc(ln)); }).join('<br>');
      html.push('<p style="' + pStyle() + '">' + inner + '</p>');
      para = [];
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var trimmed = line.trim();
      if (!trimmed) {
        flushPara();
        continue;
      }
      if (isBullet(line)) {
        flushPara();
        var untitled = collectBulletBlock(lines, i);
        html.push(renderScheduleCard('', untitled.items));
        i = untitled.next - 1;
        continue;
      }
      if (isHeading(trimmed) && !para.length) {
        flushPara();
        if (isCallout(trimmed)) {
          html.push('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 16px"><tr><td style="background:#eef4ff;border:1px solid #c9dbff;border-left:4px solid ' + BLUE + ';border-radius:10px;padding:14px 16px;font-family:' + FONT + ';font-size:15px;line-height:1.45;font-weight:800;letter-spacing:.02em;color:' + NAVY + '">' + formatInline(esc(trimmed)) + '</td></tr></table>');
        } else {
          var look = nextContentIndex(lines, i + 1);
          if (look < lines.length && isBullet(lines[look])) {
            var fused = collectBulletBlock(lines, look);
            html.push(renderScheduleCard(trimmed, fused.items));
            i = fused.next - 1;
            continue;
          }
          html.push('<p style="margin:18px 0 10px;font-family:' + FONT + ';font-size:13px;line-height:1.4;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:' + NAVY + '">' + formatInline(esc(trimmed)) + '</p>');
        }
        continue;
      }
      para.push(trimmed);
    }
    flushPara();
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
