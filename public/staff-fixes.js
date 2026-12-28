/* Staff booking fixes shared by the back office.
   Pure helpers are exported for tests. Browser code talks to Supabase. */
(function (root) {
  'use strict';

  function isCancelStatus(s) {
    return /^(cancelled|canceled|late[ _-]?cancel)$/i.test(String(s || '').trim());
  }
  function isAttended(s) {
    return /^(attended|checked[ _-]?in)$/i.test(String(s || '').trim());
  }
  function isNoShow(s) {
    return /^no[ _-]?show$/i.test(String(s || '').trim());
  }
  function attendanceLabel(s) {
    if (isAttended(s)) return 'Attended';
    if (isNoShow(s)) return 'No-show';
    if (/late/i.test(String(s || ''))) return 'Late cancel';
    if (isCancelStatus(s)) return 'Cancelled';
    return String(s || 'Booked');
  }
  function regionOf(loc) {
    return /san\s*diego|refine\s*sd|\bsd\b/i.test(String(loc || '')) ? 'SD' : 'KC';
  }
  function lastSessionDate(rows, todayISO) {
    var best = '';
    (rows || []).forEach(function (r) {
      var d = String(r.date || '').slice(0, 10);
      if (!d || (todayISO && d > todayISO)) return;
      if (!isAttended(r.status)) return;
      if (d > best) best = d;
    });
    return best || '';
  }
  function agendaScheduleEnabled(coachRow) {
    return !!(coachRow && coachRow.agenda_schedule === true);
  }
  function defaultScheduleLocation() {
    return 'sd';
  }
  function scheduleLocations(opts) {
    opts = opts || {};
    var out = [];
    var access = opts.access || [];
    if (access.indexOf('sd') >= 0) {
      out.push({ id: 'sd', label: 'San Diego' });
      out.push({ id: 'sd-4s', label: '4S Ranch Sports Park' });
    }
    if (access.indexOf('kc') >= 0) {
      out.push({ id: 'kc', label: 'Kansas City' });
      out.push({ id: 'kc-lenexa', label: 'Lenexa' });
      out.push({ id: 'kc-op', label: 'Overland Park' });
    }
    return out;
  }
  function locationMatches(filter, loc) {
    var f = String(filter || 'sd');
    var s = String(loc || '');
    var sd = regionOf(s) === 'SD';
    if (f === 'sd') return sd;
    if (f === 'sd-4s') return sd; // current SD classes use one venue label
    if (f === 'kc') return !sd;
    if (f === 'kc-lenexa') return /lenexa/i.test(s);
    if (f === 'kc-op') return /overland/i.test(s);
    return false;
  }
  function packSizeFromName(name) {
    var m = String(name || '').match(/(\d+)/);
    if (!m) return 0;
    var n = parseInt(m[1], 10);
    return n >= 1 && n <= 500 ? n : 0;
  }
  function sessionChoices(max) {
    var n = Math.max(0, Number(max) || 0);
    var out = [];
    for (var i = 0; i <= n; i++) out.push(i);
    return out;
  }
  function staffAccessRegions(coachRow, isOwner) {
    if (isOwner) return ['sd', 'kc'];
    var loc = String((coachRow && coachRow.location) || '');
    if (/kc\s*&\s*sd|both|all/i.test(loc)) return ['sd', 'kc'];
    if (regionOf(loc) === 'SD' || /^sd$/i.test(loc.trim())) return ['sd'];
    if (/kansas|^kc$/i.test(loc)) return ['kc'];
    return ['sd'];
  }

  var api = {
    isCancelStatus: isCancelStatus,
    isAttended: isAttended,
    isNoShow: isNoShow,
    attendanceLabel: attendanceLabel,
    regionOf: regionOf,
    lastSessionDate: lastSessionDate,
    agendaScheduleEnabled: agendaScheduleEnabled,
    defaultScheduleLocation: defaultScheduleLocation,
    scheduleLocations: scheduleLocations,
    locationMatches: locationMatches,
    staffAccessRegions: staffAccessRegions,
    packSizeFromName: packSizeFromName,
    sessionChoices: sessionChoices
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.StaffFixes = api;

  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  window.staffEarlyCancel = async function (kind, id, evid, date) {
    if (!confirm('Client let us know early — return the credit?')) return;
    var fn = kind === 'private' ? 'staff_early_cancel_appointment' : 'staff_early_cancel_booking';
    var args = kind === 'private' ? { p_appt_id: id } : { p_booking_id: String(id) };
    var r = await sb.rpc(fn, args);
    if (r.error) { alert('Could not early-cancel: ' + (r.error.message || 'Please try again.')); return; }
    var d = r.data || {};
    if (d.ok === false) { alert(d.message || 'Could not early-cancel.'); return; }
    try { showToast('✅', d.refunded ? 'Credit returned' : 'Early cancel', d.message || ''); } catch (e) {}
    try { closeModal(); } catch (e) {}
    if (kind === 'class' && evid && typeof renderBookArea === 'function') renderBookArea(findEvent(evid, date), date);
    else if (typeof renderSchedule === 'function' && state.mod === 'schedule') renderSchedule();
    else if (typeof renderKiosk === 'function' && state.mod === 'kiosk') renderKiosk();
  };

  window.staffCancelAppointment = async function (id) {
    if (!confirm('Cancel this private lesson and return the credit?')) return;
    var usedRpc = false;
    try {
      if (typeof sb !== 'undefined' && sb && sb.rpc) {
        var r = await sb.rpc('staff_cancel_appointment', { p_appt_id: id });
        if (!r.error) {
          usedRpc = true;
          var d = r.data || {};
          if (d.ok === false) { alert(d.message || 'Could not cancel.'); return; }
          try { showToast('✅', d.refunded ? 'Credit returned' : 'Lesson cancelled', d.message || ''); } catch (e) {}
        } else if (!(r.error.code === 'PGRST202' || r.error.code === '42883' || /could not find the function/i.test(r.error.message || ''))) {
          alert('Could not cancel: ' + (r.error.message || 'Please try again.'));
          return;
        }
      }
    } catch (e) {}

    if (!usedRpc) {
      // SQL not approved yet: still refuse a second refund, and still return the credit.
      var got = await sb.from('appointments').select('id,status,pass_id').eq('id', id).maybeSingle();
      var a = got && got.data;
      if (!a) { alert('Lesson not found.'); return; }
      if (isCancelStatus(a.status)) { alert('This lesson is already cancelled.'); closeModal(); renderSchedule(); return; }
      var up = await sb.from('appointments').update({ status: 'Cancelled' }).eq('id', id).neq('status', 'Cancelled').select('id,pass_id');
      if (up.error) { alert('Could not cancel: ' + up.error.message); return; }
      if (!up.data || !up.data.length) { alert('This lesson is already cancelled.'); closeModal(); renderSchedule(); return; }
      var passId = up.data[0].pass_id;
      if (passId) {
        var pr = await sb.from('passes').select('credits_remaining,weekly').eq('id', passId).maybeSingle();
        var p = pr && pr.data;
        if (p && !p.weekly) {
          await sb.from('passes').update({ credits_remaining: (p.credits_remaining || 0) + 1 }).eq('id', passId);
        }
      }
    }
    try { closeModal(); } catch (e) {}
    if (typeof renderSchedule === 'function') renderSchedule();
  };

  window.renderClientAttendance = async function (client) {
    var card = document.getElementById('attCardS');
    if (!card || !client) return;
    var body = card.querySelector('.card-b');
    var head = card.querySelector('.card-h');
    if (head) head.textContent = 'Attendance';
    var rows = [];
    try {
      var bk = await sb.from('bookings').select('*').eq('client_id', client.id).order('class_date', { ascending: false }).limit(80);
      (bk.data || []).forEach(function (b) {
        var cls = (typeof TCLASSES !== 'undefined' ? TCLASSES : []).find(function (c) { return 'dbc' + c.id === b.class_id || String(c.id) === String(b.class_id); }) || {};
        rows.push({
          date: String(b.class_date || '').slice(0, 10),
          kind: 'Group',
          what: b.class_name || cls.name || 'Group class',
          coach: cls.coach || '',
          loc: cls.location || client.location || '',
          status: b.status || 'Booked'
        });
      });
    } catch (e) {}
    try {
      var ap = await sb.from('appointments').select('*').eq('client_id', client.id).order('date', { ascending: false }).limit(80);
      (ap.data || []).forEach(function (a) {
        rows.push({
          date: String(a.date || '').slice(0, 10),
          kind: 'Private',
          what: a.lesson_type === 'private_gk' ? 'Goalkeeper lesson' : 'Private lesson',
          coach: a.coach || '',
          loc: a.location || client.location || '',
          status: a.status || 'Booked'
        });
      });
    } catch (e) {}
    rows.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    var today = typeof toISO === 'function' ? toISO(new Date()) : new Date().toISOString().slice(0, 10);
    var last = lastSessionDate(rows, today);
    var lastLabel = last ? (typeof fmtDate === 'function' ? fmtDate(last) : last) : 'No session yet';
    var html = '<div class="att-last" style="display:flex;justify-content:space-between;gap:12px;align-items:center;background:#eef2fe;border-radius:12px;padding:12px 14px;margin-bottom:12px">' +
      '<div><div class="hint" style="margin:0">Last session</div><div style="font-size:22px;font-weight:800;color:var(--blue-d,#1e63e6)">' + esc(lastLabel) + '</div></div>' +
      '<div class="hint" style="text-align:right">' + rows.length + ' session' + (rows.length === 1 ? '' : 's') + '</div></div>';
    if (!rows.length) html += '<div class="hint">No attendance yet.</div>';
    else html += rows.map(function (r) {
      var st = attendanceLabel(r.status);
      var pill = st === 'Attended' ? 'member' : (st === 'No-show' || st === 'Cancelled' ? 'inactive' : 'prospect');
      return '<div class="att"><span class="when">' + esc(typeof fmtDate === 'function' ? fmtDate(r.date) : r.date) + '</span>' +
        '<div><div style="font-weight:600">' + esc(r.what) + ' <span class="hint">' + esc(r.kind) + '</span></div>' +
        '<div class="hint">' + esc(r.coach || 'Coach TBD') + ' • ' + esc(r.loc || '—') + '</div></div>' +
        '<span class="pill ' + pill + '">' + esc(st) + '</span></div>';
    }).join('');
    if (body) body.innerHTML = html;

    var muted = document.querySelector('.pf-head .muted');
    if (muted && !document.getElementById('pfLastSession')) {
      muted.insertAdjacentHTML('beforeend', ' • <span id="pfLastSession">Last session: <strong>' + esc(lastLabel) + '</strong></span>');
    } else {
      var el = document.getElementById('pfLastSession');
      if (el) el.innerHTML = 'Last session: <strong>' + esc(lastLabel) + '</strong>';
    }
  };

  async function staffPassesFor(client) {
    if (!client || typeof sb === 'undefined' || !sb) return [];
    var em = String(client.email || '').trim().toLowerCase();
    var q = sb.from('passes').select('*');
    var r = em ? await q.eq('email', em) : await q.eq('client_id', client.id);
    return (r && r.data) || [];
  }

  async function originalSizeFor(pass) {
    var named = packSizeFromName(pass.purchase_option);
    var ledgerMax = 0;
    try {
      var r = await sb.from('credit_ledger').select('delta,balance_after,reason').eq('pass_id', String(pass.id));
      (r.data || []).forEach(function (row) {
        if (row.reason === 'purchase' || row.reason === 'grant') {
          ledgerMax = Math.max(ledgerMax, Number(row.delta) || 0, Number(row.balance_after) || 0);
        }
      });
    } catch (e) {}
    return Math.max(named, ledgerMax, Number(pass.credits_remaining) || 0, 1);
  }

  function choiceHtml(id, max) {
    return '<select id="' + id + '" class="ssa-select">' + sessionChoices(max).map(function (n) {
      return '<option value="' + n + '">' + n + '</option>';
    }).join('') + '</select>';
  }

  window.openSessionAdjust = async function (passId, action) {
    var pass = (window.__staffPasses || []).find(function (p) { return String(p.id) === String(passId); });
    if (!pass) return;
    var remaining = Number(pass.credits_remaining) || 0;
    var original = await originalSizeFor(pass);
    var max = action === 'add' ? Math.max(0, original - remaining) : remaining;
    var title = action === 'add' ? 'Add Sessions' : 'Remove Sessions';
    var html = '<div class="modal-bg" id="modalBg" onclick="if(event.target===this)closeModal()"><div class="modal" style="max-width:420px">' +
      '<div class="modal-h"><div><h3>' + title + '</h3><div class="hint">' + esc(pass.purchase_option || 'Pass') + ' • ' + remaining + ' remaining</div></div><button class="x" onclick="closeModal()">×</button></div>' +
      '<div class="modal-b">' +
        '<label class="ssa-label">Sessions<select id="ssaAmount" class="ssa-select">' + sessionChoices(max).map(function (n) { return '<option value="' + n + '">' + n + '</option>'; }).join('') + '</select></label>' +
        '<label class="ssa-label">Note (optional)<input id="ssaNote" class="ssa-input" type="text" maxlength="180" placeholder="Why this change?"></label>' +
        '<div class="hint">' + (action === 'add' ? 'You can add up to ' + max + '. Remaining cannot go above the pack size of ' + original + '.' : 'Removes up to the ' + remaining + ' sessions currently remaining.') + '</div>' +
      '</div>' +
      '<div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn btn-primary" onclick="confirmSessionAdjust(\'' + jsa(passId) + '\',\'' + action + '\')">Confirm</button></div>' +
    '</div></div>';
    closeModal();
    document.body.insertAdjacentHTML('beforeend', html);
  };

  window.confirmSessionAdjust = async function (passId, action) {
    var amount = parseInt((document.getElementById('ssaAmount') || {}).value, 10);
    var note = ((document.getElementById('ssaNote') || {}).value || '').trim();
    if (!isFinite(amount) || amount < 0) { alert('Pick a number of sessions.'); return; }
    var verb = action === 'add' ? 'Add' : 'Remove';
    if (!confirm(verb + ' ' + amount + ' session' + (amount === 1 ? '' : 's') + '?')) return;
    var r = await sb.rpc('staff_adjust_pass_sessions', { p_pass_id: passId, p_action: action, p_amount: amount, p_note: note || null });
    if (r.error) { alert(r.error.message || 'Could not update sessions.'); return; }
    var d = r.data || {};
    if (d.ok === false) { alert(d.message || 'Could not update sessions.'); return; }
    closeModal();
    try { showToast('✅', 'Sessions updated', d.message || ''); } catch (e) {}
    if (window.__staffCreditClient && typeof renderStaffSessionControls === 'function') renderStaffSessionControls(window.__staffCreditClient);
  };

  window.renderStaffSessionControls = async function (client) {
    window.__staffCreditClient = client;
    var el = document.getElementById('creditsCard');
    if (!el) return;
    var head = el.querySelector('.card-h');
    if (head) head.textContent = 'Sessions Remaining';
    var body = el.querySelector('.card-b');
    var passes = await staffPassesFor(client);
    window.__staffPasses = passes;
    if (!passes.length) { body.innerHTML = '<div class="hint">No passes on file for this client.</div>'; return; }
    var tot = passes.filter(function (p) { return !p.weekly; }).reduce(function (a, p) { return a + (Number(p.credits_remaining) || 0); }, 0);
    var html = '<div style="margin-bottom:10px"><span class="pill" style="background:var(--blue);color:#fff">' + tot + ' session' + (tot === 1 ? '' : 's') + ' remaining</span></div>';
    for (var i = 0; i < passes.length; i++) {
      var p = passes[i];
      var left = Number(p.credits_remaining) || 0;
      html += '<div class="ssa-pass"><div class="info-row"><span class="k" style="width:auto;flex:1">' + esc(p.purchase_option || 'Pass') + (p.weekly ? ' <span class="muted">(weekly)</span>' : '') + '</span>' +
        '<span class="v" style="font-weight:700">' + left + (p.weekly ? ' / wk' : '') + ' left</span></div>' +
        '<div class="muted" style="font-size:11px;margin:-2px 0 8px">' + esc(p.type || '') + (p.expiration ? ' • ' + esc(p.expiration) : '') + '</div>';
      if (!p.weekly) {
        html += '<div class="ssa-acts"><button type="button" class="btn btn-primary" onclick="openSessionAdjust(\'' + jsa(p.id) + '\',\'add\')">Add Sessions</button>' +
          '<button type="button" class="btn" onclick="openSessionAdjust(\'' + jsa(p.id) + '\',\'remove\')">Remove Sessions</button></div>';
      }
      html += '</div>';
    }
    body.innerHTML = html;
  };

  if (typeof document !== 'undefined' && !document.getElementById('ssaStyles')) {
    var css = document.createElement('style');
    css.id = 'ssaStyles';
    css.textContent = '.ssa-pass{padding:10px 0;border-bottom:1px solid var(--line,#e7eaf0)}.ssa-acts{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 4px}.ssa-acts .btn{min-height:44px;flex:1 1 140px;justify-content:center}.ssa-label{display:flex;flex-direction:column;gap:6px;font-size:12px;font-weight:700;color:var(--ink-2,#5b6472);margin-bottom:10px}.ssa-select,.ssa-input{min-height:44px;border:1px solid var(--line,#e7eaf0);border-radius:12px;padding:8px 12px;font:inherit;background:#fff;color:var(--ink,#101522)}';
    document.head.appendChild(css);
  }
})(typeof window !== 'undefined' ? window : global);
