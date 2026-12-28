/* San Diego client booking window. Kansas City and staff bookings are unchanged.
   Clients cannot book a covered session that starts within 6 hours. */
(function (root) {
  'use strict';

  var MSG = 'This is within our 6-hour booking period. If you would like to book into this session, please text or call (785) 260-4474.';
  var WINDOW_MS = 6 * 3600 * 1000;
  var PHONE = '+17852604474';

  function isSD(loc) {
    if (typeof locIsSD === 'function') return locIsSD(loc);
    return /san diego|\bsd\b|refine sd/.test(String(loc || '').toLowerCase());
  }

  function clientSelfBook() {
    return typeof CLIENT_LOGIN !== 'undefined' && CLIENT_LOGIN;
  }

  function zoneFor(loc) {
    return isSD(loc) ? 'America/Los_Angeles' : 'America/Chicago';
  }

  function zonedStartMs(dateISO, hhmm, loc) {
    var t = String(hhmm || '00:00').slice(0, 5);
    var bits = String(dateISO || '').split('-').map(Number);
    var hm = t.split(':').map(Number);
    if (bits.length < 3 || !bits[0]) return NaN;
    var y = bits[0], mo = bits[1], d = bits[2], h = hm[0] || 0, mi = hm[1] || 0;
    var utc = Date.UTC(y, mo - 1, d, h, mi, 0);
    var zone = zoneFor(loc);
    for (var i = 0; i < 3; i++) {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
      }).formatToParts(new Date(utc));
      var get = function (type) {
        var p = parts.find(function (x) { return x.type === type; });
        return Number(p && p.value);
      };
      var asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
      var wanted = Date.UTC(y, mo - 1, d, h, mi, 0);
      utc += wanted - asUTC;
    }
    return utc;
  }

  function within24h(dateISO, hhmm, loc, nowMs) {
    var start = zonedStartMs(dateISO, hhmm, loc);
    var now = nowMs == null ? Date.now() : nowMs;
    return isFinite(start) && start < now + WINDOW_MS;
  }

  function isWindowMessage(msg) {
    // Match the current window copy and the previous window copy during rollout.
    return /(?:6|24)-hour booking period/i.test(String(msg || ''));
  }

  function shouldBlockPrivate(loc, dateISO, hhmm, nowMs) {
    return isSD(loc) && within24h(dateISO, hhmm, loc, nowMs);
  }

  function shouldBlockGroup(loc, dateISO, hhmm, bookedCount, nowMs) {
    return isSD(loc) && within24h(dateISO, hhmm, loc, nowMs) && Number(bookedCount || 0) < 1;
  }

  var api = {
    message: MSG,
    phone: PHONE,
    isSD: isSD,
    within24h: within24h,
    zonedStartMs: zonedStartMs,
    shouldBlockPrivate: shouldBlockPrivate,
    shouldBlockGroup: shouldBlockGroup,
    isWindowMessage: isWindowMessage
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SD24 = api;

  if (typeof document === 'undefined') return;

  function show() {
    var html = '<div class="modal-bg" id="modalBg" onclick="if(event.target===this)closeModal()"><div class="modal sd24" style="max-width:420px">' +
      '<div class="modal-h"><div><h3>6-hour booking period</h3><div class="hint">San Diego</div></div><button class="x" type="button" onclick="closeModal()" aria-label="Close">×</button></div>' +
      '<div class="modal-b"><p class="sd24-copy">' + MSG + '</p>' +
      '<div class="sd24-acts">' +
        '<a class="btn btn-primary" href="tel:' + PHONE + '">Call (785) 260-4474</a>' +
        '<a class="btn" href="sms:' + PHONE + '">Text (785) 260-4474</a>' +
      '</div></div>' +
      '<div class="modal-f"><button class="btn" type="button" onclick="closeModal()">Close</button></div>' +
    '</div></div>';
    if (typeof closeModal === 'function') closeModal();
    document.body.insertAdjacentHTML('beforeend', html);
  }
  root.sd24Show = show;

  if (!document.getElementById('sd24Styles')) {
    var css = document.createElement('style');
    css.id = 'sd24Styles';
    css.textContent = '.sd24-copy{font-size:15px;line-height:1.45;margin:0 0 14px}.sd24-acts{display:flex;flex-direction:column;gap:8px}.sd24-acts .btn{min-height:44px;justify-content:center;text-align:center;width:100%}';
    document.head.appendChild(css);
  }

  function eventLoc(e) {
    return (e && (e.loc || e.location)) || '';
  }

  async function bookedCount(evid, iso) {
    if (typeof sb === 'undefined' || !sb) return 0;
    try {
      var named = await sb.rpc('sd_class_active_booked', { p_class_id: evid, p_date: iso });
      if (!named.error && named.data != null) return Number(named.data) || 0;
    } catch (e) {}
    try {
      var r = await sb.rpc('booked_count', { p_class_id: evid, p_date: iso });
      if (!r.error && r.data != null) return Number(r.data) || 0;
    } catch (e2) {}
    return 0;
  }

  async function blockGroupIfNeeded(evid, iso) {
    if (!clientSelfBook()) return false;
    var e = typeof findEvent === 'function' ? findEvent(evid, iso) : null;
    if (!e) return false;
    var loc = eventLoc(e);
    if (!isSD(loc) || !within24h(iso, e.start, loc)) return false;
    var booked = await bookedCount(evid, iso);
    if (shouldBlockGroup(loc, iso, e.start, booked)) {
      show();
      return true;
    }
    return false;
  }

  function blockPrivateIfNeeded(loc, dateISO, start) {
    if (!clientSelfBook()) return false;
    if (shouldBlockPrivate(loc, dateISO, start)) {
      show();
      return true;
    }
    return false;
  }

  if (typeof rbOpenBook === 'function') {
    var openBook = rbOpenBook;
    rbOpenBook = async function (evid, iso, forId) {
      if (await blockGroupIfNeeded(evid, iso)) return;
      return openBook.apply(this, arguments);
    };
    root.rbOpenBook = rbOpenBook;
  }

  if (typeof rbDoBook === 'function') {
    var doBook = rbDoBook;
    rbDoBook = async function (evid, iso, pid) {
      if (await blockGroupIfNeeded(evid, iso)) return;
      return doBook.apply(this, arguments);
    };
    root.rbDoBook = rbDoBook;
  }

  if (typeof cliveBookPurchase === 'function') {
    var buyBook = cliveBookPurchase;
    cliveBookPurchase = async function (evid, date) {
      if (await blockGroupIfNeeded(evid, date)) return;
      return buyBook.apply(this, arguments);
    };
    root.cliveBookPurchase = cliveBookPurchase;
  }

  if (typeof cliveBuyAndBook === 'function') {
    var buyAndBook = cliveBuyAndBook;
    cliveBuyAndBook = async function (pkgId, evid, date) {
      if (await blockGroupIfNeeded(evid, date)) return;
      return buyAndBook.apply(this, arguments);
    };
    root.cliveBuyAndBook = cliveBuyAndBook;
  }

  if (typeof cliveBookLegacy === 'function') {
    var legacyBook = cliveBookLegacy;
    cliveBookLegacy = async function (evid, date) {
      if (await blockGroupIfNeeded(evid, date)) return;
      return legacyBook.apply(this, arguments);
    };
    root.cliveBookLegacy = cliveBookLegacy;
  }

  if (typeof bookPrivate === 'function') {
    var bookPv = bookPrivate;
    bookPrivate = async function (start, end, loc, coach, dateISO) {
      var date = dateISO || (typeof state !== 'undefined' && state.pvDate) || '';
      if (blockPrivateIfNeeded(loc, date, start)) return;
      return bookPv.apply(this, arguments);
    };
    root.bookPrivate = bookPrivate;
  }

  if (typeof cliveDoPrivate === 'function') {
    var doPrivate = cliveDoPrivate;
    cliveDoPrivate = async function () {
      var pv = typeof RB !== 'undefined' && RB.pv;
      if (pv && blockPrivateIfNeeded(pv.loc, pv.slot && pv.slot.date, pv.start)) return;
      return doPrivate.apply(this, arguments);
    };
    root.cliveDoPrivate = cliveDoPrivate;
  }

  if (typeof cliveStartPrivatePay === 'function') {
    var payPrivate = cliveStartPrivatePay;
    cliveStartPrivatePay = function () {
      var pv = typeof RB !== 'undefined' && RB.pv;
      if (pv && blockPrivateIfNeeded(pv.loc, pv.slot && pv.slot.date, pv.start)) return;
      return payPrivate.apply(this, arguments);
    };
    root.cliveStartPrivatePay = cliveStartPrivatePay;
  }

  if (typeof clrSubmit === 'function') {
    var submit = clrSubmit;
    clrSubmit = async function () {
      var f = typeof CLR !== 'undefined' && CLR.form;
      if (clientSelfBook() && f && isSD(f.loc)) {
        var hit = (f.wins || []).some(function (w) { return within24h(w.date, w.from, f.loc); });
        if (hit) { show(); return; }
      }
      return submit.apply(this, arguments);
    };
    root.clrSubmit = clrSubmit;
  }

  if (typeof rbRpc === 'function') {
    var rpc = rbRpc;
    rbRpc = async function () {
      var r = await rpc.apply(this, arguments);
      if (clientSelfBook() && r && !r.ok && isWindowMessage(r.message)) show();
      return r;
    };
    root.rbRpc = rbRpc;
  }
})(typeof window !== 'undefined' ? window : global);
