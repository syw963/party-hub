// 게임 화면(카트 · 페인트볼)에 붙는 허브 연결. 게임 서버가 /hub.js로 이 파일 앞에 HUB_CFG를 붙여서 보내 줌 (허브 없이 켜면 window.HUB = null).
//  - 허브에서 넘어올 때 주소 뒤(#hub=표&name=닉네임)에 실려 온 로그인 표와 닉네임을 이 게임 주소의 저장소에 넣어 둠
//  - 허브와 연결해 두고, 메인 화면이 다른 게임을 고르면 그 게임으로 넘어감
//  - 게임 메인 화면(/host)에는 '게임 고르기' · '연결 상태' 버튼을 붙임
//  - 폰이 게임 서버와 잇는 길 PartyLink (위치처럼 자주 가는 것은 늦은 것을 건너뜀, 서버 쪽은 link/server.js)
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
  // ---------- 빠른 길 (폰 → 게임 서버) ----------
  // var L = PartyLink.open(url) : 웹소켓과 똑같이 씀 (onopen · onmessage · onclose · send · close · readyState · bufferedAmount).
  //   L.send(글) = 빠지면 안 되는 것(웹소켓) · L.fast(글) = 위치 · 스틱처럼 새것이 오면 옛것은 쓸모없는 것(늦은 것은 건너뜀, 못 보냈으면 false)
  // 서버가 빠른 길을 모르거나(link/server.js 없음) 안 열리면 저절로 웹소켓으로. 자세한 것은 link/server.js 맨 위
  var DEAD_MS = 1500, STUCK_MS = 300, ACK_MS = 90, MARK = '\u0002';
  var now = function () { return performance.now(); };
  // 연결 상태 재기: 5초마다 허브로 보내면 큰 화면의 '연결 상태'에 보이고 허브 폴더 data/에 적힘 (누가 끊겼는지, 전파 때문인지 폰이 느린 건지 나중에 보려고)
  var NET = { link: null, gap: 0, n: 0, last: 0, step: 0, frames: 0, slow: 0, prev: 0, from: 0, cut: 0 };
  function netFrame(t) { if (NET.prev && t - NET.prev > NET.slow) NET.slow = t - NET.prev; NET.prev = t; NET.frames++; if (NET.link) requestAnimationFrame(netFrame); }
  function netStart(S) { var had = !!NET.link, was = NET.last; NET.link = S; netZero(); if (had && was && !document.hidden) netLate(now() - was); if (!had) { NET.prev = 0; requestAnimationFrame(netFrame); } }
  function netZero() { NET.gap = NET.n = NET.last = NET.step = NET.frames = NET.slow = 0; NET.from = now(); }
  function netLate(g) { var t = now(); if (g > NET.gap) NET.gap = g; if (g > 150) { if (t - NET.cut > 400) NET.n++; NET.cut = t; } } // 와야 할 때보다 이만큼 늦음 (한 번 끊긴 것을 두 번 세지 않게)
  document.addEventListener('visibilitychange', function () { netZero(); NET.prev = 0; if (NET.link) NET.link.woke(); }); // (화면을 껐다 켠 동안은 끊긴 걸로 안 침)
  setInterval(function () {
    var L = NET.link, sec = (now() - NET.from) / 1000; if (!L || L.readyState !== 1 || document.hidden || sec < 1) return;
    sendHub({ t: 'net', p: L.path, r: L.rtt, g: Math.round(NET.gap), n: NET.n, f: Math.round(NET.frames / sec), s: Math.round(NET.slow) });
    NET.gap = NET.n = NET.frames = NET.slow = 0; NET.from = now(); // (last는 그대로: 다음 5초에 걸친 끊김도 재려고)
  }, 5000);
  function openLink(url) {
    var ws = new WebSocket(url), can = false, seq = 0, got = 0, ack = 0, ackAt = 0, headAt = 0, lastUp = -1e9, slowAt = 0, pc = null, dc = null, open = false, seen = 0, stuck = 0, id = 0, tries = 0, pingAt = 0, pings = 0, askAt = 0, wait = 0, timer = 0, wsAt = 0, wsFrom = 0, deaf = 0;
    var S = {
      onopen: null, onmessage: null, onclose: null, onerror: null, rtt: null,
      send: function (x) { ws.send(x); },
      close: function (a, b) { stop(); ws.close(a, b); },
      woke: function () { askAt = 0; },
      fast: function (x) {
        if (ws.readyState !== 1) return false;
        var t = now();
        if (can) {
          var h = (++seq) + ',' + got + '|' + x, sent = false;
          // 조용함: 온 것이 1.5초 없거나(mute), 서버의 소식은 오는데 서버가 내 것만 못 받고 있음(deaf, 한 번 그러면 3초 동안)
          var mute = t - seen > DEAD_MS; if (seq - ack > 8 && t - ackAt > 500 && t - headAt < STUCK_MS) deaf = t + 3000; var quiet = mute || t < deaf;
          if (dc && open) { // (조용하면 둘 다로: 먼저 살아난 쪽으로 이어지고, 겹친 것은 서버가 번호를 보고 버림)
            // (0.9초 넘게 조용하면 0.22초에 하나만: 더 보내면 브라우저 안에서 줄이 막혀, 전파가 돌아와도 0.3초쯤 더 기다리게 됨. 무엇이든 오면 바로 제 속도로)
            if (t - seen > 900 && t - lastUp < 220) return false;
            if (!dc.bufferedAmount) { stuck = 0; try { dc.send(h); lastUp = t; sent = true; if (!quiet) return true; } catch (e) { /* 막 닫힘 → 웹소켓으로 */ } }
            else { if (!stuck) stuck = t; if (!quiet && t - stuck < STUCK_MS) return false; }
          }
          if (ws.bufferedAmount > 1024 || (mute && dc && t - wsAt > STUCK_MS && t - slowAt < STUCK_MS)) return sent; // (웹소켓도 조용하면 0.3초에 하나만)
          slowAt = t; ws.send(MARK + h); lastUp = t; return true;
        }
        if (ws.bufferedAmount > 4096) return false;
        ws.send(x); return true;
      }
    };
    Object.defineProperty(S, 'readyState', { get: function () { return ws.readyState; } });
    Object.defineProperty(S, 'bufferedAmount', { get: function () { return ws.bufferedAmount; } });
    Object.defineProperty(S, 'path', { get: function () { return !can ? 'old' : dc && open && now() - seen < DEAD_MS ? 'fast' : 'ws'; } });
    function give(x) { if (S.onmessage) S.onmessage({ data: x }); }
    // '번호,받은 번호|글' (받은 번호는 서버가 봄: 내가 못 받고 있으면 새로 안 쌓으려고)
    function take(x, viaWs) {
      var i = x.indexOf('|'), n = parseInt(x, 10); if (i < 0 || !(n > got)) return; // 더 새것이 이미 왔음
      got = n;
      var t = now(), a = parseInt(x.slice(x.indexOf(',') + 1), 10), g = NET.last && x.charAt(i - 1) !== '*' ? t - NET.last : 0; NET.last = t; // (별표: 서버가 쉬었다 보낸 것)
      headAt = t; if (a > ack) { ack = a; ackAt = t; }
      if (g) { if (NET.step) netLate(g - NET.step); NET.step = NET.step ? NET.step + (g - NET.step) * (g < NET.step ? 0.1 : 0.02) : g; } // (게임마다 보내는 간격이 다르니 평소 간격을 빼고 셈)
      if (viaWs && t - lastUp > ACK_MS) { lastUp = t; ws.send(MARK + '0,' + got + '|'); }
      give(x.slice(i + 1));
    }
    function stop() { can = false; clearInterval(timer); timer = 0; drop(); }
    function drop() { var p = pc; pc = null; dc = null; open = false; stuck = 0; if (p) try { p.close(); } catch (e) { /* 이미 닫힘 */ } }
    function fail(my) { if (my !== id || !pc) return; drop(); wait = now() + (tries ? Math.min(60000, 1500 * Math.pow(2, tries)) : 200); tries++; } // (잘 되던 길이면 바로, 자꾸 안 되면 3초 · 6초 · 12초… 쉬었다가)
    function dial() {
      var my = ++id, p; tries = Math.min(tries, 5);
      try { p = pc = new RTCPeerConnection({ iceServers: [] }); } catch (e) { pc = null; wait = 1e15; return; }
      var ch; try { ch = p.createDataChannel('fast', { ordered: false, maxRetransmits: 0 }); } catch (e) { return fail(my); }
      ch.onopen = function () { if (my !== id) return; dc = ch; open = true; seen = now(); pingAt = askAt = 0; };
      ch.onmessage = function (ev) {
        if (my !== id) return; seen = now(); tries = 0; var x = ev.data;
        if (x.charAt(0) === '!') { // 물음에 온 답 '!몇 번째,왕복,…,서버가 받은 번호'
          var a = x.split(','), k = parseInt(a[a.length - 1], 10); if (parseInt(x.slice(1), 10) === pings) S.rtt = Math.round(seen - pingAt);
          if (askAt && seen - askAt > 150) netLate(seen - askAt); askAt = 0; headAt = seen; if (k > ack) { ack = k; ackAt = seen; } return;
        }
        take(x, false);
      };
      ch.onclose = function () { fail(my); };
      p.createOffer().then(function (o) { return p.setLocalDescription(o).then(function () { if (my === id) sig({ t: 'rtc', id: my, type: 'offer', sdp: o.sdp }); }); }).catch(function () { fail(my); });
      setTimeout(function () { if (my === id && !open) fail(my); }, 7000);
    }
    function sig(m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }
    function beat() { // 0.25초마다: 살아 있는지 묻고, 끊겼으면 다시 이음
      var t = now();
      if (!pc) { if (rtc && t > wait) dial(); return; }
      if (!open) return;
      // 죽은 길이면 새로 이음: 6초 동안 조용하거나, 웹소켓은 1.2초 넘게 잘 오는데 빠른 길만 답이 없음 (전파가 끊긴 것이면 둘 다 조용함)
      if (!document.hidden && (t - seen > 6000 || (t - seen > 2000 && wsFrom > seen && t - wsFrom > 1200 && t - wsAt < 500))) return fail(id);
      // 조종기 게임은 서버에서 오는 것이 거의 없어서, 조용하면 더 자주 물음 (하나 빠졌다고 죽은 길로 보지 않게. askAt = 답을 못 받은 첫 물음 → 끊긴 시간을 재는 데 씀)
      if (t - pingAt > 1000 || t - seen > 400) { pingAt = t; if (!askAt) askAt = t; try { dc.send('?' + (++pings) + ',' + (S.rtt == null ? '' : S.rtt) + ',' + got); } catch (e) { /* 닫히는 중 */ } }
    }
    var rtc = false;
    ws.onopen = function (ev) { if (S.onopen) S.onopen(ev); };
    ws.onmessage = function (ev) {
      var x = ev.data; wsAt = now(); if (wsFrom < seen) wsFrom = wsAt; // (wsFrom: 빠른 길이 조용해진 뒤 웹소켓으로 처음 받은 때)
      if (typeof x === 'string') {
        if (x.charAt(0) === MARK) return take(x.slice(1), true);
        if (x.indexOf('{"t":"link"') === 0) {
          var m = JSON.parse(x); can = true; rtc = !!m.rtc && typeof RTCPeerConnection === 'function'; netStart(S);
          ws.send('{"t":"link","v":1}'); if (rtc) dial(); if (!timer) timer = setInterval(beat, 250); return;
        }
        if (x.indexOf('{"t":"rtc"') === 0) {
          var r = JSON.parse(x); if (r.id !== id || !pc) return;
          if (r.sdp) pc.setRemoteDescription({ type: r.type, sdp: r.sdp }).catch(function () { fail(r.id); });
          return;
        }
      }
      if (S.onmessage) S.onmessage(ev);
    };
    ws.onclose = function (ev) { stop(); if (S.onclose) S.onclose(ev); };
    ws.onerror = function (ev) { if (S.onerror) S.onerror(ev); };
    return S;
  }
  window.PartyLink = { open: openLink };

  var ws = null, retry = 0;
  function sendHub(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
  function connect() {
    try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.hostname + ':' + C.port + '/ws'); } catch (e) { return; }
    ws.onopen = function () { retry = 0; if (box) setTimeout(function () { sendHub({ t: 'netview', on: !!box }); }, 300); sendHub({ t: 'hi', role: isHost ? 'gh' : 'g', game: C.game, token: H.token, name: H.name }); };
    ws.onmessage = function (ev) {
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'net') return showNet(m.list);
      if (m.t === 'go' && m.game !== C.game && m.port) {
        var to = location.protocol + '//' + location.hostname + ':' + m.port + '/';
        location.href = isHost ? to + 'host' : to + '#hub=' + encodeURIComponent(H.token) + '&name=' + encodeURIComponent(H.name);
      }
    };
    ws.onclose = function () { retry = Math.min(retry + 1, 6); setTimeout(connect, 600 * retry); };
    ws.onerror = function () { try { ws.close(); } catch (e) { /* 무시 */ } };
  }
  connect();
  // 게임 메인 화면: '연결 상태'를 누르면 폰마다 최근 1분이 어땠는지 (다시 누르면 닫힘)
  var box = null;
  function el(tag, css, text) { var e = document.createElement(tag); e.style.cssText = css; if (text != null) e.textContent = text; return e; }
  function sec(ms) { return (ms / 1000).toFixed(ms < 995 ? 2 : 1) + '초'; }
  function showNet(list) {
    if (!box) return; box.textContent = '';
    box.appendChild(el('div', 'font-weight:800;margin-bottom:8px', '연결 상태 (최근 1분)'));
    if (!list.length) box.appendChild(el('div', 'color:#b9bccb', '경기를 시작하면 폰마다 보여요'));
    var WHY = { good: ['좋음', '#3ddc5b'], cut: ['신호가 끊김', '#ff6b6b'], slow: ['폰이 느림', '#ffc21a'] }, cut = 0;
    list.forEach(function (p) {
      var w = WHY[p.why] || WHY.good, r = el('div', 'display:flex;gap:10px;align-items:baseline;padding:5px 0;border-top:1px solid rgba(255,255,255,.12)'); if (p.why === 'cut') cut++;
      r.appendChild(el('b', 'flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis', p.name));
      r.appendChild(el('span', 'color:' + w[1] + ';font-weight:800', w[0]));
      r.appendChild(el('span', 'color:#b9bccb', '가장 길게 ' + sec(p.gap) + ' · 화면 ' + p.fps + '장' + (p.path === 'fast' ? '' : ' · 예비 길')));
      box.appendChild(r);
    });
    if (list.length > 2 && cut === list.length) box.appendChild(el('div', 'color:#ffc21a;margin-top:8px', '모두 끊겨요: 폰이 아니라 공유기나 이 컴퓨터 쪽 문제예요'));
  }
  if (isHost) {
    var add = function () {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = '← 게임 고르기';
      b.style.cssText = 'position:fixed;left:12px;top:12px;z-index:99999;padding:8px 14px;border-radius:999px;border:2px solid rgba(255,255,255,.25);background:rgba(20,21,28,.82);color:#fff;font:700 14px/1 system-ui,sans-serif;cursor:pointer';
      b.onclick = H.home;
      document.body.appendChild(b);
      var n = b.cloneNode(true); n.textContent = '연결 상태'; n.style.left = (12 + b.offsetWidth + 8) + 'px'; n.style.transition = 'opacity .3s'; // (아래에 두면 범퍼 · 동굴 제목을 가림)
      n.onclick = function () {
        if (box) { box.remove(); box = null; return sendHub({ t: 'netview', on: false }); }
        box = el('div', 'position:fixed;left:12px;top:56px;z-index:99999;width:min(420px,calc(100vw - 24px));padding:12px 14px;border-radius:14px;background:rgba(20,21,28,.94);color:#fff;font:14px/1.4 system-ui,sans-serif');
        document.body.appendChild(box); showNet([]); sendHub({ t: 'netview', on: true });
      };
      document.body.appendChild(n);
      // 마우스를 움직일 때만 보임 (경기 중에 큰 화면의 점수 · 산소를 가리지 않게)
      var hide = 0, show = function () { n.style.opacity = '.8'; n.style.pointerEvents = 'auto'; clearTimeout(hide); hide = setTimeout(function () { if (!box) { n.style.opacity = '0'; n.style.pointerEvents = 'none'; } }, 5000); };
      document.addEventListener('mousemove', show); n.addEventListener('click', show); show();
    };
    if (document.body) add(); else document.addEventListener('DOMContentLoaded', add);
  }
})();
