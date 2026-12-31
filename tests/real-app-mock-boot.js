/* Boots the real staff app with mocked backend data for roster-profile checks. */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var agenda = params.get('agenda') !== '0';
  var today = new Date();
  var iso = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  var dow = today.getDay();

  var clients = [
    { id: 'c-jordan', first_name: 'Jordan', last_name: 'Hale', email: 'jordan.parent@example.com', phone: '(619) 555-0148', location: 'San Diego - Refine SD', team_name: 'U12 Academy', age_group: 'U12', client_type: 'Active Pass Holder', parent_id: null },
    { id: 'c-maya', first_name: 'Maya', last_name: 'Chen', email: 'maya.parent@example.com', phone: '(858) 555-0192', location: 'San Diego - Refine SD', team_name: 'U10', age_group: 'U10', client_type: 'Active Pass Holder', parent_id: null },
    { id: 'c-noah', first_name: 'Noah', last_name: 'Patel', email: 'noah.parent@example.com', phone: '(760) 555-0114', location: 'San Diego - Refine SD', team_name: 'U12 Academy', age_group: 'U12', client_type: 'Drop-in', parent_id: null },
    { id: 'c-alex', first_name: 'Alex', last_name: 'Rivera', email: 'alex.parent@example.com', phone: '(913) 555-0100', location: 'Lenexa - Refine KC', team_name: 'KC U12', age_group: 'U12', client_type: 'Active Pass Holder', parent_id: null }
  ];
  var classes = [
    { id: 'sdtech', day_of_week: dow, start_time: '18:15', end_time: '19:15', name: 'Drop-in Technical Session', coach: 'Brennan Williams', capacity: 8, location: 'San Diego - Refine SD' },
    { id: 'kctech', day_of_week: dow, start_time: '17:15', end_time: '18:15', name: 'U8-U12 Technical Class', coach: 'Mikey Lenis', capacity: 8, location: 'Lenexa - Refine KC' }
  ];
  var bookings = [
    { id: 'b1', class_id: 'dbcsdtech', class_date: iso, class_name: 'Drop-in Technical Session', client_id: 'c-jordan', client_name: 'Jordan Hale', status: 'Booked', pass_id: null },
    { id: 'b2', class_id: 'dbcsdtech', class_date: iso, class_name: 'Drop-in Technical Session', client_id: 'c-maya', client_name: 'Maya Chen', status: 'Booked', pass_id: null },
    { id: 'b3', class_id: 'dbcsdtech', class_date: iso, class_name: 'Drop-in Technical Session', client_id: 'c-noah', client_name: 'Noah Patel', status: 'Booked', pass_id: null },
    { id: 'b4', class_id: 'dbckctech', class_date: iso, class_name: 'U8-U12 Technical Class', client_id: 'c-alex', client_name: 'Alex Rivera', status: 'Booked', pass_id: null }
  ];
  var appointments = [
    { id: 'a-sd', client_id: 'c-jordan', client_name: 'Jordan Hale', coach: 'Kaden Lewis', date: iso, start_time: '10:30', end_time: '11:30', lesson_type: 'private', location: 'San Diego - Refine SD', status: 'Booked' },
    { id: 'a-kc', client_id: 'c-alex', client_name: 'Alex Rivera', coach: 'Kyle Miller', date: iso, start_time: '16:00', end_time: '17:00', lesson_type: 'private', location: 'Lenexa - Refine KC', status: 'Booked' }
  ];
  var tables = {
    clients: clients,
    classes: classes,
    bookings: bookings,
    appointments: appointments,
    waitlist: [],
    passes: [{ id: 'p1', client_id: 'c-jordan', email: 'jordan.parent@example.com', credits_remaining: 4, weekly: false, purchase_option: '8 Class Pack', type: 'class' }],
    class_session_overrides: [],
    coaches: [{ id: 'coach-kaden', name: 'Kaden Lewis', auth_email: 'kaden@refinesoccer.com', agenda_schedule: agenda, location: null, coach_only: false }],
    coach_availability: [],
    client_notes: [],
    client_forms: [],
    memberships: [],
    transactions: [],
    session_feedback: [],
    credit_ledger: [],
    app_admins: [{ email: 'kaden@refinesoccer.com' }],
    app_staff: [],
    app_viewers: []
  };

  function match(row, filters) {
    return filters.every(function (f) {
      var v = row[f.k];
      if (f.op === 'eq') return String(v) === String(f.v);
      if (f.op === 'neq') return String(v) !== String(f.v);
      if (f.op === 'gte') return String(v) >= String(f.v);
      if (f.op === 'lte') return String(v) <= String(f.v);
      if (f.op === 'in') return (f.v || []).map(String).indexOf(String(v)) >= 0;
      if (f.op === 'ilike') return String(v || '').toLowerCase().indexOf(String(f.v || '').replace(/%/g, '').toLowerCase()) >= 0;
      return true;
    });
  }

  function from(table) {
    var filters = [];
    var single = false;
    var api = {
      select: function () { return api; },
      eq: function (k, v) { filters.push({ op: 'eq', k: k, v: v }); return api; },
      neq: function (k, v) { filters.push({ op: 'neq', k: k, v: v }); return api; },
      gte: function (k, v) { filters.push({ op: 'gte', k: k, v: v }); return api; },
      lte: function (k, v) { filters.push({ op: 'lte', k: k, v: v }); return api; },
      in: function (k, v) { filters.push({ op: 'in', k: k, v: v }); return api; },
      ilike: function (k, v) { filters.push({ op: 'ilike', k: k, v: v }); return api; },
      or: function () { return api; },
      order: function () { return api; },
      limit: function () { return api; },
      range: function () { return api; },
      not: function () { return api; },
      gt: function () { return api; },
      lt: function () { return api; },
      update: function () { return api; },
      insert: function () { return api; },
      delete: function () { return api; },
      maybeSingle: function () { single = true; return api; },
      then: function (resolve, reject) {
        var rows = (tables[table] || []).filter(function (row) { return match(row, filters); });
        var payload = single ? { data: rows[0] || null, error: null } : { data: rows, error: null, count: rows.length };
        return Promise.resolve(payload).then(resolve, reject);
      }
    };
    return api;
  }

  function boot() {
    if (typeof render !== 'function' || typeof state === 'undefined') {
      setTimeout(boot, 30);
      return;
    }
    window.sb = { from: from, rpc: function () { return Promise.resolve({ data: [], error: null }); }, storage: null };
    window.cloudOn = true;
    window.TABLE_MODE = true;
    window.SCHED_TABLE = true;
    window.PASSES_TABLE = true;
    window.TCLASSES = classes;
    window.AUTH_OWNER = true;
    window.AUTH_EMAIL = 'kaden@refinesoccer.com';
    window.AUTH_NAME = 'Kaden Lewis';
    window.AUTH_COACH = { name: 'Kaden Lewis', agenda_schedule: agenda, location: null, auth_email: 'kaden@refinesoccer.com', coach_only: false };
    window.COACH = params.get('coach') === '1' ? 'Kaden Lewis' : null;
    window.CLIENT_LOGIN = false;
    state.view = params.get('view') || 'staff';
    state.mod = params.get('mod') || 'schedule';
    state.schedAnchor = iso;
    state.tClientId = null;
    try { localStorage.setItem('refine_staff_loc', params.get('loc') || 'sd'); } catch (e) {}
    render();
    window.__realAppMockReady = true;
  }

  if (document.readyState === 'complete') boot();
  else window.addEventListener('load', boot);
})();
