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
    tab: 'today',          // today | roster | lookup | msgs | more | legacy
    date: null,            // ISO day shown in Today
    scope: 'mine',         // mine = my sessions; all = every session/client at my location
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
    live: null,            // {ch, poll, iso, mode}
    coachLoc: undefined,   // 'kc' | 'sd' | null (unset / no lock) after probe
    _locReady: false,
    isOwner: false,
    msgQ: '',
    msgFilter: 'all',      // all | unread | mine
    msgThread: null,       // {id, name}
    msgUnread: 0,
    _mineIds: null,
    _mineAt: 0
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
  function locIsSD(l) {
    if (typeof window.locIsSD === 'function') try { return !!window.locIsSD(l); } catch (e) {}
    return /san diego|\bsd\b|refine sd/i.test(String(l || ''));
  }
  function locRegion(l) { return locIsSD(l) ? 'sd' : 'kc'; }
  // Item 31/35: unset coach location = no lock. SD matches only SD sites; KC matches everything that is not SD (including blank).
  function locAllowed(l) { return !S.coachLoc || locRegion(l) === S.coachLoc; }
  function locCity() { return S.coachLoc === 'sd' ? 'San Diego' : S.coachLoc === 'kc' ? 'Kansas City' : ''; }
  function parseCoachLoc(raw) {
    var s = String(raw || '').trim();
    if (!s) return null;
    if (locIsSD(s) || /^san diego$/i.test(s)) return 'sd';
    if (/kansas\s*city|^kc$|lenexa|overland/i.test(s)) return 'kc';
    return locIsSD(s) ? 'sd' : 'kc';
  }
  var OWNER_EMAILS = { 'christian@refinesoccer.com': 1, 'christian@refinetravelandevents.com': 1, 'kaden@refinesoccer.com': 1, 'kyle@refinesoccer.com': 1 };
  function authEmail() {
    var em = '';
    try { em = String(window.AUTH_EMAIL || '').trim(); } catch (e) {}
    if (!em && S.actor && /@/.test(S.actor)) em = S.actor;
    return em.toLowerCase();
  }
  function isOwnerUser() { return S.isOwner || !!OWNER_EMAILS[authEmail()]; }
  async function probeOwner() {
    var em = authEmail();
    if (OWNER_EMAILS[em]) { S.isOwner = true; return true; }
    if (!em || !sb) { S.isOwner = false; return false; }
    var row = await q(sb.from('app_admins').select('email').ilike('email', em).maybeSingle(), null);
    S.isOwner = !!(row && row.email); return S.isOwner;
  }
  async function refreshCoachLoc() {
    S._locReady = true;
    if (!sb) { S.coachLoc = null; return null; }
    var has = await hasCol('coaches', 'location');
    if (!has) { S.coachLoc = null; return null; }
    var row = null;
    var em = authEmail();
    if (em) row = await q(sb.from('coaches').select('location,name,auth_email').ilike('auth_email', em).maybeSingle(), null);
    if (!row && COACH) {
      var rows = await q(sb.from('coaches').select('location,name').ilike('name', COACH).limit(5), []);
      row = (rows || []).find(function (r) { return String(r.name || '') === COACH; }) || (rows && rows[0]) || null;
    }
    S.coachLoc = row ? parseCoachLoc(row.location) : null;
    return S.coachLoc;
  }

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
    msgs: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/></svg>',
    more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>'
  };

  function caScrollTop() {
    var pane = document.querySelector('body.ca-on .ca, body.ca-on .cportal');
    if (pane) pane.scrollTop = 0;
    try { window.scrollTo(0, 0); } catch (e) {}
  }
  function syncKeyboard() {
    try {
      if (!document.body.classList.contains('ca-on')) { document.body.classList.remove('ca-kb'); return; }
      var ae = document.activeElement;
      var typing = !!(ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && !ae.readOnly && ae.type !== 'checkbox' && ae.type !== 'radio' && ae.type !== 'button' && ae.type !== 'file');
      var kb = typing;
      var vv = window.visualViewport;
      if (vv) kb = typing && (window.innerHeight - vv.height - vv.offsetTop) > 60;
      document.body.classList.toggle('ca-kb', !!kb);
    } catch (e) {}
  }
  if (!window.__caKbBound) {
    window.__caKbBound = true;
    if (window.visualViewport) {
      visualViewport.addEventListener('resize', syncKeyboard);
      visualViewport.addEventListener('scroll', syncKeyboard);
    }
    window.addEventListener('focusin', syncKeyboard);
    window.addEventListener('focusout', function () { setTimeout(syncKeyboard, 50); });
  }

  /* -------------------------------------------- shared chrome (once) */
  function ensureChrome() {
    if (!$id('caToast')) document.body.insertAdjacentHTML('beforeend',
      '<div id="caToast" class="ca-toast" role="status" aria-live="polite" hidden></div>' +
      '<div id="caSync" class="ca-sync" role="status" aria-live="polite" hidden></div>');
  }
  function bottomNav(active) {
    var items = [['today', 'Today'], ['roster', 'Check-in'], ['lookup', 'Clients'], ['msgs', 'Messages'], ['more', 'More']];
    return '<nav class="ca-nav" aria-label="Coach">' + items.map(function (it) {
      var badge = '';
      if (it[0] === 'today') badge = '<i class="ca-nb" aria-label="notes due"' + (S.dueToday ? '' : ' hidden') + '>' + (S.dueToday > 99 ? '99+' : S.dueToday) + '</i>';
      if (it[0] === 'msgs' && S.msgUnread) badge = '<i class="ca-nb" aria-label="unread messages">' + (S.msgUnread > 99 ? '99+' : S.msgUnread) + '</i>';
      return '<button type="button" data-ca="tab" data-v="' + it[0] + '" class="' + (active === it[0] ? 'on' : '') + '"' +
        (active === it[0] ? ' aria-current="page"' : '') + '>' + ICON[it[0]] + '<span>' + it[1] + '</span>' + badge + '</button>';
    }).join('') + '</nav>';
  }
  function head(sub) {
    return '<header class="ca-head"><div class="ca-who"><div class="ca-hi">' + esc(sub) + '</div><div class="ca-name">' + esc(coachLabel()) + '</div></div>' +
      (COACH ? '<div class="ca-seg" role="group" aria-label="Mine is clients in my sessions; All is every client at this location">' +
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
    evs = evs.filter(function (e) { return locAllowed(e.loc || e.location); });
    if (scopeMine()) evs = evs.filter(function (e) { return coachMine(e); });
    var ids = evs.map(function (e) { return e.id; });
    var apb = sb.from('appointments').select('*').eq('date', iso);
    if (scopeMine()) apb = apb.eq('coach', COACH);
    var res = await Promise.all([
      ids.length ? q(sb.from('bookings').select('*').eq('class_date', iso).in('class_id', ids), []) : Promise.resolve([]),
      q(apb.order('start_time'), [])
    ]);
    var bks = res[0].filter(function (b) { return b.status !== CFG.CANCELLED; });
    var aps = res[1].filter(function (a) { return a.status !== CFG.CANCELLED && locAllowed(a.location); });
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
    if (!S._locReady) await refreshCoachLoc();
    if (S.tab === 'roster' && S.sid) return renderRoster();
    if (S.tab === 'roster') return renderNow();
    if (S.tab === 'lookup') return renderLookup();
    if (S.tab === 'msgs') return renderMessages();
    if (S.tab === 'more') return renderMore();
    return renderToday();
  }

  async function ensureDay(iso, force) {
    if (!force && S.day && S.day.iso === iso && S.day.scope === S.scope && S.day.loc === (S.coachLoc || '') && Date.now() - S.day.at < 60000) return S.day;
    var d = await loadDay(iso); d.scope = S.scope; d.loc = S.coachLoc || ''; S.day = d; updateDue(); return d;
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
  function availPromo() {
    return '<button type="button" class="ca-promo" data-ca="legacy" data-v="avail"><b>My availability</b><small>Add/remove hours clients can book</small></button>';
  }
  function paintToday(d) {
    var list = $id('caList'), sum = $id('caSum'); if (!list) return;
    if (!d.sessions.length) {
      list.innerHTML = availPromo() + '<div class="ca-empty"><b>No sessions' + (scopeMine() ? ' for you' : '') + (locCity() ? ' in ' + locCity() : '') + ' on ' + esc(dayLabel(d.iso)) + '.</b>' +
        (scopeMine() ? '<button type="button" class="ca-link" data-ca="scope" data-v="all">Show all coaches at this location</button>' : '') + '</div>';
      sum.textContent = ''; return;
    }
    var all = [].concat.apply([], d.sessions.map(function (s) { return s.rows; })), c = counts(all);
    sum.innerHTML = '<span><b>' + d.sessions.length + '</b> session' + (d.sessions.length === 1 ? '' : 's') + ' · <b>' + c.inn + '</b>/' + c.total + ' checked in' +
      (c.ns ? ' · ' + c.ns + ' no-show' : '') + '</span><button type="button" class="ca-icon" data-ca="reload" aria-label="Refresh">↻</button>';
    list.innerHTML = availPromo() + d.sessions.map(cardHtml).join('');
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
  async function mySessionClientIds() {
    if (S._mineIds && Date.now() - S._mineAt < 120000) return S._mineIds;
    var set = {};
    try {
      var cls = (typeof TCLASSES !== 'undefined' && TCLASSES) ? TCLASSES : [];
      var ids = cls.filter(function (c) { return coachMine({ coach: c.coach }); }).map(function (c) { return 'dbc' + c.id; });
      var jobs = [];
      if (ids.length) jobs.push(q(sb.from('bookings').select('client_id').in('class_id', ids).not('client_id', 'is', null).limit(2000), []));
      else jobs.push(Promise.resolve([]));
      if (COACH) jobs.push(q(sb.from('appointments').select('client_id').eq('coach', COACH).not('client_id', 'is', null).limit(2000), []));
      var res = await Promise.all(jobs);
      res.forEach(function (rows) { (rows || []).forEach(function (r) { if (r.client_id) set[r.client_id] = 1; }); });
    } catch (e) {}
    S._mineIds = set; S._mineAt = Date.now();
    return set;
  }
  function clientSub(c) {
    return [c.age_group, c.team, locShort(c.location)].filter(Boolean).join(' · ') || c.client_type || '';
  }
  async function runLookup() {
    var box = $id('caLres'); if (!box) return;
    var term = safeTerm(S.lookupQ), g = S.gen;
    if (term.length < CFG.searchMin) {
      // Mine: athletes in my sessions today. All: athletes in today's sessions at this location, then search the rest.
      var d = S.day && S.day.iso === todayISO() ? S.day : await ensureDay(todayISO());
      if (g !== S.gen) return;
      var seen = {}, list = [];
      d.sessions.forEach(function (s) { s.rows.forEach(function (r) { if (r.client_id && !seen[r.client_id]) { seen[r.client_id] = 1; list.push({ id: r.client_id, name: r.name, sub: tt(s.start) + ' · ' + s.name }); } }); });
      var cap = scopeMine() ? "Today’s athletes (in your sessions)" : ("Today at " + (locCity() || "this location"));
      var hint = scopeMine() ? "Type at least 2 letters to search clients in your sessions." : ("Type at least 2 letters to search every client" + (locCity() ? " in " + locCity() : " at this location") + ".");
      box.innerHTML = '<div class="ca-cap">' + cap + '</div>' + (list.length ? list.map(personBtn).join('') : '') + '<div class="ca-empty"><span class="hint">' + hint + '</span></div>';
      return;
    }
    box.innerHTML = '<div class="ca-skel"></div>';
    var rows = await q(sb.from('clients').select('*')
      .or('first_name.ilike.%' + term + '%,last_name.ilike.%' + term + '%,email.ilike.%' + term + '%').limit(40), []);
    if (g !== S.gen || safeTerm(S.lookupQ) !== term) return;
    if (scopeMine()) {
      var mine = await mySessionClientIds();
      rows = (rows || []).filter(function (c) { return mine[c.id]; });
    } else if (S.coachLoc) {
      rows = (rows || []).filter(function (c) { return locAllowed(c.location); });
    }
    rows = (rows || []).slice(0, 12);
    box.innerHTML = rows.length ? rows.map(function (c) {
      return personBtn({ id: c.id, name: tName(c) || c.email || 'Client', sub: clientSub(c) });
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
    var ageTxt = (window.PlayerAge && PlayerAge.coachAgeText) ? PlayerAge.coachAgeText(c) : (c.dob && typeof age === 'function' ? ('Age ' + age(c.dob)) : '');
    var facts = [c.age_group, c.position, c.team, locShort(c.location)].filter(Boolean);
    var sdAge = (window.PlayerAge && PlayerAge.isSD && PlayerAge.isSD(c.location) && ageTxt)
      ? '<div class="ca-age' + (ageTxt === 'Age not on file' ? ' missing' : '') + '">' + esc(ageTxt) + '</div>' : '';
    b.innerHTML = '<div class="ca-sh-h"><span class="ca-av lg" aria-hidden="true">' + esc(initials(name).toUpperCase()) + '</span><div><b>' + esc(name) + '</b>' +
      (c.client_type ? '<span class="pill ' + (typeof pillClass === 'function' ? pillClass(c.client_type) : '') + '">' + esc(c.client_type) + '</span>' : '') +
      sdAge +
      '<small>' + esc((ageTxt && !sdAge ? [ageTxt].concat(facts) : facts).join(' · ')) + '</small></div><button type="button" class="ca-x" data-ca="sheetclose" aria-label="Close">×</button></div>' +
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
  function moreItem(k, title, sub) {
    return '<button type="button" class="ca-prow" data-ca="legacy" data-v="' + k + '"><span class="ca-pn"><b>' + esc(title) + '</b>' +
      (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span><span class="ca-chev">›</span></button>';
  }
  function renderMore() {
    stopLive();
    ++S.gen;
    var items = [
      ['avail', 'My availability', 'Add/remove hours clients can book'],
      ['week', 'This week', ''],
      ['clients', 'My athletes', ''],
      ['earnings', 'Earnings', '']
    ];
    app.innerHTML = '<div class="ca">' + head('More') + '<div class="ca-list">' +
      items.map(function (it) { return moreItem(it[0], it[1], it[2]); }).join('') +
      (typeof subscribeCalModal === 'function' ? '<button type="button" class="ca-prow" data-ca="cal"><span class="ca-pn"><b>Sync to my calendar</b></span><span class="ca-chev">›</span></button>' : '') +
      '<button type="button" class="ca-prow" data-ca="switch"><span class="ca-pn"><b>Switch coach</b><small>Coaching as ' + esc(coachLabel()) + '</small></span><span class="ca-chev">›</span></button>' +
      (typeof doLogout === 'function' ? '<button type="button" class="ca-prow danger" data-ca="logout"><span class="ca-pn"><b>Sign out</b></span></button>' : '') +
      '</div><div class="ca-cap">Coming next: skill tags, session notes from the roster, push reminders.</div></div>' + bottomNav('more');
  }
  function leaveLegacy() {
    S.tab = 'more';
    try { state.coachTab = 'today'; } catch (e) {}
    document.body.classList.remove('ca-legacy');
    renderMore();
  }
  function insertLegacyBack() {
    if (!app || document.querySelector('.ca-backbar')) return;
    var title = LEGACY_TABS[state.coachTab] || (state.coachTab === 'avail' ? 'My availability' : 'Back');
    if (title === 'Availability') title = 'My availability';
    var bar = document.createElement('div');
    bar.className = 'ca-backbar';
    bar.innerHTML = '<button type="button" class="ca-back" data-ca="moreback" aria-label="Back to More">‹</button><b>' + esc(title) + '</b>';
    var host = app.querySelector('.cportal') || app;
    host.insertBefore(bar, host.firstChild);
  }
  function pushCoachHist(kind) {
    try { history.pushState({ ca: 1, kind: kind, tab: S.tab, sid: S.sid, legacy: state.coachTab }, ''); } catch (e) {}
  }
  function onCoachPop(ev) {
    var st = ev && ev.state;
    if (state.view !== 'coach' || !COACH) return;
    if (S.msgThread) { S.msgThread = null; renderMessages(); return; }
    if (S.tab === 'legacy' || (document.body.classList.contains('ca-legacy'))) { leaveLegacy(); return; }
    if (S.tab === 'roster' && S.sid) { S.sid = null; S.tab = 'today'; renderToday(); return; }
    if (st && st.ca) { S.tab = st.tab || 'today'; S.sid = st.sid || null; renderShell(); }
  }
  function openLegacy(tab) {
    stopLive();
    state.coachTab = tab; S.tab = 'legacy';
    document.body.classList.add('ca-on', 'ca-legacy');
    legacyRender();                                   // paints its shell synchronously, then loads
    insertLegacyBack();
    app.insertAdjacentHTML('beforeend', bottomNav('more'));
  }


  /* ---------------------------------------------------------- messages */
  function fmtMsgTime(iso) {
    if (!iso) return '';
    var d = new Date(iso); if (isNaN(d)) return '';
    var now = new Date(), same = d.toDateString() === now.toDateString();
    return same ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' · ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  async function qMsg(builder) {
    try { var r = await builder; if (r && r.error) return { data: null, error: r.error }; return { data: (r && r.data) || [], error: null }; }
    catch (e) { return { data: null, error: e }; }
  }
  function msgDenied(err) {
    if (!err) return false;
    var m = String(err.message || err.details || err) + ' ' + String(err.code || '');
    return /42501|permission|policy|row-level|rls|not accept|schema cache|PGRST/i.test(m);
  }
  async function refreshUnread() {
    var r = await qMsg(sb.from('messages').select('id', { count: 'exact', head: true }).eq('sender', 'client').eq('read_staff', false).limit(99));
    if (r.error) { return; }
    var n = (r.data && r.data.length) || 0;
    // head+count may leave data empty; use count if present
    try { if (r.count != null) n = r.count; } catch (e) {}
    S.msgUnread = n;
    var b = document.querySelector('.ca-nav button[data-v="msgs"] .ca-nb');
    if (b) { b.hidden = !n; b.textContent = n > 99 ? '99+' : n; }
  }
  async function renderMessages() {
    stopLive();
    var g = ++S.gen;
    if (S.msgThread && S.msgThread.id) return renderThread();
    app.innerHTML = '<div class="ca ca-msg">' + head('Messages') +
      '<input type="search" class="ca-input" id="caMq" placeholder="Search conversations" value="' + esc(S.msgQ || '') + '" autocomplete="off">' +
      '<div class="ca-chips" role="group" aria-label="Filter threads">' +
        [['all', 'All'], ['unread', 'Unread'], ['mine', 'Mine']].map(function (it) {
          return '<button type="button" data-ca="msgfilter" data-v="' + it[0] + '" aria-pressed="' + (S.msgFilter === it[0]) + '">' + it[1] + '</button>';
        }).join('') +
      '</div><div id="caMlist" class="ca-list"><div class="ca-skel"></div></div></div>' + bottomNav('msgs');
    var inp = $id('caMq');
    if (inp) inp.addEventListener('input', function () { S.msgQ = inp.value; clearTimeout(S._lt); S._lt = setTimeout(function () { loadThreads(); }, 220); });
    await loadThreads();
    if (g !== S.gen) return;
    refreshUnread();
  }
  async function loadThreads() {
    var box = $id('caMlist'); if (!box) return;
    var r = await qMsg(sb.from('messages').select('id,client_id,client_name,sender,body,read_staff,created_at').order('created_at', { ascending: false }).limit(800));
    if (r.error) {
      box.innerHTML = '<div class="ca-empty"><b>Messaging for coaches needs a database update.</b><span class="hint">Ask an owner to review and run coach-location.sql — it lets coaches read and send the same client chat the front desk uses.</span></div>';
      return;
    }
    var rows = r.data || [], map = {}, order = [];
    rows.forEach(function (m) {
      var id = m.client_id; if (!id) return;
      if (!map[id]) { map[id] = { id: id, name: m.client_name || 'Client', last: m, unread: 0 }; order.push(id); }
      if (!map[id].name && m.client_name) map[id].name = m.client_name;
      if (m.sender === 'client' && m.read_staff === false) map[id].unread++;
    });
    var list = order.map(function (id) { return map[id]; });
    var term = safeTerm(S.msgQ).toLowerCase();
    if (term) list = list.filter(function (t) { return (t.name || '').toLowerCase().indexOf(term) >= 0 || String((t.last && t.last.body) || '').toLowerCase().indexOf(term) >= 0; });
    if (S.msgFilter === 'unread') list = list.filter(function (t) { return t.unread > 0; });
    if (S.msgFilter === 'mine') {
      var mine = await mySessionClientIds();
      list = list.filter(function (t) { return mine[t.id]; });
    }
    S.msgUnread = order.reduce(function (n, id) { return n + (map[id].unread ? 1 : 0); }, 0);
    if (!list.length) {
      box.innerHTML = '<div class="ca-empty"><b>No conversations yet.</b><span class="hint">When a client messages Refine, the thread shows up here. You can also open a client and start a chat.</span></div>';
      return;
    }
    box.innerHTML = list.map(function (t) {
      var preview = String((t.last && t.last.body) || '').replace(/\s+/g, ' ').slice(0, 90);
      var when = t.last ? fmtMsgTime(t.last.created_at) : '';
      return '<button type="button" class="ca-prow" data-ca="thread" data-v="' + esc(t.id) + '" data-name="' + esc(t.name) + '">' +
        '<span class="ca-av" aria-hidden="true">' + esc(initials(t.name).toUpperCase()) + '</span>' +
        '<span class="ca-pn"><b>' + esc(t.name) + '</b><small>' + esc(preview) + (when ? ' · ' + when : '') + '</small></span>' +
        (t.unread ? '<span class="ca-unread">' + (t.unread > 99 ? '99+' : t.unread) + '</span>' : '<span class="ca-chev">›</span>') +
        '</button>';
    }).join('');
  }
  async function renderThread() {
    var th = S.msgThread || {};
    var g = ++S.gen;
    app.innerHTML = '<div class="ca ca-msg">' +
      '<header class="ca-rhead"><button type="button" class="ca-back" data-ca="msgback" aria-label="Back to messages">‹</button>' +
      '<div class="ca-rt"><b>' + esc(th.name || 'Chat') + '</b><small>Same chat the client sees in the Client Portal</small></div></header>' +
      '<div id="caThread" class="ca-thread"><div class="ca-skel"></div></div>' +
      '<div class="ca-compose"><textarea id="caMbody" rows="2" placeholder="Write a message" enterkeyhint="send"></textarea>' +
      '<button type="button" class="btn btn-primary" data-ca="msgsend">Send</button></div></div>' + bottomNav('msgs');
    var r = await qMsg(sb.from('messages').select('*').eq('client_id', th.id).order('created_at', { ascending: true }).limit(400));
    if (g !== S.gen) return;
    var box = $id('caThread');
    if (r.error) {
      if (box) box.innerHTML = '<div class="ca-empty"><b>Could not open this chat.</b><span class="hint">If you are a coach-only login, ask an owner to run coach-location.sql.</span></div>';
      return;
    }
    var rows = r.data || [];
    if (!rows.length) {
      if (box) box.innerHTML = '<div class="ca-empty"><span class="hint">No messages yet. Say hello below.</span></div>';
    } else if (box) {
      box.innerHTML = rows.map(function (m) {
        var mine = m.sender === 'staff';
        return '<div class="ca-bubble ' + (mine ? 'me' : 'them') + '">' + esc(m.body || '') + '<time>' + esc((mine ? 'Refine · ' : '') + fmtMsgTime(m.created_at)) + '</time></div>';
      }).join('');
      try { box.scrollTop = box.scrollHeight; } catch (e) {}
    }
    qMsg(sb.from('messages').update({ read_staff: true }).eq('client_id', th.id).eq('sender', 'client').eq('read_staff', false));
    var ta = $id('caMbody');
    if (ta) ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendCoachMsg(); } });
  }
  async function sendCoachMsg() {
    var th = S.msgThread; var ta = $id('caMbody'); if (!th || !ta) return;
    var body = String(ta.value || '').trim(); if (!body) return;
    ta.value = '';
    var row = { client_id: th.id, client_name: th.name || null, sender: 'staff', body: body, read_staff: true, read_client: false };
    var r = await qMsg(sb.from('messages').insert(row).select().maybeSingle());
    if (r.error) {
      ta.value = body;
      alert('Could not send. ' + (msgDenied(r.error) ? 'A database update (coach-location.sql) is needed before coaches can write this chat.' : (r.error.message || 'Try again.')));
      return;
    }
    renderThread();
  }

  /* ------------------------------------ owner-only coach location switch */
  function locFieldHtml(cur) {
    var v = parseCoachLoc(cur);
    var opt = function (val, label) { return '<option value="' + val + '"' + ((val === (v === 'sd' ? 'San Diego' : v === 'kc' ? 'Kansas City' : '') || val === (cur || '')) ? ' selected' : '') + '>' + label + '</option>'; };
    // selected: match stored city name
    var sel = '';
    if (v === 'sd' || cur === 'San Diego') sel = 'San Diego';
    else if (v === 'kc' || cur === 'Kansas City') sel = 'Kansas City';
    return '<div class="field full" id="co_loc_wrap"><label>Home location <span class="hint">(owners only — locks this coach to one city)</span></label>' +
      '<select id="co_loc"><option value="">Not set (sees both cities)</option>' +
      '<option value="Kansas City"' + (sel === 'Kansas City' ? ' selected' : '') + '>Kansas City</option>' +
      '<option value="San Diego"' + (sel === 'San Diego' ? ' selected' : '') + '>San Diego</option></select></div>';
  }
  function injectCoachLocField() {
    if (!isOwnerUser() || !S.cols['coaches.location']) return;
    if (document.getElementById('co_loc') || !document.getElementById('co_name')) return;
    var grid = document.querySelector('#modalBg .modal-b .grid2') || document.querySelector('#modalBg .modal-b');
    if (!grid) return;
    // Pull the current value from a data attribute we stashed, or leave unset.
    grid.insertAdjacentHTML('beforeend', locFieldHtml(window.__caEditingLoc || ''));
  }
  function hookCoachEditor() {
    if (window.__caLocHook) return;
    window.__caLocHook = true;
    if (typeof window.coachModal === 'function') {
      var origM = window.coachModal;
      window.coachModal = function (id, preset) {
        window.__caEditingLoc = '';
        origM.apply(this, arguments);
        var n = 0, t = setInterval(function () {
          n++;
          if (document.getElementById('co_name')) { injectCoachLocField(); clearInterval(t); }
          if (n > 40) clearInterval(t);
        }, 50);
        if (id && sb && S.cols['coaches.location']) {
          q(sb.from('coaches').select('location').eq('id', id).maybeSingle(), null).then(function (row) {
            window.__caEditingLoc = (row && row.location) || '';
            var el = document.getElementById('co_loc');
            if (el && window.__caEditingLoc) {
              el.value = parseCoachLoc(window.__caEditingLoc) === 'sd' ? 'San Diego' : parseCoachLoc(window.__caEditingLoc) === 'kc' ? 'Kansas City' : window.__caEditingLoc;
            } else if (!el) injectCoachLocField();
          });
        }
      };
    }
    if (typeof window.coachSave === 'function') {
      var origS = window.coachSave;
      window.coachSave = async function (id) {
        var locEl = document.getElementById('co_loc');
        if (!locEl || !isOwnerUser()) return origS.apply(this, arguments);
        var g = function (k) { var e = document.getElementById('co_' + k); return e ? e.value.trim() : ''; };
        if (!g('name')) { alert('Enter the coach name.'); return; }
        var payload = { name: g('name'), email: g('email'), role: g('role') || 'Coach', auth_email: (g('auth_email') || '').toLowerCase() || null, coach_only: true, rate: Number(g('rate')) || 0 };
        if (S.cols['coaches.location']) payload.location = locEl.value || null;
        var err;
        if (id) { var r = await sb.from('coaches').update(payload).eq('id', id); err = r.error; }
        else { var r2 = await sb.from('coaches').insert(payload); err = r2.error; }
        if (err) { alert('Save failed: ' + err.message); return; }
        if (typeof closeModal === 'function') closeModal();
        if (typeof loadCoachList === 'function') loadCoachList();
      };
    }
    if (typeof window.loadCoachList === 'function') {
      var origL = window.loadCoachList;
      window.loadCoachList = async function () {
        var out = origL.apply(this, arguments);
        try { if (out && out.then) await out; } catch (e) {}
        if (!S.cols['coaches.location']) return out;
        var dir = await q(sb.from('coaches').select('id,name,location').limit(200), []);
        (dir || []).forEach(function (c) {
          if (!c.location) return;
          var rows = document.querySelectorAll('#coachList .info-row');
          for (var i = 0; i < rows.length; i++) {
            var k = rows[i].querySelector('.k');
            if (!k || k.textContent.indexOf(c.name) < 0) continue;
            if (rows[i].querySelector('.ca-loc-tag')) break;
            var muted = k.querySelector('.muted') || k;
            muted.insertAdjacentHTML('beforeend', ' · ' + esc(c.location));
            break;
          }
        });
        return out;
      };
    }
  }

  /* --------------------------------------------- install: route + events */
  renderCoachPortal = function () {
    if (!COACH) { stopLive(); document.body.classList.remove('ca-on', 'ca-legacy'); return legacyRender.apply(this, arguments); } // picker
    var tab = state.coachTab;
    if (tab && LEGACY_TABS[tab] && S.tab === 'legacy') { document.body.classList.add('ca-on', 'ca-legacy'); var p = legacyRender.apply(this, arguments); insertLegacyBack(); app.insertAdjacentHTML('beforeend', bottomNav('more')); return p; }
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
      case 'tab': closeSheet(); S.tab = v; if (v !== 'roster') S.sid = null; if (v !== 'msgs') S.msgThread = null; if (v === 'today') S.date = S.date || todayISO(); renderShell(); caScrollTop(); break;
      case 'date': S.date = v; renderToday(); break;
      case 'scope': S.scope = v; S.day = null; if (S.tab === 'roster') S.sid = null; renderShell(); break;
      case 'open': closeSheet(); S.sid = v; S.tab = 'roster'; S.filter = 'all'; S.rq = ''; pushCoachHist('roster'); renderRoster(); caScrollTop(); break;
      case 'back': S.sid = null; S.tab = 'today'; renderToday(); break;
      case 'moreback':
        try { if (history.state && history.state.ca && history.state.kind === 'legacy') { history.back(); break; } } catch (e) {}
        leaveLegacy(); break;
      case 'thread': S.msgThread = { id: v, name: t.getAttribute('data-name') || 'Chat' }; pushCoachHist('thread'); renderThread(); caScrollTop(); break;
      case 'msgback':
        try { if (history.state && history.state.ca && history.state.kind === 'thread') { history.back(); break; } } catch (e) {}
        S.msgThread = null; renderMessages(); break;
      case 'msgfilter': S.msgFilter = v; loadThreads();
        app.querySelectorAll('[data-ca="msgfilter"]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.v === v); }); break;
      case 'msgsend': sendCoachMsg(); break;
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
      case 'legacy': closeSheet(); pushCoachHist('legacy'); openLegacy(v); caScrollTop(); break;
      case 'cal': subscribeCalModal('coach'); break;
      case 'switch': COACH = null; S.day = null; S.sid = null; S.tab = 'today'; S._locReady = false; S.coachLoc = undefined; S._mineIds = null; legacyRender(); break;
      case 'logout': doLogout(); break;
    }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });
  setTimeout(function () {
    if (sb) { actor(); hasCol('coaches', 'location').then(function () { refreshCoachLoc(); }); probeOwner(); hookCoachEditor(); }
  }, 0);
  window.addEventListener('popstate', onCoachPop);
  document.addEventListener('visibilitychange', function () {
    if (S.live) { if (document.visibilityState === 'hidden') clearTimeout(S.live.poll); else liveRefresh(); }
    if (document.visibilityState !== 'visible' || state.view !== 'coach' || !COACH) return;
    flushAll();
    if (S.tab === 'today' && !pendingCount()) { S.day = null; renderToday(); }
  });
})();

/* =====================================================================
   Availability editor v2 (Dec 1 2026, Christian): two ways to add hours
     Weekly       — pick weekdays, a start date and an optional end date (every week until then)
     Daily range  — a start and end date; the hours repeat every day in between
   Existing open-ended weekly hours keep working and show as "Every week · no end date".
   Storage (coach-avail-recurrence.sql): coach_availability.start_date / end_date / repeat_kind / series_id.
   One row per weekday, so every existing reader (day_of_week) still works. Until that migration is applied
   the editor falls back to today's open-ended rows and tells the coach that end dates need the update.
   Replaces (by wrapping window.*, index.html is not edited): coachAvailView, availModal.
   ===================================================================== */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__CLIENT_ONLY === true) return;
  if (typeof window.coachAvailView !== 'function' || typeof window.availModal !== 'function') return;

  var DN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var DL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MAX_DAYS = 366;
  var AV = window.AV = { cols: null, st: {}, hosts: {} };   // st[pfx] = form state

  function E(s) { return (typeof esc === 'function') ? esc(s) : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function el(id) { return document.getElementById(id); }
  function todayIso() { return toISO(new Date()); }
  function uuid() {
    try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }
  function fmtD(iso, withYear) {
    if (!iso) return '';
    var d = parseISO(iso), y = d.getFullYear() !== new Date().getFullYear();
    return d.toLocaleDateString('en-US', (withYear || y) ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });
  }
  function daysBetween(a, b) { return Math.round((parseISO(b) - parseISO(a)) / 864e5); }
  /** distinct weekdays (0-6) that occur between two ISO dates, inclusive; stops after MAX_DAYS+1 */
  function dowsInRange(s, e) {
    var out = {}, n = Math.min(daysBetween(s, e), MAX_DAYS), d = parseISO(s);
    for (var i = 0; i <= n && i < 7; i++) { out[addDays(d, i).getDay()] = 1; }
    return Object.keys(out).map(Number).sort(function (a, b) { return a - b; });
  }
  /** number of dates in [s,e] whose weekday is in dows */
  function countDates(s, e, dows) {
    var n = Math.min(daysBetween(s, e), MAX_DAYS), d = parseISO(s), c = 0;
    for (var i = 0; i <= n; i++) if (dows.indexOf(addDays(d, i).getDay()) >= 0) c++;
    return c;
  }
  function daysLabel(dows) {
    var d = dows.slice().sort(function (a, b) { return a - b; });
    if (d.length === 7) return 'Every day';
    if (d.join() === '1,2,3,4,5') return 'Mon–Fri';
    if (d.join() === '0,6') return 'Weekends';
    if (d.length >= 3 && d[d.length - 1] - d[0] === d.length - 1) return DN[d[0]] + '–' + DN[d[d.length - 1]];
    return d.map(function (x) { return DN[x]; }).join(', ');
  }
  function daysList(dows) {
    var n = dows.map(function (x) { return DN[x]; });
    return n.length < 2 ? n.join('') : n.slice(0, -1).join(', ') + ' & ' + n[n.length - 1];
  }
  function locShortName(l) { return String(l || '').split(' - ')[0] || 'no location'; }

  /* ---- column probe: do the recurrence columns exist yet? ------------------------------------------- */
  async function probeCols(force) {
    if (AV.cols === true && !force) return true;
    try {
      var r = await sb.from('coach_availability').select('start_date,end_date,repeat_kind,series_id').limit(1);
      AV.cols = !(r && r.error);
    } catch (e) { AV.cols = false; }
    return AV.cols;
  }

  /* ---- grouping -------------------------------------------------------------------------------------- */
  function sig(r) { return [hmNorm(r.start_time), hmNorm(r.end_time), r.location || '', r.lesson_type === 'private_gk' ? 'gk' : 'p', Number(r.slot_min) || 60, r.start_date || '', r.end_date || '', r.repeat_kind || ''].join('|'); }
  function groupRows(rows) {
    var map = {}, order = [];
    rows.forEach(function (r) {
      var key = r.series_id ? 's:' + r.series_id : 'g:' + sig(r);
      if (!map[key]) { map[key] = { key: key, rows: [], series: r.series_id || null }; order.push(key); }
      map[key].rows.push(r);
    });
    return order.map(function (k) {
      var g = map[k], r0 = g.rows[0], dows = [];
      g.rows.forEach(function (r) { if (dows.indexOf(Number(r.day_of_week)) < 0) dows.push(Number(r.day_of_week)); });
      dows.sort(function (a, b) { return a - b; });
      g.dows = dows; g.start = hmNorm(r0.start_time); g.end = hmNorm(r0.end_time); g.loc = r0.location || ''; g.type = r0.lesson_type === 'private_gk' ? 'private_gk' : 'private';
      g.slot = Number(r0.slot_min) || 60; g.sd = r0.start_date || ''; g.ed = r0.end_date || '';
      g.kind = r0.repeat_kind || ((g.sd || g.ed) ? 'weekly' : 'weekly');
      g.dups = g.rows.length - dows.length;
      return g;
    }).sort(function (a, b) { return (a.dows[0] - b.dows[0]) || (a.start < b.start ? -1 : 1); });
  }
  function schedLine(g) {
    var t = todayIso();
    if (g.kind === 'daily') {
      var n = g.sd && g.ed ? daysBetween(g.sd, g.ed) + 1 : 0;
      if (n === 1) return 'One day · ' + fmtD(g.sd, true);
      return 'Daily · ' + fmtD(g.sd) + ' – ' + fmtD(g.ed, true) + (n > 1 ? ' (' + n + ' days)' : '');
    }
    if (g.sd && g.ed) return 'Every week · ' + fmtD(g.sd) + ' – ' + fmtD(g.ed, true);
    if (g.ed) return 'Every week until ' + fmtD(g.ed, true);
    if (g.sd && g.sd > t) return 'Every week from ' + fmtD(g.sd, true) + ' · no end date';
    return 'Every week · no end date';
  }
  function badge(g) {
    var t = todayIso();
    if (g.ed && g.ed < t) return '<span class="av-b av-b-off">Ended</span>';
    if (g.sd && g.sd > t) return '<span class="av-b av-b-soon">Starts ' + E(fmtD(g.sd)) + '</span>';
    return '';
  }
  function groupHtml(g, pfx) {
    var ended = g.ed && g.ed < todayIso();
    return '<div class="av-g' + (ended ? ' av-ended' : '') + '" data-gk="' + E(g.key) + '">' +
      '<div class="av-g-main"><div class="av-g-t">' + E(daysLabel(g.dows)) + ' · ' + E(t12Range(g.start, g.end)) + badge(g) + '</div>' +
      '<div class="av-g-s">' + (g.type === 'private_gk' ? 'Goalkeeper' : 'Private') + ' · ' + g.slot + '-min slots · ' + E(locShortName(g.loc)) + '</div>' +
      '<div class="av-g-s av-g-w">' + E(schedLine(g)) + (g.dups > 0 ? ' · <span class="av-warn">' + (g.dups + 1) + ' copies of the same hours — Save from Edit to merge</span>' : '') + '</div></div>' +
      '<div class="av-g-a"><button type="button" class="av-btn" data-av="edit" data-p="' + pfx + '" data-k="' + E(g.key) + '" aria-label="Edit hours">Edit</button>' +
      '<button type="button" class="av-btn av-del" data-av="del" data-p="' + pfx + '" data-k="' + E(g.key) + '" aria-label="Delete hours">×</button></div></div>';
  }

  /* ---- form -------------------------------------------------------------------------------------------- */
  function defaultLoc(rows) {
    var locs = []; rows.forEach(function (r) { if (r.location && locs.indexOf(r.location) < 0) locs.push(r.location); });
    if (locs.length === 1) return locs[0];
    try { var cl = window.CA && window.CA.coachLoc; if (cl === 'sd') return LOCATIONS.filter(function (l) { return /san diego|sd/i.test(l); })[0] || ''; if (cl === 'kc' && locs.length === 0) return ''; } catch (e) {}
    return locs[locs.length - 1] || '';
  }
  function freshState(rows) {
    return { mode: 'weekly', days: [], s: todayIso(), e: '', t1: '', t2: '', slot: 60, type: 'private', loc: defaultLoc(rows || []), editKey: null, busy: false, msg: '', ok: '' };
  }
  function formHtml(p, st) {
    var editing = !!st.editKey, tmin = editing ? '' : ' min="' + todayIso() + '"';
    var seg = ['weekly', 'daily'].map(function (m) {
      return '<button type="button" data-av="mode" data-p="' + p + '" data-v="' + m + '" aria-pressed="' + (st.mode === m) + '">' + (m === 'weekly' ? 'Weekly' : 'Daily range') + '</button>';
    }).join('');
    var days = [0, 1, 2, 3, 4, 5, 6].map(function (i) {
      return '<button type="button" data-av="day" data-p="' + p + '" data-v="' + i + '" aria-pressed="' + (st.days.indexOf(i) >= 0) + '" aria-label="' + DL[i] + '">' + DN[i].slice(0, 2) + '</button>';
    }).join('');
    var slots = [30, 45, 60, 90].map(function (n) {
      return '<button type="button" data-av="slot" data-p="' + p + '" data-v="' + n + '" aria-pressed="' + (Number(st.slot) === n) + '">' + n + ' min</button>';
    }).join('');
    var locs = '<option value="">Select a location</option>' + LOCATIONS.map(function (l) { return '<option' + (l === st.loc ? ' selected' : '') + '>' + E(l) + '</option>'; }).join('');
    return '<div class="av-form" id="' + p + '_form" data-p="' + p + '">' +
      '<div class="av-h">' + (editing ? 'Edit hours' : 'Add hours') + '</div>' +
      '<div class="av-seg" role="group" aria-label="How should these hours repeat?">' + seg + '</div>' +
      '<p class="av-hint" id="' + p + '_modehint"></p>' +
      '<div class="av-sec" id="' + p + '_daysec"><div class="av-lab">Repeat on</div><div class="av-days" id="' + p + '_days">' + days + '</div>' +
        '<div class="av-quick"><button type="button" data-av="quick" data-p="' + p + '" data-v="weekdays">Weekdays</button><button type="button" data-av="quick" data-p="' + p + '" data-v="all">Every day</button><button type="button" data-av="quick" data-p="' + p + '" data-v="none">Clear</button></div></div>' +
      '<div class="av-row2"><div class="av-f"><label for="' + p + '_s" id="' + p + '_slab">Starts</label><input type="date" id="' + p + '_s" value="' + E(st.s) + '"' + tmin + ' data-av-in="s" data-p="' + p + '"></div>' +
        '<div class="av-f"><label for="' + p + '_e" id="' + p + '_elab">Ends</label><input type="date" id="' + p + '_e" value="' + E(st.e) + '"' + (editing ? '' : ' min="' + todayIso() + '"') + ' data-av-in="e" data-p="' + p + '"></div></div>' +
      '<div class="av-sec" id="' + p + '_endchips"><div class="av-quick av-ends"><button type="button" data-av="end" data-p="' + p + '" data-v="0">No end date</button><button type="button" data-av="end" data-p="' + p + '" data-v="4">4 weeks</button><button type="button" data-av="end" data-p="' + p + '" data-v="8">8 weeks</button><button type="button" data-av="end" data-p="' + p + '" data-v="12">12 weeks</button></div></div>' +
      '<div class="av-row2"><div class="av-f"><label for="' + p + '_t1">From</label><input type="time" id="' + p + '_t1" value="' + E(st.t1) + '" step="300" data-av-in="t1" data-p="' + p + '"></div>' +
        '<div class="av-f"><label for="' + p + '_t2">To</label><input type="time" id="' + p + '_t2" value="' + E(st.t2) + '" step="300" data-av-in="t2" data-p="' + p + '"></div></div>' +
      '<div class="av-sec"><div class="av-lab">Slot length</div><div class="av-quick av-slots">' + slots + '</div></div>' +
      '<div class="av-sec"><div class="av-lab">Lesson type</div><div class="av-quick av-types">' +
        [['private', 'Private'], ['private_gk', 'Goalkeeper']].map(function (t) { return '<button type="button" data-av="type" data-p="' + p + '" data-v="' + t[0] + '" aria-pressed="' + (st.type === t[0]) + '">' + t[1] + '</button>'; }).join('') + '</div></div>' +
      '<div class="av-f av-loc"><label for="' + p + '_loc">Location</label><select id="' + p + '_loc" data-av-in="loc" data-p="' + p + '">' + locs + '</select></div>' +
      '<div class="av-sum" id="' + p + '_sum" aria-live="polite"></div>' +
      '<div class="av-msg" id="' + p + '_msg" role="alert"></div>' +
      '<div class="av-act"><button type="button" class="av-save" id="' + p + '_save" data-av="save" data-p="' + p + '">' + (editing ? 'Save changes' : 'Add hours') + '</button>' +
        (editing ? '<button type="button" class="av-cancel" data-av="cancel" data-p="' + p + '">Cancel</button>' : '') + '</div></div>';
  }

  /** read the form into state, validate, and return {rows,err,info} */
  function readForm(p) {
    var st = AV.st[p]; if (!st) return { err: 'Form not ready.' };
    var g = function (k) { var e = el(p + '_' + k); return e ? String(e.value || '').trim() : ''; };
    st.s = g('s'); st.e = g('e'); st.t1 = g('t1'); st.t2 = g('t2'); st.loc = g('loc');
    return st;
  }
  function plan(p) {
    var st = readForm(p); if (st.err) return st;
    var coach = AV.hosts[p] && AV.hosts[p].coach, today = todayIso(), editing = !!st.editKey;
    var out = { st: st, rows: [], err: '', note: '' };
    if (st.mode === 'weekly' && !st.days.length) { out.err = 'Pick at least one day.'; return out; }
    if (!st.s && st.mode === 'daily') { out.err = 'Pick a start date.'; return out; }
    if (st.mode === 'daily' && !st.e) { out.err = 'Pick an end date for the daily range.'; return out; }
    if (!st.s && st.mode === 'weekly' && !editing) { out.err = 'Pick a start date.'; return out; }
    if (st.s && st.e && st.e < st.s) { out.err = 'The end date is before the start date.'; return out; }
    if (st.s && st.e && daysBetween(st.s, st.e) > MAX_DAYS) { out.err = 'Keep a schedule to a year or less. Add another one after that.'; return out; }
    if (!editing && st.e && st.e < today) { out.err = 'The end date is already past.'; return out; }
    if (!st.t1 || !st.t2) { out.err = 'Set the start and end times.'; return out; }
    var a = hmNorm(st.t1), b = hmNorm(st.t2);
    if (hm(b) <= hm(a)) { out.err = 'The end time must be after the start time.'; return out; }
    var slot = Number(st.slot) || 60;
    if (hm(b) - hm(a) < slot) { out.err = 'The window is shorter than one ' + slot + '-minute slot.'; return out; }
    if (!st.loc || LOCATIONS.indexOf(st.loc) < 0) { out.err = 'Pick a location (Lenexa, Overland Park, or San Diego).'; return out; }
    var dows = st.mode === 'daily' ? dowsInRange(st.s, st.e) : st.days.slice().sort(function (x, y) { return x - y; });
    if (st.mode === 'weekly' && st.e) {
      var s0 = st.s || today;
      var inR = dows.filter(function (d) { return dowsInRange(s0, st.e).indexOf(d) >= 0; });
      if (!inR.length) { out.err = 'None of the picked days fall between ' + fmtD(s0) + ' and ' + fmtD(st.e) + '.'; return out; }
      if (inR.length < dows.length) out.note = 'Skipping ' + daysList(dows.filter(function (d) { return inR.indexOf(d) < 0; })) + ' (not in that date range).';
      dows = inR;
    }
    // Dates are only stored when they matter: an open-ended weekly schedule starting now is stored exactly like today's rows.
    var needDates = st.mode === 'daily' || !!st.e || (st.s && st.s > today);
    var sid = (editing && AV.hosts[p].editSeries) || uuid();
    dows.forEach(function (d) {
      var row = { coach: coach, day_of_week: d, start_time: a, end_time: b, slot_min: slot, location: st.loc, lesson_type: st.type };
      if (AV.cols) {
        row.start_date = needDates && st.s ? st.s : null;
        row.end_date = st.e || null;
        row.repeat_kind = st.mode;
        row.series_id = sid;
      }
      out.rows.push(row);
    });
    if (!AV.cols && (needDates || st.mode === 'daily')) { out.err = 'End dates and date ranges need a one-time database update first. Ask Christian to approve it, then this works.'; out.rows = []; return out; }
    out.dows = dows; out.slot = slot; out.a = a; out.b = b; out.needDates = needDates;
    return out;
  }
  function summary(p) {
    var pl = plan(p), st = AV.st[p]; if (!pl || !st) return;
    var box = el(p + '_sum'); if (!box) return;
    var m = el(p + '_msg');
    if (pl.err) { box.innerHTML = ''; return; }
    var per = Math.floor((hm(pl.b) - hm(pl.a)) / pl.slot);
    var bit = (pl.dows.length === 7 ? 'every day' : daysList(pl.dows)) + ' · ' + t12Range(pl.a, pl.b) + ' · ' + per + ' × ' + pl.slot + '-min slot' + (per === 1 ? '' : 's') + ' a day';
    var when;
    if (st.mode === 'daily') when = 'every day from ' + fmtD(st.s) + ' to ' + fmtD(st.e, true) + ' (' + (daysBetween(st.s, st.e) + 1) + ' days)';
    else if (st.e) when = 'every week' + (st.s && st.s > todayIso() ? ' from ' + fmtD(st.s) : '') + ' until ' + fmtD(st.e, true) + ' (' + countDates(st.s || todayIso(), st.e, pl.dows) + ' dates)';
    else when = 'every week' + (st.s && st.s > todayIso() ? ' from ' + fmtD(st.s, true) : '') + ', no end date';
    box.innerHTML = '<b>Clients can book</b> ' + E(bit) + '<br>' + E(when) + (pl.note ? '<br><span class="av-warn">' + E(pl.note) + '</span>' : '');
  }
  function syncForm(p) {
    var st = AV.st[p]; if (!st) return;
    var root = el(p + '_form'); if (!root) return;
    var weekly = st.mode === 'weekly';
    var set = function (id, v) { var e = el(p + id); if (e) e.textContent = v; };
    set('_modehint', weekly ? 'Repeats on the days you pick, every week, until the end date (or with no end).' : 'Hours are open every day from the start date to the end date.');
    set('_slab', weekly ? 'Starts' : 'From date'); set('_elab', weekly ? 'Ends (optional)' : 'To date');
    var ds = el(p + '_daysec'); if (ds) ds.hidden = !weekly;
    var ec = el(p + '_endchips'); if (ec) ec.hidden = !weekly;
    root.querySelectorAll('[data-av="mode"]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.v === st.mode); });
    root.querySelectorAll('[data-av="day"]').forEach(function (b) { b.setAttribute('aria-pressed', st.days.indexOf(Number(b.dataset.v)) >= 0); });
    root.querySelectorAll('[data-av="type"]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.v === st.type); });
    root.querySelectorAll('[data-av="slot"]').forEach(function (b) { b.setAttribute('aria-pressed', Number(b.dataset.v) === Number(st.slot)); });
    var e = el(p + '_e'); if (e && st.s && !st.editKey) e.min = st.s > todayIso() ? st.s : todayIso();
    var chips = root.querySelectorAll('[data-av="end"]');
    chips.forEach(function (b) {
      var n = Number(b.dataset.v), on = n === 0 ? !st.e : (st.s || todayIso()) && st.e === toISO(addDays(parseISO(st.s || todayIso()), n * 7 - 1));
      b.setAttribute('aria-pressed', !!on);
    });
    summary(p);
  }
  function setMsg(p, text, ok) {
    var m = el(p + '_msg'); if (!m) return;
    m.className = 'av-msg' + (ok ? ' ok' : ''); m.textContent = text || '';
  }

  /* ---- render -------------------------------------------------------------------------------------------- */
  async function load(coach) {
    var r = await sb.from('coach_availability').select('*').eq('coach', coach).order('day_of_week');
    if (r && r.error) throw r.error;
    return (r && r.data) || [];
  }
  async function render(p, host, coach, keep) {
    if (!host) return;
    var rows;
    await probeCols(true);
    try { rows = await load(coach); } catch (e) { host.innerHTML = '<div class="hint">Availability isn\'t set up yet.</div>'; return; }
    var prev = AV.st[p];
    AV.hosts[p] = { el: host, coach: coach, rows: rows, groups: groupRows(rows), editSeries: null };
    if (!keep || !prev) AV.st[p] = freshState(rows);
    var gs = AV.hosts[p].groups, t = todayIso();
    var live = gs.filter(function (g) { return !(g.ed && g.ed < t); }), past = gs.filter(function (g) { return g.ed && g.ed < t; });
    host.innerHTML = '<div class="av">' +
      (AV.flash ? '<div class="av-flash" role="status">' + E(AV.flash) + '</div>' : '') +
      '<div class="av-list">' + (live.length ? live.map(function (g) { return groupHtml(g, p); }).join('') : '<div class="hint">No hours set. Add a window below so clients can book you — pick San Diego - Refine SD for San Diego hours.</div>') + '</div>' +
      (past.length ? '<details class="av-past"><summary>Ended (' + past.length + ')</summary>' + past.map(function (g) { return groupHtml(g, p); }).join('') + '</details>' : '') +
      (AV.cols === false ? '<div class="av-note">End dates and daily ranges turn on after a one-time database update. Open-ended weekly hours work now.</div>' : '') +
      formHtml(p, AV.st[p]) + '</div>';
    var hadFlash = !!AV.flash; AV.flash = '';
    syncForm(p);
    if (hadFlash) { var fl = host.querySelector('.av-flash'); if (fl && fl.scrollIntoView) { try { fl.scrollIntoView({ block: 'nearest' }); } catch (e) {} } }
  }
  function refresh(p) { var h = AV.hosts[p]; return h ? render(p, h.el, h.coach, false) : null; }

  /* ---- actions ------------------------------------------------------------------------------------------ */
  function findGroup(p, key) { var h = AV.hosts[p]; return h && h.groups.filter(function (g) { return g.key === key; })[0]; }
  function startEdit(p, key) {
    var g = findGroup(p, key); if (!g) return;
    var st = AV.st[p];
    st.mode = g.kind === 'daily' ? 'daily' : 'weekly';
    st.days = g.dows.slice(); st.s = g.sd || ''; st.e = g.ed || ''; st.t1 = g.start; st.t2 = g.end; st.slot = g.slot; st.type = g.type; st.loc = g.loc;
    st.editKey = key; AV.hosts[p].editSeries = g.series || (AV.cols ? uuid() : null);
    var form = el(p + '_form'); if (form) { form.outerHTML = formHtml(p, st); }
    syncForm(p);
    var f = el(p + '_form'); if (f && f.scrollIntoView) f.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  function sameRow(a, b) {
    return Number(a.day_of_week) === Number(b.day_of_week) && hmNorm(a.start_time) === hmNorm(b.start_time) && hmNorm(a.end_time) === hmNorm(b.end_time) &&
      (a.location || '') === (b.location || '') && (a.lesson_type === 'private_gk') === (b.lesson_type === 'private_gk') && (Number(a.slot_min) || 60) === (Number(b.slot_min) || 60) &&
      (a.start_date || null) === (b.start_date || null) && (a.end_date || null) === (b.end_date || null);
  }
  async function save(p) {
    var st = AV.st[p], h = AV.hosts[p]; if (!st || !h || st.busy) return;
    var pl = plan(p);
    if (pl.err) { setMsg(p, pl.err); return; }
    var btn = el(p + '_save'); st.busy = true; if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    setMsg(p, '');
    try {
      var added = 0, merged = 0, kept = 0;
      if (!st.editKey) {
        var fresh = pl.rows.filter(function (r) { var dup = h.rows.some(function (x) { return sameRow(x, r); }); if (dup) kept++; return !dup; });
        if (fresh.length) { var r = await sb.from('coach_availability').insert(fresh); if (r && r.error) throw r.error; }
        added = fresh.length;
        AV.flash = added ? ('Added ' + daysList(pl.dows) + ' ' + t12Range(pl.a, pl.b) + '.' + (kept ? ' (' + kept + ' already existed.)' : '')) : 'Those hours already exist — nothing changed.';
      } else {
        var g = findGroup(p, st.editKey), old = g ? g.rows : [];
        var byDow = {}; old.forEach(function (r) { (byDow[r.day_of_week] = byDow[r.day_of_week] || []).push(r); });
        var toDelete = [];
        for (var i = 0; i < pl.rows.length; i++) {
          var row = pl.rows[i], ex = byDow[row.day_of_week];
          if (ex && ex.length) {
            var patch = Object.assign({}, row); delete patch.coach;
            var u = await sb.from('coach_availability').update(patch).eq('id', ex[0].id); if (u && u.error) throw u.error;
            for (var j = 1; j < ex.length; j++) { toDelete.push(ex[j].id); merged++; }
            delete byDow[row.day_of_week];
          } else { var n = await sb.from('coach_availability').insert(row); if (n && n.error) throw n.error; added++; }
        }
        Object.keys(byDow).forEach(function (d) { byDow[d].forEach(function (r) { toDelete.push(r.id); }); });
        if (toDelete.length) { var dd = await sb.from('coach_availability').delete().in('id', toDelete); if (dd && dd.error) throw dd.error; }
        AV.flash = 'Saved changes.' + (merged ? ' Merged ' + merged + ' duplicate' + (merged === 1 ? '' : 's') + '.' : '');
      }
      st.busy = false;
      AV.st[p] = freshState(h.rows);
      await render(p, h.el, h.coach, true);
    } catch (e) {
      st.busy = false; if (btn) { btn.disabled = false; btn.textContent = st.editKey ? 'Save changes' : 'Add hours'; }
      setMsg(p, 'Couldn’t save: ' + ((e && e.message) || 'please try again.'));
    }
  }
  async function del(p, key) {
    var g = findGroup(p, key), h = AV.hosts[p]; if (!g || !h) return;
    var what = daysLabel(g.dows) + ' ' + t12Range(g.start, g.end) + ' — ' + schedLine(g);
    if (!window.confirm('Delete these hours?\n' + what + '\nClients with a booked lesson keep it; only new bookings stop.')) return;
    try {
      var r = await sb.from('coach_availability').delete().in('id', g.rows.map(function (x) { return x.id; }));
      if (r && r.error) throw r.error;
      AV.flash = 'Deleted ' + what + '.';
      await render(p, h.el, h.coach, false);
    } catch (e) { window.alert('Couldn’t delete: ' + ((e && e.message) || 'try again')); }
  }

  /* ---- events (delegated; works in the coach screen and the staff modal) ------------------------------- */
  document.addEventListener('click', function (ev) {
    var t = ev.target.closest && ev.target.closest('[data-av]'); if (!t) return;
    var p = t.dataset.p, a = t.dataset.av, v = t.dataset.v, st = AV.st[p];
    if (a === 'edit') return startEdit(p, t.dataset.k);
    if (a === 'del') return del(p, t.dataset.k);
    if (!st) return;
    readForm(p);
    if (a === 'mode') { st.mode = v; }
    else if (a === 'day') { var n = Number(v), i = st.days.indexOf(n); if (i >= 0) st.days.splice(i, 1); else st.days.push(n); }
    else if (a === 'quick') { st.days = v === 'all' ? [0, 1, 2, 3, 4, 5, 6] : v === 'weekdays' ? [1, 2, 3, 4, 5] : []; }
    else if (a === 'slot') { st.slot = Number(v); }
    else if (a === 'type') { st.type = v === 'private_gk' ? 'private_gk' : 'private'; }
    else if (a === 'end') { var n2 = Number(v); st.e = n2 ? toISO(addDays(parseISO(st.s || todayIso()), n2 * 7 - 1)) : ''; var ee = el(p + '_e'); if (ee) ee.value = st.e; }
    else if (a === 'save') return save(p);
    else if (a === 'cancel') { AV.st[p] = freshState(AV.hosts[p].rows); return render(p, AV.hosts[p].el, AV.hosts[p].coach, true); }
    setMsg(p, ''); syncForm(p);
  });
  function onInput(ev) {
    var t = ev.target; if (!t || !t.dataset || !t.dataset.avIn) return;
    var p = t.dataset.p; if (!AV.st[p]) return;
    setMsg(p, ''); syncForm(p);
  }
  document.addEventListener('input', onInput);
  document.addEventListener('change', onInput);

  /* ---- wrap the two entry points -------------------------------------------------------------------------- */
  window.coachAvailView = async function () {
    var body = el('coachBody'); if (!body) return;
    state.availEditId = null;
    body.innerHTML = '<div class="card"><div class="card-h">My Private-Lesson Hours</div><div class="card-b" id="avHost_cav"><div class="hint">Loading…</div></div></div>' +
      '<div class="card" style="margin-top:16px"><div class="card-h">Time Off <span class="hint">— block specific dates (vacation, etc.)</span></div><div class="card-b" id="coachTimeoff"><div class="hint">Loading…</div></div></div>';
    if (typeof loadTimeoffInto === 'function') loadTimeoffInto('coachTimeoff', COACH);
    AV.st.cav = null;
    await render('cav', el('avHost_cav'), COACH, false);
  };
  window.availModal = async function (coach) {
    state.availEditId = null;
    var html = '<div class="modal-bg" id="modalBg" onclick="if(event.target===this)closeModal()"><div class="modal av-modal" style="max-width:560px">' +
      '<div class="modal-h"><div><h3>' + E(coach) + ' — Availability</h3><div class="hint">Weekly hours, or a date range, for private lessons. Names must match the coach directory exactly. Pick <em>San Diego - Refine SD</em> for San Diego hours.</div></div><button class="x" onclick="closeModal()">×</button></div>' +
      '<div class="modal-b"><div id="avHost_av"><div class="hint">Loading…</div></div>' +
      '<div class="cdate" style="margin-top:16px">Time off <span class="hint">— block specific dates for this coach</span></div><div id="staffTimeoff"><div class="hint">Loading…</div></div></div>' +
      '<div class="modal-f"><button class="btn" onclick="closeModal()">Close</button></div></div></div>';
    closeModal(); document.body.insertAdjacentHTML('beforeend', html);
    if (typeof loadTimeoffInto === 'function') loadTimeoffInto('staffTimeoff', coach);
    AV.st.av = null;
    await render('av', el('avHost_av'), coach, false);
  };
  // test hooks (pure functions)
  AV._t = { dowsInRange: dowsInRange, countDates: countDates, daysLabel: daysLabel, groupRows: groupRows, schedLine: schedLine, plan: plan };
})();
