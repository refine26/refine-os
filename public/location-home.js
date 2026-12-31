/* Home location + purchase/booking location labels.
   Kansas City and San Diego. Purchases follow the item that was bought,
   never a blank client location defaulting to Kansas City. */
(function (root) {
  'use strict';

  var SD_HOME = 'San Diego - Refine SD';
  var KC_HOME = 'Kansas City';
  var SD_FACILITY = 'San Diego - Refine SD';
  var KC_FACILITY = 'Kansas City - Refine KC';

  function trim(v) { return String(v == null ? '' : v).trim(); }

  function isSD(loc) {
    if (typeof locIsSD === 'function') return locIsSD(loc);
    return /san diego|\bsd\b|refine sd/.test(String(loc || '').toLowerCase());
  }

  function regionOf(loc) {
    var s = trim(loc);
    if (!s) return '';
    return isSD(s) ? 'SD' : 'KC';
  }

  function homeValue(code) {
    return code === 'SD' ? SD_HOME : KC_HOME;
  }

  function locationForSignup(code) {
    if (code === 'SD') return SD_HOME;
    if (code === 'KC') return KC_HOME;
    return '';
  }

  function facilityLabel(loc) {
    var s = trim(loc);
    if (!s) return '';
    if (isSD(s) || /^sd$/i.test(s)) return SD_FACILITY;
    if (/^kc$/i.test(s) || /kansas city|lenexa|overland park|refine kc/i.test(s)) {
      if (/lenexa|overland park/i.test(s)) return s;
      return KC_FACILITY;
    }
    return s;
  }

  function marketName(loc) {
    var r = regionOf(loc);
    if (r === 'SD') return 'San Diego';
    if (r === 'KC') return 'Kansas City';
    return '';
  }

  function classIdKey(id) {
    return String(id || '').replace(/^dbc/i, '');
  }

  function classLocation(classId, classes) {
    var key = classIdKey(classId);
    var list = classes || [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c) continue;
      if (String(c.id) === key || classIdKey(c.id) === key) return trim(c.location || c.loc);
    }
    return '';
  }

  function purchaseRegion(opts) {
    opts = opts || {};
    var itemLoc = trim(opts.itemLocation || opts.productLocation || opts.sessionLocation || opts.classLocation);
    if (itemLoc) return regionOf(itemLoc) || 'KC';
    var home = trim(opts.homeLocation);
    if (home) return regionOf(home) || 'KC';
    return '';
  }

  function purchaseFacility(opts) {
    opts = opts || {};
    var itemLoc = trim(opts.itemLocation || opts.productLocation || opts.sessionLocation || opts.classLocation);
    if (itemLoc) return facilityLabel(itemLoc);
    return '';
  }

  function deriveDefaultHome(info) {
    info = info || {};
    if (trim(info.location)) return trim(info.location);
    var familyLoc = trim(info.familyLocation);
    if (familyLoc) return isSD(familyLoc) ? SD_HOME : ( /lenexa|overland park/i.test(familyLoc) ? familyLoc : KC_HOME );
    var locs = [].concat(info.bookingLocations || [], info.purchaseLocations || [], info.classLocations || []);
    var sd = 0, kc = 0;
    locs.forEach(function (loc) {
      var r = regionOf(loc);
      if (r === 'SD') sd++;
      else if (r === 'KC') kc++;
    });
    if (sd && !kc) return SD_HOME;
    if (kc && !sd) return KC_HOME;
    if (sd > kc) return SD_HOME;
    if (/san diego/i.test(trim(info.city))) return SD_HOME;
    if (kc) return KC_HOME;
    return KC_HOME;
  }

  function catalogRegion(opts) {
    opts = opts || {};
    var session = trim(opts.sessionLocation || opts.classLocation || opts.slotLocation);
    if (session) return regionOf(session) || 'KC';
    var home = trim(opts.homeLocation);
    if (home) return regionOf(home) || 'KC';
    return 'KC';
  }

  var api = {
    SD_HOME: SD_HOME,
    KC_HOME: KC_HOME,
    SD_FACILITY: SD_FACILITY,
    KC_FACILITY: KC_FACILITY,
    isSD: isSD,
    regionOf: regionOf,
    homeValue: homeValue,
    locationForSignup: locationForSignup,
    facilityLabel: facilityLabel,
    marketName: marketName,
    classIdKey: classIdKey,
    classLocation: classLocation,
    purchaseRegion: purchaseRegion,
    purchaseFacility: purchaseFacility,
    deriveDefaultHome: deriveDefaultHome,
    catalogRegion: catalogRegion
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LocationHome = api;

  if (typeof document === 'undefined') return;

  function $(id) { return document.getElementById(id); }

  function currentHomeCode(c) {
    var loc = trim(c && c.location);
    if (!loc) return '';
    return isSD(loc) ? 'SD' : 'KC';
  }

  async function saveHome(id, code) {
    if (!id || (code !== 'SD' && code !== 'KC') || typeof sb === 'undefined' || !sb) return false;
    var value = homeValue(code);
    var r = await sb.from('clients').update({ location: value }).eq('id', id).select('*');
    if (r.error || !(r.data && r.data.length)) return false;
    var saved = r.data[0];
    try {
      if (typeof cliveApplyClient === 'function') cliveApplyClient(saved);
      if (typeof CLIVE !== 'undefined' && CLIVE && CLIVE.id === id) CLIVE.location = saved.location;
      if (typeof state !== 'undefined' && typeof rbRegion === 'function') state.rbLoc = rbRegion(saved.location);
      if (typeof cliveFamilyBust === 'function') cliveFamilyBust();
      if (typeof rbBust === 'function') rbBust();
    } catch (e) {}
    return true;
  }

  function switcherHTML(c) {
    var code = currentHomeCode(c);
    var unset = !trim(c && c.location);
    return '<div class="home-loc" data-home-loc="1">' +
      '<div class="home-loc-lab">Home location</div>' +
      '<div class="hint" style="margin:0 0 8px">' + (unset
        ? 'Choose Kansas City or San Diego. You can change this anytime, including when you visit the other location.'
        : 'Change this anytime if you are visiting or training at the other location.') + '</div>' +
      '<div class="seg-toggle home-loc-toggle" role="radiogroup" aria-label="Home location">' +
        '<button type="button" data-home="KC" class="' + (code === 'KC' ? 'active' : '') + '">Kansas City</button>' +
        '<button type="button" data-home="SD" class="' + (code === 'SD' ? 'active' : '') + '">San Diego</button>' +
      '</div></div>';
  }

  function bindSwitcher(host, clientId) {
    if (!host) return;
    host.querySelectorAll('[data-home]').forEach(function (btn) {
      btn.onclick = async function () {
        var code = btn.getAttribute('data-home');
        btn.disabled = true;
        var ok = await saveHome(clientId, code);
        btn.disabled = false;
        if (!ok) { alert('Could not save home location. Please ask the front desk.'); return; }
        try { showToast('📍', 'Home location saved', code === 'SD' ? 'San Diego' : 'Kansas City'); } catch (e) {}
        if (typeof renderClient === 'function') renderClient();
      };
    });
  }

  async function bookingLocationsFor(clientId) {
    var out = [];
    if (!clientId || typeof sb === 'undefined' || !sb) return out;
    try {
      var b = await sb.from('bookings').select('class_id').eq('client_id', clientId).limit(40);
      var ids = ((b && b.data) || []).map(function (row) { return classIdKey(row.class_id); }).filter(Boolean);
      if (ids.length) {
        var c = await sb.from('classes').select('id,location').in('id', ids);
        ((c && c.data) || []).forEach(function (row) { if (row.location) out.push(row.location); });
      }
    } catch (e) {}
    try {
      var a = await sb.from('appointments').select('location').eq('client_id', clientId).limit(20);
      ((a && a.data) || []).forEach(function (row) { if (row.location) out.push(row.location); });
    } catch (e2) {}
    return out;
  }

  async function ensureDefaultHome(c) {
    if (!c || !c.id || trim(c.location) || typeof CLIENT_LOGIN === 'undefined' || !CLIENT_LOGIN) return c;
    var familyLoc = '';
    try {
      if (c.parent_id && typeof sb !== 'undefined') {
        var p = await sb.from('clients').select('location').eq('id', c.parent_id).maybeSingle();
        familyLoc = p && p.data && p.data.location;
      }
    } catch (e) {}
    var bookingLocations = await bookingLocationsFor(c.id);
    var derived = deriveDefaultHome({
      location: c.location,
      familyLocation: familyLoc,
      city: c.city,
      bookingLocations: bookingLocations
    });
    if (!derived) return c;
    var ok = await saveHome(c.id, isSD(derived) ? 'SD' : 'KC');
    if (ok) c.location = isSD(derived) ? SD_HOME : KC_HOME;
    return c;
  }

  function paintAccount(c) {
    var body = document.getElementById('cbody');
    if (!body || !c) return;
    body.querySelectorAll('[data-home-loc]').forEach(function (el) { el.remove(); });
    var cards = body.querySelectorAll('.card');
    var profileCard = null;
    cards.forEach(function (card) {
      var h = card.querySelector('.card-h');
      if (h && /My Profile/.test(h.textContent || '')) profileCard = card;
    });
    if (!profileCard) return;
    var host = profileCard.querySelector('.card-b');
    if (!host) return;
    host.insertAdjacentHTML('afterbegin', switcherHTML(c));
    bindSwitcher(host.querySelector('[data-home-loc]'), c.id);
    var locRow = null;
    host.querySelectorAll('.info-row').forEach(function (row) {
      var k = row.querySelector('.k');
      if (k && /^Location$/.test((k.textContent || '').trim())) locRow = row;
    });
    if (locRow) {
      var v = locRow.querySelector('.v');
      if (v) {
        var label = trim(c.location) ? (marketName(c.location) + (isSD(c.location) ? '' : ( /lenexa|overland park/i.test(c.location) ? ' · ' + c.location.split(' - ')[0] : ''))) : 'Not set';
        v.innerHTML = '<span>' + (typeof esc === 'function' ? esc(label) : label) + '</span> · <span class="link" data-home-change="1">Change</span>';
        var change = v.querySelector('[data-home-change]');
        if (change) change.onclick = function () {
          var box = host.querySelector('[data-home-loc]');
          if (box) try { box.scrollIntoView({ block: 'center' }); } catch (e) {}
        };
      }
    }
  }

  function paintStore() {
    if (typeof state === 'undefined' || state.clientView !== 'store') return;
    var body = document.getElementById('cbody');
    if (!body || typeof CLIVE === 'undefined' || !CLIVE) return;
    if (body.querySelector('[data-home-loc]')) return;
    body.insertAdjacentHTML('afterbegin', switcherHTML(CLIVE));
    bindSwitcher(body.querySelector('[data-home-loc]'), CLIVE.id);
  }

  function enhanceProfileSelect() {
    var sel = $('cp_location');
    if (!sel || typeof CLIVE === 'undefined') return;
    var current = currentHomeCode({ location: sel.value || (CLIVE && CLIVE.location) });
    sel.innerHTML = '<option value="">Choose location</option>' +
      '<option value="' + KC_HOME + '"' + (current === 'KC' ? ' selected' : '') + '>Kansas City</option>' +
      '<option value="' + SD_HOME + '"' + (current === 'SD' ? ' selected' : '') + '>San Diego</option>';
    var label = sel.closest('.field') && sel.closest('.field').querySelector('label');
    if (label) label.textContent = 'Home location';
  }

  function injectCSS() {
    if (document.getElementById('home-loc-css')) return;
    var s = document.createElement('style');
    s.id = 'home-loc-css';
    s.textContent = '.home-loc{margin:0 0 14px;padding:12px;border:1px solid var(--line,#e7eaf0);border-radius:12px;background:#f8fafc}.home-loc-lab{font-weight:700;margin-bottom:4px}.home-loc-toggle{display:flex;gap:8px}.home-loc-toggle button{flex:1;min-height:44px;border-radius:10px;border:1px solid var(--line,#e7eaf0);background:#fff;font-weight:700}.home-loc-toggle button.active{background:#2e7dff;border-color:#2e7dff;color:#fff}';
    document.head.appendChild(s);
  }

  injectCSS();

  if (typeof renderCliveAccount === 'function') {
    var origAcct = renderCliveAccount;
    renderCliveAccount = async function () {
      if (typeof CLIVE !== 'undefined' && CLIVE) {
        try { await ensureDefaultHome(CLIVE); } catch (e) {}
      }
      await origAcct();
      paintAccount(typeof CLIVE !== 'undefined' ? CLIVE : null);
    };
    root.renderCliveAccount = renderCliveAccount;
  }

  if (typeof renderCliveStore === 'function') {
    var origStore = renderCliveStore;
    renderCliveStore = async function () {
      var out = await origStore.apply(this, arguments);
      try { paintStore(); } catch (e) {}
      return out;
    };
    root.renderCliveStore = renderCliveStore;
  }

  if (typeof renderClientLive === 'function') {
    var origLive = renderClientLive;
    renderClientLive = async function () {
      if (typeof CLIVE !== 'undefined' && CLIVE) {
        try { await ensureDefaultHome(CLIVE); } catch (e) {}
      }
      var out = await origLive.apply(this, arguments);
      try { paintStore(); } catch (e2) {}
      return out;
    };
    root.renderClientLive = renderClientLive;
  }

  if (typeof cliveEditProfile === 'function') {
    var origEdit = cliveEditProfile;
    cliveEditProfile = function (id) {
      origEdit(id);
      var n = 0;
      var t = setInterval(function () {
        if ($('cp_location') || ++n > 40) {
          clearInterval(t);
          enhanceProfileSelect();
        }
      }, 50);
    };
    root.cliveEditProfile = cliveEditProfile;
  }

  if (typeof afterAuth === 'function') {
    var origAfter = afterAuth;
    afterAuth = async function () {
      await origAfter();
      try {
        if (typeof CLIVE !== 'undefined' && CLIVE) await ensureDefaultHome(CLIVE);
      } catch (e) {}
    };
    root.afterAuth = afterAuth;
  }
})(typeof window !== 'undefined' ? window : global);
