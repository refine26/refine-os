/* =====================================================================
   Refine OS · Coach Mobile (phase 1)  —  coach-app.js
   Drop-in for the single-file index.html. Vanilla JS, no build, no storage.
   Load AFTER the main <script> (it reuses sb, state, app, COACH, TCLASSES,
   eventsForDate, coachMine, toISO, parseISO, addDays, t12, esc, tName,
   closeModal, coachFeedbackModal, doLogout, subscribeCalModal, RENDER_GEN).

   What it does
   - Replaces the Coach view's Today tab with a phone-first shell:
     Today (date strip + session cards) · Check-in (live/next roster) ·
     Clients (lookup + quick note) · More (the existing coach tabs).
   - One-tap Present / No-show on bookings & appointments, optimistic UI,
     undo toast, in-memory retry queue when the signal drops.
   - Writes ONLY the columns the app already writes:
       bookings.status / bookings.checked_in_at
       appointments.status / appointments.checked_in_at
       client_notes (client_id, body, category, pinned, author)
     with the app's own status strings ('Attended', 'No-show').
   Phase 2 adds
   - Skill-tag chips per athlete per session → session_feedback.skills (text[]),
     optional 1–5 rating → coach_overall, note → coach_notes (same row shape
     saveCoachFeedback() writes; upsert by booking_id).
   - "Notes due" badges (Attended athletes with no coach_done feedback) on
     Today cards and the Today tab in the bottom nav.
   - checked_in_by audit: written only if a one-time probe finds the column.
   - Live roster: Supabase realtime (the app already uses sb.channel) with a
     30s poll fallback that pauses while the page is hidden.
   - Never writes to WellnessLiving and never uses localStorage.
   ===================================================================== */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  if (window.__CLIENT_ONLY === true) return;            // client build: no coach surfaces
  if (typeof renderCoachPortal !== 'function') { console.warn('[coach-app] renderCoachPortal not found; not installed'); return; }

  /* Edit this list to change the chips coaches can tap (about 10 works best on a phone).
     Saved as plain text into session_feedback.skills, so renaming a tag later
     does not rewrite old sessions. Can also be set as window.COACH_SKILL_TAGS before load. */
  var COACH_SKILL_TAGS = window.COACH_SKILL_TAGS = (Array.isArray(window.COACH_SKILL_TAGS) && window.COACH_SKILL_TAGS.length) ? window.COACH_SKILL_TAGS : [
    'First touch', 'Weak foot', 'Passing', 'Dribbling', 'Finishing',
    'Scanning', '1v1 defending', 'Positioning', 'Speed & agility', 'Effort'
  ];

  var CFG = window.CA_CFG = Object.assign({
    PRESENT: 'Attended',          // same strings markAttendance / coachMark / kioskCheckin use
    NOSHOW: 'No-show',
    BOOKED: 'Booked',             // label for "not marked" (DB value may be null → shown as Booked)
    CANCELLED: 'Cancelled',
    undoMs: 6000,
    stripBack: 1, stripFwd: 6,    // date strip: yesterday … +6 days
    retryMs: [2000, 5000, 10000, 20000, 30000],
    searchMin: 2,
    noteCats: ['Note', 'Injury', 'Follow-up', 'Flag'], // subset of the categories saveNote() uses
    pollMs: 30000,                // roster poll when realtime is unavailable
    rtSafetyPollMs: 120000,       // slow safety poll even while realtime is connected
    rtTimeoutMs: 6000             // no SUBSCRIBED by then → fall back to polling
  }, window.CA_CFG || {});

  var LEGACY_TABS = { week: 'This week', clients: 'My athletes', earnings: 'Earnings', avail: 'Availability' };
  var legacyRender = renderCoachPortal;               // keep the original (coach picker + legacy tabs)

  var S = window.CA = {
    tab: 'today',          // today | roster | lookup | more
    date: null,            // ISO day shown in Today
    scope: 'mine',         // mine | all
    day: null,             // {iso, sessions:[...]}
    sid: null,             // open session id
    filter: 'all',         // roster filter
    rq: '',                // roster search
    gen: 0,
    queue: {},             // key -> {row, payload, seq, tries, timer, inflight}
    seq: 0,
    lookupQ: '',
    _lt: null,
    cols: {},              // probe cache: 'bookings.checked_in_by' -> true/false
    actor: null,           // who is marking (auth email, else coach name)
    dueToday: 0,
    live: null             // {ch, poll, iso, mode}
  };

  /* ------------------------------------------------------------ utils */
  function $id(i) { return document.getElementById(i); }
  function todayISO() { return toISO(new Date()); }
  function hhmm(s) { return String(s || '').slice(0, 5); }
  function mins(s) { var p = hhmm(s).split(':'); return (Number(p[0]) || 0) * 60 + (Number(p[1]) || 0); }
  function tt(s) { return s ? t12(hhmm(s)) : ''; }
  function first(n) { return String(n || '').trim().split(/\s+/)[0] || 'Athlete'; }
  function initials(n) { var p = String(n || '').trim().split(/\s+/); return ((p[0] || '')[0] || '') + ((p.length > 1 ? p[p.length - 1] : '')[0] || ''); }
  function locShort(l) { return String(l || '').split(' - ')[0]; }
  function isPresent(st) { return st === CFG.PRESENT; }
  function isNoShow(st) { return st === CFG.NOSHOW; }
  function isMarked(st) { return isPresent(st) || isNoShow(st); }
  function nowMins() { var d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
  function reduceMotion() { return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function buzz() { try { if (navigator.vibrate && !reduceMotion()) navigator.vibrate(12); } catch (e) {} }
  function dayLabel(iso, long) {
    var d = parseISO(iso);
    return d.toLocaleDateString('en-US', long ? { weekday: 'long', month: 'long', day: 'numeric' } : { weekday: 'short', month: 'short', day: 'numeric' });
  }
  async function q(builder, dflt) {
    try { var r = await builder; if (r && r.error) throw r.error; return (r && r.data) || dflt; }
    catch (e) { console.warn('[coach-app] read failed', e); return dflt; }
  }
  function coachLabel() { return COACH || 'All coaches'; }
  function scopeMine() { return S.scope === 'mine' && !!COACH; }
  function safeTerm(s) { return String(s || '').replace(/[,()%*\\:"']/g, ' ').trim().slice(0, 40); }

  /* One cheap read per column per page load: does table.col exist? Missing column → Postgres 42703
     (PostgREST may also answer PGRST204/400 mentioning the column). Unknown errors → treat as absent. */
  var probing = {};
  function hasCol(table, col) {
    var k = table + '.' + col;
    if (k in S.cols) return Promise.resolve(S.cols[k]);
    if (probing[k]) return probing[k];
    probing[k] = (async function () {
      var ok = false;
      try { var r = await sb.from(table).select(col).limit(1); ok = !(r && r.error); } catch (e) { ok = false; }
      S.cols[k] = ok; delete probing[k]; return ok;
    })();
    return probing[k];
  }
  async function actor() {
    if (S.actor) return S.actor;
    var em = '';
    try { if (sb.auth && sb.auth.getSession) { var r = await sb.auth.getSession(); em = (r && r.data && r.data.session && r.data.session.user && r.data.session.user.email) || ''; } } catch (e) {}
    S.actor = em || COACH || 'Staff'; return S.actor;
  }

  var ICON = {
    today: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    roster: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11l3 3 8-8"/><path d="M20 12v6a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h9"/></svg>',
    lookup: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>'
  };

  /* -------------------------------------------- shared chrome (once) */
  function ensureChrome() {
    if (!$id('caToast')) document.body.insertAdjacentHTML('beforeend',
      '<div id="caToast" class="ca-toast" role="status" aria-live="polite" hidden></div>' +
      '<div id="caSync" class="ca-sync" role="status" aria-live="polite" hidden></div>');
  }
  function bottomNav(active) {
    var items = [['today', 'Today'], ['roster', 'Check-in'], ['lookup', 'Clients'], ['more', 'More']];
    return '<nav class="ca-nav" aria-label="Coach">' + items.map(function (it) {
      return '<button type="button" data-ca="tab" data-v="' + it[0] + '" class="' + (active === it[0] ? 'on' : '') + '"' +
        (active === it[0] ? ' aria-current="page"' : '') + '>' + ICON[it[0]] + '<span>' + it[1] + '</span>' +
        (it[0] === 'today' ? '<i class="ca-nb" aria-label="notes due"' + (S.dueToday ? '' : ' hidden') + '>' + (S.dueToday > 99 ? '99+' : S.dueToday) + '</i>' : '') + '</button>';
    }).join('') + '</nav>';
  }
  function head(sub) {
    return '<header class="ca-head"><div class="ca-who"><div class="ca-hi">' + esc(sub) + '</div><div class="ca-name">' + esc(coachLabel()) + '</div></div>' +
      (COACH ? '<div class="ca-seg" role="group" aria-label="Whose sessions">' +
        '<button type="button" data-ca="scope" data-v="mine" aria-pressed="' + (S.scope === 'mine') + '">Mine</button>' +
        '<button type="button" data-ca="scope" data-v="all" aria-pressed="' + (S.scope === 'all') + '">All</button></div>' : '') +
      '</header>';
  }

  /* ------------------------------------------------------- data load */
  function normBooking(b) {
    return { key: 'bookings:' + b.id, table: 'bookings', id: b.id, client_id: b.client_id, name: b.client_name || 'Athlete',
      status: b.status || null, checked_in_at: b.checked_in_at || null, checked_in_by: b.checked_in_by || null, raw: b };
  }
  function normAppt(a) {
    return { key: 'appointments:' + a.id, table: 'appointments', id: a.id, client_id: a.client_id, name: a.client_name || 'Athlete',
      status: a.status || null, checked_in_at: a.checked_in_at || null, checked_in_by: a.checked_in_by || null, raw: a };
  }
  function finishRow(r) {
    r.base = isMarked(r.status) ? CFG.BOOKED : r.status;   // what "un-mark" goes back to
    r.confirmed = { status: r.status, checked_in_at: r.checked_in_at, checked_in_by: r.checked_in_by };
    var p = S.queue[r.key];                                  // keep unsynced local edits on refresh
    if (p) { apply(r, p.payload); p.row = r; }
    return r;
  }

  async function loadDay(iso) {
    var evs = [];
    try { evs = (typeof eventsForDate === 'function' ? eventsForDate(iso) : []).filter(function (e) { return e.type === 'class'; }); } catch (e) {}
    if (scopeMine()) evs = evs.filter(function (e) { return coachMine(e); });
    var ids = evs.map(function (e) { return e.id; });
    var apb = sb.from('appointments').select('*').eq('date', iso);
    if (scopeMine()) apb = apb.eq('coach', COACH);
    var res = await Promise.all([
      ids.length ? q(sb.from('bookings').select('*').eq('class_date', iso).in('class_id', ids), []) : Promise.resolve([]),
      q(apb.order('start_time'), [])
    ]);
    var bks = res[0].filter(function (b) { return b.status !== CFG.CANCELLED; });
    var aps = res[1].filter(function (a) { return a.status !== CFG.CANCELLED; });
    var sessions = evs.map(function (e) {
      return { sid: e.id, kind: 'class', name: e.name, start: e.start, end: e.end, coach: e.coach || '', loc: e.loc || '', cap: e.cap || 0, date: iso,
        rows: bks.filter(function (b) { return b.class_id === e.id; }).map(normBooking).map(finishRow)
          .sort(function (a, b) { return a.name.localeCompare(b.name); }) };
    });
    aps.forEach(function (a) {
      sessions.push({ sid: 'ap' + a.id, kind: 'appt', name: (a.lesson_type === 'private_gk' ? 'Goalkeeper' : 'Private') + ' lesson',
        start: hhmm(a.start_time), end: hhmm(a.end_time), coach: a.coach || '', loc: a.location || '', cap: 1, date: iso,
        rows: [finishRow(normAppt(a))] });
    });
    sessions.sort(function (a, b) { return String(a.start).localeCompare(String(b.start)); });
    // Feedback for every row of the day in one read. booking_id holds booking ids AND appointment ids
    // (existing app behaviour), so match on booking_id + client_id to avoid id collisions.
    var allRows = [].concat.apply([], sessions.map(function (s) { return s.rows; }));
    var fbIds = allRows.map(function (r) { return r.id; });
    var fbs = fbIds.length ? await q(sb.from('session_feedback').select('*').in('booking_id', fbIds), []) : [];
    allRows.forEach(function (r) {
      r.fb = fbs.find(function (f) { return String(f.booking_id) === String(r.id) && (!f.client_id || !r.client_id || String(f.client_id) === String(r.client_id)); }) || null;
    });
    return { iso: iso, sessions: sessions, at: Date.now() };
  }
  function counts(rows) {
    var c = { total: rows.length, inn: 0, ns: 0, due: 0 };
    rows.forEach(function (r) { if (isPresent(r.status)) { c.inn++; if (notesDue(r)) c.due++; } else if (isNoShow(r.status)) c.ns++; });
    c.left = c.total - c.inn - c.ns; return c;
  }
  // Notes are due for athletes marked present who have no finished coach feedback yet. No-shows never need notes.
  function notesDue(r) { return isPresent(r.status) && !(r.fb && r.fb.coach_done); }
  function sessionDue(s) { var ph = sessionPhase(s); return (ph === 'now' || ph === 'past') ? counts(s.rows).due : 0; }
  function updateDue() {
    if (S.day && S.day.iso === todayISO()) S.dueToday = S.day.sessions.reduce(function (n, s) { return n + sessionDue(s); }, 0);
    var b = document.querySelector('.ca-nav [data-v="today"] .ca-nb');
    if (b) { b.textContent = S.dueToday > 99 ? '99+' : S.dueToday; b.hidden = !S.dueToday; }
  }
  function sessionPhase(s) {
    if (s.date !== todayISO()) return s.date < todayISO() ? 'past' : 'future';
    var n = nowMins(), st = mins(s.start), en = s.end ? mins(s.end) : st + 60;
    if (n >= st - 15 && n <= en) return 'now';
    return n > en ? 'past' : 'future';
  }
  function findSession(sid) { return S.day && S.day.sessions.find(function (s) { return s.sid === sid; }); }
  function findRow(key) {
    if (!S.day) return null;
    for (var i = 0; i < S.day.sessions.length; i++) {
      var r = S.day.sessions[i].rows.find(function (x) { return x.key === key; }); if (r) return r;
    }
    return null;
  }

  /* -------------------------------------------------------- renderers */
  async function renderShell() {
    ensureChrome();
    document.body.classList.add('ca-on'); document.body.classList.remove('ca-legacy');
    if (!S.actor && sb) actor();
    if (S.tab === 'roster' && S.sid) return renderRoster();
    if (S.tab === 'roster') return renderNow();
    if (S.tab === 'lookup') return renderLookup();
    if (S.tab === 'more') return renderMore();
    return renderToday();
  }

  async function ensureDay(iso, force) {
    if (!force && S.day && S.day.iso === iso && S.day.scope === S.scope && Date.now() - S.day.at < 60000) return S.day;
    var d = await loadDay(iso); d.scope = S.scope; S.day = d; updateDue(); return d;
  }

  function stripHtml() {
    var t = parseISO(todayISO()), out = [];
    for (var i = -CFG.stripBack; i <= CFG.stripFwd; i++) {
      var d = addDays(t, i), iso = toISO(d), on = iso === S.date;
      out.push('<button type="button" class="ca-day' + (on ? ' on' : '') + (i === 0 ? ' today' : '') + '" data-ca="date" data-v="' + iso + '" aria-pressed="' + on + '">' +
        '<span>' + (i === 0 ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short' })) + '</span><b>' + d.getDate() + '</b></button>');
    }
    return '<nav class="ca-strip" aria-label="Choose a day">' + out.join('') + '</nav>';
  }

  function cardHtml(s) {
    var c = counts(s.rows), ph = sessionPhase(s), pct = c.total ? Math.round(c.inn / c.total * 100) : 0;
    var meta = [s.kind === 'appt' ? (s.rows[0] && s.rows[0].name) : (c.total + ' booked' + (s.cap ? ' · cap ' + s.cap : '')),
      scopeMine() ? '' : s.coach, locShort(s.loc)].filter(Boolean).map(esc).join(' · ');
    var due = sessionDue(s);
    var badge = (ph === 'now' ? '<span class="ca-badge now">Now</span>' : (s.kind === 'appt' ? '<span class="ca-badge appt">1:1</span>' : '')) +
      (due ? ' <span class="ca-badge due">' + due + ' note' + (due === 1 ? '' : 's') + ' due</span>' : '');
    var right = s.kind === 'appt'
      ? '<div class="ca-count ' + (isPresent(s.rows[0].status) ? 'ok' : isNoShow(s.rows[0].status) ? 'ns' : '') + '">' +
        (isPresent(s.rows[0].status) ? '✓<small>in</small>' : isNoShow(s.rows[0].status) ? '✕<small>no-show</small>' : '—<small>to mark</small>') + '</div>'
      : '<div class="ca-count' + (c.total && !c.left ? ' ok' : '') + '"><div><b>' + c.inn + '</b><span>/' + c.total + '</span></div><small>in</small></div>';
    return '<button type="button" class="ca-card ' + ph + ' k-' + s.kind + '" data-ca="open" data-v="' + esc(s.sid) + '">' +
      '<div class="ca-time"><b>' + esc(tt(s.start)) + '</b>' + (s.end ? '<small>' + esc(tt(s.end)) + '</small>' : '') + '</div>' +
      '<div class="ca-main"><div class="ca-nm">' + esc(s.name) + ' ' + badge + '</div><div class="ca-meta">' + meta + '</div>' +
      (s.kind === 'class' ? '<div class="ca-bar" aria-hidden="true"><i style="width:' + pct + '%"></i></div>' : '') + '</div>' + right + '</button>';
  }

  async function renderToday() {
    stopLive();
    var g = ++S.gen; S.date = S.date || todayISO();
    app.innerHTML = '<div class="ca">' + head(dayLabel(S.date, true)) + stripHtml() +
      '<div class="ca-sum" id="caSum">&nbsp;</div><div id="caList" class="ca-list">' +
      '<div class="ca-skel"></div><div class="ca-skel"></div><div class="ca-skel"></div></div></div>' + bottomNav('today');
    var on = app.querySelector('.ca-day.on'); if (on && on.scrollIntoView) try { on.scrollIntoView({ inline: 'center', block: 'nearest' }); } catch (e) {}
    var d = await ensureDay(S.date);
    if (g !== S.gen || state.view !== 'coach') return;
    paintToday(d);
  }
  function paintToday(d) {
    var list = $id('caList'), sum = $id('caSum'); if (!list) return;
    if (!d.sessions.length) {
      list.innerHTML = '<div class="ca-empty"><b>No sessions' + (scopeMine() ? ' for you' : '') + ' on ' + esc(dayLabel(d.iso)) + '.</b>' +
        (scopeMine() ? '<button type="button" class="ca-link" data-ca="scope" data-v="all">Show all coaches</button>' : '') + '</div>';
      sum.textContent = ''; return;
    }
    var all = [].concat.apply([], d.sessions.map(function (s) { return s.rows; })), c = counts(all);
    sum.innerHTML = '<span><b>' + d.sessions.length + '</b> session' + (d.sessions.length === 1 ? '' : 's') + ' · <b>' + c.inn + '</b>/' + c.total + ' checked in' +
      (c.ns ? ' · ' + c.ns + ' no-show' : '') + '</span><button type="button" class="ca-icon" data-ca="reload" aria-label="Refresh">↻</button>';
    list.innerHTML = d.sessions.map(cardHtml).join('');
    updateDue();
  }

  async function renderNow() {
    // Check-in tab: jump straight to the session that's on now (or next / latest today).
    var g = ++S.gen; S.date = todayISO();
    app.innerHTML = '<div class="ca"><div class="ca-skel"></div></div>' + bottomNav('roster');
    var d = await ensureDay(S.date);
    if (g !== S.gen || state.view !== 'coach') return;
    var ss = d.sessions;
    var pick = ss.find(function (s) { return sessionPhase(s) === 'now'; }) || ss.find(function (s) { return sessionPhase(s) === 'future'; }) || ss[ss.length - 1];
    if (!pick) { app.innerHTML = '<div class="ca">' + head('Check-in') + '<div class="ca-empty"><b>Nothing to check in today.</b><button type="button" class="ca-link" data-ca="tab" data-v="today">See the schedule</button></div></div>' + bottomNav('roster'); return; }
    S.sid = pick.sid; S.filter = 'all'; S.rq = ''; renderRoster();
  }

  function rowHtml(r, s) {
    var st = r.status, cls = isPresent(st) ? 'st-in' : isNoShow(st) ? 'st-ns' : '';
    var sub = isPresent(st) ? 'Checked in' + (r.checked_in_at ? ' ' + new Date(r.checked_in_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '')
      : isNoShow(st) ? 'No-show' : 'Not marked';
    var pend = S.queue[r.key] ? ' <span class="ca-pend" title="Saving">•</span>' : '';
    if (isPresent(st)) pend += (r.fb && r.fb.coach_done) ? ' · <span class="ca-done">notes ✓</span>' : (sessionPhase(s) !== 'future' ? ' · <span class="ca-due">notes due</span>' : '');
    var tagsN = r.fb && Array.isArray(r.fb.skills) ? r.fb.skills.length : 0;
    if (tagsN) pend += ' · ' + tagsN + ' tag' + (tagsN === 1 ? '' : 's');
    return '<li class="ca-row ' + cls + '" data-key="' + esc(r.key) + '">' +
      '<button type="button" class="ca-person" data-ca="client" data-v="' + esc(r.client_id || '') + '" data-key="' + esc(r.key) + '">' +
      '<span class="ca-av" aria-hidden="true">' + esc(initials(r.name).toUpperCase()) + '</span>' +
      '<span class="ca-pn"><b>' + esc(r.name) + '</b><small>' + esc(sub) + pend + '</small></span></button>' +
      '<div class="ca-acts">' +
      '<button type="button" class="ca-btn in" data-ca="mark" data-key="' + esc(r.key) + '" data-v="' + esc(CFG.PRESENT) + '" aria-pressed="' + isPresent(st) + '" aria-label="Mark ' + esc(r.name) + ' present">✓<span>Present</span></button>' +
      '<button type="button" class="ca-btn ns" data-ca="mark" data-key="' + esc(r.key) + '" data-v="' + esc(CFG.NOSHOW) + '" aria-pressed="' + isNoShow(st) + '" aria-label="Mark ' + esc(r.name) + ' no-show">✕<span>No-show</span></button>' +
      '</div></li>';
  }
  function visibleRows(s) {
    var qq = S.rq.toLowerCase();
    return s.rows.filter(function (r) {
      if (qq && r.name.toLowerCase().indexOf(qq) < 0) return false;
      if (S.filter === 'left') return !isMarked(r.status);
      if (S.filter === 'in') return isPresent(r.status);
      if (S.filter === 'ns') return isNoShow(r.status);
      if (S.filter === 'due') return notesDue(r);
      return true;
    });
  }
  async function renderRoster(force) {
    var g = ++S.gen;
    var s = findSession(S.sid);
    if (!s || force) {
      var iso = (s && s.date) || S.date || todayISO();
      app.innerHTML = '<div class="ca"><div class="ca-skel"></div><div class="ca-skel"></div></div>' + bottomNav('roster');
      await ensureDay(iso, true);
      if (g !== S.gen || state.view !== 'coach') return;
      s = findSession(S.sid);
      if (!s) { S.sid = null; return renderToday(); }
    }
    var c = counts(s.rows);
    var chips = [['all', 'All', c.total], ['left', 'To mark', c.left], ['in', 'Present', c.inn], ['ns', 'No-show', c.ns], ['due', 'Notes due', c.due]];
    app.innerHTML = '<div class="ca ca-r">' +
      '<header class="ca-rhead"><button type="button" class="ca-back" data-ca="back" aria-label="Back to schedule">‹</button>' +
      '<div class="ca-rt"><b>' + esc(s.name) + '</b><small>' + esc([tt(s.start) + (s.end ? '–' + tt(s.end) : ''), dayLabel(s.date), scopeMine() ? '' : s.coach, locShort(s.loc)].filter(Boolean).join(' · ')) + '</small></div>' +
      '<button type="button" class="ca-icon" data-ca="reload" aria-label="Refresh roster">↻</button></header>' +
      '<div class="ca-prog"><span id="caLive" class="ca-live"></span><div id="caProgTxt">' + progTxt(c) + '</div><div class="ca-bar big" aria-hidden="true"><i id="caProgBar" style="width:' + (c.total ? Math.round(c.inn / c.total * 100) : 0) + '%"></i></div></div>' +
      (s.rows.length > 1 ? '<div class="ca-chips" role="group" aria-label="Filter">' + chips.map(function (ch) {
        return '<button type="button" data-ca="filter" data-v="' + ch[0] + '" aria-pressed="' + (S.filter === ch[0]) + '">' + ch[1] + ' <span id="caChip_' + ch[0] + '">' + ch[2] + '</span></button>';
      }).join('') + '</div>' : '') +
      (s.rows.length > 10 ? '<input type="search" class="ca-input" id="caRq" placeholder="Find an athlete" value="' + esc(S.rq) + '" autocomplete="off" enterkeyhint="search">' : '') +
      '<ul class="ca-rows" id="caRows">' + rosterRowsHtml(s) + '</ul>' +
      (s.kind === 'class' && s.rows.length ? '<button type="button" class="ca-bulk" id="caBulk" data-ca="allin"' + (c.left ? '' : ' hidden') + '>Mark remaining ' + c.left + ' present</button>' : '') +
      '</div>' + bottomNav('roster');
    var rq = $id('caRq'); if (rq) rq.addEventListener('input', function () { S.rq = rq.value; $id('caRows').innerHTML = rosterRowsHtml(s); });
    startLive(s.date);
  }
  function rosterRowsHtml(s) {
    var v = visibleRows(s);
    if (!s.rows.length) return '<li class="ca-empty"><b>No one booked.</b><span class="hint">Bookings sync from WellnessLiving and the front desk.</span></li>';
    if (!v.length) return '<li class="ca-empty"><b>Nobody here.</b></li>';
    return v.map(function (r) { return rowHtml(r, s); }).join('');
  }
  function progTxt(c) {
    return '<b>' + c.inn + '</b> of ' + c.total + ' checked in' + (c.ns ? ' · <b>' + c.ns + '</b> no-show' : '') + (c.left ? ' · ' + c.left + ' to mark' : (c.total ? ' · all marked ✓' : '')) +
      (c.due ? ' · <span class="ca-due">' + c.due + ' note' + (c.due === 1 ? '' : 's') + ' due</span>' : '');
  }
  function refreshRosterBits(s) {
    var c = counts(s.rows);
    var t = $id('caProgTxt'); if (t) t.innerHTML = progTxt(c);
    var b = $id('caProgBar'); if (b) b.style.width = (c.total ? Math.round(c.inn / c.total * 100) : 0) + '%';
    [['all', c.total], ['left', c.left], ['in', c.inn], ['ns', c.ns], ['due', c.due]].forEach(function (x) { var e = $id('caChip_' + x[0]); if (e) e.textContent = x[1]; });
    var bk = $id('caBulk'); if (bk) { bk.hidden = !c.left; bk.textContent = 'Mark remaining ' + c.left + ' present'; }
    updateDue();
  }
  function repaintRow(r) {
    var s = findSession(S.sid); if (!s) return;
    var li = app.querySelector('.ca-row[data-key="' + cssEsc(r.key) + '"]');
    var keep = visibleRows(s).indexOf(r) >= 0;
    if (li) { if (keep) li.outerHTML = rowHtml(r, s); else li.remove(); }
    refreshRosterBits(s);
    if (!app.querySelector('.ca-row')) { var ul = $id('caRows'); if (ul) ul.innerHTML = rosterRowsHtml(s); }
  }
  function cssEsc(s) { return (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'); }

  /* ------------------------------------------------ check-in actions */
  function apply(r, v) { r.status = v.status; r.checked_in_at = v.checked_in_at; if ('checked_in_by' in v) r.checked_in_by = v.checked_in_by; }
  function snap(r) { return { status: r.status, checked_in_at: r.checked_in_at, checked_in_by: r.checked_in_by }; }
  function mark(key, st) {
    var r = findRow(key); if (!r) return;
    var prev = snap(r);
    var next = r.status === st ? r.base : st;     // tap the lit button again = un-mark
    var payload = { status: next, checked_in_at: isPresent(next) ? (isPresent(r.status) && r.checked_in_at ? r.checked_in_at : new Date().toISOString()) : null,
      checked_in_by: S.actor || COACH || 'Staff' };   // audit: who made this change (sent only if the column exists)
    apply(r, payload); enqueue(r, payload); repaintRow(r); buzz();
    var label = isPresent(next) ? 'checked in' : isNoShow(next) ? 'marked no-show' : 'un-marked';
    toast(esc(first(r.name)) + ' ' + label, function () { apply(r, prev); enqueue(r, prev); repaintRow(r); });
  }
  function markAllPresent() {
    var s = findSession(S.sid); if (!s) return;
    var todo = s.rows.filter(function (r) { return !isMarked(r.status); }); if (!todo.length) return;
    var now = new Date().toISOString(), prevs = todo.map(function (r) { return { r: r, v: snap(r) }; });
    todo.forEach(function (r) { var p = { status: CFG.PRESENT, checked_in_at: now, checked_in_by: S.actor || COACH || 'Staff' }; apply(r, p); enqueue(r, p); });
    $id('caRows').innerHTML = rosterRowsHtml(s); refreshRosterBits(s); buzz();
    toast(todo.length + ' checked in', function () {
      prevs.forEach(function (x) { apply(x.r, x.v); enqueue(x.r, x.v); });
      var s2 = findSession(S.sid); if (s2 && $id('caRows')) { $id('caRows').innerHTML = rosterRowsHtml(s2); refreshRosterBits(s2); }
    });
  }

  /* ------------------------------- in-memory write queue (no storage) */
  function enqueue(r, payload) {
    var it = S.queue[r.key] || { tries: 0 };
    it.row = r; it.payload = { status: payload.status, checked_in_at: payload.checked_in_at, checked_in_by: payload.checked_in_by == null ? null : payload.checked_in_by }; it.seq = ++S.seq; it.tries = 0;
    clearTimeout(it.timer); S.queue[r.key] = it; syncPill(); flushOne(r.key);
  }
  function isNetErr(e) {
    var m = String((e && (e.message || e.details)) || e || '');
    return (typeof navigator !== 'undefined' && navigator.onLine === false) || /fetch|network|timeout|load failed|offline|ECONN|503|502|504/i.test(m) || (e && e.status === 0);
  }
  async function flushOne(key) {
    var it = S.queue[key]; if (!it || it.inflight) return;
    it.inflight = true; var seq = it.seq, r = it.row, err = null, data = null;
    try {
      var body = { status: it.payload.status, checked_in_at: it.payload.checked_in_at };
      if (await hasCol(r.table, 'checked_in_by')) body.checked_in_by = it.payload.checked_in_by;   // audit only when the column exists
      var res = await sb.from(r.table).update(body).eq('id', r.id).select('id');
      err = res && res.error; data = res && res.data;
    } catch (e) { err = e; }
    it.inflight = false;
    if (S.queue[key] !== it) return;
    if (!err && Array.isArray(data) && data.length === 0) err = { message: 'No permission to update this record', permanent: true };
    if (!err) {
      r.confirmed = { status: it.payload.status, checked_in_at: it.payload.checked_in_at, checked_in_by: it.payload.checked_in_by };
      if (it.seq === seq) { delete S.queue[key]; afterSync(r); } else flushOne(key);   // newer tap arrived mid-flight
      syncPill(); return;
    }
    if (!err.permanent && isNetErr(err)) {
      var wait = CFG.retryMs[Math.min(it.tries, CFG.retryMs.length - 1)]; it.tries++;
      it.timer = setTimeout(function () { flushOne(key); }, wait); syncPill(); return;
    }
    // permanent failure (RLS / validation): roll back to what the server last confirmed
    delete S.queue[key]; apply(r, r.confirmed); afterSync(r); syncPill();
    toast('Couldn’t save ' + esc(first(r.name)) + ': ' + esc(err.message || 'error'), null, true);
  }
  function afterSync(r) {
    if (state.view !== 'coach') return;
    if (S.tab === 'roster' && S.sid) { var li = app.querySelector('.ca-row[data-key="' + cssEsc(r.key) + '"]'); if (li) repaintRow(r); }
    else if (S.tab === 'today' && S.day && $id('caList')) paintToday(S.day);
  }
  function flushAll() { Object.keys(S.queue).forEach(function (k) { var it = S.queue[k]; clearTimeout(it.timer); flushOne(k); }); }
  function pendingCount() { return Object.keys(S.queue).length; }
  function syncPill() {
    var el = $id('caSync'); if (!el) return;
    var n = pendingCount(), waiting = Object.keys(S.queue).some(function (k) { return S.queue[k].tries > 0; });
    if (!n) { el.hidden = true; return; }
    el.hidden = false; el.className = 'ca-sync' + (waiting ? ' warn' : '');
    el.innerHTML = waiting ? n + ' unsaved · no signal <button type="button" data-ca="retry">Retry</button>' : 'Saving ' + n + '…';
  }
  window.addEventListener('online', flushAll);
  window.addEventListener('beforeunload', function (e) { if (pendingCount()) { e.preventDefault(); e.returnValue = ''; return ''; } });

  /* ---------------------------------- live roster: realtime → polling */
  function stopLive() {
    var L = S.live; if (!L) return; S.live = null;
    clearTimeout(L.poll); clearTimeout(L.t0); clearTimeout(L.deb);
    try { if (L.ch && sb.removeChannel) sb.removeChannel(L.ch); } catch (e) {}
  }
  function startLive(iso) {
    if (S.live && S.live.iso === iso) { paintLive(); return; }
    stopLive();
    var L = { iso: iso, mode: 'connecting' }; S.live = L;
    var onEvt = function () { if (S.live !== L) return; clearTimeout(L.deb); L.deb = setTimeout(function () { liveRefresh(); }, 500); };
    try {
      if (sb.channel) {
        L.ch = sb.channel('ca-roster-' + iso)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings', filter: 'class_date=eq.' + iso }, onEvt)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'appointments', filter: 'date=eq.' + iso }, onEvt)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'session_feedback', filter: 'session_date=eq.' + iso }, onEvt)
          .subscribe(function (st) {
            if (S.live !== L) return;
            if (st === 'SUBSCRIBED') L.mode = 'realtime';
            else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT' || st === 'CLOSED') L.mode = 'poll';
            paintLive(); schedulePoll();
          });
      }
    } catch (e) { L.ch = null; }
    if (!L.ch) L.mode = 'poll';
    L.t0 = setTimeout(function () { if (S.live === L && L.mode !== 'realtime') { L.mode = 'poll'; paintLive(); schedulePoll(); } }, CFG.rtTimeoutMs);
    paintLive(); schedulePoll();
  }
  function schedulePoll() {
    var L = S.live; if (!L) return;
    clearTimeout(L.poll);
    if (document.visibilityState === 'hidden') return;            // paused while hidden
    var ms = L.mode === 'realtime' ? CFG.rtSafetyPollMs : CFG.pollMs; // realtime may connect yet the table may not publish
    L.poll = setTimeout(function () { liveRefresh(); }, ms);
  }
  function paintLive() {
    var el = $id('caLive'), L = S.live; if (!el || !L) return;
    el.className = 'ca-live ' + L.mode;
    el.textContent = L.mode === 'realtime' ? 'Live' : L.mode === 'poll' ? 'Auto-refresh ' + Math.round(CFG.pollMs / 1000) + 's' : 'Connecting…';
  }
  async function liveRefresh() {
    var L = S.live; if (!L) return;
    if (state.view !== 'coach' || S.tab !== 'roster' || !S.sid) return;
    if (document.visibilityState === 'hidden' || $id('caSheet') || $id('modalBg')) { L.dirty = true; schedulePoll(); return; }
    L.dirty = false; clearTimeout(L.poll);
    var g = S.gen, d = await loadDay(L.iso);
    if (S.live !== L || g !== S.gen || S.tab !== 'roster') return;
    d.scope = S.scope; S.day = d; updateDue();
    var s = findSession(S.sid), ul = $id('caRows');
    if (s && ul) { ul.innerHTML = rosterRowsHtml(s); refreshRosterBits(s); }
    L.last = Date.now(); schedulePoll();
  }

  /* ------------------------------------------------------------ toast */
  var toastT = null;
  function toast(html, undo, isErr) {
    var el = $id('caToast'); if (!el) return;
    clearTimeout(toastT); el.hidden = false; el.className = 'ca-toast' + (isErr ? ' err' : '');
    el.innerHTML = '<span>' + html + '</span>' + (undo ? '<button type="button" data-ca="undo">Undo</button>' : '');
    el._undo = undo || null;
    toastT = setTimeout(function () { el.hidden = true; el._undo = null; }, isErr ? 8000 : CFG.undoMs);
  }

  /* ------------------------------------------- client lookup + notes */
  async function renderLookup() {
    stopLive();
    var g = ++S.gen;
    app.innerHTML = '<div class="ca">' + head('Client lookup') +
      '<input type="search" class="ca-input" id="caLq" placeholder="Search athlete, parent or email" value="' + esc(S.lookupQ) + '" autocomplete="off" enterkeyhint="search">' +
      '<div id="caLres" class="ca-list"></div></div>' + bottomNav('lookup');
    var inp = $id('caLq');
    inp.addEventListener('input', function () { S.lookupQ = inp.value; clearTimeout(S._lt); S._lt = setTimeout(runLookup, 220); });
    runLookup();
  }
  async function runLookup() {
    var box = $id('caLres'); if (!box) return;
    var term = safeTerm(S.lookupQ), g = S.gen;
    if (term.length < CFG.searchMin) {
      // Default: today's athletes — the people a coach is most likely to need on the field.
      var d = S.day && S.day.iso === todayISO() ? S.day : await ensureDay(todayISO());
      if (g !== S.gen) return;
      var seen = {}, list = [];
      d.sessions.forEach(function (s) { s.rows.forEach(function (r) { if (r.client_id && !seen[r.client_id]) { seen[r.client_id] = 1; list.push({ id: r.client_id, name: r.name, sub: tt(s.start) + ' · ' + s.name }); } }); });
      box.innerHTML = '<div class="ca-cap">Today’s athletes</div>' + (list.length ? list.map(personBtn).join('') : '<div class="ca-empty"><span class="hint">Type at least 2 letters to search all clients.</span></div>');
      return;
    }
    box.innerHTML = '<div class="ca-skel"></div>';
    var rows = await q(sb.from('clients').select('*')
      .or('first_name.ilike.%' + term + '%,last_name.ilike.%' + term + '%,email.ilike.%' + term + '%').limit(12), []);
    if (g !== S.gen || safeTerm(S.lookupQ) !== term) return;
    box.innerHTML = rows.length ? rows.map(function (c) {
      return personBtn({ id: c.id, name: tName(c) || c.email || 'Client', sub: [c.age_group, c.team, locShort(c.location)].filter(Boolean).join(' · ') || c.client_type || '' });
    }).join('') : '<div class="ca-empty"><b>No matches.</b></div>';
  }
  function personBtn(p) {
    return '<button type="button" class="ca-prow" data-ca="client" data-v="' + esc(p.id) + '"><span class="ca-av" aria-hidden="true">' + esc(initials(p.name).toUpperCase()) +
      '</span><span class="ca-pn"><b>' + esc(p.name) + '</b><small>' + esc(p.sub || '') + '</small></span><span class="ca-chev" aria-hidden="true">›</span></button>';
  }

  function sessionOf(r) { return r && S.day && S.day.sessions.find(function (x) { return x.rows.indexOf(r) >= 0; }); }
  function sessionTitle(s) { return s.kind === 'appt' ? s.name.replace(' lesson', ' Lesson') : s.name; }
  function sessionSection(r, s, skillsOk) {
    var fb = r.fb || {}, have = Array.isArray(fb.skills) ? fb.skills : [];
    var tags = COACH_SKILL_TAGS.concat(have.filter(function (t) { return COACH_SKILL_TAGS.indexOf(t) < 0; }));
    var rating = Number(fb.coach_overall) || 0;
    return '<section class="ca-sess" id="caSess" data-key="' + esc(r.key) + '" data-rating="' + rating + '">' +
      '<div class="ca-cap">This session · ' + esc(sessionTitle(s)) + (fb.coach_done ? ' <span class="ca-done">notes ✓</span>' : (isPresent(r.status) ? ' <span class="ca-due">notes due</span>' : '')) + '</div>' +
      '<div class="ca-sub">Skill tags</div>' +
      (skillsOk ? '' : '<div class="hint ca-hint">Skill tags switch on once coach-app.sql has been run (adds session_feedback.skills).</div>') +
      '<div class="ca-tags" role="group" aria-label="Skill tags">' + tags.map(function (t) {
        var on = have.indexOf(t) >= 0;
        return '<button type="button" data-ca="tag" data-v="' + esc(t) + '" aria-pressed="' + on + '"' + (skillsOk ? '' : ' disabled') + '>' + esc(t) + '</button>'; }).join('') + '</div>' +
      '<div class="ca-sub">Overall <span class="hint">optional</span></div>' +
      '<div class="ca-rate" role="group" aria-label="Overall rating, 1 to 5">' + [1, 2, 3, 4, 5].map(function (n) {
        return '<button type="button" data-ca="rate" data-v="' + n + '" aria-pressed="' + (n === rating) + '" aria-label="' + n + ' of 5">' + n + '</button>'; }).join('') + '</div>' +
      '<div class="ca-sub">Note for player / parent <span class="hint">shows in their account</span></div>' +
      '<textarea class="ca-input" id="caFbNote" rows="3" placeholder="One thing they did well, one thing to work on">' + esc(fb.coach_notes || '') + '</textarea>' +
      '<button type="button" class="ca-sbtn primary" data-ca="savefb" data-key="' + esc(r.key) + '">Save session notes</button>' +
      '<button type="button" class="ca-link ca-full" data-ca="feedback" data-key="' + esc(r.key) + '">Full feedback form (technical, effort, attitude…)</button>' +
      '</section>';
  }

  async function openClient(cid, rowKey) {
    if (!cid) return;
    var r = rowKey ? findRow(rowKey) : null;
    var sess = sessionOf(r);
    closeSheet(); var tEl = $id('caToast'); if (tEl) { tEl.hidden = true; tEl._undo = null; }
    document.body.insertAdjacentHTML('beforeend', '<div class="ca-sheet-bg" id="caSheet" data-ca="sheetbg"><div class="ca-sheet" role="dialog" aria-modal="true" aria-label="Client"><div class="ca-grab"></div><div id="caSheetB"><div class="ca-skel"></div></div></div></div>');
    var res = await Promise.all([
      q(sb.from('clients').select('*').eq('id', cid).maybeSingle(), null),
      sess ? hasCol('session_feedback', 'skills') : Promise.resolve(false),
      q(sb.from('bookings').select('class_name,class_date,status').eq('client_id', cid).order('class_date', { ascending: false }).limit(6), []),
      q(sb.from('client_notes').select('*').eq('client_id', cid).order('created_at', { ascending: false }).limit(4), []),
      q(sb.from('session_feedback').select('class_name,session_date,coach_notes,coach').eq('client_id', cid).order('session_date', { ascending: false }).limit(2), [])
    ]);
    var c = res[0] || { id: cid, first_name: r ? r.name : 'Client' }, skillsOk = res[1], hist = res[2], notes = res[3], fb = res[4];
    var b = $id('caSheetB'); if (!b) return;
    var name = tName(c) || (r && r.name) || 'Client';
    var ageTxt = c.dob && typeof age === 'function' ? age(c.dob) : '';
    var facts = [c.age_group, ageTxt ? 'Age ' + ageTxt : '', c.position, c.team, locShort(c.location)].filter(Boolean);
    b.innerHTML = '<div class="ca-sh-h"><span class="ca-av lg" aria-hidden="true">' + esc(initials(name).toUpperCase()) + '</span><div><b>' + esc(name) + '</b>' +
      (c.client_type ? '<span class="pill ' + (typeof pillClass === 'function' ? pillClass(c.client_type) : '') + '">' + esc(c.client_type) + '</span>' : '') +
      '<small>' + esc(facts.join(' · ')) + '</small></div><button type="button" class="ca-x" data-ca="sheetclose" aria-label="Close">×</button></div>' +
      (c.phone ? '<a class="ca-call" href="tel:' + esc(String(c.phone).replace(/[^\d+]/g, '')) + '">Call ' + esc(c.phone) + '</a>' : '') +
      (sess ? sessionSection(r, sess, skillsOk) : '') +
      '<div class="ca-cap">' + (sess ? 'Private staff note' : 'Quick note') + '</div><div class="ca-cats" role="group" aria-label="Note type">' + CFG.noteCats.map(function (k, i) {
        return '<button type="button" data-ca="cat" data-v="' + esc(k) + '" aria-pressed="' + (i === 0) + '">' + esc(k) + '</button>'; }).join('') + '</div>' +
      '<textarea class="ca-input" id="caNote" rows="3" placeholder="What should the next coach know?"></textarea>' +
      '<button type="button" class="ca-sbtn primary" data-ca="savenote" data-v="' + esc(cid) + '">Save note</button>' +
      (notes.length ? '<div class="ca-cap">Recent notes</div>' + notes.map(function (n) {
        return '<div class="ca-note"><small>' + esc([n.category, n.author, n.created_at ? new Date(n.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''].filter(Boolean).join(' · ')) + '</small>' + esc(n.body) + '</div>'; }).join('') : '') +
      (fb.length && fb[0].coach_notes ? '<div class="ca-cap">Last feedback</div>' + fb.filter(function (f) { return f.coach_notes; }).map(function (f) {
        return '<div class="ca-note"><small>' + esc([f.class_name, f.session_date, f.coach].filter(Boolean).join(' · ')) + '</small>' + esc(f.coach_notes) + '</div>'; }).join('') : '') +
      (hist.length ? '<div class="ca-cap">Recent sessions</div>' + hist.map(function (h) {
        return '<div class="ca-hist"><span>' + esc(h.class_name || 'Session') + '</span><small>' + esc(h.class_date ? dayLabel(h.class_date) : '') + ' · ' + esc(h.status || CFG.BOOKED) + '</small></div>'; }).join('') : '');
  }
  function closeSheet() { var s = $id('caSheet'); if (s) { s.remove(); if (S.live && S.live.dirty) liveRefresh(); } }

  async function saveFeedback(key, btn) {
    var r = findRow(key), s = sessionOf(r), box = $id('caSess'); if (!r || !s || !box) return;
    var tags = [].map.call(box.querySelectorAll('.ca-tags [aria-pressed="true"]'), function (b) { return b.dataset.v; });
    var rating = Number(box.dataset.rating) || 0, note = ($id('caFbNote').value || '').trim();
    var skillsOk = await hasCol('session_feedback', 'skills');
    if (!note && !rating && !(skillsOk && tags.length)) { toast('Add a tag, a rating or a note first', null, true); return; }
    // Same row shape saveCoachFeedback() writes; untouched skill_* columns are left alone.
    var payload = { booking_id: r.id, client_id: r.client_id, client_name: r.name, class_name: sessionTitle(s), session_date: s.date,
      coach: COACH || s.coach || '', coach_notes: note, coach_done: true, updated_at: new Date().toISOString() };
    if (rating || (r.fb && r.fb.coach_overall)) payload.coach_overall = rating || null;
    if (skillsOk) payload.skills = tags;
    btn.disabled = true; btn.textContent = 'Saving…';
    var err = null, id = r.fb && r.fb.id;
    try {
      if (!id) { var ex = await sb.from('session_feedback').select('id').eq('booking_id', r.id).eq('client_id', r.client_id).maybeSingle(); id = ex && ex.data && ex.data.id; }
      var res = id ? await sb.from('session_feedback').update(payload).eq('id', id).select('id')
                   : await sb.from('session_feedback').insert(payload).select('id');
      err = res && res.error;
      if (!err && Array.isArray(res.data) && !res.data.length) err = { message: 'No permission to save feedback' };
      if (!err && !id && res.data && res.data[0]) id = res.data[0].id;
    } catch (e) { err = e; }
    if (err) { btn.disabled = false; btn.textContent = 'Save session notes'; toast('Notes not saved: ' + esc(err.message || 'no signal') + ' — tap Save again', null, true); return; }
    r.fb = Object.assign({}, r.fb || {}, payload, { id: id });
    closeSheet(); toast('Notes saved for ' + esc(first(r.name)));
    if (S.tab === 'roster' && S.sid) repaintRow(r); else if (S.tab === 'today' && S.day) paintToday(S.day);
    updateDue();
  }
  async function saveNote(cid, btn) {
    var ta = $id('caNote'); var body = (ta && ta.value || '').trim(); if (!body) { ta && ta.focus(); return; }
    var catBtn = document.querySelector('#caSheet .ca-cats [aria-pressed="true"]'); var cat = catBtn ? catBtn.dataset.v : 'Note';
    btn.disabled = true; btn.textContent = 'Saving…';
    var r = null; try { r = await sb.from('client_notes').insert({ client_id: cid, body: body, category: cat, pinned: false, author: COACH || 'Staff' }); } catch (e) { r = { error: e }; }
    if (r && r.error) { btn.disabled = false; btn.textContent = 'Save note'; toast('Note not saved: ' + esc(r.error.message || 'error') + ' — copy it before closing', null, true); return; }
    closeSheet(); toast('Note saved');
  }
  function openFeedback(key) {
    var r = findRow(key); var s = S.day && S.day.sessions.find(function (x) { return x.rows.indexOf(r) >= 0; });
    if (!r || !s || typeof coachFeedbackModal !== 'function') return;
    closeSheet();
    // Same signature the roster ★ button uses; appointments pass their id as bookingId (existing behaviour).
    coachFeedbackModal(r.id, r.client_id, r.name, s.kind === 'appt' ? s.name.replace(' lesson', ' Lesson') : s.name, s.date, COACH || s.coach || '');
  }

  /* ------------------------------------------------------------- more */
  function renderMore() {
    stopLive();
    ++S.gen;
    app.innerHTML = '<div class="ca">' + head('More') + '<div class="ca-list">' +
      Object.keys(LEGACY_TABS).map(function (k) { return '<button type="button" class="ca-prow" data-ca="legacy" data-v="' + k + '"><span class="ca-pn"><b>' + LEGACY_TABS[k] + '</b></span><span class="ca-chev">›</span></button>'; }).join('') +
      (typeof subscribeCalModal === 'function' ? '<button type="button" class="ca-prow" data-ca="cal"><span class="ca-pn"><b>Sync to my calendar</b></span><span class="ca-chev">›</span></button>' : '') +
      '<button type="button" class="ca-prow" data-ca="switch"><span class="ca-pn"><b>Switch coach</b><small>Coaching as ' + esc(coachLabel()) + '</small></span><span class="ca-chev">›</span></button>' +
      (typeof doLogout === 'function' ? '<button type="button" class="ca-prow danger" data-ca="logout"><span class="ca-pn"><b>Sign out</b></span></button>' : '') +
      '</div><div class="ca-cap">Coming next: skill tags, session notes from the roster, push reminders.</div></div>' + bottomNav('more');
  }
  function openLegacy(tab) {
    stopLive();
    state.coachTab = tab; S.tab = 'legacy';
    document.body.classList.add('ca-on', 'ca-legacy');
    legacyRender();                                   // paints its shell synchronously, then loads
    app.insertAdjacentHTML('beforeend', bottomNav('more'));
  }

  /* --------------------------------------------- install: route + events */
  renderCoachPortal = function () {
    if (!COACH) { stopLive(); document.body.classList.remove('ca-on', 'ca-legacy'); return legacyRender.apply(this, arguments); } // picker
    var tab = state.coachTab;
    if (tab && LEGACY_TABS[tab] && S.tab === 'legacy') { document.body.classList.add('ca-on', 'ca-legacy'); var p = legacyRender.apply(this, arguments); app.insertAdjacentHTML('beforeend', bottomNav('more')); return p; }
    if (tab === 'today' && S.tab === 'legacy') S.tab = 'today';
    state.coachTab = 'today';
    document.body.classList.remove('ca-legacy');
    return renderShell();
  };
  window.renderCoachPortal = renderCoachPortal;
  var _render = render;
  render = function () { try { document.body.classList.toggle('ca-on', state.view === 'coach'); if (state.view !== 'coach') { document.body.classList.remove('ca-legacy'); closeSheet(); stopLive(); } } catch (e) {} return _render.apply(this, arguments); };
  window.render = render;

  document.addEventListener('click', function (ev) {
    var t = ev.target.closest && ev.target.closest('[data-ca]'); if (!t) return;
    var a = t.dataset.ca, v = t.dataset.v;
    if (a === 'sheetbg' && ev.target !== t) return;          // only backdrop clicks close
    switch (a) {
      case 'tab': S.tab = v; if (v !== 'roster') S.sid = null; if (v === 'today') S.date = S.date || todayISO(); renderShell(); window.scrollTo(0, 0); break;
      case 'date': S.date = v; renderToday(); break;
      case 'scope': S.scope = v; S.day = null; if (S.tab === 'roster') S.sid = null; renderShell(); break;
      case 'open': S.sid = v; S.tab = 'roster'; S.filter = 'all'; S.rq = ''; renderRoster(); window.scrollTo(0, 0); break;
      case 'back': S.sid = null; S.tab = 'today'; renderToday(); break;
      case 'reload': if (S.tab === 'roster' && S.sid) renderRoster(true); else { S.day = null; renderShell(); } break;
      case 'filter': S.filter = v; var s = findSession(S.sid); if (s) { $id('caRows').innerHTML = rosterRowsHtml(s);
        app.querySelectorAll('.ca-chips button').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.v === v); }); } break;
      case 'mark': mark(t.dataset.key, v); break;
      case 'allin': markAllPresent(); break;
      case 'undo': var el = $id('caToast'); if (el && el._undo) { var u = el._undo; el._undo = null; el.hidden = true; u(); } break;
      case 'retry': flushAll(); break;
      case 'client': openClient(v, t.dataset.key); break;
      case 'sheetbg': case 'sheetclose': closeSheet(); break;
      case 'cat': t.parentNode.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', b === t); }); break;
      case 'savenote': saveNote(v, t); break;
      case 'feedback': openFeedback(t.dataset.key); break;
      case 'tag': if (!t.disabled) t.setAttribute('aria-pressed', t.getAttribute('aria-pressed') !== 'true'); break;
      case 'rate': var box = $id('caSess'); if (box) { var n = Number(v), cur = Number(box.dataset.rating) || 0, nv = cur === n ? 0 : n; box.dataset.rating = nv;
        box.querySelectorAll('.ca-rate button').forEach(function (b) { b.setAttribute('aria-pressed', Number(b.dataset.v) === nv); }); } break;
      case 'savefb': saveFeedback(t.dataset.key, t); break;
      case 'legacy': openLegacy(v); break;
      case 'cal': subscribeCalModal('coach'); break;
      case 'switch': COACH = null; S.day = null; S.sid = null; S.tab = 'today'; legacyRender(); break;
      case 'logout': doLogout(); break;
    }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });
  setTimeout(function () { if (sb) actor(); }, 0);
  document.addEventListener('visibilitychange', function () {
    if (S.live) { if (document.visibilityState === 'hidden') clearTimeout(S.live.poll); else liveRefresh(); }
    if (document.visibilityState !== 'visible' || state.view !== 'coach' || !COACH) return;
    flushAll();
    if (S.tab === 'today' && !pendingCount()) { S.day = null; renderToday(); }
  });
})();
