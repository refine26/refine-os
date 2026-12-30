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
    if (ctx.coach) return false;
    var view = String(ctx.view || '');
    if (view === 'client' || view === 'coach') return false;
    return ctx.staffView !== false;
  }

  function liveStaffContext() {
    var view = '';
    try { view = (typeof state !== 'undefined' && state && state.view) || ''; } catch (e) {}
    var clientLogin = false;
    try { clientLogin = typeof CLIENT_LOGIN !== 'undefined' && !!CLIENT_LOGIN; } catch (e) {}
    var coach = false;
    try { coach = typeof COACH !== 'undefined' && !!COACH; } catch (e) {}
    return { clientLogin: clientLogin, coach: coach, view: view, staffView: true };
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
    return '<button type="button" class="rp-name" onclick="event.stopPropagation();RosterProfile.open(\'' +
      encode(clientId) + '\',\'' + encode(key) + '\')">' + text + '</button>';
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

  function open(clientId, ret) {
    if (!clientId) return;
    if (!staffCanOpenProfiles(liveStaffContext())) return;
    root.__rpReturn = parseReturn(ret);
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
    root.__rpReturn = null;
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
    var link = document.querySelector('#app .link');
    if (!link) return;
    var text = String(link.textContent || '');
    if (text.indexOf('Clients') < 0 && text.indexOf('Back') < 0) return;
    link.textContent = '← Back to session';
    link.setAttribute('onclick', 'RosterProfile.backToSession()');
  }

  var api = {
    isSD: isSD,
    staffCanOpenProfiles: staffCanOpenProfiles,
    canLinkPlayer: canLinkPlayer,
    label: label,
    open: open,
    backToSession: backToSession,
    decorateProfileBack: decorateProfileBack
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

  if (!document.getElementById('rpStyles')) {
    var css = document.createElement('style');
    css.id = 'rpStyles';
    css.textContent = [
      '.rp-name{appearance:none;border:0;background:transparent;padding:6px 0;margin:0;color:var(--blue-d,#1e63e6);font:inherit;font-weight:700;text-align:left;cursor:pointer;min-height:44px;line-height:1.3}',
      '.rp-name:hover,.rp-name:focus{text-decoration:underline}',
      '.info-row .k .rp-name,.kr-ci-nm .rp-name{display:inline}',
      '@media(max-width:720px){.rp-name{min-height:44px;padding:8px 0}}'
    ].join('');
    document.head.appendChild(css);
  }
})(typeof window !== 'undefined' ? window : global);
