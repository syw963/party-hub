// 게임 화면(카트 · 페인트볼)에 붙는 허브 연결. 게임 서버가 /hub.js로 이 파일 앞에 HUB_CFG를 붙여서 보내 줌 (허브 없이 켜면 window.HUB = null).
//  - 허브에서 넘어올 때 주소 뒤(#hub=표&name=닉네임)에 실려 온 로그인 표와 닉네임을 이 게임 주소의 저장소에 넣어 둠
//  - 허브와 연결해 두고, 메인 화면이 다른 게임을 고르면 그 게임으로 넘어감
//  - 게임 메인 화면(/host)에는 '게임 고르기' 버튼을 붙임
(function () {
  'use strict';
  var C = window.HUB_CFG; if (!C) { window.HUB = null; return; }
  var ls = {
    get: function (k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 저장을 막아 둔 브라우저 */ } }
  };
  var isHost = location.pathname === '/host';
  if (location.hash.indexOf('hub=') >= 0) {
    var q = new URLSearchParams(location.hash.slice(1));
    ls.set('hub_token', q.get('hub') || '');
    if (q.get('name')) ls.set('hub_name', q.get('name'));
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* 무시 */ }
  }
  var base = location.protocol + '//' + location.hostname + ':' + C.port + '/';
  var H = window.HUB = {
    game: C.game, port: C.port, host: isHost, url: base,
    token: ls.get('hub_token'), name: ls.get('hub_name'),
    setName: function (n) { n = String(n || '').trim(); if (!n) return; H.name = n; ls.set('hub_name', n); sendHub({ t: 'name', name: n }); },
    home: function () { sendHub({ t: 'home' }); setTimeout(function () { location.href = base + 'host'; }, 120); }
  };
  var ws = null, retry = 0;
  function sendHub(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
  function connect() {
    try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.hostname + ':' + C.port + '/ws'); } catch (e) { return; }
    ws.onopen = function () { retry = 0; sendHub({ t: 'hi', role: isHost ? 'gh' : 'g', game: C.game, token: H.token, name: H.name }); };
    ws.onmessage = function (ev) {
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'go' && m.game !== C.game && m.port) {
        var to = location.protocol + '//' + location.hostname + ':' + m.port + '/';
        location.href = isHost ? to + 'host' : to + '#hub=' + encodeURIComponent(H.token) + '&name=' + encodeURIComponent(H.name);
      }
    };
    ws.onclose = function () { retry = Math.min(retry + 1, 6); setTimeout(connect, 600 * retry); };
    ws.onerror = function () { try { ws.close(); } catch (e) { /* 무시 */ } };
  }
  connect();
  if (isHost) {
    var add = function () {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = '← 게임 고르기';
      b.style.cssText = 'position:fixed;left:12px;top:12px;z-index:99999;padding:8px 14px;border-radius:999px;border:2px solid rgba(255,255,255,.25);background:rgba(20,21,28,.82);color:#fff;font:700 14px/1 system-ui,sans-serif;cursor:pointer';
      b.onclick = H.home;
      document.body.appendChild(b);
    };
    if (document.body) add(); else document.addEventListener('DOMContentLoaded', add);
  }
})();
