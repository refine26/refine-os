/* Refine Soccer Training — broadcast merge tags + audience helpers.
   Used by staff-ops.js and npm test. Never sends mail. */
(function (root) {
  'use strict';

  var TAGS = [
    { tag: '{{first_name}}', hint: 'Parent or player first name' },
    { tag: '{{last_name}}', hint: 'Family last name' },
    { tag: '{{full_name}}', hint: 'First and last name' },
    { tag: '{{parent_greeting}}', hint: 'Hi Mr./Mrs. Lastname, or Hi Refine Family' },
    { tag: '{{email}}', hint: 'Recipient email' },
    { tag: '{{location}}', hint: 'San Diego or Kansas City' },
    { tag: '{{credits}}', hint: 'Usable credits remaining' }
  ];

  function trim(s) { return String(s == null ? '' : s).trim(); }

  function splitName(rec) {
    rec = rec || {};
    var first = trim(rec.first_name || rec.first);
    var last = trim(rec.last_name || rec.last);
    if (!first && rec.name) {
      var parts = trim(rec.name).split(/\s+/).filter(Boolean);
      first = parts[0] || '';
      if (!last) last = parts.slice(1).join(' ');
    }
    return { first: first, last: last };
  }

  function regionOf(loc) {
    var s = String(loc || '').toLowerCase();
    if (/san diego|\bsd\b|refine sd/.test(s)) return 'SD';
    if (!trim(loc)) return '';
    return 'KC';
  }

  function locationLabel(loc) {
    var r = regionOf(loc);
    if (r === 'SD') return 'San Diego';
    if (r === 'KC') return 'Kansas City';
    return '';
  }

  function parentGreeting(rec) {
    var n = splitName(rec);
    if (n.last) return 'Hi Mr./Mrs. ' + n.last;
    return 'Hi Refine Family';
  }

  function values(rec) {
    rec = rec || {};
    var n = splitName(rec);
    var credits = rec.credits;
    if (credits == null && rec.credits_remaining != null) credits = rec.credits_remaining;
    return {
      first_name: n.first || 'there',
      last_name: n.last || '',
      full_name: (n.first + ' ' + n.last).trim() || 'Refine Family',
      parent_greeting: parentGreeting(rec),
      email: trim(rec.email),
      location: locationLabel(rec.location),
      credits: credits == null || credits === '' ? '' : String(Math.max(0, Number(credits) || 0))
    };
  }

  function apply(text, rec) {
    var v = values(rec);
    return String(text == null ? '' : text).replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, function (all, key) {
      var k = String(key || '').toLowerCase();
      return Object.prototype.hasOwnProperty.call(v, k) ? v[k] : all;
    });
  }

  function hasTags(text) {
    return /\{\{\s*[a-z_]+\s*\}\}/i.test(String(text || ''));
  }

  function sampleRecipient(rows) {
    var list = Array.isArray(rows) ? rows : [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i] || {};
      var n = splitName(r);
      if (n.first || n.last) return r;
    }
    return list[0] || {
      first_name: 'Alex',
      last_name: 'Rivera',
      name: 'Alex Rivera',
      email: 'alex@example.com',
      location: 'San Diego - Refine SD',
      credits: 2
    };
  }

  var api = {
    TAGS: TAGS,
    splitName: splitName,
    parentGreeting: parentGreeting,
    values: values,
    apply: apply,
    hasTags: hasTags,
    sampleRecipient: sampleRecipient,
    regionOf: regionOf,
    locationLabel: locationLabel
  };

  root.RefineBroadcastMerge = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
