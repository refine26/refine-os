/* Player date of birth + current age for San Diego and Kansas City.
   clients.dob already exists (text). This file does not need a production SQL run
   for the browser to save a date of birth the signed-in family or staff can already edit. */
(function (root) {
  'use strict';

  var PENDING_KEY = 'refineos_pending_player_dob';
  var SD_LOCATION = 'San Diego - Refine SD';
  var MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

  function isSD(loc) {
    if (typeof locIsSD === 'function') return locIsSD(loc);
    return /san diego|\bsd\b|refine sd/.test(String(loc || '').toLowerCase());
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  function ymd(y, m, d) {
    if (!y || m < 0 || m > 11 || d < 1 || d > 31) return null;
    var dt = new Date(y, m, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m || dt.getDate() !== d) return null;
    return { y: y, m: m, d: d, iso: y + '-' + pad(m + 1) + '-' + pad(d) };
  }

  function parseDob(raw) {
    var s = String(raw || '').trim();
    if (!s) return null;
    var iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (iso) return ymd(+iso[1], +iso[2] - 1, +iso[3]);
    var us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (us) return ymd(+us[3], +us[1] - 1, +us[2]);
    var named = /^([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})$/.exec(s);
    if (named) {
      var mo = MONTHS[named[1].slice(0, 3).toLowerCase()];
      if (mo == null) return null;
      return ymd(+named[3], mo, +named[2]);
    }
    var d = new Date(s);
    if (isNaN(d)) return null;
    return ymd(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function toISODate(raw) {
    var p = parseDob(raw);
    return p ? p.iso : '';
  }

  function todayParts(now) {
    var t = now instanceof Date ? now : new Date();
    return { y: t.getFullYear(), m: t.getMonth(), d: t.getDate() };
  }

  function ageYears(raw, now) {
    var p = parseDob(raw);
    if (!p) return null;
    var t = todayParts(now);
    var a = t.y - p.y;
    if (t.m < p.m || (t.m === p.m && t.d < p.d)) a--;
    if (a < 0 || a > 120) return null;
    return a;
  }

  function formatDob(raw) {
    var p = parseDob(raw);
    if (!p) return '';
    return new Date(p.y, p.m, p.d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function ageLabel(raw, now) {
    var a = ageYears(raw, now);
    if (a == null) return '';
    return a + (a === 1 ? ' year' : ' years');
  }

  function validateDob(raw, now) {
    var p = parseDob(raw);
    if (!p) return 'Enter the player date of birth.';
    var t = todayParts(now);
    var isoToday = t.y + '-' + pad(t.m + 1) + '-' + pad(t.d);
    if (p.iso > isoToday) return 'Player date of birth cannot be in the future.';
    var age = ageYears(p.iso, now);
    if (age == null) return 'Enter a valid player date of birth.';
    return '';
  }

  function maxDobISO(now) {
    var t = todayParts(now);
    return t.y + '-' + pad(t.m + 1) + '-' + pad(t.d);
  }

  function minDobISO(now) {
    var t = todayParts(now);
    return (t.y - 100) + '-' + pad(t.m + 1) + '-' + pad(t.d);
  }

  function staffAgeHTML(c) {
    if (!c) return '';
    var age = ageYears(c.dob);
    if (age == null) {
      return '<div class="sd-age sd-age-missing" data-sd-age="1"><strong>Age not on file</strong><span>Add the player date of birth so coaches can see this player\'s age.</span></div>';
    }
    return '<div class="sd-age" data-sd-age="1"><strong>Age ' + age + '</strong><span>Born ' + formatDob(c.dob) + '</span></div>';
  }

  function coachAgeText(c) {
    if (!c) return '';
    var age = ageYears(c.dob);
    if (age == null) return 'Age not on file';
    return 'Age ' + age;
  }

  function locationForSignup(code) {
    if (typeof LocationHome !== 'undefined' && LocationHome.locationForSignup) return LocationHome.locationForSignup(code);
    if (code === 'SD') return SD_LOCATION;
    if (code === 'KC') return 'Kansas City';
    return '';
  }

  function playerNameFromSignup(d) {
    d = d || {};
    if (d.who === 'child') {
      return { first: String(d.playerFirst || '').trim(), last: String(d.playerLast || d.last || '').trim() };
    }
    return { first: String(d.first || '').trim(), last: String(d.last || '').trim() };
  }

  function parentContactFromSignup(d) {
    d = d || {};
    if (d.who !== 'child') return null;
    return {
      first: String(d.first || '').trim(),
      last: String(d.last || '').trim(),
      phone: String(d.phone || '').trim(),
      email: String(d.email || '').trim()
    };
  }

  function greetingName(c) {
    if (!c) return '';
    return String(c.parent_first_name || c.first_name || '').trim();
  }

  function parentContactLabel(c) {
    if (!c) return '';
    var name = [c.parent_first_name, c.parent_last_name].filter(Boolean).join(' ').trim();
    if (!name && !c.parent_phone) return '';
    return name;
  }

  var api = {
    isSD: isSD,
    parseDob: parseDob,
    toISODate: toISODate,
    ageYears: ageYears,
    formatDob: formatDob,
    ageLabel: ageLabel,
    validateDob: validateDob,
    maxDobISO: maxDobISO,
    minDobISO: minDobISO,
    staffAgeHTML: staffAgeHTML,
    coachAgeText: coachAgeText,
    locationForSignup: locationForSignup,
    playerNameFromSignup: playerNameFromSignup,
    parentContactFromSignup: parentContactFromSignup,
    greetingName: greetingName,
    parentContactLabel: parentContactLabel,
    SD_LOCATION: SD_LOCATION,
    PENDING_KEY: PENDING_KEY
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PlayerAge = api;

  if (typeof document === 'undefined') return;

  function $(id) { return document.getElementById(id); }
  function val(id) { var el = $(id); return el ? String(el.value || '').trim() : ''; }

  function savePending(data) {
    try { sessionStorage.setItem(PENDING_KEY, JSON.stringify(data || {})); } catch (e) {}
  }
  function readPending() {
    try {
      return JSON.parse(sessionStorage.getItem(PENDING_KEY) || sessionStorage.getItem('refineos_pending_sd_player') || 'null');
    } catch (e) { return null; }
  }
  function clearPending() {
    try {
      sessionStorage.removeItem(PENDING_KEY);
      sessionStorage.removeItem('refineos_pending_sd_player');
    } catch (e) {}
  }

  function signupDraft() {
    return {
      loc: val('lg_loc'),
      who: val('lg_who') || 'self',
      dob: val('lg_dob'),
      playerFirst: val('lg_pfirst'),
      playerLast: val('lg_plast'),
      first: val('lg_first'),
      last: val('lg_last'),
      phone: val('lg_phone'),
      email: val('lg_email')
    };
  }

  function restoreSignup(d) {
    if (!d) return;
    [['lg_loc', d.loc], ['lg_who', d.who], ['lg_dob', d.dob], ['lg_pfirst', d.playerFirst], ['lg_plast', d.playerLast],
     ['lg_first', d.first], ['lg_last', d.last], ['lg_phone', d.phone], ['lg_email', d.email]].forEach(function (pair) {
      var el = $(pair[0]); if (el && pair[1]) el.value = pair[1];
    });
    syncSignupFields();
  }

  function playerSignupFieldsHTML() {
    return '<div class="field" id="lg_player_fields" hidden>' +
      '<label for="lg_who">Who is the player?</label>' +
      '<select id="lg_who" name="player-who">' +
        '<option value="self">I am the player</option>' +
        '<option value="child">I am a parent / guardian</option>' +
      '</select>' +
      '<div id="lg_child_names" hidden style="display:none;gap:8px;margin-top:10px">' +
        '<div class="field" style="flex:1;margin:0"><label for="lg_pfirst">Player first name</label><input type="text" id="lg_pfirst" autocomplete="off"></div>' +
        '<div class="field" style="flex:1;margin:0"><label for="lg_plast">Player last name</label><input type="text" id="lg_plast" autocomplete="off"></div>' +
      '</div>' +
      '<div class="field" style="margin-top:10px;margin-bottom:0"><label for="lg_dob">Player date of birth</label>' +
      '<input type="date" id="lg_dob" name="bday" autocomplete="bday" max="' + maxDobISO() + '" min="' + minDobISO() + '">' +
      '<div class="hint">Required. Staff and coaches use this to see the player\'s current age.</div></div>' +
    '</div>';
  }

  function syncSignupFields() {
    var loc = val('lg_loc');
    var box = $('lg_player_fields');
    if (!box) return;
    var on = loc === 'SD' || loc === 'KC';
    box.hidden = !on;
    var child = on && val('lg_who') === 'child';
    var names = $('lg_child_names');
    if (names) { names.hidden = !child; names.style.display = child ? 'flex' : 'none'; }
    var firstLabel = document.querySelector('label[for="lg_first"]');
    var lastLabel = document.querySelector('label[for="lg_last"]');
    if (firstLabel) firstLabel.textContent = child ? 'Parent first name' : 'Player first name';
    if (lastLabel) lastLabel.textContent = child ? 'Parent last name' : 'Player last name';
    var phoneLabel = document.querySelector('label[for="lg_phone"]');
    if (phoneLabel) phoneLabel.textContent = child ? 'Parent mobile phone' : 'Mobile phone';
    var dob = $('lg_dob');
    if (dob) dob.required = on;
  }

  function enhanceSignup() {
    var form = $('loginForm');
    if (!form || !$('lg_first')) return;
    if ($('lg_loc')) { syncSignupFields(); return; }
    var phone = $('lg_phone');
    var anchor = phone && phone.closest('.field');
    var html = '<div class="field"><label for="lg_loc">Home location</label>' +
      '<select id="lg_loc" name="location">' +
        '<option value="">Choose location</option>' +
        '<option value="KC">Kansas City</option>' +
        '<option value="SD">San Diego</option>' +
      '</select></div>' + playerSignupFieldsHTML();
    if (anchor) anchor.insertAdjacentHTML('afterend', html);
    else form.insertAdjacentHTML('afterbegin', html);
    var loc = $('lg_loc'); if (loc) loc.addEventListener('change', syncSignupFields);
    var who = $('lg_who'); if (who) who.addEventListener('change', syncSignupFields);
    syncSignupFields();
    var pending = readPending();
    if (pending) restoreSignup(pending);
  }

  function validateSignup(d) {
    if (d.loc !== 'SD' && d.loc !== 'KC') return 'Choose Kansas City or San Diego.';
    if (d.who === 'child' && !d.first) return 'Enter the parent first name.';
    if (d.who === 'child' && !d.playerFirst) return 'Enter the player first name.';
    if (d.who !== 'child' && !d.first) return 'Enter the player first name.';
    return validateDob(d.dob);
  }

  async function currentClient() {
    if (typeof CLIVE !== 'undefined' && CLIVE && CLIVE.id) return CLIVE;
    try {
      if (typeof rbLoginClient === 'function' && typeof AUTH_EMAIL !== 'undefined') {
        var row = await rbLoginClient(AUTH_EMAIL);
        if (row) return row;
      }
    } catch (e) {}
    return null;
  }

  async function applyPending() {
    var pending = readPending();
    if (!pending || (pending.loc !== 'SD' && pending.loc !== 'KC') || typeof sb === 'undefined' || !sb) return;
    if (typeof CLIENT_LOGIN !== 'undefined' && !CLIENT_LOGIN && typeof state !== 'undefined' && state.view !== 'client') return;
    var me = await currentClient();
    if (!me || !me.id) return;
    if (pending.email && me.email && String(pending.email).toLowerCase() !== String(me.email).toLowerCase()) return;
    var patch = {};
    var wantLoc = locationForSignup(pending.loc);
    var player = playerNameFromSignup(pending);
    var parent = parentContactFromSignup(pending);
    if (wantLoc && !String(me.location || '').trim()) patch.location = wantLoc;
    if (pending.dob && !parseDob(me.dob)) patch.dob = pending.dob;
    // New sign-ups: the player name is the account name staff, rosters, and bookings use.
    if (player.first) patch.first_name = player.first;
    if (player.last) patch.last_name = player.last;
    if (parent) {
      patch.parent_first_name = parent.first;
      patch.parent_last_name = parent.last;
      patch.parent_phone = parent.phone || me.phone || '';
    }
    if (Object.keys(patch).length) {
      try {
        var up = await sb.from('clients').update(patch).eq('id', me.id);
        if (up && up.error && parent) {
          delete patch.parent_first_name;
          delete patch.parent_last_name;
          delete patch.parent_phone;
          await sb.from('clients').update(patch).eq('id', me.id);
        }
      } catch (e) {}
    }
    clearPending();
    try { if (typeof cliveFamilyBust === 'function') cliveFamilyBust(); } catch (e) {}
  }

  function paintStaffProfile(c) {
    var head = document.querySelector('.pf-head > div');
    if (!head || !c) return;
    var old = head.querySelector('[data-sd-age]');
    if (old) old.remove();
    var html = staffAgeHTML(c);
    var muted = head.querySelector('.muted');
    if (html) {
      if (muted) muted.insertAdjacentHTML('afterend', html);
      else head.insertAdjacentHTML('beforeend', html);
    }
    var oldParent = head.querySelector('[data-parent-contact]');
    if (oldParent) oldParent.remove();
    var parentName = parentContactLabel(c);
    if (parentName || c.parent_phone) {
      var line = '<div class="sd-parent" data-parent-contact="1"><strong>Parent / point of contact</strong><span>' +
        (typeof esc === 'function' ? esc(parentName || 'Parent') : (parentName || 'Parent')) +
        (c.parent_phone ? ' · ' + (typeof esc === 'function' ? esc(c.parent_phone) : c.parent_phone) : '') +
        (c.email ? ' · ' + (typeof esc === 'function' ? esc(c.email) : c.email) : '') +
        '</span></div>';
      var ageEl = head.querySelector('[data-sd-age]');
      if (ageEl) ageEl.insertAdjacentHTML('afterend', line);
      else if (muted) muted.insertAdjacentHTML('afterend', line);
      else head.insertAdjacentHTML('beforeend', line);
    }
  }

  async function loadClient(id) {
    if (!id || typeof sb === 'undefined' || !sb) return null;
    try {
      var r = await sb.from('clients').select('*').eq('id', id).maybeSingle();
      return r && r.data;
    } catch (e) { return null; }
  }

  function enhanceStaffDobInput(c) {
    var input = $('t_dob');
    if (!input || !c) return;
    input.type = 'date';
    input.max = maxDobISO();
    input.min = minDobISO();
    var iso = toISODate(c.dob);
    if (iso) input.value = iso;
    var label = input.closest('.field') && input.closest('.field').querySelector('label');
    if (label) label.textContent = 'Player date of birth';
  }

  function missingDobBanner(players) {
    var missing = (players || []).filter(function (p) { return p && ageYears(p.dob) == null; });
    if (!missing.length) return '';
    return '<div class="sd-age-banner" id="sdDobBanner"><div><b>Add player date of birth</b><div class="hint">Staff and coaches use this to see each player\'s current age.</div></div>' +
      missing.map(function (p) {
        return '<div class="sd-age-banner-row"><span>' + (typeof esc === 'function' ? esc((p.first_name || '') + ' ' + (p.last_name || '')) : ((p.first_name || '') + ' ' + (p.last_name || ''))) +
          '</span><input type="date" data-sd-dob-id="' + p.id + '" max="' + maxDobISO() + '" min="' + minDobISO() + '">' +
          '<button type="button" class="btn btn-primary btn-sm" data-sd-dob-save="' + p.id + '">Save</button></div>';
      }).join('') + '</div>';
  }

  async function paintClientAccount() {
    if (typeof CLIENT_LOGIN === 'undefined' || !CLIENT_LOGIN) return;
    var body = document.getElementById('cbody');
    if (!body || typeof CLIVE === 'undefined' || !CLIVE) return;
    var fam = [CLIVE];
    try { if (typeof cliveFamily === 'function') fam = await cliveFamily(); } catch (e) {}
    var cards = body.querySelectorAll('.card');
    var profileCard = null;
    cards.forEach(function (card) {
      var h = card.querySelector('.card-h');
      if (h && /My Profile/.test(h.textContent || '')) profileCard = card;
    });
    if (profileCard) {
      var old = profileCard.querySelector('[data-sd-age-row]');
      if (old) old.remove();
      var age = ageYears(CLIVE.dob);
      var row = document.createElement('div');
      row.className = 'info-row';
      row.setAttribute('data-sd-age-row', '1');
      row.innerHTML = '<span class="k">Age</span><span class="v">' + (age == null ? '<span class="hint">Add date of birth</span>' : ('<strong>' + age + '</strong> · born ' + formatDob(CLIVE.dob))) + '</span>';
      var host = profileCard.querySelector('.card-b');
      if (host) host.appendChild(row);
    }
    body.querySelectorAll('[data-sd-fam-age]').forEach(function (el) { el.remove(); });
    (fam || []).forEach(function (m) {
      if (!m || m.id === CLIVE.id) return;
      var age = ageYears(m.dob);
      var rows = body.querySelectorAll('.info-row');
      rows.forEach(function (row) {
        if ((row.textContent || '').indexOf((m.first_name || '') + ' ' + (m.last_name || '')) === -1) return;
        var tag = document.createElement('div');
        tag.className = 'muted';
        tag.setAttribute('data-sd-fam-age', '1');
        tag.style.fontSize = '11px';
        tag.textContent = age == null ? 'Age not on file' : ('Age ' + age);
        var nameWrap = row.querySelector('.k span span') || row.querySelector('.k');
        if (nameWrap) nameWrap.appendChild(tag);
      });
    });
    var bannerHost = body.querySelector('#sdDobBanner');
    if (bannerHost) bannerHost.remove();
    var html = missingDobBanner(fam && fam.length ? fam : [CLIVE]);
    if (html) body.insertAdjacentHTML('afterbegin', html);
    body.querySelectorAll('[data-sd-dob-save]').forEach(function (btn) {
      btn.onclick = async function () {
        var id = btn.getAttribute('data-sd-dob-save');
        var input = body.querySelector('[data-sd-dob-id="' + id + '"]');
        var dob = input ? input.value : '';
        var err = validateDob(dob);
        if (err) { alert(err); return; }
        var r = await sb.from('clients').update({ dob: dob }).eq('id', id).select('id,dob');
        if (r.error || !(r.data && r.data.length)) { alert('Could not save date of birth. Please ask the front desk.'); return; }
        try { if (typeof cliveFamilyBust === 'function') cliveFamilyBust(); } catch (e) {}
        if (typeof renderClient === 'function') renderClient();
      };
    });
  }

  function enhanceFamilyDob() {
    var input = $('fm_dob');
    if (!input) return;
    input.type = 'date';
    input.max = maxDobISO();
    input.min = minDobISO();
    input.required = true;
    var label = input.closest('.field') && input.closest('.field').querySelector('label');
    if (label) label.textContent = 'Player date of birth';
  }

  function enhanceClientDob() {
    var input = $('cp_dob');
    if (!input) return;
    input.type = 'date';
    input.max = maxDobISO();
    input.min = minDobISO();
    var iso = toISODate(input.value);
    if (iso) input.value = iso;
    var label = input.closest('.field') && input.closest('.field').querySelector('label');
    if (label) label.textContent = 'Player date of birth';
  }

  function injectCSS() {
    if (document.getElementById('sd-age-css')) return;
    var s = document.createElement('style');
    s.id = 'sd-age-css';
    s.textContent = '.login-wrap{max-width:420px}@media(max-width:420px){.login-wrap{margin:24px 12px;padding:22px 16px}#lg_child_names{flex-direction:column!important}}.sd-age{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;margin-top:8px;padding:8px 10px;border-radius:10px;background:#eef4ff;color:#1e3a8a}.sd-age strong{font-size:20px;line-height:1}.sd-age span{font-size:12px;color:#3b4d73}.sd-age-missing{background:#fff7d6;color:#7a5200}.sd-age-missing span{color:#7a5200}.sd-parent{display:flex;flex-direction:column;gap:2px;margin-top:8px;padding:8px 10px;border-radius:10px;background:#f6f8fb;border:1px solid #e7eaf0}.sd-parent strong{font-size:12px;color:#5b6472}.sd-parent span{font-size:13px}.sd-age-banner{background:#fffbea;border:1px solid #fde68a;border-radius:12px;padding:12px 14px;margin-bottom:14px}.sd-age-banner-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px}.sd-age-banner-row span{flex:1;min-width:120px;font-weight:600}.sd-age-banner-row input{min-height:40px}';
    document.head.appendChild(s);
  }

  injectCSS();

  if (window.RosterProfile && typeof RosterProfile.label === 'function') {
    var origRosterLabel = RosterProfile.label;
    RosterProfile.label = function (clientId, name, loc, ret) {
      var live = '';
      try {
        if (clientId && typeof sb !== 'undefined' && window.__playerNameCache && window.__playerNameCache[clientId]) {
          live = window.__playerNameCache[clientId];
        }
      } catch (e) {}
      return origRosterLabel(clientId, live || name, loc, ret);
    };
  }

  if (typeof renderLogin === 'function') {
    var origLogin = renderLogin;
    renderLogin = function (msg) {
      var draft = $('lg_first') ? signupDraft() : null;
      origLogin(msg);
      enhanceSignup();
      if (draft) restoreSignup(draft);
    };
    root.renderLogin = renderLogin;
  }

  if (typeof doSignup === 'function') {
    var origSignup = doSignup;
    doSignup = async function () {
      enhanceSignup();
      var draft = signupDraft();
      var err = validateSignup(draft);
      if (err) {
        renderLogin(err);
        restoreSignup(draft);
        return;
      }
      savePending(draft);
      await origSignup();
      await applyPending();
    };
    root.doSignup = doSignup;
  }

  if (typeof afterAuth === 'function') {
    var origAfter = afterAuth;
    afterAuth = async function () {
      await origAfter();
      await applyPending();
    };
    root.afterAuth = afterAuth;
  }

  if (typeof renderTClientProfile === 'function') {
    var origProfile = renderTClientProfile;
    renderTClientProfile = async function () {
      await origProfile();
      var id = typeof state !== 'undefined' && state.tClientId;
      var c = await loadClient(id);
      paintStaffProfile(c);
    };
    root.renderTClientProfile = renderTClientProfile;
  }

  if (typeof openTClientModal === 'function') {
    var origModal = openTClientModal;
    openTClientModal = function (id) {
      origModal(id);
      if (!id) return;
      var n = 0;
      var t = setInterval(async function () {
        if ($('t_dob') || ++n > 40) {
          clearInterval(t);
          var c = await loadClient(id);
          enhanceStaffDobInput(c);
        }
      }, 50);
    };
    root.openTClientModal = openTClientModal;
  }

  if (typeof saveTClient === 'function') {
    var origSave = saveTClient;
    saveTClient = async function (id) {
      var dobEl = $('t_dob');
      if (dobEl && dobEl.value) {
        var err = validateDob(dobEl.value);
        if (err) { alert(err); return; }
      }
      return origSave(id);
    };
    root.saveTClient = saveTClient;
  }

  if (typeof renderCliveAccount === 'function') {
    var origAcct = renderCliveAccount;
    renderCliveAccount = async function () {
      await origAcct();
      await paintClientAccount();
    };
    root.renderCliveAccount = renderCliveAccount;
  }

  if (typeof cliveAddMember === 'function') {
    var origAdd = cliveAddMember;
    cliveAddMember = function () {
      origAdd();
      enhanceFamilyDob();
    };
    root.cliveAddMember = cliveAddMember;
  }

  if (typeof cliveSaveMember === 'function') {
    var origSaveMem = cliveSaveMember;
    cliveSaveMember = async function () {
      var err = validateDob(val('fm_dob'));
      if (err) { alert(err); return; }
      return origSaveMem();
    };
    root.cliveSaveMember = cliveSaveMember;
  }

  if (typeof cliveEditProfile === 'function') {
    var origEdit = cliveEditProfile;
    cliveEditProfile = function (id) {
      origEdit(id);
      var n = 0;
      var t = setInterval(function () {
        if ($('cp_dob') || ++n > 40) {
          clearInterval(t);
          enhanceClientDob();
        }
      }, 50);
    };
    root.cliveEditProfile = cliveEditProfile;
  }
})(typeof window !== 'undefined' ? window : global);
