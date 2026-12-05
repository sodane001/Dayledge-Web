// Dayledge Web: the same entries as the desktop app, through the user's Google account.
(function () {
  'use strict';

  var S = window.DayledgeSync;
  var CONFIG = window.DAYLEDGE_CONFIG || {};
  // The site's Worker keeps the Google login of this browser (scope drive.appdata: only Dayledge's own hidden folder).
  var AUTH = CONFIG.authBase || '/api/dayledge-web';
  var API = 'https://www.googleapis.com';
  var DEMO = new URLSearchParams(location.search).has('demo');
  var HOUR = 52, SHORT_EVENT = 30;
  var WEEK = ['日', '月', '火', '水', '木', '金', '土'];
  var app = document.getElementById('app');
  var VERSION = '1.3.0（開発版）';

  // ---------- Phone or computer (1.3.0) ----------
  // Phones get their own screen: a title bar, tabs at the bottom, a ＋ button, and editors that open from the bottom.
  // Tablets and computers keep the computer screen. The choice can be changed on the settings page (or ?view=phone / pc / auto).
  var VIEW_KEY = 'dayledge-web-view';
  function looksLikePhone() {
    var ua = navigator.userAgent || '';
    if (/iPad|Tablet/i.test(ua)) return false;
    if (navigator.userAgentData && navigator.userAgentData.mobile === true) return true;
    if (/iPhone|iPod|Android.+Mobile|Windows Phone|IEMobile|BlackBerry|Opera Mini|Mobile.+Firefox|Mobile Safari/i.test(ua)) return true;
    // A phone that hides its name (a "desktop site" setting): only a touch screen with a small short side.
    var touchOnly = !!window.matchMedia && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
    return touchOnly && Math.min(screen.width, screen.height) < 600;
  }
  var DETECTED_PHONE = looksLikePhone();
  function savedView() {
    var asked = new URLSearchParams(location.search).get('view');
    if (asked === 'phone' || asked === 'pc' || asked === 'auto') { try { localStorage.setItem(VIEW_KEY, asked); } catch (e) { } return asked; }
    var v = null;
    try { v = localStorage.getItem(VIEW_KEY); } catch (e) { }
    return v === 'phone' || v === 'pc' ? v : 'auto';
  }
  var VIEW = savedView();
  var PHONE = VIEW === 'phone' || (VIEW === 'auto' && DETECTED_PHONE);
  document.documentElement.classList.toggle('phone', PHONE);
  function setView(view) {
    VIEW = view;
    try { if (view === 'auto') localStorage.removeItem(VIEW_KEY); else localStorage.setItem(VIEW_KEY, view); } catch (e) { }
    PHONE = view === 'phone' || (view === 'auto' && DETECTED_PHONE);
    document.documentElement.classList.toggle('phone', PHONE);
    render();
    window.scrollTo(0, 0);
  }

  var state = {
    account: null, token: null, tokenExpires: 0, device: null,
    records: new Map(), edits: 0, uploaded: 0, files: new Map(),
    status: 'idle', message: '', syncedAt: null, signInError: '', signingIn: false,
    page: 'today', filter: 0, priority: null,
    month: null, selected: null, scheduleDay: null, scheduleJump: true, scheduleScroll: 0,
    dragging: false, renderLater: false, focusEvent: null
  };
  var syncing = false, again = false, refreshing = null;

  // ---------- Dates ----------
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function keyOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function dateOf(key) { var p = key.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function today() { return keyOf(new Date()); }
  function addDays(key, n) { var d = dateOf(key); d.setDate(d.getDate() + n); return keyOf(d); }
  function firstOfMonth(key) { return key.slice(0, 8) + '01'; }
  function addMonths(key, n) {
    var d = dateOf(key), day = d.getDate(), m = new Date(d.getFullYear(), d.getMonth() + n, 1);
    m.setDate(Math.min(day, new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate()));
    return keyOf(m);
  }
  function weekday(key) { return dateOf(key).getDay(); }
  function longDate(key) { var d = dateOf(key); return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日（' + WEEK[d.getDay()] + '曜日）'; }
  function shortDate(key) { var d = dateOf(key); return (d.getMonth() + 1) + '月' + d.getDate() + '日（' + WEEK[d.getDay()] + '）'; }
  function minutes(text) {
    var m = /^(\d{2}):(\d{2})$/.exec(text || '');
    if (!m || +m[1] > 23 || +m[2] > 59) return null;
    return +m[1] * 60 + +m[2];
  }
  function clock(total) { return pad(Math.floor(total / 60)) + ':' + pad(total % 60); }
  function nowMinutes() { var d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
  function durationOf(start, end) { var a = minutes(start), b = minutes(end); return a === null || b === null || b <= a ? null : b - a; }
  function endAfter(start, length) { var a = minutes(start); return a === null ? '' : clock(Math.min(a + length, 23 * 60 + 59)); }
  function lengthText(m) { return m < 60 ? m + '分' : Math.floor(m / 60) + '時間' + (m % 60 ? m % 60 + '分' : ''); }
  function timeRange(e) { return !e.Time ? '終日' : e.EndTime ? e.Time + '–' + e.EndTime : e.Time; }
  function timeOfDay(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

  // ---------- Entries ----------
  function entries() {
    var list = [];
    state.records.forEach(function (r) { if (!r.Deleted && r.Entry) list.push(r.Entry); });
    return list;
  }
  function isDay(e, key) { return e.Date === key; }
  function inSchedule(e, key) { return e.IsEvent && !e.NotInSchedule && isDay(e, key); }
  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function by() {
    var keys = arguments;
    return function (a, b) {
      for (var i = 0; i < keys.length; i++) { var r = keys[i](a, b); if (r) return r; }
      return 0;
    };
  }
  var byDone = function (a, b) { return cmp(a.Done, b.Done); };
  var byPriority = function (a, b) { return b.Priority - a.Priority; };
  var byDate = function (a, b) { return cmp(a.Date || '9999-99-99', b.Date || '9999-99-99'); };
  var byTitle = function (a, b) { return cmp(a.Title, b.Title); };
  var byTime = function (a, b) { return cmp(a.Time || '', b.Time || ''); };
  var eventsFirst = function (a, b) { return cmp(!a.IsEvent, !b.IsEvent); };

  function put(entry) {
    state.records.set(entry.Id, { Id: entry.Id, Stamp: S.nextStamp(state.records), Deleted: false, Entry: entry });
    changed();
  }
  function remove(id) {
    state.records.set(id, { Id: id, Stamp: S.nextStamp(state.records), Deleted: true, Entry: null });
    changed();
  }
  function changed() {
    state.edits++;
    saveLocal();
    render();
    sync();
  }
  function copy(e, changes) {
    var c = {};
    Object.keys(e).forEach(function (k) { c[k] = e[k]; });
    Object.keys(changes).forEach(function (k) { c[k] = changes[k]; });
    return c;
  }

  // ---------- Changes not yet in Google stay in this browser ----------
  function localKey() { return 'dayledge-web:' + state.account.id; }
  function saveLocal() {
    if (!state.account || DEMO) return;
    try {
      if (state.edits !== state.uploaded) localStorage.setItem(localKey(), S.pack(state.records));
      else localStorage.removeItem(localKey());
    } catch (e) { /* storage full or disabled: the change still goes to Google */ }
  }
  function loadLocal() {
    var text = null;
    try { text = localStorage.getItem(localKey()); } catch (e) { }
    if (!text) return;
    try {
      S.merge(state.records, S.readFile(text));
      state.edits++;
    } catch (e) { try { localStorage.removeItem(localKey()); } catch (x) { } }
  }
  function deviceFor(account) {
    var key = 'dayledge-web-device:' + account;
    var id = null;
    try { id = localStorage.getItem(key); } catch (e) { }
    if (!/^[0-9a-f]{32}$/.test(id || '')) {
      id = S.newDevice();
      try { localStorage.setItem(key, id); } catch (e) { }
    }
    return id;
  }

  // ---------- Google Drive ----------
  function needLogin() { var e = new Error('login'); e.name = 'NeedLogin'; return e; }
  function tokenValid() { return !!state.token && Date.now() < state.tokenExpires; }

  /** Asks the site for a new one-hour access token. Throws NeedLogin when this browser is not signed in. */
  function refreshToken() {
    if (DEMO) return Promise.resolve();
    if (!refreshing) refreshing = (async function () {
      var response;
      try { response = await fetch(AUTH + '/token', { method: 'POST', headers: { 'X-Dayledge-Web': '1' }, credentials: 'same-origin', cache: 'no-store' }); }
      catch (e) { var net = new Error('network'); net.name = 'Network'; throw net; }
      if (response.status === 401) { state.token = null; throw needLogin(); }
      var reply = response.ok ? await response.json().catch(function () { return null; }) : null;
      if (!reply || !reply.access_token) { var http = new Error('http'); http.name = 'Http'; http.status = response.status; throw http; }
      state.token = reply.access_token;
      state.tokenExpires = Date.now() + (Number(reply.expires_in || 3600) - 60) * 1000;
    })().finally(function () { refreshing = null; });
    return refreshing;
  }

  async function call(method, path, body, type, retried) {
    if (!tokenValid()) await refreshToken();
    var headers = { Authorization: 'Bearer ' + state.token };
    if (type) headers['Content-Type'] = type;
    var response;
    try { response = await fetch(API + path, { method: method, headers: headers, body: body, cache: 'no-store' }); }
    catch (e) { var net = new Error('network'); net.name = 'Network'; throw net; }
    if (response.status === 401 && !retried && !DEMO) { state.token = null; return call(method, path, body, type, true); }
    if (response.status === 401) { state.token = null; throw needLogin(); }
    if (!response.ok) { var http = new Error('http'); http.name = 'Http'; http.status = response.status; throw http; }
    return response;
  }

  var drive = {
    about: async function () {
      var r = await (await call('GET', '/drive/v3/about?fields=' + encodeURIComponent('user(permissionId,emailAddress)'))).json();
      if (!r || !r.user || !r.user.permissionId) throw new Error('about');
      return { id: r.user.permissionId, email: r.user.emailAddress || '' };
    },
    list: async function () {
      var files = [], page = null;
      do {
        var r = await (await call('GET', '/drive/v3/files?spaces=appDataFolder&pageSize=100&fields=' +
          encodeURIComponent('nextPageToken,files(id,name,md5Checksum)') + (page ? '&pageToken=' + encodeURIComponent(page) : ''))).json();
        if (!r || !Array.isArray(r.files)) throw Object.assign(new Error('Google から正しい応答がありませんでした。'), { name: 'SyncError' });
        files = files.concat(r.files);
        page = r.nextPageToken;
      } while (page);
      return files;
    },
    read: async function (id) { return (await call('GET', '/drive/v3/files/' + encodeURIComponent(id) + '?alt=media')).text(); },
    update: async function (id, text) {
      await call('PATCH', '/upload/drive/v3/files/' + encodeURIComponent(id) + '?uploadType=media', text, 'application/json');
    },
    create: async function (name, text) {
      var boundary = 'dayledge' + S.newDevice();
      var body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
        JSON.stringify({ name: name, parents: ['appDataFolder'] }) + '\r\n--' + boundary +
        '\r\nContent-Type: application/json\r\n\r\n' + text + '\r\n--' + boundary + '--\r\n';
      await call('POST', '/upload/drive/v3/files?uploadType=multipart', body, 'multipart/related; boundary=' + boundary);
    }
  };

  function explain(error) {
    if (error.name === 'SyncError') return error.message;
    if (error.name === 'Network') return 'Google に接続できません。インターネット接続を確認してください。';
    if (error.status === 403) return 'Google に保存を拒否されました（403）。しばらくしてからもう一度お試しください。';
    if (error.status) return 'Google でエラーが発生しました（' + error.status + '）。';
    return '同期できませんでした。' + (error.message || '');
  }

  /** Reads every device's file, merges them, and uploads this browser's own file when it has changes. */
  async function sync() {
    if (!state.account) return;
    if (syncing) { again = true; return; }
    syncing = true;
    setStatus('busy');
    try {
      var own = null, remote = [], seen = new Set();
      var files = (await drive.list()).filter(function (f) { return f.name && f.name.indexOf(S.PREFIX) === 0; });
      for (var i = 0; i < files.length; i++) {
        var f = files[i], known = state.files.get(f.id);
        seen.add(f.id);
        if (!known || !f.md5Checksum || known.hash !== f.md5Checksum) {
          var text = await drive.read(f.id);
          known = { hash: f.md5Checksum, text: text, records: S.readFile(text) };
          state.files.set(f.id, known);
        }
        if (f.name === S.fileName(state.device)) own = { id: f.id, text: known.text };
        remote = remote.concat(known.records);
      }
      state.files.forEach(function (v, id) { if (!seen.has(id)) state.files.delete(id); });
      var updated = S.merge(state.records, remote);
      var edits = state.edits;
      if (edits !== state.uploaded) {
        var body = S.pack(state.records);
        if (!own) await drive.create(S.fileName(state.device), body);
        else if (own.text !== body) await drive.update(own.id, body);
        state.uploaded = edits;
        saveLocal();
      }
      state.syncedAt = new Date();
      setStatus('ok', '', updated);
    } catch (error) {
      if (error.name === 'NeedLogin') setStatus('login');
      else setStatus('error', explain(error));
    } finally {
      syncing = false;
      if (again) { again = false; sync(); }
    }
  }

  function setStatus(status, message, redraw) {
    var was = state.status;
    state.status = status;
    state.message = message || '';
    if (redraw || status === 'login' || was === 'login' || status === 'error' || was === 'error') render();
    else renderStatus();
  }

  // ---------- Sign in ----------
  /** Goes to Google through the site. Changes not yet in Google stay in this browser and are sent after the login. */
  function signIn(hint) {
    state.signInError = '';
    if (DEMO) { startDemo(); return; }
    state.signingIn = true;
    render();
    location.href = AUTH + '/login' + (hint ? '?hint=' + encodeURIComponent(hint) : '');
  }

  var LOGIN_RESULTS = {
    cancelled: 'ログインがキャンセルされました。',
    denied: 'Google の画面で、Dayledge のデータへのアクセスが許可されませんでした。もう一度ログインし、許可を選んでください。',
    expired: 'ログインに時間がかかったため、やり直してください。',
    error: 'ログインできませんでした。もう一度お試しください。'
  };

  /** Opens with the login this browser already has, if any. */
  async function restore() {
    var result = new URLSearchParams(location.search).get('login');
    if (result) {
      state.signInError = LOGIN_RESULTS[result] || LOGIN_RESULTS.error;
      history.replaceState(null, '', location.pathname + location.hash);
    }
    state.restoring = true;
    render();
    var about = null;
    try {
      await refreshToken();
      about = await drive.about();
    } catch (error) {
      if (error.name !== 'NeedLogin') state.signInError = error.status === 503
        ? 'ログインの準備がまだできていません（サイトの設定）。' : explain(error);
    }
    state.restoring = false;
    if (about) begin(about);
    else render();
  }

  function begin(about) {
    if (state.account && state.account.id !== about.id) {
      // Another Google account: nothing of the previous one is kept on screen.
      state.records = new Map(); state.files = new Map(); state.edits = state.uploaded = 0;
    }
    var first = !state.account || state.account.id !== about.id;
    state.account = about;
    if (!DEMO) try { localStorage.setItem('dayledge-web-last', about.email); } catch (e) { }
    if (first) {
      state.device = DEMO ? 'demoweb' : deviceFor(about.id);
      loadLocal();
    }
    state.status = 'busy';
    render();
    sync();
  }

  function signOut() {
    if (state.edits !== state.uploaded &&
      !confirm('まだ Google に保存されていない変更があります。ログアウトすると、この変更は失われます。ログアウトしますか？')) return;
    if (state.account && !DEMO) {
      try { localStorage.removeItem(localKey()); localStorage.removeItem('dayledge-web-last'); } catch (e) { }
      // The site forgets this browser's login (the cookie is removed).
      fetch(AUTH + '/logout', { method: 'POST', headers: { 'X-Dayledge-Web': '1' }, credentials: 'same-origin', keepalive: true }).catch(function () { });
    }
    state.account = null; state.token = null; state.records = new Map(); state.files = new Map();
    state.edits = state.uploaded = 0; state.status = 'idle'; state.syncedAt = null;
    if (DEMO) { location.href = location.pathname; return; }
    render();
  }

  // ---------- Demo (no Google): ?demo ----------
  function startDemo() {
    var t = today(), files = new Map(), n = 0;
    var sample = [
      ['チーム打ち合わせ', t, '10:00', '11:00', true, false, 0, '議題：来週のリリース'],
      ['集中して作業', t, '13:30', '15:30', true, false, 0, ''],
      ['歯医者', addDays(t, 2), '18:00', '18:45', true, false, 0, ''],
      ['家族の誕生日', addDays(t, 5), '', null, true, false, 0, ''],
      ['見積書を送る', t, '', null, false, false, 1, ''],
      ['請求書の確認', addDays(t, -1), '', null, false, false, 0, ''],
      ['本を返す', addDays(t, 3), '', null, false, false, -1, ''],
      ['机の片付け', null, '', null, false, true, 0, '']
    ];
    var records = new Map();
    sample.forEach(function (s) {
      var id = S.newId();
      records.set(id, { Id: id, Stamp: S.nowTicks() - BigInt(++n), Deleted: false, Entry: {
        Id: id, Title: s[0], Notes: s[7], Date: s[1], Time: s[2], EndTime: s[3], NotInSchedule: false,
        IsEvent: s[4], Done: s[5], Priority: s[6] } });
    });
    files.set('pc', { id: 'pc', name: S.fileName('desktoppc'), text: S.pack(records) });
    var md5 = function (text) { return String(text.length) + ':' + text.slice(-40); };
    drive.about = async function () { return { id: 'demo', email: 'デモ（Google には接続していません）' }; };
    drive.list = async function () { return Array.from(files.values()).map(function (f) { return { id: f.id, name: f.name, md5Checksum: md5(f.text) }; }); };
    drive.read = async function (id) { return files.get(id).text; };
    drive.update = async function (id, text) { files.get(id).text = text; };
    drive.create = async function (name, text) { files.set('web', { id: 'web', name: name, text: text }); };
    window.dayledgeDemoFiles = files; // for checking the uploaded file during testing
    state.token = 'demo';
    state.tokenExpires = Infinity;
    begin({ id: 'demo', email: 'デモ（Google には接続していません）' });
  }

  // ---------- DOM helpers ----------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) child.forEach(function (c) { add(el, c); });
    else el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  var ICONS = {
    today: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    schedule: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    tasks: '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M8 12l3 3 5-6"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
    account: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c1-3.6 3.8-5.5 7-5.5s6 1.9 7 5.5"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.2l2.8 2.8L16 9.5"/>',
    circle: '<circle cx="12" cy="12" r="9"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    sync: '<path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 3.5V8h4.5"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 20.5V16h-4.5"/>'
  };
  function icon(name) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = ICONS[name]; // fixed markup above, never user data
    return svg;
  }
  function btn(label, onclick, cls, extra) {
    var attrs = { type: 'button', class: 'btn' + (cls ? ' ' + cls : ''), onclick: onclick };
    if (extra) Object.keys(extra).forEach(function (k) { attrs[k] = extra[k]; });
    return h('button', attrs, label);
  }

  // ---------- Rendering ----------
  var PAGES = [['today', '今日', 'today'], ['schedule', 'スケジュール', 'schedule'], ['tasks', 'To Do', 'tasks'],
    ['calendar', 'カレンダー', 'calendar'], ['account', 'Google 連携', 'account', '設定']];

  function navigate(page) {
    if (location.hash !== '#' + page) location.hash = page;
    else { state.page = page; render(); window.scrollTo(0, 0); }
  }
  window.addEventListener('hashchange', function () {
    var page = location.hash.slice(1);
    if (PAGES.some(function (p) { return p[0] === page; })) { state.page = page; render(); window.scrollTo(0, 0); }
  });

  function render() {
    // A dragged event keeps its block until it is let go; the page is drawn again then.
    if (state.dragging) { state.renderLater = true; return; }
    state.renderLater = false;
    var frame = app.querySelector('.timeline-frame');
    if (frame) state.scheduleScroll = frame.scrollTop;
    app.textContent = '';
    if (!state.account) { app.appendChild(signInView()); return; }
    if (PHONE) app.appendChild(phoneView());
    else {
      var main = h('main', null, h('div', { class: 'page' }, pageView()));
      app.appendChild(h('div', { class: 'shell' }, sideView(), main));
    }
    var timeline = app.querySelector('.timeline-frame');
    if (timeline) {
      // The hours scroll inside the card, so the day and its controls stay in view (as on the desktop).
      if (PHONE) {
        var tabs = app.querySelector('.tabbar');
        var below = (tabs ? tabs.offsetHeight : 64) + 12;
        timeline.style.maxHeight = Math.max(300, innerHeight - timeline.getBoundingClientRect().top - below) + 'px';
      } else if (innerWidth > 760) {
        var top = timeline.getBoundingClientRect().top + window.scrollY;
        timeline.style.maxHeight = Math.max(300, innerHeight - top - 52) + 'px';
      }
      var day = state.scheduleDay, hour;
      if (state.scheduleJump) {
        var timed = entries().filter(function (e) { return inSchedule(e, day) && minutes(e.Time) !== null; });
        hour = day === today() ? Math.max(0, new Date().getHours() - 1)
          : timed.length ? Math.floor(Math.min.apply(null, timed.map(function (e) { return minutes(e.Time); })) / 60) : 8;
        timeline.scrollTop = hour * HOUR;
        state.scheduleJump = !state.syncedAt; // jump again once the first download has arrived
      } else timeline.scrollTop = state.scheduleScroll;
      if (state.focusEvent) {
        var moved = timeline.querySelector('.block[data-id="' + CSS.escape(state.focusEvent) + '"]');
        if (moved) moved.focus({ preventScroll: true });
      }
    }
    state.focusEvent = null;
  }

  function sideView() {
    var side = h('nav', { class: 'side', 'aria-label': 'メニュー' },
      h('div', { class: 'brand' }, h('img', { src: 'icon.svg', alt: '' }), h('div', null, 'Dayledge', h('small', { text: 'Web' }))));
    PAGES.forEach(function (p) {
      side.appendChild(h('button', { type: 'button', class: 'nav', 'aria-current': state.page === p[0] ? 'page' : null,
        onclick: function () { navigate(p[0]); } }, icon(p[2]), h('span', { text: p[1] })));
    });
    side.appendChild(h('div', { class: 'status', id: 'status' }));
    setTimeout(renderStatus);
    return side;
  }

  // ---------- Phone screen (1.3.0) ----------
  /** Title bar with the sync button, the page, a ＋ button for the page, and tabs at the bottom. */
  function phoneView() {
    state.phoneHead = null; state.fab = null;
    var body = pageView(); // header() fills phoneHead and fab
    var head = state.phoneHead || ['Dayledge', ''];
    var bar = h('header', { class: 'appbar' },
      h('img', { src: 'icon.svg', alt: '', class: 'appbar-icon' }),
      h('div', { class: 'appbar-text' }, h('h1', { text: head[0] }),
        h('p', null, state.page === 'today' && head[1] ? h('span', { text: head[1] }) : null, h('span', { class: 'pstatus', id: 'mobile-status', text: statusText() }))),
      h('button', { type: 'button', class: 'sync-btn', id: 'phone-sync', 'aria-label': '今すぐ同期', title: '今すぐ同期',
        onclick: function () { if (state.status !== 'login') sync(); } }, icon('sync'), h('span', { class: 'dot' })));
    var tabs = h('nav', { class: 'tabbar', 'aria-label': 'メニュー' });
    PAGES.forEach(function (p) {
      tabs.appendChild(h('button', { type: 'button', class: 'tab', 'aria-current': state.page === p[0] ? 'page' : null,
        onclick: function () { navigate(p[0]); } }, icon(p[2]), h('span', { text: p[3] || p[1] })));
    });
    var fab = state.fab;
    setTimeout(renderStatus);
    return h('div', { class: 'pshell' }, bar, h('main', { class: 'pmain' }, body),
      fab ? h('button', { type: 'button', class: 'fab', 'aria-label': fab.label, title: fab.label, onclick: fab.onclick }, icon('plus')) : null,
      tabs);
  }

  /** On a phone, ＋ on the today page asks whether to add an event or a To Do. */
  function addChooser(day) {
    var sheet = h('dialog', { class: 'sheet', 'aria-label': '追加' });
    function pick(isEvent) { sheet.close(); edit(null, isEvent, day); }
    sheet.appendChild(h('div', { class: 'editor chooser' },
      h('h2', { text: '追加' }),
      h('button', { type: 'button', class: 'pick', onclick: function () { pick(true); } }, h('span', { class: 'badge' }, icon('calendar')),
        h('span', null, h('b', { text: '予定' }), h('small', { text: '時刻のある予定や終日の予定' }))),
      h('button', { type: 'button', class: 'pick', onclick: function () { pick(false); } }, h('span', { class: 'badge' }, icon('tasks')),
        h('span', null, h('b', { text: 'To Do' }), h('small', { text: 'やること（期限は省略できます）' }))),
      btn('キャンセル', function () { sheet.close(); }, 'wide')));
    sheet.addEventListener('click', function (ev) { if (ev.target === sheet) sheet.close(); });
    sheet.addEventListener('close', function () { sheet.remove(); });
    document.body.appendChild(sheet);
    sheet.showModal();
  }

  /** A quick sideways swipe on el calls toNext (to the left) or toPrevious (to the right). Event blocks are left to their own dragging. */
  function onSwipe(el, toNext, toPrevious) {
    var x = null, y = 0, at = 0;
    el.addEventListener('touchstart', function (ev) {
      x = null;
      if (ev.touches.length !== 1 || ev.target.closest('.block')) return;
      x = ev.touches[0].clientX; y = ev.touches[0].clientY; at = Date.now();
    }, { passive: true });
    el.addEventListener('touchend', function (ev) {
      if (x === null) return;
      var t = ev.changedTouches[0], dx = t.clientX - x, dy = t.clientY - y;
      x = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - at < 800) (dx < 0 ? toNext : toPrevious)();
    }, { passive: true });
  }

  function statusText() {
    if (state.status === 'busy') return '同期しています…';
    if (state.status === 'error') return state.message;
    if (state.status === 'login') return 'ログインが切れました';
    if (state.edits !== state.uploaded) return 'Google に保存していない変更があります';
    if (state.syncedAt) return '同期しました（' + timeOfDay(state.syncedAt) + '）';
    return '';
  }

  function renderStatus() {
    var el = document.getElementById('status');
    var cls = { busy: 'busy', ok: 'ok', error: 'error', login: 'error' }[state.status] || '';
    if (el) {
      el.className = 'status ' + cls;
      el.textContent = '';
      el.appendChild(h('span', { class: 'dot' }));
      el.appendChild(h('span', { text: statusText() }));
    }
    var mobile = document.getElementById('mobile-status');
    if (mobile) mobile.textContent = statusText();
    var phoneSync = document.getElementById('phone-sync');
    if (phoneSync) phoneSync.className = 'sync-btn ' + cls;
    var account = document.getElementById('account-status');
    if (account) account.textContent = statusText() || '—';
  }

  function pageView() {
    var parts = [];
    if (DEMO) parts.push(h('div', { class: 'banner' }, h('p', { text: 'デモ表示です。Google には接続しておらず、変更はページを閉じると消えます。' })));
    if (state.status === 'login')
      parts.push(h('div', { class: 'banner', role: 'alert' },
        h('p', { text: 'Google のログインが切れました（Google 側で許可が取り消された可能性があります）。' + (state.edits !== state.uploaded ? '変更はこのブラウザーに残っています。' : '') }),
        btn('もう一度ログイン', function () { signIn(state.account.email); }, 'primary')));
    if (state.status === 'error')
      parts.push(h('div', { class: 'banner', role: 'alert' }, h('p', { text: state.message }), btn('もう一度同期', sync)));
    var page = { today: todayView, schedule: scheduleView, tasks: tasksView, calendar: calendarView, account: accountView }[state.page];
    parts.push(page());
    return parts;
  }

  function header(title, subtitle, action, onclick) {
    if (PHONE) {
      // On a phone the title goes to the bar at the top and the action to the ＋ button.
      state.phoneHead = [title, subtitle];
      state.fab = action ? { label: action, onclick: onclick } : null;
      return [];
    }
    return [h('div', { class: 'head' },
      h('div', null, h('h1', { text: title }), h('p', { text: subtitle })),
      action ? h('button', { type: 'button', class: 'btn primary', 'aria-label': action, onclick: onclick }, '＋ ', h('span', { class: 'long', text: action })) : null),
      h('p', { class: 'mobile-status', id: 'mobile-status', text: statusText() })];
  }

  function section(title, items, empty, actions) {
    var list = h('div', { class: 'card list' });
    items.forEach(function (e) { list.appendChild(rowView(e)); });
    if (!items.length) list.appendChild(h('div', { class: 'empty', text: empty }));
    return [title ? h('div', { class: 'section-head' }, h('h2', { text: title }), actions || null) : null, list];
  }

  function rowView(e) {
    var lead = e.IsEvent ? h('span', { class: 'lead' }, icon('calendar'))
      : h('button', { type: 'button', class: 'lead' + (e.Done ? ' done' : ''), title: e.Done ? '未完了に戻す' : '完了にする',
        'aria-label': (e.Done ? '未完了に戻す ' : '完了にする ') + e.Title,
        onclick: function () { put(copy(e, { Done: !e.Done })); } }, icon(e.Done ? 'check' : 'circle'));
    var detail = e.Date ? shortDate(e.Date) : '期限なし';
    if (e.IsEvent) {
      detail += '  ' + timeRange(e);
      var length = durationOf(e.Time, e.EndTime);
      if (length) detail += '（' + lengthText(length) + '）';
      if (e.NotInSchedule) detail += '  ・カレンダーだけ';
    }
    var late = !e.IsEvent && !e.Done && e.Date && e.Date < today();
    if (late) detail += '  ・期限切れ';
    return h('div', { class: 'row' }, lead,
      h('div', PHONE ? { class: 'words', role: 'button', tabindex: '0', 'aria-label': '編集 ' + e.Title,
        onclick: function () { edit(e, e.IsEvent, e.Date); },
        onkeydown: function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); edit(e, e.IsEvent, e.Date); } } } : { class: 'words' },
        h('div', { class: 'title' + (e.Done ? ' done' : ''), text: e.Title }),
        h('div', { class: 'detail' + (late ? ' late' : ''), text: detail }),
        e.Notes && e.Notes.trim() ? h('div', { class: 'notes', text: e.Notes }) : null),
      e.IsEvent ? null : h('span', { class: 'prio' + (e.Priority > 0 ? ' high' : e.Priority < 0 ? ' low' : ''), text: priorityName(e.Priority), 'aria-label': '重要度 ' + priorityName(e.Priority) }),
      h('button', { type: 'button', class: 'icon-btn', title: '編集', 'aria-label': '編集 ' + e.Title,
        onclick: function () { edit(e, e.IsEvent, e.Date); } }, icon('edit')));
  }

  function priorityName(p) { return p > 0 ? '高' : p < 0 ? '低' : '通常'; }

  function metric(caption, count, name, onclick) {
    return h('button', { type: 'button', class: 'metric', onclick: onclick, 'aria-label': caption + ' ' + count },
      h('span', { class: 'badge' }, icon(name)), h('span', null, h('b', { text: String(count) }), h('span', { text: caption })));
  }

  function todayView() {
    var t = today(), all = entries();
    var parts = header('今日', longDate(t), 'タスクを追加', function () { edit(null, false, t); });
    if (PHONE) state.fab = { label: '予定・To Do を追加', onclick: function () { addChooser(t); } };
    parts.push(h('div', { class: 'metrics' },
      metric('未完了の To Do', all.filter(function (e) { return !e.IsEvent && !e.Done; }).length, 'tasks', function () { openTasks(1); }),
      metric('今日の予定', all.filter(function (e) { return e.IsEvent && isDay(e, t); }).length, 'calendar', function () { showDay(t); }),
      metric('期限切れ', all.filter(function (e) { return !e.IsEvent && !e.Done && e.Date && e.Date < t; }).length, 'warn', function () { openTasks(3); })));

    var now = nowMinutes(), current = null, next = null;
    all.filter(function (e) { return inSchedule(e, t) && minutes(e.Time) !== null; }).forEach(function (e) {
      var s = minutes(e.Time), end = minutes(e.EndTime);
      if (end === null || end <= s) end = Math.min(s + SHORT_EVENT, 24 * 60);
      if (s <= now && now < end && (!current || s > current.s)) current = { e: e, s: s, end: end };
      if (s > now && (!next || s < next.s)) next = { e: e, s: s };
    });
    if (current || next)
      parts.push(h('div', { class: 'card now' },
        h('div', null, h('small', { text: 'いまの予定' }), current ? [h('b', { text: current.e.Title }), h('span', { text: timeRange(current.e) + '・あと ' + lengthText(current.end - now) })] : h('span', { text: 'なし' })),
        h('div', null, h('small', { text: '次の予定' }), next ? [h('b', { text: next.e.Title }), h('span', { text: timeRange(next.e) + '・' + lengthText(next.s - now) + '後' })] : h('span', { text: 'なし' }))));

    var due = all.filter(function (e) { return !e.IsEvent && !e.Done && e.Date && e.Date <= t; }).sort(by(byDate, byPriority, byTitle));
    if (due.length) parts.push(section('今日までの To Do', due, ''));
    else parts.push(section('全体の To Do', all.filter(function (e) { return !e.IsEvent && !e.Done; }).sort(by(byDate, byPriority, byTitle)), '未完了の To Do はありません。'));
    parts.push(section('今日の予定', all.filter(function (e) { return e.IsEvent && isDay(e, t); }).sort(byTime), '今日の予定はありません。',
      btn('＋ 予定を追加', function () { edit(null, true, t); })));
    return parts;
  }

  function openTasks(filter) { state.filter = filter; state.priority = null; navigate('tasks'); }

  function tasksView() {
    var t = today();
    var parts = header('To Do', 'やることや期限を管理', 'タスクを追加', function () { edit(null, false, null); });
    var filters = h('div', { class: 'filters', role: 'group', 'aria-label': '表示' });
    ['すべて', '未完了', '完了', '期限切れ'].forEach(function (label, i) {
      filters.appendChild(btn(label, function () { state.filter = i; render(); }, state.filter === i ? 'on' : '', { 'aria-pressed': String(state.filter === i) }));
    });
    var priorities = h('div', { class: 'filters', role: 'group', 'aria-label': '重要度', style: 'margin-bottom:16px' }, h('span', { class: 'cap', text: '重要度' }));
    [null, 1, 0, -1].forEach(function (p) {
      priorities.appendChild(btn(p === null ? 'すべて' : priorityName(p), function () { state.priority = p; render(); },
        state.priority === p ? 'on' : '', { 'aria-pressed': String(state.priority === p), 'aria-label': '重要度 ' + (p === null ? 'すべて' : priorityName(p)) }));
    });
    parts.push(filters, priorities);
    var f = state.filter;
    var tasks = entries().filter(function (e) {
      return !e.IsEvent && (state.priority === null || e.Priority === state.priority) &&
        (f === 0 || (f === 1 && !e.Done) || (f === 2 && e.Done) || (f === 3 && !e.Done && e.Date && e.Date < t));
    }).sort(by(byDone, byPriority, byDate, byTitle));
    parts.push(section(null, tasks, '表示する To Do はありません。'));
    return parts;
  }

  function showDay(key) { state.month = firstOfMonth(key); state.selected = key; navigate('calendar'); }

  function calendarView() {
    var t = today();
    if (!state.selected) { state.selected = t; state.month = firstOfMonth(t); }
    var month = state.month, sel = state.selected;
    var parts = header('カレンダー', '予定と To Do の期限を確認', '予定を追加', function () { edit(null, true, sel); });
    var dated = {};
    entries().forEach(function (e) { if (e.Date && (e.IsEvent || !e.Done)) (dated[e.Date] = dated[e.Date] || []).push(e); });
    var m = dateOf(month);
    var cal = h('div', { class: 'card cal' },
      h('div', { class: 'cal-bar' }, h('h2', { text: m.getFullYear() + '年 ' + (m.getMonth() + 1) + '月' }),
        btn('今日', function () { showDay(t); }, '', { 'aria-label': '今日へ移動' }),
        btn('‹', function () { moveMonth(-1); }, '', { 'aria-label': '前の月' }),
        btn('›', function () { moveMonth(1); }, '', { 'aria-label': '次の月' })),
      h('div', { class: 'week' }, WEEK.map(function (w, i) { return h('div', { class: i === 0 ? 'sun' : i === 6 ? 'sat' : '', text: w }); })));
    var days = h('div', { class: 'days' });
    var leading = m.getDay(), count = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
    var cells = Math.ceil((leading + count) / 7) * 7;
    for (var i = 0; i < cells; i++) days.appendChild(dayCell(addDays(month, i - leading), dated, month, t, sel));
    cal.appendChild(days);
    if (PHONE) onSwipe(cal, function () { moveMonth(1); }, function () { moveMonth(-1); });
    parts.push(cal);
    var agenda = entries().filter(function (e) { return isDay(e, sel); }).sort(by(eventsFirst, byDone, byPriority, byTime));
    parts.push(section(shortDate(sel), agenda, 'この日の予定・To Do はありません。', [
      btn('スケジュールで見る', function () { showSchedule(sel); }),
      btn('＋ To Do', function () { edit(null, false, sel); })]));
    return parts;
  }

  function dayCell(key, dated, month, t, sel) {
    var items = dated[key], w = weekday(key), cur = key.slice(0, 7) === month.slice(0, 7);
    var cls = 'day' + (w === 0 ? ' sun' : w === 6 ? ' sat' : '') + (cur ? ' cur' : ' other') + (key === t ? ' today' : '') + (key === sel ? ' sel' : '');
    var cell = h('button', { type: 'button', class: cls, onclick: function () { showDay(key); },
      'aria-label': shortDate(key) + (items ? '、' + items.length + '件' : ''), 'aria-pressed': String(key === sel) },
      h('span', { class: 'num', text: String(dateOf(key).getDate()) }));
    if (items) {
      var sorted = items.slice().sort(by(eventsFirst, byTime));
      var first = sorted[0];
      cell.appendChild(h('span', { class: 'pre', text: (first.IsEvent && first.Time ? first.Time + ' ' : '') + first.Title }));
      if (items.length > 1) cell.appendChild(h('span', { class: 'more', text: '＋' + (items.length - 1) }));
      // Phones show dots (events, then To Do) instead of the first title.
      var dots = h('span', { class: 'dots', 'aria-hidden': 'true' });
      sorted.slice(0, 3).forEach(function (e) { dots.appendChild(h('i', { class: e.IsEvent ? '' : 'todo' })); });
      cell.appendChild(dots);
      cell.title = sorted.map(function (e) { return (e.IsEvent ? timeRange(e) : 'To Do') + '　' + e.Title; }).join('\n');
    }
    return cell;
  }

  function moveMonth(n) { var next = addMonths(state.selected, n); state.month = firstOfMonth(next); state.selected = next; render(); }

  function showSchedule(key) { state.scheduleDay = key; state.scheduleJump = true; navigate('schedule'); }

  /** Places the timed events of a day side by side where they overlap (ScheduleView.PlaceBlocks). */
  function placeBlocks(events) {
    var blocks = [];
    events.forEach(function (e) {
      var s = minutes(e.Time), end = minutes(e.EndTime);
      if (s === null) return;
      var open = end === null || end <= s;
      if (open) end = Math.min(s + SHORT_EVENT, 24 * 60);
      blocks.push({ e: e, start: s, end: end, open: open });
    });
    blocks.sort(function (a, b) { return a.start - b.start || b.end - a.end || cmp(a.e.Title, b.e.Title); });
    var group = [], laneEnds = [], groupEnd = -1;
    function close() { group.forEach(function (b) { b.lanes = laneEnds.length; }); group = []; laneEnds = []; }
    blocks.forEach(function (b) {
      if (group.length && b.start >= groupEnd) close();
      var lane = laneEnds.findIndex(function (end) { return end <= b.start; });
      if (lane < 0) { lane = laneEnds.length; laneEnds.push(b.end); } else laneEnds[lane] = b.end;
      b.lane = lane;
      groupEnd = Math.max(group.length ? groupEnd : b.end, b.end);
      group.push(b);
    });
    close();
    return blocks;
  }

  function scheduleView() {
    var t = today();
    if (!state.scheduleDay) state.scheduleDay = t;
    var day = state.scheduleDay, all = entries();
    var parts = header('スケジュール', '1日の予定を時間ごとに管理', '予定を追加', function () { edit(null, true, day); });
    var events = all.filter(function (e) { return inSchedule(e, day); });
    var timed = events.filter(function (e) { return !!e.Time; });
    var busy = new Uint8Array(24 * 60);
    timed.forEach(function (e) { var s = minutes(e.Time), end = minutes(e.EndTime); if (s !== null && end !== null) for (var i = s; i < end; i++) busy[i] = 1; });
    var busyCount = busy.reduce(function (a, b) { return a + b; }, 0);
    var w = weekday(day);
    if (PHONE) parts.push(weekStrip(day, t, all),
      h('div', { class: 'sched-sub' },
        h('span', { text: timed.length ? '時間の決まった予定 ' + timed.length + ' 件' + (busyCount ? '・' + lengthText(busyCount) : '') : '時間の決まった予定はありません' }),
        day === t ? null : btn('今日', function () { showSchedule(t); }, '', { 'aria-label': '今日へ移動' })));
    else parts.push(h('div', { class: 'sched-bar' },
      h('div', { class: 'when' },
        h('h2', { class: w === 0 ? 'sun' : w === 6 ? 'sat' : '' }, dateOf(day).getMonth() + 1 + '月' + dateOf(day).getDate() + '日（' + WEEK[w] + '曜日）',
          day === t ? h('span', { class: 'mark-today', text: '今日' }) : null),
        h('p', { text: timed.length ? '時間の決まった予定 ' + timed.length + ' 件' + (busyCount ? '・予定が入っている時間 ' + lengthText(busyCount) : '') : '時間の決まった予定はありません' })),
      btn('今日', function () { showSchedule(t); }, '', { 'aria-label': '今日へ移動' }),
      btn('‹', function () { showSchedule(addDays(day, -1)); }, '', { 'aria-label': '前の日' }),
      btn('›', function () { showSchedule(addDays(day, 1)); }, '', { 'aria-label': '次の日' })));
    var calendarOnly = all.filter(function (e) { return e.IsEvent && e.NotInSchedule && isDay(e, day); }).length;
    if (calendarOnly) parts.push(h('p', { class: 'note', text: 'カレンダーだけに表示する予定が ' + calendarOnly + ' 件あります。' }));
    var allDay = events.filter(function (e) { return !e.Time; })
      .concat(all.filter(function (e) { return !e.IsEvent && isDay(e, day); }).sort(by(byDone, byPriority)));
    if (allDay.length) parts = parts.concat(section('終日の予定・この日の To Do', allDay, '', btn('＋ To Do', function () { edit(null, false, day); })));

    var timeline = h('div', { class: 'timeline' });
    for (var hour = 0; hour < 24; hour++) (function (hour) {
      var start = hour * 60, end = hour === 23 ? 23 * 60 + 59 : start + 60;
      timeline.appendChild(h('div', { class: 'hour', style: 'top:' + hour * HOUR + 'px' }, h('span', { text: pad(hour) + ':00' }),
        h('button', { type: 'button', 'aria-label': pad(hour) + ':00 から予定を追加', onclick: function () { edit(null, true, day, clock(start), clock(end)); } })));
    })(hour);
    var layer = h('div', { class: 'blocks' });
    placeBlocks(timed).forEach(function (b) {
      var width = 100 / b.lanes;
      var block = h('button', { type: 'button', class: 'block',
        style: 'left:calc(' + (b.lane * width) + '% + 1px);width:calc(' + width + '% - 4px)' });
      showBlock(block, b.e, b.start, b.end, b.open);
      attachDrag(block, b);
      layer.appendChild(block);
    });
    timeline.appendChild(layer);
    if (day === t) timeline.appendChild(h('div', { class: 'now-line', style: 'top:' + (nowMinutes() * HOUR / 60) + 'px', 'aria-hidden': 'true' }));
    var frame = h('div', { class: 'card timeline-frame' }, timeline);
    if (PHONE) onSwipe(frame, function () { showSchedule(addDays(day, 1)); }, function () { showSchedule(addDays(day, -1)); });
    parts.push(frame);
    parts.push(h('p', { class: 'note', style: 'margin-top:8px', text: PHONE
      ? '空いている時間を押すと予定を追加、左右にスワイプすると前後の日に移ります。予定は上下の端で長さを、長押しして動かすと時刻を変えられます。'
      : (allDay.length ? '' : '空いている時間を押すと、その時刻から予定を追加できます。') +
      '予定の上下の端をドラッグすると長さを、長押ししてから上下に動かすと時刻を変えられます。' }));
    return parts;
  }

  /** Phones: the week of the shown day, to pick a day with one tap. A dot marks days with events. */
  function weekStrip(day, t, all) {
    var first = addDays(day, -weekday(day)), strip = h('div', { class: 'wstrip', role: 'group', 'aria-label': '日付' });
    var busy = {};
    all.forEach(function (e) { if (e.IsEvent && e.Date) busy[e.Date] = true; });
    strip.appendChild(h('button', { type: 'button', class: 'arrow', 'aria-label': '前の週', onclick: function () { showSchedule(addDays(day, -7)); } }, '‹'));
    for (var i = 0; i < 7; i++) (function (key) {
      var w = weekday(key);
      strip.appendChild(h('button', { type: 'button', class: 'wday' + (w === 0 ? ' sun' : w === 6 ? ' sat' : '') + (key === t ? ' today' : '') + (key === day ? ' sel' : ''),
        'aria-label': shortDate(key) + (key === t ? '（今日）' : ''), 'aria-pressed': String(key === day), onclick: function () { showSchedule(key); } },
        h('span', { text: WEEK[w] }), h('b', { text: String(dateOf(key).getDate()) }), h('i', { class: busy[key] ? 'on' : '' })));
    })(addDays(first, i));
    strip.appendChild(h('button', { type: 'button', class: 'arrow', 'aria-label': '次の週', onclick: function () { showSchedule(addDays(day, 7)); } }, '›'));
    var m = dateOf(day);
    return [h('div', { class: 'wmonth', text: m.getFullYear() + '年' + (m.getMonth() + 1) + '月' }), strip];
  }

  /** Fills an event block for the given times; also used while the block is dragged (ScheduleView.ShowEventBlock). */
  function showBlock(el, e, start, end, open) {
    var height = Math.max(20, (end - start) * HOUR / 60 - 2);
    var range = open ? clock(start) : clock(start) + '–' + clock(end) + '（' + lengthText(end - start) + '）';
    el.style.top = (start * HOUR / 60 + 1) + 'px';
    el.style.height = height + 'px';
    el.textContent = '';
    add(el, [h('b', { text: e.Title }), height >= 36 ? h('span', { text: range }) : null]);
    el.title = e.Title + '\n' + (open ? range + '（終了時刻なし）' : range) + (e.Notes ? '\n' + e.Notes : '') +
      '\n上下の端をドラッグして長さを、長押ししてから上下に動かして時刻を変えられます。';
  }

  // ---------- Dragging an event (as ScheduleView.AttachEventDrag on the desktop, 2.2.2–2.2.3) ----------
  var SNAP = 5, LAST_MINUTE = 23 * 60 + 59, HOLD_MS = 400, WOBBLE = 10;
  var NONE = 0, WAITING = 1, TOP = 2, BOTTOM = 3, MOVE = 4, PAN = 5;

  /** The times a drag gives. TOP and BOTTOM change one end, MOVE keeps the length; 5-minute steps within the day, at least 5 minutes long. */
  function dragTimes(kind, start, end, movedMinutes) {
    var delta = Math.round(movedMinutes / SNAP) * SNAP;
    if (kind === TOP) return [Math.max(0, Math.min(start + delta, end - SNAP)), end];
    if (kind === BOTTOM) return [start, Math.min(LAST_MINUTE, Math.max(end + delta, start + SNAP))];
    var length = end - start, moved = Math.max(0, Math.min(start + delta, LAST_MINUTE - length));
    return [moved, moved + length];
  }

  /**
   * Drag the top or bottom edge to change the start or the end; press and hold, then move up or down, to move the event.
   * A short press still opens the editor. Works with a mouse, a pen and a finger.
   */
  function attachDrag(el, b) {
    var kind = NONE, pointer = null, touch = false, downY = 0, downX = 0, downAt = 0, lastY = 0;
    var start = b.start, end = b.end, timer = 0, frame = 0, swallowClick = false;
    function layerTop() { return el.parentNode.getBoundingClientRect().top; }
    function grip() { return touch ? 12 : 7; }
    function edgeAt(y) { var r = el.getBoundingClientRect(); return y - r.top <= grip() ? TOP : r.bottom - y <= grip() ? BOTTOM : NONE; }
    function beginMove() { clearTimeout(timer); kind = MOVE; el.classList.add('dragging'); document.body.style.cursor = 'move'; }
    function follow() {
      var times = dragTimes(kind, b.start, b.end, (lastY - layerTop() - downY) * 60 / HOUR);
      start = times[0]; end = times[1];
      showBlock(el, b.e, start, end, b.open && kind !== BOTTOM);
    }
    function scroller() {
      var box = el.closest('.timeline-frame');
      return box && box.scrollHeight > box.clientHeight + 1 ? box : null;
    }
    function scrollLoop() {
      // Scrolls the hours while a dragged event is near the top or bottom of the visible part (ScrollWhileDragging).
      frame = 0;
      if (kind !== TOP && kind !== BOTTOM && kind !== MOVE) return;
      var box = scroller(), inner = !!box;
      var top = inner ? box.getBoundingClientRect().top : 0, bottom = inner ? box.getBoundingClientRect().bottom : innerHeight;
      var step = lastY < top + 32 ? -8 : lastY > bottom - 32 ? 8 : 0;
      if (step) {
        if (inner) box.scrollTop += step; else window.scrollBy(0, step);
        follow();
      }
      frame = requestAnimationFrame(scrollLoop);
    }
    function swallow() {
      // The click that follows a drag (or a press that moved away) does not open the editor.
      swallowClick = true;
      setTimeout(function () { swallowClick = false; }, 600);
    }
    function finish(commit) {
      clearTimeout(timer);
      cancelAnimationFrame(frame); frame = 0;
      var finished = kind;
      kind = NONE; pointer = null;
      state.dragging = false;
      el.classList.remove('dragging', 'resizing');
      document.body.style.cursor = '';
      if (finished === PAN) swallow();
      if (finished === NONE || finished === WAITING || finished === PAN) { if (state.renderLater) render(); return; }
      swallow();
      if (commit && (start !== b.start || end !== b.end)) {
        var open = b.open && finished !== BOTTOM;
        state.renderLater = false;
        put(copy(b.e, { Time: clock(start), EndTime: open ? b.e.EndTime : clock(end) }));
        return;
      }
      showBlock(el, b.e, b.start, b.end, b.open);
      if (state.renderLater) render();
    }
    el.addEventListener('pointerdown', function (ev) {
      if (pointer !== null || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
      touch = ev.pointerType === 'touch';
      pointer = ev.pointerId;
      downY = ev.clientY - layerTop(); downX = ev.clientX; lastY = ev.clientY; downAt = Date.now();
      start = b.start; end = b.end;
      kind = edgeAt(ev.clientY) || WAITING;
      state.dragging = true;
      if (kind === WAITING) timer = setTimeout(function () { if (kind === WAITING) beginMove(); }, HOLD_MS);
      else { el.classList.add('resizing'); document.body.style.cursor = 'ns-resize'; }
      if (!touch) { try { el.setPointerCapture(pointer); } catch (e) { } }
      if (kind !== WAITING && !frame) frame = requestAnimationFrame(scrollLoop);
    });
    el.addEventListener('pointermove', function (ev) {
      if (pointer === null) { if (ev.pointerType === 'mouse') el.style.cursor = edgeAt(ev.clientY) ? 'ns-resize' : ''; return; }
      if (ev.pointerId !== pointer) return;
      if (kind === PAN) {
        var box = scroller(), dy = lastY - ev.clientY;
        if (box) box.scrollTop += dy; else window.scrollBy(0, dy);
        lastY = ev.clientY;
        return;
      }
      lastY = ev.clientY;
      if (kind === WAITING) {
        // The timer can be late while the pointer already moves, so the time held decides.
        if (Date.now() - downAt >= HOLD_MS) beginMove();
        else {
          // Moving clearly before the press is held long enough is not a move (a finger then scrolls the page).
          if (Math.abs(ev.clientY - layerTop() - downY) > WOBBLE || Math.abs(ev.clientX - downX) > WOBBLE) {
            clearTimeout(timer);
            if (touch) kind = PAN; // blocks take every touch (touch-action: none), so a swipe on one scrolls here
            else { kind = NONE; finish(false); swallow(); }
          }
          return;
        }
      }
      if (!frame) frame = requestAnimationFrame(scrollLoop);
      follow();
    });
    el.addEventListener('pointerup', function (ev) {
      if (ev.pointerId !== pointer) return;
      lastY = ev.clientY;
      if (kind === WAITING && Date.now() - downAt >= HOLD_MS) { kind = MOVE; follow(); } // held, then let go before the timer came
      if (kind === MOVE || kind === TOP || kind === BOTTOM) { finish(true); return; }
      finish(false); // a short press: the click opens the editor
    });
    el.addEventListener('pointercancel', function (ev) { if (ev.pointerId === pointer) finish(false); });
    el.addEventListener('contextmenu', function (ev) { if (kind !== NONE || swallowClick) ev.preventDefault(); });
    el.addEventListener('mouseleave', function () { if (pointer === null) el.style.cursor = ''; });
    el.addEventListener('click', function (ev) {
      if (swallowClick) { ev.preventDefault(); swallowClick = false; return; }
      edit(b.e, true, b.e.Date);
    });
    el.addEventListener('keydown', function (ev) {
      // Keyboard: Alt + ↑/↓ moves the event by 5 minutes, Shift + Alt + ↑/↓ changes the end.
      if (!ev.altKey || (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown')) return;
      ev.preventDefault();
      var times = dragTimes(ev.shiftKey ? BOTTOM : MOVE, b.start, b.end, ev.key === 'ArrowUp' ? -SNAP : SNAP);
      if (times[0] === b.start && times[1] === b.end) return;
      state.focusEvent = b.e.Id;
      put(copy(b.e, { Time: clock(times[0]), EndTime: b.open && !ev.shiftKey ? b.e.EndTime : clock(times[1]) }));
    });
    el.setAttribute('data-id', b.e.Id);
  }

  function accountView() {
    var parts = PHONE ? header('設定', 'Google 連携と表示', null) : header('Google 連携', 'パソコンの Dayledge と同じデータを使う', null);
    var pending = state.edits !== state.uploaded;
    parts.push(h('div', { class: 'card account' },
      h('h2', { text: '連携しているアカウント' }),
      h('dl', null,
        h('dt', { text: 'アカウント' }), h('dd', { text: state.account.email || '（メールアドレスを取得できませんでした）' }),
        h('dt', { text: '同期' }), h('dd', { id: 'account-status', text: statusText() || '—' }),
        h('dt', { text: '項目' }), h('dd', { text: entries().length + ' 件' })),
      h('div', { class: 'actions' },
        btn('今すぐ同期', sync, 'primary', { disabled: state.status === 'busy' || state.status === 'login' }),
        btn('ログアウト', signOut, pending ? 'danger' : ''))));
    parts.push(h('div', { class: 'card account' },
      h('h2', { text: 'パソコンの Dayledge との連携' }),
      h('p', { text: 'パソコンの Dayledge で「Google 連携」に同じ Google アカウントを登録していれば、ここにも同じ予定と To Do が表示されます。' }),
      h('p', { text: 'ここでの変更はすぐに Google に保存され、パソコン側では次の同期（自動、または「今すぐ同期」）で反映されます。パソコンでの変更は、このページを開いている間は 1 分ごとに読み込みます。' }),
      h('p', { text: 'データは Google ドライブの、Dayledge だけが使う隠しフォルダに保存されます。ほかのファイル・メール・カレンダーは見えません。' }),
      h('p', { text: 'ログインは、ログアウトするまでこのブラウザーに保存されます（使わない期間が 6 か月続くと切れます）。共用のパソコンでは、使い終わったらログアウトしてください。' }),
      h('p', { style: 'margin:0', text: 'タスクバー表示と通知領域のアイコンは、パソコンの Dayledge だけの機能です。' })));
    var views = h('div', { class: 'filters', role: 'group', 'aria-label': '表示' });
    [['auto', '自動'], ['phone', 'スマホ用'], ['pc', 'パソコン用']].forEach(function (v) {
      views.appendChild(btn(v[1], function () { setView(v[0]); }, VIEW === v[0] ? 'on' : '', { 'aria-pressed': String(VIEW === v[0]) }));
    });
    parts.push(h('div', { class: 'card account' },
      h('h2', { text: '表示' }),
      h('p', { text: 'この端末は' + (DETECTED_PHONE ? 'スマホ' : 'パソコン・タブレット') + 'と判定しました。いまは' + (PHONE ? 'スマホ用' : 'パソコン用') + 'の画面です。' }),
      views,
      h('p', { style: 'margin:10px 0 0;font-size:12px', text: '自動：スマホではスマホ用、パソコンとタブレットではパソコン用の画面にします。この設定はこのブラウザーだけに保存されます。' }),
      h('p', { style: 'margin:6px 0 0;font-size:12px', text: 'Dayledge Web ' + VERSION })));
    return parts;
  }

  // ---------- Editor ----------
  function edit(existing, isEvent, date, start, end) {
    var dialog = h('dialog', { 'aria-labelledby': 'editor-title' });
    var form = h('form', { class: 'editor', method: 'dialog', novalidate: true });
    dialog.appendChild(form);
    // On a phone, opening an existing item focuses the heading, so the keyboard does not cover the sheet.
    form.appendChild(h('h2', { id: 'editor-title', text: (isEvent ? '予定' : 'To Do') + (existing ? 'を編集' : 'を追加'),
      tabindex: PHONE && existing ? '-1' : null, autofocus: PHONE && !!existing }));

    function field(label, control, id) {
      if (id) control.id = id;
      return h('div', { class: 'field' }, h('label', { for: id, text: label }), control);
    }
    var title = h('input', { type: 'text', maxlength: '120', autocomplete: 'off', value: existing ? existing.Title : '' });
    form.appendChild(field('タイトル', title, 'f-title'));

    var dateValue = isEvent ? (date || today()) : (date || '');
    var dateInput = h('input', { type: 'date', value: dateValue, min: '0001-01-01', max: '9999-12-31' });
    dateInput.id = 'f-date';
    var dateRow = h('div', { class: 'inline' }, dateInput);
    if (!isEvent) dateRow.appendChild(btn('期限なし', function () { dateInput.value = ''; }));
    form.appendChild(h('div', { class: 'field' }, h('label', { for: 'f-date', text: isEvent ? '日付' : '期限（省略可）' }), dateRow));

    var startInput, allDay, endInput, lengthSelect, calendarOnly = !!(existing && existing.NotInSchedule), priority = existing ? existing.Priority : 0;
    if (isEvent) {
      var startValue = existing ? existing.Time || '' : start || '';
      var endValue = existing ? existing.EndTime || '' : end || '';
      startInput = h('input', { type: 'time', value: startValue || '09:00', step: '60' });
      startInput.id = 'f-start';
      allDay = h('input', { type: 'checkbox', id: 'f-allday', checked: !startValue });
      form.appendChild(h('div', { class: 'field' }, h('label', { for: 'f-start', text: '開始時刻' }),
        h('div', { class: 'inline' }, startInput, h('label', { class: 'inline', for: 'f-allday' }, allDay, '終日'))));
      endInput = h('input', { type: 'time', value: endValue, step: '60' });
      endInput.id = 'f-end';
      lengthSelect = h('select', { id: 'f-length', 'aria-label': '所要時間' });
      var endPanel = h('div', null,
        h('div', { class: 'field' }, h('label', { for: 'f-end', text: '終了時刻（省略可）' }),
          h('div', { class: 'inline' }, endInput, btn('なし', function () { endInput.value = ''; syncLength(); }))),
        h('div', { class: 'field' }, h('label', { for: 'f-length', text: '所要時間' }), lengthSelect));
      form.appendChild(endPanel);
      var lengths = [15, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480];
      var syncLength = function () {
        var length = durationOf(startInput.value, endInput.value);
        lengthSelect.textContent = '';
        lengthSelect.appendChild(h('option', { value: '', text: 'なし' }));
        var options = lengths.slice();
        if (length && options.indexOf(length) < 0) { options.push(length); options.sort(function (a, b) { return a - b; }); }
        options.forEach(function (m) { lengthSelect.appendChild(h('option', { value: String(m), text: lengthText(m) })); });
        lengthSelect.value = length ? String(length) : '';
      };
      var showTimes = function () {
        startInput.disabled = allDay.checked;
        endPanel.hidden = allDay.checked;
      };
      var keptLength = durationOf(startInput.value, endInput.value);
      startInput.addEventListener('change', function () {
        if (keptLength && startInput.value) endInput.value = endAfter(startInput.value, keptLength); // the end moves with the start
        keptLength = durationOf(startInput.value, endInput.value);
        syncLength();
      });
      endInput.addEventListener('change', function () { keptLength = durationOf(startInput.value, endInput.value); syncLength(); });
      lengthSelect.addEventListener('change', function () {
        endInput.value = lengthSelect.value ? endAfter(startInput.value, +lengthSelect.value) : '';
        keptLength = durationOf(startInput.value, endInput.value);
        syncLength();
      });
      allDay.addEventListener('change', showTimes);
      syncLength();
      showTimes();
      form.appendChild(choices('スケジュール', ['スケジュールにも入れる', 'カレンダーだけ'], calendarOnly ? 1 : 0, function (i) { calendarOnly = i === 1; }));
    } else {
      form.appendChild(choices('重要度', ['高', '通常', '低'], priority > 0 ? 0 : priority < 0 ? 2 : 1, function (i) { priority = [1, 0, -1][i]; }));
    }
    var notes = h('textarea', { maxlength: '2000' });
    notes.value = existing && existing.Notes ? existing.Notes : '';
    form.appendChild(field('メモ（省略可）', notes, 'f-notes'));
    var error = h('div', { class: 'error', role: 'alert' });
    form.appendChild(error);
    title.addEventListener('input', function () { error.textContent = ''; });

    var foot = h('div', { class: 'foot' });
    if (existing) foot.appendChild(btn('削除', function () {
      if (!confirm('「' + existing.Title + '」を削除しますか？')) return;
      remove(existing.Id);
      dialog.close();
    }, 'danger'));
    foot.appendChild(h('span', { class: 'spacer' }));
    foot.appendChild(btn('キャンセル', function () { dialog.close(); }));
    foot.appendChild(h('button', { type: 'submit', class: 'btn primary', text: '保存' }));
    form.appendChild(foot);

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var name = title.value.trim();
      if (!name) { error.textContent = 'タイトルを入力してください。'; title.focus(); return; }
      var day = dateInput.value || null;
      if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) { error.textContent = '日付を正しく入力してください。'; return; }
      if (isEvent && !day) { error.textContent = '日付を選んでください。'; dateInput.focus(); return; }
      var time = isEvent && !allDay.checked ? startInput.value : '';
      if (isEvent && !allDay.checked && minutes(time) === null) { error.textContent = '開始時刻を入力してください。'; startInput.focus(); return; }
      var endText = isEvent && time ? endInput.value : '';
      if (endText && minutes(endText) <= minutes(time)) { error.textContent = '終了時刻は、開始時刻より後にしてください。'; return; }
      put({
        Id: existing ? existing.Id : S.newId(), Title: name, Notes: notes.value.trim(), Date: day,
        Time: time, EndTime: endText || null, NotInSchedule: isEvent && calendarOnly,
        IsEvent: isEvent, Done: !!(existing && existing.Done), Priority: isEvent ? 0 : priority
      });
      dialog.close();
    });
    dialog.addEventListener('close', function () { dialog.remove(); });
    document.body.appendChild(dialog);
    dialog.showModal();
    // On a phone the keyboard only opens by itself for a new item.
    if (!PHONE || !existing) { title.focus(); title.select(); }
  }

  function choices(caption, options, selected, change) {
    var row = h('div', { class: 'choices', role: 'radiogroup', 'aria-label': caption });
    var buttons = options.map(function (label, i) {
      return btn(label, function () { choose(i); }, '', { role: 'radio' });
    });
    function choose(i) {
      buttons.forEach(function (b, j) { b.classList.toggle('on', i === j); b.setAttribute('aria-checked', String(i === j)); });
      change(i);
    }
    buttons.forEach(function (b) { row.appendChild(b); });
    choose(selected);
    return h('div', { class: 'field' }, h('span', { class: 'cap', text: caption }), row);
  }

  // ---------- Sign-in screen ----------
  function signInView() {
    var last = null;
    try { last = localStorage.getItem('dayledge-web-last'); } catch (e) { }
    var g = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    g.setAttribute('viewBox', '0 0 48 48');
    g.setAttribute('aria-hidden', 'true');
    g.innerHTML = '<path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.9 6.2C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.5 5.8c4.4-4 6.8-10 6.8-17.2z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.2C.9 16.6 0 20.2 0 24s.9 7.4 2.6 10.8l7.9-6.2z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.2C6.6 42.6 14.6 48 24 48z"/>';
    return h('div', { class: 'signin' }, h('main', { class: 'signin-card' },
      h('img', { src: 'icon.svg', alt: 'Dayledge' }),
      h('h1', { text: 'Dayledge Web' }),
      h('p', { text: 'パソコンの Dayledge と同じ Google アカウントでログインすると、同じ予定と To Do をブラウザーで見たり編集したりできます。' }),
      state.restoring ? h('p', { style: 'margin:0', text: 'ログインを確認しています…' }) :
        h('button', { type: 'button', class: 'gbtn', disabled: state.signingIn, onclick: function () { signIn(last); } },
          g, state.signingIn ? 'Google に移動しています…' : 'Google でログイン'),
      last && !state.restoring ? h('p', { style: 'margin:10px 0 0;font-size:12px', text: '前回：' + last }) : null,
      state.signInError ? h('p', { class: 'error', role: 'alert', text: state.signInError }) : null,
      h('p', { class: 'fine' },
        'Dayledge が使うのは、Google ドライブの中の Dayledge 専用の隠しフォルダだけです。ほかのファイル・メール・カレンダーは見えません。',
        h('br'), 'ログインは、ログアウトするまでこのブラウザーに保存されます。共用のパソコンでは、使い終わったらログアウトしてください。',
        h('br'), h('a', { href: '?demo', text: 'ログインせずにデモを見る' }))));
  }

  // ---------- Start ----------
  setInterval(function () {
    if (!state.account) return;
    if (!document.hidden && state.status !== 'login' && !syncing) sync();
    if (state.page === 'schedule' || state.page === 'today') render(); // moves the "now" line
  }, 60000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && state.account && state.status !== 'login' && (!state.syncedAt || Date.now() - state.syncedAt > 15000)) sync();
  });
  window.addEventListener('beforeunload', function (e) {
    if (state.account && !DEMO && state.edits !== state.uploaded && state.status === 'login') { e.preventDefault(); e.returnValue = ''; }
  });
  var initial = location.hash.slice(1);
  if (PAGES.some(function (p) { return p[0] === initial; })) state.page = initial;
  if (DEMO) { render(); startDemo(); }
  else restore();
})();
