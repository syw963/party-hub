// 게임 화면(카트 · 페인트볼)에 붙는 허브 연결. 게임 서버가 /hub.js로 이 파일 앞에 HUB_CFG를 붙여서 보내 줌 (허브 없이 켜면 window.HUB = null).
//  - 허브에서 넘어올 때 주소 뒤(#hub=표&name=닉네임)에 실려 온 로그인 표와 닉네임을 이 게임 주소의 저장소에 넣어 둠
//  - 허브와 연결해 두고, 메인 화면이 다른 게임을 고르면 그 게임으로 넘어감
//  - 게임 메인 화면(/host)에는 '게임 고르기' · '음성 대화' · '연결 상태' 버튼을 붙임
//  - 큰 화면에서 음성 대화를 켜면 폰에 마이크 버튼을 붙임 (voice.js)
//  - 폰이 게임 서버와 잇는 길 PartyLink (위치처럼 자주 가는 것은 늦은 것을 건너뜀, 서버 쪽은 link/server.js)
(function () {
  'use strict';
  var C = window.HUB_CFG; if (!C) { window.HUB = null; return; }
  var ls = {
    get: function (k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 저장을 막아 둔 브라우저 */ } }
  };
  var isHost = location.pathname === '/host', OUT = !!C.out; // OUT: 다른 네트워크에서 문(out/gate.js)을 거쳐 온 폰. 이때는 허브와 게임이 모두 한 주소에 있음
  if (location.hash.indexOf('hub=') >= 0) {
    var q = new URLSearchParams(location.hash.slice(1));
    ls.set('hub_token', q.get('hub') || '');
    if (q.get('name')) ls.set('hub_name', q.get('name'));
    if (OUT && q.get('voice')) { // 음성 대화를 하려고 같은 와이파이의 주소(http)에서 옮겨 온 폰: 하던 게임의 내 열쇠 · 설정을 그대로 이어 씀 (voice.js의 fly)
      try { sessionStorage.setItem('party_voice', JSON.stringify({ how: q.get('voice') === 'room' ? 'room' : 'away', mic: true, ear: true, pass: q.get('pass') || '' })); if (/^http:\/\/(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.[\d.]+(:\d+)?$/.test(q.get('from') || '')) sessionStorage.setItem('party_from', q.get('from')); } catch (e) { /* 저장을 막아 둔 브라우저 */ }
      try { var kept = JSON.parse(q.get('keep') || '{}'); Object.keys(kept).forEach(function (k) { if (!/^hub_/.test(k)) ls.set(k, String(kept[k])); }); } catch (e) { /* 깨진 것 */ }
    }
    if (!OUT) try { if (q.has('talk')) { var tv = JSON.parse(q.get('talk') || 'null'); if (tv) sessionStorage.setItem('party_voice', JSON.stringify({ how: tv.how === 'room' ? 'room' : 'away', mic: false, ear: tv.ear !== false })); else sessionStorage.removeItem('party_voice'); } } catch (e) { /* 저장을 막아 둔 브라우저 */ }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* 무시 */ }
  }
  var base = location.protocol + '//' + location.hostname + ':' + C.port + '/';
  // 아이폰은 마이크를 켜고 끌 때 게임 소리(AudioContext)가 멎거나 작아진 채 남음 → voice.js가 다시 켤 수 있게 게임이 만든 것을 모아 둠
  if (!isHost && /iP(hone|ad|od)|Macintosh/.test(navigator.userAgent) && window.Proxy) ['AudioContext', 'webkitAudioContext'].forEach(function (k) {
    var A = window[k]; if (!A) return; window.PARTY_ACS = window.PARTY_ACS || [];
    try { window[k] = new Proxy(A, { construct: function (T, a) { var c = new (Function.prototype.bind.apply(T, [null].concat(Array.prototype.slice.call(a))))(); window.PARTY_ACS.push(c); return c; } }); } catch (e) { /* 그냥 둠 */ }
  });
  function listen() { try { return OUT ? '' : '&talk=' + encodeURIComponent(sessionStorage.getItem('party_voice') || ''); } catch (e) { return ''; } } // 듣기만 하는 폰: 같은 와이파이에서는 게임마다 주소가 달라서, 들고 가야 이어짐
  var H = window.HUB = {
    game: C.game, port: C.port, host: isHost, out: OUT, url: OUT ? location.origin + '/~go/hub' : base,
    token: ls.get('hub_token'), name: ls.get('hub_name'),
    setName: function (n) { n = String(n || '').trim(); if (!n) return; H.name = n; ls.set('hub_name', n); sendHub({ t: 'name', name: n }); },
    go: function (game, port) { // 다른 게임으로 (로그인 표와 닉네임을 주소 뒤에 실어서)
      var to = OUT ? location.origin + '/~go/' + game : location.protocol + '//' + location.hostname + ':' + port + '/';
      location.href = isHost ? to + 'host' : to + '#hub=' + encodeURIComponent(H.token) + '&name=' + encodeURIComponent(H.name) + listen();
    },
    home: function () { sendHub({ t: 'home' }); setTimeout(function () { location.href = base + 'host'; }, 120); }
  };
  // ---------- 빠른 길 (폰 → 게임 서버) ----------
  // var L = PartyLink.open(url) : 웹소켓과 똑같이 씀 (onopen · onmessage · onclose · send · close · readyState · bufferedAmount).
  //   L.send(글) = 빠지면 안 되는 것(웹소켓) · L.fast(글) = 위치 · 스틱처럼 새것이 오면 옛것은 쓸모없는 것(늦은 것은 건너뜀, 못 보냈으면 false)
  // 서버가 빠른 길을 모르거나(link/server.js 없음) 안 열리면 저절로 웹소켓으로. 자세한 것은 link/server.js 맨 위
  // 밖에서 온 폰(OUT)은 웹소켓이 인터넷을 멀리 돌아서, 확실한 소식도 곧장 가는 길('sure')과 웹소켓 둘 다로 보내고 먼저 온 것을 번호 순서대로 하나씩만 씀
  var DEAD_MS = 1500, STUCK_MS = 300, ACK_MS = 90, MARK = '\u0002', SURE = '\u0003';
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
    if (location.protocol === 'https:') url = url.replace(/^ws:/, 'wss:');
    if (OUT) url += (url.indexOf('?') < 0 ? '?' : '&') + 'at=' + C.game; // (문이 어느 게임으로 이을지. 폰에 탭이 둘이어도 안 섞이게)
    var sure = null, outN = 0, inN = 0, hold = {}; // (OUT일 때만 씀)
    var ws = new WebSocket(url), can = false, seq = 0, got = 0, ack = 0, ackAt = 0, headAt = 0, lastUp = -1e9, slowAt = 0, pc = null, dc = null, open = false, seen = 0, stuck = 0, id = 0, tries = 0, pingAt = 0, pings = 0, askAt = 0, wait = 0, timer = 0, wsAt = 0, wsFrom = 0, deaf = 0;
    var S = {
      onopen: null, onmessage: null, onclose: null, onerror: null, rtt: null,
      send: function (x) {
        if (!OUT || typeof x !== 'string') return ws.send(x);
        var s = (++outN) + '|' + x; ws.send(SURE + s);
        if (sure && sure.readyState === 'open' && s.length < 5000 && sure.bufferedAmount < 200000) try { sure.send(s); } catch (e) { /* 막 닫힘 */ }
      },
      close: function (a, b) { stop(); ws.close(a, b); },
      woke: function () { askAt = 0; wsAt = now(); },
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
    function takeSure(s) { // 두 길로 온 확실한 소식을 번호 순서대로 하나씩만
      var i = s.indexOf('|'), n = parseInt(s, 10); if (i < 0 || !(n > inN)) return;
      if (hold[n] === undefined) hold[n] = s.slice(i + 1);
      while (hold[inN + 1] !== undefined) { var x = hold[++inN]; delete hold[inN]; give(x); }
    }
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
    function drop() { var p = pc; pc = null; dc = sure = null; open = false; stuck = 0; if (p) try { p.close(); } catch (e) { /* 이미 닫힘 */ } }
    function fail(my) { if (my !== id || !pc) return; drop(); wait = now() + (tries ? Math.min(60000, 1500 * Math.pow(2, tries)) : 200); tries++; } // (잘 되던 길이면 바로, 자꾸 안 되면 3초 · 6초 · 12초… 쉬었다가)
    function dial() {
      var my = ++id, p; tries = Math.min(tries, 5);
      try { p = pc = new RTCPeerConnection({ iceServers: OUT ? [{ urls: C.stun || ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] : [] }); } catch (e) { pc = null; wait = 1e15; return; }
      var ch, su; try { ch = p.createDataChannel('fast', { ordered: false, maxRetransmits: 0 }); if (OUT) su = p.createDataChannel('sure'); } catch (e) { return fail(my); }
      if (su) { su.onopen = function () { if (my === id) sure = su; }; su.onclose = function () { if (sure === su) sure = null; }; su.onmessage = function (ev) { if (my === id) { seen = now(); takeSure(ev.data); } }; }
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
      // 밖에서는 내 바깥 주소(srflx)를 알아낸 뒤에 보냄: 집 공유기가 그 주소로 먼저 두드려 놔야 내가 두드린 것이 들어감. 0.9초 안에 모르면 그냥 보내고, 뒤늦게 알면 보탬
      var sent = !OUT, offer = function () { if (sent || my !== id) return; sent = true; sig({ t: 'rtc', id: my, type: 'offer', sdp: p.localDescription.sdp }); };
      if (OUT) p.onicecandidate = function (ev) {
        var c = ev.candidate && ev.candidate.candidate; if (!ev.candidate) return offer(); if (!c || c.indexOf(' srflx ') < 0 || my !== id) return;
        if (sent) sig({ t: 'rtc', id: my, type: 'cand', c: c }); else offer();
      };
      p.createOffer().then(function (o) { return p.setLocalDescription(o).then(function () { if (OUT) setTimeout(offer, 900); else if (my === id) sig({ t: 'rtc', id: my, type: 'offer', sdp: o.sdp }); }); }).catch(function () { fail(my); });
      setTimeout(function () { if (my === id && !open) fail(my); }, OUT ? 15000 : 7000);
    }
    function sig(m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }
    function beat() { // 0.25초마다: 살아 있는지 묻고, 끊겼으면 다시 이음
      var t = now();
      // 밖에서: LTE에서 와이파이로 바뀌면 웹소켓이 끊긴 줄도 모르고 멈춰 있는 폰이 있음 → 5초마다 오던 것이 15초 없으면 새로 이음 (곧장 가는 길이 살아 있으면 그대로 둠)
      if (OUT && !open && !document.hidden && t - wsAt > 15000) { stop(); ws.onclose = null; try { ws.close(); } catch (e) { /* 무시 */ } if (S.onclose) S.onclose({ code: 1006 }); return; }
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
        if (x.charAt(0) === SURE) return takeSure(x.slice(1));
        if (x.indexOf('{"t":"link"') === 0) {
          var m = JSON.parse(x); can = true; rtc = !!m.rtc && typeof RTCPeerConnection === 'function'; netStart(S);
          ws.send('{"t":"link","v":1}'); if (rtc) dial(); if (!timer) timer = setInterval(beat, 250); return;
        }
        if (x.indexOf('{"t":"rtc"') === 0) {
          var r = JSON.parse(x); if (r.id !== id || !pc) return;
          if (r.sdp) pc.setRemoteDescription({ type: r.type, sdp: r.sdp }).catch(function () { fail(r.id); });
          if (r.cand) pc.addIceCandidate({ candidate: r.cand, sdpMid: '0', sdpMLineIndex: 0 }).catch(function () { /* 하나쯤은 없어도 됨 */ });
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

  var ws = null, retry = 0, downAt = 0, lost = null, hubAt = 0;
  if (OUT) { // (게임 쪽과 같은 까닭으로, 허브와의 연결도 15초 조용하면 새로 이음)
    setInterval(function () { if (!ws || ws.readyState !== 1 || document.hidden || now() - hubAt < 15000) return; var f = ws.onclose; ws.onclose = null; ws.close(); f(); }, 1000);
    document.addEventListener('visibilitychange', function () { hubAt = now(); });
  }
  function sendHub(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
  function connect() {
    try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + (OUT ? location.host + '/~hub/ws' : location.hostname + ':' + C.port + '/ws')); } catch (e) { return; }
    ws.onopen = function () { hubAt = now(); retry = 0; clearTimeout(downAt); downAt = 0; if (lost) { lost.remove(); lost = null; } if (box) setTimeout(function () { sendHub({ t: 'netview', on: !!box }); }, 300); sendHub({ t: 'hi', role: isHost ? 'gh' : 'g', game: C.game, token: H.token, name: H.name }); if (V) V.hello(); if (talkBox) sendHub({ t: 'v', do: 'view', on: true }); };
    ws.onmessage = function (ev) {
      hubAt = now(); var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'net') return showNet(m.list);
      if (m.t === 'out') return showOut(m);
      if (m.t === 'v') return isHost ? showTalk(m) : toVoice(m);
      if (m.t === 'go' && m.game !== C.game && m.port) H.go(m.game, m.port);
    };
    ws.onclose = function () { retry = Math.min(retry + 1, 6); setTimeout(connect, 600 * retry); if (OUT && !downAt) downAt = setTimeout(sayLost, 12000); };
    ws.onerror = function () { try { ws.close(); } catch (e) { /* 무시 */ } };
  }
  function sayLost() { // 밖에서 온 폰: 바깥 주소가 바뀌었으면 아무리 기다려도 안 이어짐 → 알려 줌
    lost = el('div', 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;width:max-content;max-width:calc(100vw - 32px);box-sizing:border-box;padding:12px 16px;border-radius:14px;background:rgba(20,21,28,.96);color:#fff;font:700 15px/1.45 system-ui,sans-serif;text-align:center;pointer-events:none', '계속 안 이어지면 새 QR이나 새 링크로 다시 들어와 주세요'); document.body.appendChild(lost);
    var from = ''; try { from = sessionStorage.getItem('party_from') || ''; } catch (e) { /* 저장을 막아 둔 브라우저 */ } if (!from) return; // 음성 대화를 하려고 같은 와이파이에서 옮겨 왔던 폰: 원래 주소로 (거기 남아 있는 열쇠로 같은 사람이 됨)
    lost.textContent = '바깥 주소가 끊겼어요'; var b = el('button', 'display:block;margin:8px auto 0;padding:10px 16px;border:0;border-radius:10px;background:#ff3d8b;color:#fff;font:700 15px/1 system-ui,sans-serif;pointer-events:auto', '와이파이로 돌아가기'); b.type = 'button'; b.onclick = function () { location.href = from; }; ['touchstart', 'touchend', 'pointerdown', 'pointerup', 'click'].forEach(function (k) { b.addEventListener(k, function (ev) { ev.stopPropagation(); }, { passive: true }); }); lost.appendChild(b);
  }
  // 음성 대화(폰): 큰 화면에서 켰을 때만 voice.js를 불러옴
  var V = null, vq = [];
  function toVoice(m) {
    if (V) return V.take(m); if (!vq.length && !(m.do === 'state' && m.on)) { if (m.do === 'state') try { sessionStorage.removeItem('party_voice'); } catch (e) { /* 저장을 막아 둔 브라우저 */ } return; } // (꺼졌으면, 나중에 다시 켰을 때 저절로 마이크가 켜지지 않게)
    if (vq.push(m) > 1) return; var s = document.createElement('script'); s.src = OUT ? '/~hub/voice.js' : base + 'voice.js';
    s.onload = function () { if (!window.PartyVoice) return; V = window.PartyVoice({ send: sendHub, out: OUT, game: C.game, stun: C.stun, token: function () { return H.token; }, name: function () { return H.name; } }); vq.splice(0).forEach(V.take); };
    s.onerror = function () { s.remove(); setTimeout(function () { var l = vq[vq.length - 1]; vq = []; toVoice(l); }, 3000); }; (document.head || document.documentElement).appendChild(s);
  }
  connect();
  // 게임 메인 화면: '연결 상태'를 누르면 폰마다 최근 1분이 어땠는지 (다시 누르면 닫힘)
  var box = null;
  function el(tag, css, text) { var e = document.createElement(tag); e.style.cssText = css; if (text != null) e.textContent = text; return e; }
  function sec(ms) { return (ms / 1000).toFixed(ms < 995 ? 2 : 1) + '초'; }
  function showNet(list) {
    if (!box) return; box.textContent = ''; box.style.width = 'min(' + (list.some(function (p) { return p.out; }) ? 560 : 420) + 'px,calc(100vw - 24px))'; // (밖에서 온 폰은 줄이 길어서)
    box.appendChild(el('div', 'font-weight:800;margin-bottom:8px', '연결 상태 (최근 1분)'));
    if (!list.length) box.appendChild(el('div', 'color:#b9bccb', '경기를 시작하면 폰마다 보여요'));
    var WHY = { good: ['좋음', '#3ddc5b'], cut: ['신호가 끊김', '#ff6b6b'], slow: ['폰이 느림', '#ffc21a'] }, cut = 0;
    list.forEach(function (p) {
      var w = WHY[p.why] || WHY.good, r = el('div', 'display:flex;gap:10px;align-items:baseline;padding:5px 0;border-top:1px solid rgba(255,255,255,.12)'); if (p.why === 'cut') cut++;
      r.appendChild(el('b', 'flex:1;min-width:4em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis', p.name));
      r.appendChild(el('span', 'color:' + w[1] + ';font-weight:800', w[0]));
      r.appendChild(el('span', 'color:#b9bccb', '가장 길게 ' + sec(p.gap) + ' · 화면 ' + p.fps + '장' + (p.out ? (p.path === 'fast' ? ' · 밖에서 곧장' : ' · 먼 길로 와서 느려요') : p.path === 'fast' ? '' : ' · 예비 길')));
      box.appendChild(r);
    });
    if (list.some(function (p) { return p.out && p.path !== 'fast'; })) box.appendChild(el('div', 'color:#b9bccb;margin-top:8px', '먼 길로 오는 폰은 공유기 설정에서 UPnP를 켜면 빨라질 수 있어요'));
    if (list.length > 2 && cut === list.length) box.appendChild(el('div', 'color:#ffc21a;margin-top:8px', '모두 끊겨요: 폰이 아니라 공유기나 이 컴퓨터 쪽 문제예요'));
  }
  // 다른 네트워크에서 들어오는 QR (허브 큰 화면에서 켰을 때만 버튼이 보임)
  var outBtn = null, outBox = null, out = null, lastLink = '';
  function showOut(m) {
    out = m.st === 'on' ? m : null; if (outBtn) outBtn.style.display = out ? '' : 'none';
    if (out) { if (lastLink && lastLink !== m.link && !outBox && outBtn) outBtn.onclick(); lastLink = m.link; } // (하던 중에 주소가 바뀌면 밖에서 온 폰이 모두 끊기니 새 QR을 바로 띄움)
    if (!outBox) return; if (!out) { outBox.remove(); outBox = null; return; }
    outBox.textContent = ''; outBox.appendChild(el('div', 'font-weight:800;margin-bottom:10px', 'LTE · 다른 와이파이로 들어오기'));
    if (m.msg) outBox.appendChild(el('div', 'color:#ffc21a;margin-bottom:10px', m.msg));
    var im = el('img', 'display:block;width:100%;background:#fff;border-radius:10px;padding:12px;box-sizing:border-box'); im.alt = 'QR'; im.src = base + 'out-qr.svg?u=' + encodeURIComponent(m.link || ''); outBox.appendChild(im);
    outBox.appendChild(el('div', 'color:#b9bccb;margin-top:8px', '같은 와이파이면 원래 QR이 더 빨라요'));
    if (navigator.clipboard) { // (멀리 있는 친구에게는 게임 화면에서 바로 링크를 보낼 수 있게)
      var cp = el('button', 'width:100%;margin-top:10px;padding:10px;border:0;border-radius:10px;background:#ff3d8b;color:#fff;font:700 14px/1 system-ui,sans-serif;cursor:pointer', '링크 복사'); cp.type = 'button';
      cp.onclick = function () { navigator.clipboard.writeText(m.link).then(function () { cp.textContent = '복사했어요'; }, function () { cp.textContent = '복사가 안 돼요'; }); }; outBox.appendChild(cp);
    }
  }
  // 음성 대화(큰 화면): 켜고 끄기 · 지금 누가 말하는지
  var talkBox = null, talk = { st: 'off', list: [] };
  function showTalk(m) {
    if (m.do !== 'state') return; talk = m; if (!talkBox) return; talkBox.textContent = '';
    var on = m.st === 'on', big = 'width:100%;margin-top:10px;padding:10px;border:0;border-radius:10px;color:#fff;font:700 14px/1 system-ui,sans-serif;cursor:pointer;background:';
    talkBox.appendChild(el('div', 'font-weight:800;margin-bottom:8px', '음성 대화'));
    talkBox.appendChild(el('div', 'color:' + (m.st === 'error' ? '#ff8fb0' : '#b9bccb'), on ? (m.list.length ? '초록색이 지금 말하는 사람이에요' : '폰에서 마이크 버튼을 누르면 이야기할 수 있어요') : m.st === 'starting' ? (m.msg || '켜는 중이에요') : m.st === 'error' ? m.msg : '게임하면서 폰 마이크로 서로 이야기해요. 켜면 링크를 아는 사람이 밖에서도 들어올 수 있는 주소가 같이 열려요'));
    if (on && m.list.length) { var L = el('div', 'display:flex;flex-wrap:wrap;gap:6px;margin-top:10px'); m.list.forEach(function (p) { L.appendChild(el('span', 'padding:5px 10px;border-radius:999px;background:' + (p.talk ? '#1f9d55' : '#33374a') + (p.up ? '' : ';opacity:.5'), p.name + (!p.up ? ' (잇는 중)' : p.mic ? '' : p.ear ? ' (듣기만)' : ' (쉬는 중)'))); }); talkBox.appendChild(L); }
    var b = el('button', big + (m.st === 'on' ? '#33374a' : '#ff3d8b'), on ? '끄기' : m.st === 'starting' ? '그만두기' : '켜기'); b.type = 'button'; b.onclick = function () { sendHub({ t: 'v', do: 'power', on: m.st === 'off' || m.st === 'error' }); }; talkBox.appendChild(b);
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
        if (box) { box.remove(); box = null; return sendHub({ t: 'netview', on: false }); } if (talkBox) v.onclick(); // (같은 자리에 열리니 하나만)
        box = el('div', 'position:fixed;left:12px;top:56px;z-index:99999;width:min(420px,calc(100vw - 24px));padding:12px 14px;border-radius:14px;background:rgba(20,21,28,.94);color:#fff;font:14px/1.4 system-ui,sans-serif');
        document.body.appendChild(box); showNet([]); sendHub({ t: 'netview', on: true });
      };
      document.body.appendChild(n);
      var o = outBtn = n.cloneNode(true); o.textContent = '밖에서 들어오는 QR'; o.style.left = (12 + b.offsetWidth + 8 + n.offsetWidth + 8) + 'px'; o.style.display = out ? '' : 'none';
      o.onclick = function () { if (outBox) { outBox.remove(); outBox = null; return; } outBox = el('div', 'position:fixed;right:12px;top:12px;z-index:99999;width:min(320px,40vw);padding:14px;border-radius:14px;background:rgba(20,21,28,.94);color:#fff;font:14px/1.4 system-ui,sans-serif'); document.body.appendChild(outBox); if (out) showOut(out); };
      document.body.appendChild(o);
      var v = n.cloneNode(true); v.textContent = '음성 대화'; v.style.left = (12 + b.offsetWidth + 8) + 'px'; document.body.appendChild(v);
      n.style.left = (12 + b.offsetWidth + 8 + v.offsetWidth + 8) + 'px'; o.style.left = (12 + b.offsetWidth + 8 + v.offsetWidth + 8 + n.offsetWidth + 8) + 'px';
      v.onclick = function () {
        if (talkBox) { talkBox.remove(); talkBox = null; return sendHub({ t: 'v', do: 'view', on: false }); } if (box) n.onclick();
        talkBox = el('div', 'position:fixed;left:12px;top:56px;z-index:99999;width:min(360px,calc(100vw - 24px));box-sizing:border-box;padding:14px;border-radius:14px;background:rgba(20,21,28,.94);color:#fff;font:14px/1.45 system-ui,sans-serif;word-break:keep-all');
        document.body.appendChild(talkBox); showTalk(talk.do ? talk : { do: 'state', st: 'off', list: [] }); sendHub({ t: 'v', do: 'view', on: true });
      };
      // 마우스를 움직일 때만 보임 (경기 중에 큰 화면의 점수 · 산소를 가리지 않게)
      var hide = 0, see = function (on) { [[n, box], [o, outBox], [v, talkBox]].forEach(function (p) { var y = on || !!p[1]; p[0].style.opacity = y ? '.8' : '0'; p[0].style.pointerEvents = y ? 'auto' : 'none'; }); };
      var show = function () { see(true); clearTimeout(hide); hide = setTimeout(function () { see(false); }, 5000); };
      document.addEventListener('mousemove', show); n.addEventListener('click', show); o.addEventListener('click', show); v.addEventListener('click', show); show();
    };
    if (document.body) add(); else document.addEventListener('DOMContentLoaded', add);
  }
})();
