/* Staff roster → client profile links.
   San Diego sessions only. Kansas City names stay plain text.
   Opens the existing staff client profile by client id, never by name. */
(function (root) {
  'use strict';

  function isSD(loc) {
    return /san\s*diego|refine\s*sd|\bsd\b/i.test(String(loc || ''));
  }

  function staffCanOpenProfiles(ctx) {
    ctx = ctx || {};
    if (ctx.clientLogin) return false;
    var view = String(ctx.view || '');
    // Coach-only logins are locked to the coach portal. An owner who also coaches
    // still uses the staff view, so a leftover COACH name must not hide the links.
    if (view === 'client' || view === 'coach') return false;
    if (ctx.coachLocked && view !== 'staff') return false;
    return ctx.staffView !== false;
  }

  function liveStaffContext() {
    var view = '';
    try { view = (typeof state !== 'undefined' && state && state.view) || ''; } catch (e) {}
    var clientLogin = false;
    try { clientLogin = typeof CLIENT_LOGIN !== 'undefined' && !!CLIENT_LOGIN; } catch (e) {}
    var coachLocked = false;
    try { coachLocked = typeof COACH !== 'undefined' && !!COACH; } catch (e) {}
    return { clientLogin: clientLogin, coachLocked: coachLocked, view: view, staffView: true };
  }

  function sessionLoc(ev) {
    if (!ev) return '';
    if (ev.loc) return ev.loc;
    if (ev.location) return ev.location;
    try {
      var id = String(ev.id || '');
      var rows = typeof TCLASSES !== 'undefined' ? TCLASSES : [];
      var row = rows.find(function (c) { return 'dbc' + c.id === id || String(c.id) === id; });
      if (row && row.location) return row.location;
    } catch (e) {}
    return '';
  }

  function canLinkPlayer(opts) {
    opts = opts || {};
    if (!opts.clientId) return false;
    if (!isSD(opts.loc)) return false;
    return staffCanOpenProfiles(opts.staff || liveStaffContext());
  }

  function encode(s) {
    var raw = String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    return raw.replace(/[&<>"]/g, function (m) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m];
    });
  }

  var returnSeq = 0;
  var returnMap = {};
  function stashReturn(ret) {
    var key = 'r' + (++returnSeq);
    returnMap[key] = ret || null;
    return key;
  }

  function escapeHtml(s) {
    if (typeof esc === 'function') return esc(s);
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m];
    });
  }

  function label(clientId, name, loc, ret) {
    var text = escapeHtml(name || '');
    if (!canLinkPlayer({ clientId: clientId, loc: loc })) return text;
    var key = stashReturn(ret || null);
    return '<button type="button" class="rp-name" aria-label="Open profile for ' + text + '" onclick="event.stopPropagation();RosterProfile.open(\'' +
      encode(clientId) + '\',\'' + encode(key) + '\')">' +
      '<span class="rp-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none"><circle cx="12" cy="8" r="3.2" stroke="currentColor" stroke-width="1.8"/><path d="M5.5 18.2c1.4-2.6 3.6-3.9 6.5-3.9s5.1 1.3 6.5 3.9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></span>' +
      '<span class="rp-label">' + text + '</span>' +
      '<span class="rp-chev" aria-hidden="true">›</span></button>';
  }

  function parseReturn(raw) {
    if (!raw) return null;
    if (typeof raw === 'object') return raw;
    if (returnMap[raw]) return returnMap[raw];
    try { return JSON.parse(String(raw)); } catch (e) { return null; }
  }

  function markNav(mod) {
    try {
      document.querySelectorAll('#modnav a').forEach(function (x) {
        x.classList.toggle('active', x.dataset.mod === mod);
      });
      if (typeof syncNavMore === 'function') syncNavMore();
    } catch (e) {}
  }

  function clearReturn() {
    root.__rpReturn = null;
    root.__rpClientId = null;
  }

  function syncReturnTarget() {
    if (!root.__rpReturn) return;
    var mod = '';
    var clientId = null;
    try {
      mod = (typeof state !== 'undefined' && state && state.mod) || '';
      clientId = typeof state !== 'undefined' && state ? state.tClientId : null;
    } catch (e) {}
    if (mod !== 'clients' || !clientId || String(clientId) !== String(root.__rpClientId || '')) clearReturn();
  }

  function open(clientId, ret) {
    if (!clientId) return;
    if (!staffCanOpenProfiles(liveStaffContext())) return;
    root.__rpReturn = parseReturn(ret);
    root.__rpClientId = clientId;
    try { if (typeof closeModal === 'function') closeModal(); } catch (e) {}
    if (typeof state === 'undefined') return;
    var tableMode = false;
    try { tableMode = typeof TABLE_MODE !== 'undefined' && !!TABLE_MODE; } catch (e) {}
    if (!tableMode && typeof openProfile === 'function' && !isNaN(Number(clientId))) {
      openProfile(Number(clientId));
      return;
    }
    state.mod = 'clients';
    state.profileId = null;
    state.tClientId = clientId;
    markNav('clients');
    if (typeof render === 'function') render();
  }

  async function backToSession() {
    var ret = root.__rpReturn;
    clearReturn();
    if (typeof state === 'undefined') return;
    state.tClientId = null;
    state.profileId = null;
    if (!ret || !ret.kind) {
      state.mod = 'clients';
      markNav('clients');
      if (typeof render === 'function') render();
      return;
    }
    if (ret.kind === 'kiosk') {
      state.mod = 'kiosk';
      if (ret.date) state.krCiDate = ret.date;
      markNav('kiosk');
      if (typeof render === 'function') render();
      return;
    }
    state.mod = 'schedule';
    if (ret.date) state.schedAnchor = ret.date;
    markNav('schedule');
    if (typeof render === 'function') render();
    if (ret.kind === 'class' && ret.id && ret.date && typeof openEventDetail === 'function') {
      openEventDetail(ret.id, ret.date);
    } else if (ret.kind === 'private' && ret.id && typeof apptDetail === 'function') {
      apptDetail(ret.id);
    }
  }

  function decorateProfileBack() {
    var ret = root.__rpReturn;
    if (!ret || !ret.kind) return;
    var links = document.querySelectorAll('#app .link');
    var link = null;
    for (var i = 0; i < links.length; i++) {
      var text = String(links[i].textContent || '');
      if (text.indexOf('Clients') >= 0 || text.indexOf('Back to session') >= 0) { link = links[i]; break; }
    }
    if (!link) return;
    link.textContent = '← Back to session';
    link.setAttribute('onclick', 'RosterProfile.backToSession()');
    var bar = link.parentNode;
    if (bar && !document.getElementById('rpClose')) {
      bar.classList.add('rp-profile-bar');
      bar.insertAdjacentHTML('beforeend',
        '<button type="button" class="rp-close" id="rpClose" aria-label="Close player profile" onclick="RosterProfile.backToSession()">×</button>');
    }
  }

  var api = {
    isSD: isSD,
    staffCanOpenProfiles: staffCanOpenProfiles,
    canLinkPlayer: canLinkPlayer,
    sessionLoc: sessionLoc,
    label: label,
    open: open,
    backToSession: backToSession,
    decorateProfileBack: decorateProfileBack,
    clearReturn: clearReturn,
    syncReturnTarget: syncReturnTarget
  };
  root.RosterProfile = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  if (typeof renderTClientProfile === 'function') {
    var origProfile = renderTClientProfile;
    renderTClientProfile = async function () {
      await origProfile.apply(this, arguments);
      decorateProfileBack();
    };
    window.renderTClientProfile = renderTClientProfile;
  }

  if (typeof render === 'function') {
    var origRender = render;
    render = function () {
      syncReturnTarget();
      return origRender.apply(this, arguments);
    };
    window.render = render;
  }

  if (typeof openTClient === 'function') {
    var origOpenTClient = openTClient;
    openTClient = async function (id) {
      if (String(id) !== String(root.__rpClientId || '')) clearReturn();
      return origOpenTClient.apply(this, arguments);
    };
    window.openTClient = openTClient;
  }

  if (!document.getElementById('rpStyles')) {
    var css = document.createElement('style');
    css.id = 'rpStyles';
    css.textContent = [
      '.rp-name{appearance:none;display:inline-flex;align-items:center;gap:6px;max-width:100%;border:1px solid #d5e2fb;background:#f4f8ff;color:var(--blue-d,#1e63e6);border-radius:999px;padding:6px 10px 6px 8px;margin:2px 0;font:inherit;font-weight:700;text-align:left;cursor:pointer;min-height:44px;line-height:1.2;box-shadow:0 1px 0 rgba(30,99,230,.04)}',
      '.rp-name:hover,.rp-name:focus-visible{background:#e7f0ff;border-color:#9dbcf5;outline:none}',
      '.rp-name:active{background:#dce9ff;border-color:#7aa3ef;transform:translateY(1px)}',
      '.rp-ico{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:#fff;color:var(--blue-d,#1e63e6);flex:0 0 auto}',
      '.rp-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rp-chev{flex:0 0 auto;font-size:18px;line-height:1;color:#5b8def;font-weight:700}',
      '.info-row .k .rp-name,.kr-ci-nm .rp-name,.modal-h .rp-name{display:inline-flex}',
      '.rp-profile-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}',
      '.rp-close{flex:0 0 auto;width:44px;height:44px;border:1px solid var(--line,#e7eaf0);border-radius:12px;background:#fff;color:var(--ink,#101522);font-size:26px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}',
      '.rp-close:hover,.rp-close:focus-visible{background:#f4f8ff;border-color:#9dbcf5;outline:none}',
      '.rp-close:active{background:#e7f0ff}',
      '@media(max-width:720px){.rp-name{min-height:44px;padding:8px 12px 8px 8px}.rp-close{width:48px;height:48px;font-size:28px}}'
    ].join('');
    document.head.appendChild(css);
  }
})(typeof window !== 'undefined' ? window : global);
