/* Refine OS — staff-plus.js
   Auto-comms settings (default OFF) + Staff/Coach payroll dashboard.
   Loads after staff-ops.js. Preview only: dry-run never emails families. */
(function () {
  'use strict';
  if (typeof render !== 'function' || typeof state === 'undefined') return;
  var KR = window.KR;
  if (!KR) return;

  function tokenHeader() {
    try {
      if (typeof sb !== 'undefined' && sb && sb.auth) {
        return sb.auth.getSession().then(function (r) {
          var t = r && r.data && r.data.session && r.data.session.access_token;
          return t ? { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' };
        });
      }
    } catch (e) {}
    return Promise.resolve({ 'Content-Type': 'application/json' });
  }

  KR.autoPost = async function (payload) {
    var headers = await tokenHeader();
    var r = await fetch('/.netlify/functions/auto-comms', { method: 'POST', headers: headers, body: JSON.stringify(payload || {}) });
    return r.json().catch(function () { return { ok: false, db: false, error: 'bad_response', settings: {} }; });
  };

  KR.staffLock = function () {
    return KR.cached('stafflock', 300000, async function () {
      if (await KR.isOwner()) return { owner: true, region: null };
      var em = String((typeof AUTH_EMAIL === 'string' && AUTH_EMAIL) || '').toLowerCase();
      var region = null;
      try {
        var s = await sb.from('app_staff').select('email,role,location').ilike('email', em).maybeSingle();
        if (s && s.data && s.data.location) region = KR.region(s.data.location) === 'SD' || /^sd$/i.test(s.data.location) ? 'SD' : 'KC';
      } catch (e) {}
      if (!region) {
        try {
          var c = await sb.from('coaches').select('location,auth_email,email').ilike('auth_email', em).maybeSingle();
          if (c && c.data && c.data.location) region = KR.region(c.data.location);
        } catch (e2) {}
      }
      return { owner: false, region: region };
    });
  };

  KR.rangeFor = function (preset, customFrom, customTo) {
    var today = KR.today();
    var mon = toISO(mondayOf(new Date()));
    if (preset === 'lastweek') {
      var lastMon = toISO(addDays(mondayOf(new Date()), -7));
      return { from: lastMon, to: toISO(addDays(parseISO(lastMon), 6)), label: 'Last week' };
    }
    if (preset === 'month') {
      var d = new Date();
      var from = toISO(new Date(d.getFullYear(), d.getMonth(), 1));
      return { from: from, to: today, label: 'This month' };
    }
    if (preset === 'custom' && customFrom && customTo) return { from: customFrom, to: customTo, label: 'Custom' };
    return { from: mon, to: toISO(addDays(parseISO(mon), 6)), label: 'This week' };
  };

  KR.ensureNav = function () {
    var menu = document.getElementById('navMoreMenu');
    if (!menu) return;
    if (!menu.querySelector('a[data-mod="staffdash"]')) {
      var a = document.createElement('a');
      a.setAttribute('data-mod', 'staffdash');
      a.setAttribute('role', 'menuitem');
      a.tabIndex = 0;
      a.textContent = 'Staff & coaches';
      a.onclick = function () { state.mod = 'staffdash'; state.profileId = null; render(); };
      menu.appendChild(a);
    }
    if (!menu.querySelector('a[data-mod="autocomms"]')) {
      var b = document.createElement('a');
      b.setAttribute('data-mod', 'autocomms');
      b.setAttribute('role', 'menuitem');
      b.tabIndex = 0;
      b.textContent = 'Auto-comms';
      b.onclick = function () { state.mod = 'autocomms'; state.profileId = null; render(); };
      menu.appendChild(b);
    }
  };

  KR.renderStaffDash = async function () {
    KR.ensureNav();
    var F = state.krStaff = state.krStaff || { preset: 'week', from: '', to: '', loc: 'header' };
    var lock = await KR.staffLock();
    if (!lock.owner && lock.region) F.loc = lock.region;
    var R = KR.rangeFor(F.preset, F.from, F.to);
    app.innerHTML = '<div class="page-head"><div><h1>Staff &amp; coaches</h1><div class="hint">Session counts, attendance, and estimated payouts' + staffLocHint() + '</div></div>' +
      '<button class="btn btn-primary" onclick="KR.staffCsv()">Export CSV</button></div>' + KR.errBox() +
      '<div class="card" style="margin-bottom:14px"><div class="card-b kr-filters">' +
      '<div class="field"><label>Range</label><select onchange="state.krStaff.preset=this.value;KR.renderStaffDash()">' +
      [['week', 'This week'], ['lastweek', 'Last week'], ['month', 'This month'], ['custom', 'Custom']].map(function (o) {
        return '<option value="' + o[0] + '"' + (F.preset === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select></div>' +
      (F.preset === 'custom' ? '<div class="field"><label>From</label><input type="date" value="' + esc(F.from || R.from) + '" onchange="state.krStaff.from=this.value;KR.renderStaffDash()"></div>' +
        '<div class="field"><label>To</label><input type="date" value="' + esc(F.to || R.to) + '" onchange="state.krStaff.to=this.value;KR.renderStaffDash()"></div>' : '') +
      '<div class="field"><label>Location</label><select ' + (!lock.owner && lock.region ? 'disabled' : '') + ' onchange="state.krStaff.loc=this.value;KR.renderStaffDash()">' +
      (lock.owner || !lock.region ? '<option value="header"' + (F.loc === 'header' ? ' selected' : '') + '>Header switch</option><option value="SD"' + (F.loc === 'SD' ? ' selected' : '') + '>San Diego</option><option value="KC"' + (F.loc === 'KC' ? ' selected' : '') + '>Kansas City</option>'
        : '<option value="' + lock.region + '">' + (lock.region === 'SD' ? 'San Diego' : 'Kansas City') + '</option>') +
      '</select></div></div></div>' +
      '<div id="krStaffBody"><div class="hint">Loading coach sessions…</div></div>';

    var locOK = function (loc) {
      if (F.loc === 'SD') return KR.region(loc) === 'SD';
      if (F.loc === 'KC') return KR.region(loc) === 'KC';
      return staffLocMatches(loc);
    };

    if (!KR.live()) {
      var empty = document.getElementById('krStaffBody');
      if (empty) empty.innerHTML = '<div class="card"><div class="card-b"><div class="empty">Connect to the live database to load coach sessions, attendance, and payout estimates. Nothing is calculated from demo data.</div></div></div>';
      return;
    }
    try {
      var coaches = [];
      try { var cr = await sb.from('coaches').select('id,name,rate,location,email'); coaches = cr.data || []; } catch (e) { coaches = []; }
      var rateOf = function (n) {
        var c = coaches.find(function (x) { return String(x.name || '').toLowerCase() === String(n || '').toLowerCase(); });
        return c && c.rate != null ? Number(c.rate || 0) : 0;
      };
      var coachLoc = function (n) {
        var c = coaches.find(function (x) { return String(x.name || '').toLowerCase() === String(n || '').toLowerCase(); });
        return c && c.location ? c.location : '';
      };
      var bk = await KR.pageAll('bookings', 'id,client_id,class_id,class_date,class_name,status', function (b) {
        return b.gte('class_date', R.from).lte('class_date', R.to).order('id');
      });
      var ap = await KR.pageAll('appointments', 'id,client_id,coach,date,start_time,end_time,status,location,lesson_type', function (b) {
        return b.gte('date', R.from).lte('date', R.to).order('id');
      });
      var classById = {};
      (typeof TCLASSES !== 'undefined' ? TCLASSES : []).forEach(function (c) { classById[String(c.id)] = c; classById['dbc' + c.id] = c; });

      var by = {};
      var row = function (n) { return by[n] || (by[n] = { name: n, loc: new Set(), classes: new Set(), classAtt: 0, priv: 0, privAtt: 0, noshow: 0 }); };
      var seenClass = {};
      (bk || []).forEach(function (b) {
        if (KR.isCancel(b.status)) return;
        var cls = classById[String(b.class_id)] || {};
        var loc = cls.location || '';
        if (!locOK(loc)) return;
        var names = String(cls.coach || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        if (!names.length) names = ['Unassigned'];
        names.forEach(function (n) {
          var m = row(n);
          m.loc.add(KR.region(loc) || KR.region(coachLoc(n)));
          var key = b.class_id + '|' + b.class_date;
          if (KR.isAtt(b.status)) {
            m.classAtt++;
            if (!seenClass[n + '|' + key]) { seenClass[n + '|' + key] = 1; m.classes.add(key); }
          }
        });
      });
      (ap || []).forEach(function (a) {
        if (/cancel/i.test(a.status || '') && !/late/i.test(a.status || '')) return;
        if (!locOK(a.location || '')) return;
        var m = row(a.coach || 'Unassigned');
        m.loc.add(KR.region(a.location));
        if (KR.isAtt(a.status) || KR.isNoShow(a.status)) { m.priv++; if (KR.isAtt(a.status)) m.privAtt++; }
        if (KR.isNoShow(a.status)) m.noshow++;
      });

      var rows = Object.keys(by).map(function (n) {
        var v = by[n];
        var sessions = v.classes.size + v.priv;
        var rate = rateOf(n);
        return {
          name: n,
          loc: [...v.loc].filter(Boolean).join(' & ') || '—',
          classes: v.classes.size,
          classAtt: v.classAtt,
          priv: v.priv,
          privAtt: v.privAtt,
          attendance: v.classAtt + v.privAtt,
          sessions: sessions,
          rate: rate,
          pay: sessions * rate
        };
      }).sort(function (a, b) { return b.pay - a.pay || b.sessions - a.sessions || a.name.localeCompare(b.name); });

      KR._staffRows = rows;
      KR._staffRange = R;
      var totS = rows.reduce(function (s, r) { return s + r.sessions; }, 0);
      var totP = rows.reduce(function (s, r) { return s + r.pay; }, 0);
      var totA = rows.reduce(function (s, r) { return s + r.attendance; }, 0);
      var el = document.getElementById('krStaffBody');
      if (!el) return;
      el.innerHTML = '<div class="dash-kpis" style="margin-bottom:14px">' +
        '<div class="dk"><div class="l">Sessions</div><div class="n">' + totS + '</div><div class="hint">' + esc(R.label) + ' · ' + R.from + ' → ' + R.to + '</div></div>' +
        '<div class="dk"><div class="l">Attendance</div><div class="n">' + totA + '</div><div class="hint">checked-in players + privates</div></div>' +
        '<div class="dk"><div class="l">Est. payout</div><div class="n">' + money(totP) + '</div><div class="hint">sessions × coach rate</div></div>' +
        '<div class="dk"><div class="l">Coaches</div><div class="n">' + rows.length + '</div><div class="hint">' + (lock.owner ? 'all locations you can see' : 'your location only') + '</div></div></div>' +
        '<div class="card"><div class="card-h">Payroll estimate <span class="hint">A class counts once per date when at least one player checked in. Privates count when attended or no-show.</span></div>' +
        '<div class="card-b" style="padding:0"><div class="kr-table-wrap kr-staff-table"><table class="kr-table"><thead><tr><th>Coach</th><th>Loc</th><th>Group classes</th><th>Class check-ins</th><th>Privates</th><th>Attendance</th><th>Rate</th><th>Est. pay</th></tr></thead><tbody>' +
        (rows.length ? rows.map(function (r) {
          return '<tr><td><b>' + esc(r.name) + '</b></td><td>' + esc(r.loc) + '</td><td>' + r.classes + '</td><td>' + r.classAtt + '</td><td>' + r.priv + '</td><td>' + r.attendance + '</td><td>' +
            (lock.owner ? '<input type="number" min="0" step="1" value="' + (r.rate || '') + '" style="width:72px;min-height:40px" onchange="KR.staffRate(\'' + jsa(r.name) + '\',this.value)">' : (r.rate ? money(r.rate) : '<span class="hint">not set</span>')) +
            '</td><td class="bal"><b>' + money(r.pay) + '</b></td></tr>';
        }).join('') : '<tr><td colspan="8"><div class="empty" style="padding:18px">No coached sessions in this range for the selected location.</div></td></tr>') +
        '</tbody></table></div>' +
        '<div class="kr-staff-cards">' + (rows.length ? rows.map(function (r) {
          return '<div class="kr-staff-card"><div class="kr-staff-card-h"><b>' + esc(r.name) + '</b><span class="locbadge">' + esc(r.loc) + '</span></div>' +
            '<div class="hint">' + r.classes + ' group · ' + r.priv + ' private · ' + r.attendance + ' attendance</div>' +
            '<div class="kr-staff-card-pay"><span>' + (r.rate ? money(r.rate) + '/session' : 'Rate not set') + '</span><b>' + money(r.pay) + '</b></div></div>';
        }).join('') : '<div class="empty" style="padding:18px">No coached sessions in this range for the selected location.</div>') + '</div>' +
        '</div></div>' +
        '<div class="hint" style="margin-top:10px">Pay uses each coach’s per-session rate from Setup. Card surcharges never change coach pay. Branch staff only see their own location.</div>';
    } catch (e) {
      KR.err('Couldn’t load staff dashboard', e);
    }
  };

  KR.staffRate = async function (name, value) {
    if (!(await KR.isOwner())) return alert('Only owners can change coach rates.');
    var rate = Number(value);
    if (!isFinite(rate) || rate < 0) return alert('Enter a valid rate.');
    var r = await sb.from('coaches').update({ rate: rate }).eq('name', name).select('id,name,rate');
    if (r.error) return KR.err('Couldn’t save rate', r.error);
    KR.toast('Rate saved', name + ' · ' + money(rate) + '/session');
    KR.renderStaffDash();
  };

  KR.staffCsv = function () {
    var rows = KR._staffRows || [];
    var R = KR._staffRange || {};
    KR.download('refine-staff-payroll-' + (R.from || '') + '-to-' + (R.to || '') + '.csv', KR.csv(rows, [
      ['name', 'Coach'], ['loc', 'Location'], ['classes', 'Group classes'], ['classAtt', 'Class check-ins'],
      ['priv', 'Privates'], ['attendance', 'Attendance'], ['sessions', 'Sessions'], ['rate', 'Rate'], ['pay', 'Est. pay']
    ]));
  };

  KR.renderAutoComms = async function () {
    KR.ensureNav();
    var own = await KR.isOwner();
    app.innerHTML = '<div class="page-head"><div><h1>Auto-comms</h1><div class="hint">24-hour session reminders and low-credit nudges. Master switch defaults OFF.</div></div></div>' +
      KR.errBox() + '<div id="krAcBody"><div class="hint">Loading settings…</div></div>';
    var probe = await KR.autoPost({ probe: true });
    var defaults = {
      reminder_subject: 'See you tomorrow, {{first_name}}',
      reminder_body: '{{parent_greeting}},\n\nThis is a reminder that {{first_name}} is booked tomorrow.\n\nNeed to make a change? Open your account at https://booking.refinesoccer.com/#client',
      low_credit_subject: '{{first_name}} is down to {{credits}} session{{credits_plural}}',
      low_credit_body: '{{parent_greeting}},\n\n{{first_name}} has {{credits}} session credit{{credits_plural}} left. Re-up now so training stays on the calendar.\n\nBook or buy a pack: https://booking.refinesoccer.com/#client'
    };
    var s = Object.assign({}, defaults, (probe && probe.settings) || {});
    Object.keys(defaults).forEach(function (k) { if (!s[k]) s[k] = defaults[k]; });
    var el = document.getElementById('krAcBody');
    if (!el) return;
    var offBanner = !s.master_enabled
      ? '<div class="kr-test">⏸️ <b>Master switch is OFF.</b> No reminder or low-credit emails will go to families until an owner turns this on. Dry-run preview still works and sends nothing.</div>'
      : '<div class="kr-banner">Master switch is ON. Live sends still require EMAILS_LIVE and the individual reminder / low-credit toggles.</div>';
    if (!probe.db) offBanner += '<div class="kr-test">The auto-comms tables are not installed yet. Review <code>database/auto-comms-setup.sql</code> — do not run it on production until you approve.</div>';
    el.innerHTML = offBanner +
      '<div class="card" style="margin-bottom:14px"><div class="card-h">Controls</div><div class="card-b">' +
      '<label class="kr-radio"><input type="checkbox" id="acMaster" ' + (s.master_enabled ? 'checked' : '') + (own ? '' : ' disabled') + '> Master switch — allow automated client emails</label>' +
      '<label class="kr-radio"><input type="checkbox" id="acRem" ' + (s.reminders_enabled ? 'checked' : '') + (own ? '' : ' disabled') + '> 24-hour upcoming session reminders</label>' +
      '<label class="kr-radio"><input type="checkbox" id="acLow" ' + (s.low_credit_enabled ? 'checked' : '') + (own ? '' : ' disabled') + '> Low-credit / pack-refill nudges (0–1 credits)</label>' +
      '<div class="grid2" style="margin-top:10px"><div class="field"><label>Optional promo code</label><input type="text" id="acPromo" maxlength="40" value="' + esc(s.promo_code || '') + '" placeholder="NEWYEAR10"' + (own ? '' : ' disabled') + '></div>' +
      '<div class="field"><label>Promo callout</label><input type="text" id="acPromoBlurb" maxlength="180" value="' + esc(s.promo_blurb || '') + '" placeholder="10% off your next pack"' + (own ? '' : ' disabled') + '></div></div>' +
      (own ? '<div style="margin-top:12px"><button class="btn btn-primary" onclick="KR.autoSave()">Save settings</button></div>' : '<div class="hint" style="margin-top:8px">Only owners can change these switches.</div>') +
      '</div></div>' +
      '<div class="grid2">' +
      '<div class="card"><div class="card-h">Reminder template</div><div class="card-b">' +
      '<div class="field"><label>Subject</label><input type="text" id="acRemSub" value="' + esc(s.reminder_subject || '') + '"' + (own ? '' : ' disabled') + '></div>' +
      '<div class="field" style="margin-top:8px"><label>Body</label><textarea id="acRemBody" style="min-height:140px"' + (own ? '' : ' disabled') + '>' + esc(s.reminder_body || '') + '</textarea></div>' +
      '<div class="hint" style="margin-top:6px">Tags: {{parent_greeting}}, {{first_name}}, {{session_name}}, {{session_when}}, {{session_location}}, {{session_coach}}</div>' +
      '<div class="kr-bc-test" style="margin-top:10px"><input type="email" id="acTestTo" value="' + esc((typeof AUTH_EMAIL === 'string' && AUTH_EMAIL) || '') + '" placeholder="you@refinesoccer.com"><button class="btn" onclick="KR.autoTest(\'reminder\')">Send test to me</button></div>' +
      '</div></div>' +
      '<div class="card"><div class="card-h">Low-credit template</div><div class="card-b">' +
      '<div class="field"><label>Subject</label><input type="text" id="acLowSub" value="' + esc(s.low_credit_subject || '') + '"' + (own ? '' : ' disabled') + '></div>' +
      '<div class="field" style="margin-top:8px"><label>Body</label><textarea id="acLowBody" style="min-height:140px"' + (own ? '' : ' disabled') + '>' + esc(s.low_credit_body || '') + '</textarea></div>' +
      '<div class="hint" style="margin-top:6px">Tags: {{parent_greeting}}, {{first_name}}, {{credits}}, {{credits_plural}}, {{promo_callout}}</div>' +
      '<div class="kr-bc-test" style="margin-top:10px"><button class="btn" onclick="KR.autoTest(\'low_credit\')">Send test to me</button></div>' +
      '</div></div></div>' +
      '<div class="card" style="margin-top:14px"><div class="card-h">Dry-run preview <span class="hint">Who would receive a nudge — nothing is sent</span></div><div class="card-b">' +
      '<div class="kr-filters"><div class="field"><label>Kind</label><select id="acDryKind"><option value="all">Reminders + low credit</option><option value="reminder">Reminders only</option><option value="low_credit">Low credit only</option></select></div>' +
      '<div class="field"><label>Location</label><select id="acDryLoc"><option value="all">All locations</option><option value="SD">San Diego</option><option value="KC">Kansas City</option></select></div>' +
      '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" onclick="KR.autoDry()">Preview who would be emailed today</button></div></div>' +
      '<div id="krAcDry" class="hint" style="margin-top:10px">Run a dry-run to see the list. Emails stay redacted.</div>' +
      '</div></div>';
  };

  KR.autoSave = async function () {
    if (!(await KR.isOwner())) return alert('Only owners can save auto-comms settings.');
    var master = !!(document.getElementById('acMaster') || {}).checked;
    if (master && !confirm('Turn the master switch ON? Automated emails still stay paused while EMAILS_LIVE is off, and each reminder / low-credit toggle must also be on.')) {
      var m = document.getElementById('acMaster'); if (m) m.checked = false; master = false;
    }
    var payload = {
      save: true,
      settings: {
        master_enabled: master,
        reminders_enabled: !!(document.getElementById('acRem') || {}).checked,
        low_credit_enabled: !!(document.getElementById('acLow') || {}).checked,
        reminder_subject: (document.getElementById('acRemSub') || {}).value || '',
        reminder_body: (document.getElementById('acRemBody') || {}).value || '',
        low_credit_subject: (document.getElementById('acLowSub') || {}).value || '',
        low_credit_body: (document.getElementById('acLowBody') || {}).value || '',
        promo_code: (document.getElementById('acPromo') || {}).value || '',
        promo_blurb: (document.getElementById('acPromoBlurb') || {}).value || ''
      }
    };
    var r = await KR.autoPost(payload);
    if (r && r.reason === 'migration_needed') return alert('Save needs database/auto-comms-setup.sql applied after you approve. Nothing was changed.');
    if (!r || !r.ok) return KR.err('Couldn’t save auto-comms', r || {});
    KR.toast('Auto-comms saved', master ? 'Master switch is ON' : 'Master switch is OFF — nothing will send');
    KR.renderAutoComms();
  };

  KR.autoTest = async function (kind) {
    var to = ((document.getElementById('acTestTo') || {}).value || AUTH_EMAIL || '').trim();
    var r = await KR.autoPost({ test: true, kind: kind, to: to });
    if (r && r.sent) KR.toast('Test email', 'Sent a sample ' + kind.replace('_', ' ') + ' to ' + (r.to || to));
    else if (r && r.reason === 'paused_prelaunch') KR.toast('Test email', 'Paused — EMAILS_LIVE is off. Nothing was sent to families.', false);
    else KR.toast('Test email', (r && (r.reason || r.error)) || 'Could not send test', false);
  };

  KR.autoDry = async function () {
    var box = document.getElementById('krAcDry');
    if (box) box.innerHTML = '<div class="hint">Checking who would be emailed…</div>';
    var r = await KR.autoPost({
      dry_run: true,
      kind: (document.getElementById('acDryKind') || {}).value || 'all',
      region: (document.getElementById('acDryLoc') || {}).value || 'all'
    });
    if (!box) return;
    if (!r || r.ok === false) { box.innerHTML = '<div class="kr-err" style="display:block">' + esc((r && (r.error || r.reason)) || 'Dry-run failed') + '</div>'; return; }
    var c = r.counts || {};
    var samples = r.samples || [];
    box.innerHTML = '<div class="kr-banner">Dry-run only — nothing was sent. Candidates: <b>' + (c.candidates || 0) + '</b> · would send: <b>' + (c.would_send || 0) + '</b> · master ' + (r.master_enabled ? 'ON' : 'OFF') + ' · EMAILS_LIVE ' + (r.emails_live ? 'on' : 'off') + '</div>' +
      (samples.length ? '<div class="kr-table-wrap"><table class="kr-table"><thead><tr><th>Kind</th><th>Name</th><th>Email</th><th>Loc</th><th>Detail</th></tr></thead><tbody>' +
        samples.map(function (s) {
          return '<tr><td>' + esc(s.kind) + '</td><td>' + esc(s.name || '—') + '</td><td>' + esc(s.email || '') + '</td><td>' + esc(s.region || '') + '</td><td>' + esc(s.when || (s.credits != null ? (s.credits + ' credits') : s.subject) || '') + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<div class="hint">No one matches this window right now.</div>');
  };

  var origRender = render;
  render = function () {
    KR.ensureNav();
    if (state.view === 'staff' && state.mod === 'staffdash') { KR.renderStaffDash(); return; }
    if (state.view === 'staff' && state.mod === 'autocomms') { KR.renderAutoComms(); return; }
    return origRender.apply(this, arguments);
  };
  window.render = render;
  KR.ensureNav();
})();
