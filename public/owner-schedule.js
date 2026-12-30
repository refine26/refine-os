/* Simplified schedule for a coach record with agenda_schedule = true.
   Everyone else keeps the existing Schedule screen. */
(function (root) {
  'use strict';

  function isActiveBooking(row) {
    if (!row) return false;
    var status = String(row.status || '');
    if (typeof StaffFixes !== 'undefined' && StaffFixes.isCancelStatus(status)) return false;
    if (/cancel/i.test(status)) return false;
    if (String(row.cancel_reason || '') === 'early_cancel') return false;
    return true;
  }

  function sessionCapacity(classCap, overrideCap) {
    var over = Number(overrideCap);
    if (isFinite(over) && over > 0) return over;
    var cap = Number(classCap);
    if (isFinite(cap) && cap > 0) return cap;
    return 8;
  }

  function fillLabel(booked, capacity) {
    return Math.max(0, Number(booked) || 0) + '/' + sessionCapacity(capacity);
  }

  var countsApi = { isActiveBooking: isActiveBooking, sessionCapacity: sessionCapacity, fillLabel: fillLabel };
  root.OwnerScheduleCounts = countsApi;
  if (typeof module !== 'undefined' && module.exports) module.exports = countsApi;

  if (typeof renderSchedule !== 'function' || typeof StaffFixes === 'undefined') return;

  var prev = renderSchedule;
  var scheduleOpen = false;
  var OS = window.OwnerSchedule = {
    view: 'week',
    kind: 'all',
    loc: 'sd',
    anchor: null
  };

  function enabled() {
    return StaffFixes.agendaScheduleEnabled(typeof AUTH_COACH !== 'undefined' ? AUTH_COACH : null);
  }

  function access() {
    var owner = false;
    try { owner = typeof isOwnerFlag !== 'undefined' ? !!isOwnerFlag : false; } catch (e) {}
    // Owners are in app_admins. AUTH_OWNER is set at sign-in when that lookup succeeds.
    if (typeof AUTH_OWNER !== 'undefined' && AUTH_OWNER) owner = true;
    return StaffFixes.staffAccessRegions(typeof AUTH_COACH !== 'undefined' ? AUTH_COACH : null, owner);
  }

  function isoToday() { return toISO(new Date()); }

  function rangeDays() {
    var anchor = parseISO(OS.anchor || state.schedAnchor || isoToday());
    if (OS.view === 'day') return [anchor];
    if (OS.view === 'week') {
      var mon = mondayOf(anchor);
      return Array.from({ length: 7 }, function (_, i) { return addDays(mon, i); });
    }
    var y = anchor.getFullYear(), m = anchor.getMonth();
    var n = new Date(y, m + 1, 0).getDate();
    var days = [];
    for (var d = 1; d <= n; d++) days.push(new Date(y, m, d));
    return days;
  }

  function move(dir) {
    var anchor = parseISO(OS.anchor || isoToday());
    if (OS.view === 'month') OS.anchor = toISO(new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1));
    else OS.anchor = toISO(addDays(anchor, dir * (OS.view === 'week' ? 7 : 1)));
    renderSchedule();
  }

  function kindOk(kind) {
    return OS.kind === 'all' || OS.kind === kind;
  }

  window.osSet = function (key, value) {
    OS[key] = value;
    renderSchedule();
  };
  window.osMove = move;
  window.osToday = function () { OS.anchor = isoToday(); renderSchedule(); };

  async function loadItems(days) {
    var from = toISO(days[0]);
    var to = toISO(days[days.length - 1]);
    var items = [];
    days.forEach(function (d) {
      var iso = toISO(d);
      (typeof eventsForDate === 'function' ? eventsForDate(iso) : []).forEach(function (e) {
        if (e.type && e.type !== 'class') return;
        if (!StaffFixes.locationMatches(OS.loc, e.loc || e.location || '')) return;
        items.push({
          date: iso, time: e.start || '', kind: 'class',
          title: e.name || 'Group class',
          meta: (e.coach || '') + (e.loc ? ' • ' + locShort(e.loc) : ''),
          id: e.id,
          cap: e.cap
        });
      });
    });
    if (typeof sb !== 'undefined' && sb) {
      try {
        var ap = await sb.from('appointments').select('*').gte('date', from).lte('date', to).order('start_time');
        (ap.data || []).forEach(function (a) {
          if (StaffFixes.isCancelStatus(a.status)) return;
          if (!StaffFixes.locationMatches(OS.loc, a.location || '')) return;
          items.push({
            date: String(a.date).slice(0, 10),
            time: a.start_time || '',
            kind: 'private',
            title: (a.lesson_type === 'private_gk' ? 'GK private' : 'Private') + ' — ' + (a.client_name || ''),
            meta: (a.coach || '') + (a.location ? ' • ' + locShort(a.location) : ''),
            id: a.id
          });
        });
      } catch (e) {}
      try {
        var lr = await sb.rpc('rb_lr_staff_list', { p_status: 'open', p_limit: 200 });
        var rows = [];
        if (!lr.error) {
          var data = lr.data;
          rows = Array.isArray(data) ? data : (data && (data.rows || data.requests || data.data)) || [];
        }
        rows.forEach(function (r) {
          if (!StaffFixes.locationMatches(OS.loc, r.location || r.offer_location || '')) return;
          var wins = Array.isArray(r.windows) ? r.windows : [];
          var dates = wins.map(function (w) { return w.date; }).filter(Boolean);
          if (r.offer_date) dates.push(r.offer_date);
          if (!dates.length) dates = [from];
          dates.forEach(function (iso) {
            iso = String(iso).slice(0, 10);
            if (iso < from || iso > to) return;
            items.push({
              date: iso,
              time: (wins[0] && wins[0].from) || r.offer_start || '',
              kind: 'request',
              title: 'Request — ' + (r.player_name || 'Player'),
              meta: (r.status === 'offered' ? 'Offered, waiting on family' : 'Needs an answer') + (r.location ? ' • ' + locShort(r.location) : ''),
              id: r.id,
              pending: r.status === 'pending' || r.status === 'offered'
            });
          });
        });
      } catch (e) {}
    }
    await fillClassCounts(items, from, to);
    return items.filter(function (it) { return kindOk(it.kind); });
  }

  async function fillClassCounts(items, from, to) {
    var classes = items.filter(function (it) { return it.kind === 'class'; });
    if (!classes.length || typeof sb === 'undefined' || !sb) return;
    try {
      var packed = await Promise.all([
        sb.from('bookings').select('class_id,class_date,status,cancel_reason').gte('class_date', from).lte('class_date', to).limit(10000),
        sb.from('class_session_overrides').select('class_id,class_date,capacity,ext_booked').gte('class_date', from).lte('class_date', to)
      ]);
      if ((packed[0] && packed[0].error) || (packed[1] && packed[1].error)) return;
      var booked = {};
      ((packed[0] && packed[0].data) || []).forEach(function (b) {
        if (!isActiveBooking(b)) return;
        var key = b.class_id + '|' + String(b.class_date).slice(0, 10);
        booked[key] = (booked[key] || 0) + 1;
      });
      var overrides = {};
      ((packed[1] && packed[1].data) || []).forEach(function (o) {
        overrides[o.class_id + '|' + String(o.class_date).slice(0, 10)] = o;
      });
      classes.forEach(function (it) {
        var key = it.id + '|' + it.date;
        var ov = overrides[key] || {};
        var n = (booked[key] || 0) + (Number(ov.ext_booked) || 0);
        var cap = sessionCapacity(it.cap, ov.capacity);
        it.booked = n;
        it.cap = cap;
        it.fill = fillLabel(n, cap);
      });
    } catch (e) {}
  }

  function label() {
    var anchor = parseISO(OS.anchor || isoToday());
    if (OS.view === 'month') return anchor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    if (OS.view === 'week') {
      var mon = mondayOf(anchor);
      return mon.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' – ' + addDays(mon, 6).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    }
    return anchor.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  }

  function select(id, value, options, onchange) {
    return '<label class="os-field"><span>' + id + '</span><select onchange="' + onchange + '">' +
      options.map(function (o) {
        return '<option value="' + esc(o.id) + '"' + (o.id === value ? ' selected' : '') + '>' + esc(o.label) + '</option>';
      }).join('') + '</select></label>';
  }

  renderSchedule = async function () {
    if (state.mod !== 'schedule') { scheduleOpen = false; return prev.apply(this, arguments); }
    if (!enabled()) { scheduleOpen = false; return prev.apply(this, arguments); }

    if (!scheduleOpen) {
      OS.loc = StaffFixes.defaultScheduleLocation();
      OS.view = OS.view || 'week';
      OS.kind = OS.kind || 'all';
      OS.anchor = state.schedAnchor || isoToday();
      scheduleOpen = true;
    }

    var locs = StaffFixes.scheduleLocations({ access: access() });
    if (!locs.some(function (l) { return l.id === OS.loc; })) OS.loc = 'sd';

    app.innerHTML =
      '<div class="page-head"><div><h1>Schedule</h1><div class="hint">Your agenda • San Diego opens first</div></div>' +
        '<button class="btn" onclick="staffBookPrivate({date:\'' + jsa(OS.anchor || isoToday()) + '\'})">＋ Private Lesson</button></div>' +
      '<div class="os-bar">' +
        select('When', OS.view, [{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }], "osSet('view', this.value)") +
        select('Show', OS.kind, [{ id: 'all', label: 'All' }, { id: 'class', label: 'Group classes' }, { id: 'private', label: 'Private sessions' }, { id: 'request', label: 'Requests' }], "osSet('kind', this.value)") +
        select('Location', OS.loc, locs, "osSet('loc', this.value)") +
      '</div>' +
      '<div class="os-nav"><button class="btn" onclick="osToday()">Today</button>' +
        '<button class="iconbtn" onclick="osMove(-1)">‹</button><button class="iconbtn" onclick="osMove(1)">›</button>' +
        '<strong>' + esc(label()) + '</strong></div>' +
      '<div id="osList" class="os-list"><div class="hint">Loading agenda…</div></div>';

    var days = rangeDays();
    var items = await loadItems(days);
    if (state.mod !== 'schedule' || !enabled()) return;
    var box = document.getElementById('osList');
    if (!box) return;
    var by = {};
    items.forEach(function (it) { (by[it.date] = by[it.date] || []).push(it); });
    var html = '';
    days.forEach(function (d) {
      var iso = toISO(d);
      var list = (by[iso] || []).sort(function (a, b) { return String(a.time).localeCompare(String(b.time)); });
      if (OS.view !== 'day' && !list.length) return;
      html += '<section class="os-day"><h2>' + d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + '</h2>';
      if (!list.length) html += '<div class="hint">Nothing on this day.</div>';
      list.forEach(function (it) {
        var click = it.kind === 'private' ? 'apptDetail(\'' + jsa(it.id) + '\')' :
          it.kind === 'request' ? 'osActRequest(\'' + jsa(it.id) + '\')' :
          'openEventDetail(\'' + jsa(it.id) + '\',\'' + iso + '\')';
        if (it.kind === 'request') {
          html += '<div class="os-item k-request pending">' +
            '<div class="os-req-top"><span class="os-time">' + esc(it.time ? t12(it.time) : '—') + '</span>' +
            '<span class="os-body"><b>' + esc(it.title) + '</b><small>' + esc(it.meta || '') + '</small></span>' +
            '<span class="os-tag">Request</span></div>' +
            '<span class="os-req-acts"><button type="button" class="btn btn-primary" onclick="typeof lrApprove===\'function\'&&lrApprove(\'' + jsa(it.id) + '\')">Approve</button>' +
            '<button type="button" class="btn" onclick="osActRequest(\'' + jsa(it.id) + '\')">Offer a time</button>' +
            '<button type="button" class="btn" onclick="typeof lrDecline===\'function\'&&lrDecline(\'' + jsa(it.id) + '\')">Decline</button></span></div>';
        } else {
          html += '<button type="button" class="os-item k-' + it.kind + '" onclick="' + click + '">' +
            '<span class="os-time">' + esc(it.time ? t12(it.time) : '—') + '</span>' +
            '<span class="os-body"><b>' + esc(it.title) + '</b><small>' + esc(it.meta || '') + '</small>' +
            (it.kind === 'class' && it.fill ? '<small class="os-count' + (it.cap > 0 && it.booked >= it.cap ? ' full' : '') + '">' + esc(it.fill) + '</small>' : '') +
            '</span>' +
            '<span class="os-tag">' + (it.kind === 'class' ? 'Group' : 'Private') + '</span></button>';
        }
      });
      html += '</section>';
    });
    box.innerHTML = html || '<div class="empty">Nothing on the agenda for these filters.</div>';
  };
  window.renderSchedule = renderSchedule;

  window.osActRequest = function (id) {
    if (typeof lrOffer === 'function') lrOffer(id);
    else alert('Open Lesson requests to answer this one.');
  };

  // Leaving Schedule resets the next open back to San Diego.
  var prevRender = typeof render === 'function' ? render : null;
  if (prevRender) {
    render = function () {
      if (state.mod !== 'schedule') scheduleOpen = false;
      return prevRender.apply(this, arguments);
    };
    window.render = render;
  }

  var css = document.createElement('style');
  css.textContent = [
    '.os-bar{display:grid;grid-template-columns:1fr;gap:8px;margin:0 0 12px}',
    '@media(min-width:720px){.os-bar{grid-template-columns:repeat(3,minmax(0,1fr))}}',
    '.os-field{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:700;color:var(--ink-2)}',
    '.os-field select{min-height:44px;border:1px solid var(--line);border-radius:12px;padding:8px 12px;font:inherit;background:#fff;color:var(--ink)}',
    '.os-nav{display:flex;gap:8px;align-items:center;margin:0 0 12px}',
    '.os-day{margin:18px 0 14px}',
    '.os-day:first-child{margin-top:2px}',
    '.os-day h2{font-size:16px;font-weight:800;margin:0 0 8px;color:#101522;letter-spacing:-0.01em}',
    '.os-item{width:100%;display:flex;gap:10px;align-items:center;text-align:left;border:1px solid var(--line);background:#fff;border-radius:12px;padding:10px 12px;margin:0 0 8px;border-left:4px solid #2e7dff}',
    '.os-item.k-private{border-left-color:#15803d}',
    '.os-item.k-request{border-left-color:#dc2626;background:#fff5f5}',
    '.os-list{max-width:100%;overflow-x:hidden}',
    '.os-item{max-width:100%;box-sizing:border-box}',
    '.os-item.k-request{display:flex;flex-direction:column;align-items:stretch;gap:8px}',
    '.os-req-top{display:flex;gap:10px;align-items:flex-start;min-width:0;width:100%}',
    '.os-req-top .os-body{flex:1;min-width:0}',
    '.os-req-top .os-tag{flex:0 0 auto}',
    '.os-item.pending{box-shadow:inset 0 0 0 2px rgba(220,38,38,.28)}',
    '.os-time{flex:0 0 72px;font-weight:800}',
    '.os-body{flex:1;min-width:0;display:flex;flex-direction:column}',
    '.os-body small{color:var(--ink-2)}',
    '.os-count{display:inline-block;margin-top:3px;font-size:12px;font-weight:800;color:#1e63e6}',
    '.os-count.full{color:#b42318}',
    '.os-tag{font-size:11px;font-weight:800;border-radius:999px;padding:3px 8px;background:#eef2fe;color:#1e63e6}',
    '.os-item.k-private .os-tag{background:#e8f8ee;color:#166534}',
    '.os-item.k-request .os-tag{background:#fee2e2;color:#b91c1c}',
    '.os-req-acts{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;width:100%}',
    '.os-req-acts .btn{flex:1 1 96px;min-height:40px;min-width:0}'
  ].join('');
  document.head.appendChild(css);
})(typeof window !== 'undefined' ? window : global);
