// 음성 대화(폰 쪽): 마이크 버튼 · 소리 길 · 누가 말하는지. 허브 화면(index.html)과 일곱 게임(hubboot.js)이 같이 씀. 큰 화면에서 켰을 때만 불러옴.
// 소리는 폰과 이 컴퓨터가 곧장 주고받음(허브 쪽은 link/voice.js). 폰 브라우저는 https 주소에서만 마이크를 켜 줌 → 같은 와이파이(http)로 들어온 폰은
// 마이크를 켤 때 https 주소(out/gate.js)로 옮겨 감. 하던 게임의 열쇠 · 설정을 들고 가서(keep) 그 자리로 다시 이어짐
// 쓰는 법: var V = PartyVoice({ send(글), out, game, stun, token(), name() }); V.take(허브가 보낸 { t:'v', … }); V.hello() 허브와 (다시) 이어졌을 때
(function () {
  'use strict';
  var SLOTS = 3;            // 한꺼번에 듣는 사람 수 (link/voice.js와 같게)
  var REST_MS = 45000;      // 마이크를 끄고 이만큼 지나면 정말로 놓아 줌 (아이폰은 마이크를 쥐고 있는 동안 게임 소리가 작음. 바로 놓으면 다시 켤 때마다 허락을 물음)
  var SAVE = 'party_voice', AT = 'party_voice_at';
  // 게임마다 버튼을 처음 두는 곳 (눕힌 화면에서 가로 · 세로의 몇 %. 왼쪽 위의 점수판 바로 아래. 끌어서 옮기면 그 폰이 기억함) · 세운 화면은 모두 오른쪽 위
  var SPOT = { hub: [92, 7], kart: [5, 34], paint: [5, 20], fence: [5, 15], bump: [5, 21], cave: [5, 21], tail: [5, 20], hide: [5, 20] }, TALL = [92, 7];
  var IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.platform || '') && navigator.maxTouchPoints > 1);
  var KAKAO = /KAKAOTALK/i.test(navigator.userAgent), INAPP = KAKAO || /Instagram|FBAN|FBAV|Line\/|NAVER\(inapp/i.test(navigator.userAgent);
  var now = function () { return performance.now(); };
  function jget(s, k) { try { return JSON.parse(s.getItem(k) || 'null'); } catch (e) { return null; } }
  function jset(s, k, v) { try { if (v == null) s.removeItem(k); else s.setItem(k, JSON.stringify(v)); } catch (e) { /* 저장을 막아 둔 브라우저 */ } }

  window.PartyVoice = function (o) {
    var GUM = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia), RTC = typeof RTCPeerConnection === 'function';
    var st = { on: false, door: false, n: 0, list: null }, me = null, id = 0, msg = '', busy = ''; // me: 들어와 있으면 { how: 'room' | 'away', mic, ear } (탭에 저장해 두고 다른 게임으로 넘어가도 이어짐)
    var k = ''; while (k.length < 20) k += Math.random().toString(36).slice(2, 12);
    k = k.slice(0, 20);

    // ---------- 마이크 ----------
    var track = null, asking = null, restAt = 0, held = null;
    // 아이폰: 게임들이 소리를 '재생 전용'으로 해 두면 마이크가 안 켜짐 → 마이크를 쥐고 있는 동안은 게임이 바꾸려 해도 적어만 두고, 놓을 때 돌려놓음
    function session(on) {
      var A = held ? held.A : navigator.audioSession; if (!A) return; // (held.A: 붙잡아 두지 않으면 사파리가 치워 버리고, 게임이 다시 진짜 것을 바꿔 마이크가 끊김)
      try {
        var d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(A), 'type');
        if (on && held) d.set.call(A, 'play-and-record');
        else if (on) { held = { A: A, want: A.type }; d.set.call(A, 'play-and-record'); Object.defineProperty(A, 'type', { configurable: true, get: function () { return held ? held.want : 'auto'; }, set: function (v) { if (held) held.want = v; } }); }
        else if (!on && held) { var w = held.want; held = null; delete A.type; A.type = w; }
      } catch (e) { /* 지원 안 함 */ }
    }
    function wake() { (window.PARTY_ACS || []).forEach(function (c) { if (c.state === 'closed') return; try { c.suspend().then(function () { return c.resume(); }).catch(function () {}); } catch (e) { /* 무시 */ } }); } // (아이폰: 마이크를 켜고 끄는 순간 게임 소리가 멎거나 작아진 채 남는 것을 다시 켬. PARTY_ACS는 hubboot.js가 모아 둔 것)
    function openMic() { // 마이크를 얻음 (이미 있으면 그대로)
      if (track && track.readyState === 'live') return Promise.resolve(track); if (asking) return asking;
      session(true);
      asking = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }).then(function (s) {
        asking = null; if (!me) { s.getTracks().forEach(function (t) { t.stop(); }); session(false); return null; }
        track = s.getAudioTracks()[0]; track.enabled = me.mic && !document.hidden;
        track.onended = function () { closeMic(); lost(); }; // (전화가 오거나, 다른 앱이 마이크를 가져감)
        track.onmute = function () { setTimeout(quietCheck, 1500); }; // (아이폰은 전화가 오면 끝내지 않고 조용하게만 만듦)
        if (tx) tx.sender.replaceTrack(track).catch(function () { redial(); }); if (IOS) setTimeout(wake, 300); return track;
      }, function (e) { asking = null; session(false); throw e; });
      return asking;
    }
    function quietCheck() { if (track && track.muted && !document.hidden) lost(); }
    function lost() { if (me && me.mic) { me.mic = false; if (track) track.enabled = false; restAt = now(); keepMe(); tell(); say('마이크가 꺼졌어요. 버튼을 누르면 다시 켜져요'); } }
    function closeMic() { if (track) { track.onended = track.onmute = null; track.stop(); track = null; if (tx) tx.sender.replaceTrack(null).catch(function () {}); if (IOS) setTimeout(wake, 300); } if (!asking) session(false); restAt = 0; }
    var BY = IOS ? '사파리로' : '크롬으로';
    function inapp() { return '이 앱 안에서는 마이크를 못 써요. ' + BY + ' 열어 주세요'; }
    function noMic() { return INAPP ? inapp() : '이 브라우저는 마이크를 못 써요. ' + BY + ' 열어 주세요'; }
    function why(e) {
      var n = e && e.name; if (n === 'NotAllowedError' || n === 'SecurityError') return INAPP ? inapp() : IOS ? '마이크가 막혀 있어요. 주소창 왼쪽 버튼을 누르고 마이크를 허용한 뒤 다시 눌러 주세요' : '마이크가 막혀 있어요. 주소창 왼쪽 자물쇠를 누르고 마이크를 허용해 주세요';
      if (n === 'NotFoundError') return '이 기기에서 마이크를 찾지 못했어요'; if (n === 'NotReadableError' || n === 'AbortError') return '다른 앱이 마이크를 쓰고 있어요. 그 앱을 닫고 다시 눌러 주세요';
      return '마이크를 켜지 못했어요. 다시 눌러 주세요';
    }

    // ---------- 소리 길 ----------
    var pc = null, tx = null, up = false, again = false, turn = 0, tries = 0, waitAt = 0, badAt = 0, dialAt = 0, slots = [], outs = [];
    function trim(sdp) { // 허브로 보낼 글을 짧게 (안 쓰는 줄 빼기)
      return sdp.split(/\r?\n/).filter(function (l) { return l && !/^a=(rtcp-fb|rtcp-xr|rtcp-rsize|rtcp:|extmap-allow|msid|ssrc:\d+ msid)/.test(l) && !(/^a=extmap:/.test(l) && !/ssrc-audio-level/.test(l)); }).join('\r\n') + '\r\n';
    }
    function drop() { var p = pc; pc = tx = null; up = false; badAt = 0; if (p) { p.onconnectionstatechange = p.oniceconnectionstatechange = p.onicecandidate = p.ontrack = null; try { p.close(); } catch (e) { /* 이미 닫힘 */ } } }
    function redial() { drop(); turn++; waitAt = now() + Math.min(15000, 500 * Math.pow(2, tries++)); draw(); }
    function dial() {
      var my = ++turn, p; drop(); if (!RTC) return; dialAt = now();
      try { p = pc = new RTCPeerConnection({ iceServers: o.out ? [{ urls: o.stun || ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] : [] }); } catch (e) { return redial(); }
      tx = p.addTransceiver('audio', { direction: 'sendonly' }); if (track) tx.sender.replaceTrack(track);
      var all = [tx], opus = null; for (var i = 0; i < SLOTS; i++) all.push(p.addTransceiver('audio', { direction: 'recvonly' }));
      try { opus = RTCRtpReceiver.getCapabilities('audio').codecs.filter(function (c) { return /\/opus$/i.test(c.mimeType); }); all.forEach(function (t) { t.setCodecPreferences(opus); }); } catch (e) { /* 옛 브라우저: 글이 조금 길 뿐 */ }
      p.ontrack = function (ev) { var n = all.indexOf(ev.transceiver) - 1; if (my === turn && n >= 0) play(n, ev.track, ev.receiver); };
      var sent = !o.out, offer = function () { if (sent || my !== turn) return; sent = true; o.send({ t: 'v', do: 'offer', id: my, sdp: trim(p.localDescription.sdp) }); }; // (밖에서 온 폰은 내 바깥 주소를 알아낸 뒤에. 까닭은 hubboot.js의 dial)
      if (o.out) p.onicecandidate = function (ev) { var c = ev.candidate && ev.candidate.candidate; if (!ev.candidate) return offer(); if (!c || c.indexOf(' srflx ') < 0 || my !== turn) return; if (sent) o.send({ t: 'v', do: 'cand', id: my, c: c }); else offer(); };
      p.oniceconnectionstatechange = p.onconnectionstatechange = function () {
        if (my !== turn) return; var s = p.connectionState || p.iceConnectionState;
        if (s === 'connected' || s === 'completed') { up = true; badAt = 0; tries = 0; draw(); } else if (s === 'failed' || s === 'closed') redial(); else if (s === 'disconnected' && !badAt) badAt = now();
      };
      p.createOffer().then(function (d) { return p.setLocalDescription(d).then(function () { if (o.out) setTimeout(offer, 900); else if (my === turn) o.send({ t: 'v', do: 'offer', id: my, sdp: trim(d.sdp) }); }); }).catch(function () { if (my === turn) redial(); });
      draw();
    }
    // 들리는 소리: 칸마다 <audio> 하나 (이 길로 틀어야 폰이 '내 스피커에서 나온 소리'를 마이크에서 빼 줌)
    function play(n, t, r) { var a = outs[n] || (outs[n] = document.createElement('audio')); a.autoplay = true; a.playsInline = true; a.setAttribute('playsinline', ''); a.srcObject = new MediaStream([t]); a.recv = r; a.last = 0; a.muted = !(me && me.ear); if (!a.parentNode) root.appendChild(a); go(a); }
    function go(a) { var p = a.play(); if (p && p.catch) p.catch(function () { needTap = true; }); }
    var needTap = false; function tapped() { if (!needTap) return; needTap = false; outs.forEach(function (a) { if (a.srcObject && a.paused) go(a); }); } // (브라우저가 '한 번 누르기 전에는 소리를 못 냄'이라고 막으면, 다음에 화면을 누를 때 다시)
    ['touchend', 'pointerup', 'keydown'].forEach(function (e) { window.addEventListener(e, tapped, true); });

    // ---------- 들어오기 · 나가기 ----------
    var lastHow = 'away', quiet = false; // quiet: 안내판에서 '듣기만'을 골라 둠
    function keepMe() { jset(sessionStorage, SAVE, me); }
    function tell() { if (me) o.send({ t: 'v', do: 'set', mic: !!(me.mic && track && !document.hidden), ear: me.ear, room: me.how === 'room' }); draw(); }
    function enter() { o.send({ t: 'v', do: 'in', k: k, mic: !!(me.mic && track && !document.hidden), ear: me.ear, room: me.how === 'room' }); }
    function rejoin() { if (me) { again = true; enter(); } } // 허브에 다시 알림 (그사이 허브와 새로 이어졌거나, 허브가 나를 잊었을 수 있음)
    function join(how, mic) { // how: 'room' 큰 화면과 같은 방 · 'away' 다른 곳
      if (busy) return; msg = ''; lastHow = how;
      if (mic && !GUM) { if (!o.out && !window.isSecureContext) return hop(how); msg = noMic(); return draw(); }
      if (!RTC) { msg = '이 브라우저에서는 음성 대화를 못 써요'; return draw(); }
      me = { how: how, mic: mic, ear: true }; keepMe(); tries = 0;
      if (!mic) { enter(); dial(); return draw(); }
      busy = '마이크를 켜고 있어요. 물어보면 허용을 눌러 주세요'; draw();
      openMic().then(function (t) { busy = ''; if (!t || !me) return draw(); enter(); dial(); panel(false); say(how === 'room' ? '이제 멀리 있는 친구와 이야기할 수 있어요' : '이제 이야기할 수 있어요'); }, function (e) { busy = ''; me = null; keepMe(); msg = why(e); panel(true); });
    }
    function leave(quiet) { if (me && !quiet) o.send({ t: 'v', do: 'out' }); me = null; keepMe(); turn++; drop(); closeMic(); slots = []; outs.forEach(function (a) { a.srcObject = null; }); draw(); }
    function mute(on) {
      if (!me) return; msg = ''; if (!on && !GUM) { if (!o.out && !window.isSecureContext) return hop(me.how); msg = noMic(); return draw(); }
      if (on) { me.mic = false; if (track) track.enabled = false; restAt = now(); keepMe(); tell(); return say('마이크를 껐어요', true); }
      me.mic = true; keepMe(); restAt = 0; if (track && track.muted) closeMic(); if (track && track.readyState === 'live') { track.enabled = true; tell(); return say('마이크를 켰어요', true); }
      busy = '마이크를 켜고 있어요'; draw(); openMic().then(function (t) { busy = ''; if (t && me) { rejoin(); say('마이크를 켰어요', true); } }, function (e) { busy = ''; msg = why(e); if (me) { me.mic = false; keepMe(); rejoin(); } panel(true); });
    }
    // 같은 와이파이(http)의 폰: 마이크를 쓸 수 있는 https 주소로. 이 게임 주소에 저장해 둔 것(내 열쇠 · 설정)을 들고 가야 같은 사람으로 이어짐
    var hopHow = '', inApp = false; // inApp: 카카오톡 안에서 연 화면 → 옮겨 가는 대신 사파리 · 크롬으로 엶 (열쇠가 든 링크라야 밖에서 열림)
    function hop(how, app) { inApp = !!app; if (!st.door) { msg = '마이크를 쓸 수 있는 주소를 여는 중이에요. 잠깐 뒤에 다시 눌러 주세요'; return draw(); } hopHow = how; busy = '옮겨 가고 있어요'; draw(); o.send({ t: 'v', do: 'door' }); setTimeout(function () { stay('옮겨 가지 못했어요. 다시 눌러 주세요'); }, 6000); }
    function stay(t) { if (!hopHow) return; hopHow = busy = ''; msg = t; rejoin(); draw(); }
    function fly(link, pass) {
      if (!hopHow || !/^https:\/\/[\w.-]+\/~in\/\w+$/.test(link || '')) return; var keep = {}, how = hopHow; hopHow = '';
      try { for (var i = 0; i < localStorage.length; i++) { var n = localStorage.key(i), v = localStorage.getItem(n); if (!/^hub_|^party_voice/.test(n) && v.length < 8000) keep[n] = v; } } catch (e) { /* 저장을 막아 둔 브라우저 */ }
      var s = encodeURIComponent(JSON.stringify(keep)); if (s.length > (inApp ? 4000 : 60000)) s = '';
      var to = link + (o.game === 'hub' ? '' : '?to=' + o.game) + '#hub=' + encodeURIComponent(o.token() || '') + '&name=' + encodeURIComponent(o.name() || '') + '&voice=' + how + '&pass=' + (pass || '') + '&from=' + encodeURIComponent(location.origin) + (s ? '&keep=' + s : '');
      if (!inApp) { location.href = to; setTimeout(function () { if (busy) { busy = ''; rejoin(); draw(); } }, 10000); return; } // (10초 뒤에도 여기 있으면 못 옮겨 간 것)
      busy = ''; draw(); location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(to);
    }

    // ---------- 0.3초마다: 누가 말하는지 · 길이 살아 있는지 ----------
    var talk = {}, mine = 0, beatN = 0, hidAt = 0;
    setInterval(function () {
      if (++beatN % 3 === 0 && host.parentNode) place(); // (게임이 시작되며 화면을 눕히면 버튼도 따라 눕힘)
      if (!me) return; var t = now();
      if (!pc) { if (t > waitAt && !busy && !(o.idle && o.idle())) dial(); }
      else if (!up && t - dialAt > (o.out ? 15000 : 8000)) redial();
      else if (up && badAt && t - badAt > 4000) redial();
      if ((restAt && t - restAt > REST_MS && !me.mic) || (hidAt && !IOS && track && t - hidAt > REST_MS)) closeMic(); // (아이폰은 화면을 벗어나면 스스로 멈춤. 놓아 주면 돌아올 때마다 허락을 물어서 그대로 둠)
      var was = JSON.stringify(talk); talk = {};
      outs.forEach(function (a, i) { if (!a.recv || !slots[i]) return; var s = null; try { s = a.recv.getSynchronizationSources()[0]; } catch (e) { /* 옛 브라우저 */ } if (!s) return; if (s.rtpTimestamp !== a.last) { a.last = s.rtpTimestamp; a.lastAt = t; } if (t - (a.lastAt || -1e9) < 450) talk[slots[i]] = 1; });
      if (tx && track && me.mic && up) tx.sender.getStats().then(function (r) { r.forEach(function (x) { if (x.type === 'media-source' && x.audioLevel != null) { var v = x.audioLevel > 0.015; if (v) mine = now(); ui.mic.classList.toggle('say', now() - mine < 500); } }); }).catch(function () {}); else ui.mic.classList.remove('say');
      if (JSON.stringify(talk) !== was) { who(); if (ui.panel.classList.contains('on')) people(); }
    }, 300);
    document.addEventListener('visibilitychange', function () { // 다른 앱으로 가 있거나 화면을 끄면 내 소리는 안 보냄
      hidAt = document.hidden ? now() : 0; if (!me) return; if (track) track.enabled = me.mic && !document.hidden; if (!document.hidden) { if (me.mic && !busy && (!track || track.readyState !== 'live')) mute(false); setTimeout(quietCheck, 1500); outs.forEach(function (a) { if (a.srcObject && a.paused) go(a); }); if (badAt) redial(); } tell();
    });
    window.addEventListener('pagehide', function () { if (me) o.send({ t: 'v', do: 'out' }); });
    window.addEventListener('pageshow', function (e) { if (!e.persisted) return; hopHow = busy = ''; if (me) { drop(); waitAt = 0; enter(); } draw(); }); // (뒤로 가기로 돌아옴)

    // ---------- 화면 ----------
    var host = document.createElement('div'), sh = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host, root = document.createElement('div'); host.id = 'party-voice'; host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:99990';
    var MIC = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/><path class="x" d="M4 4l16 16"/></svg>';
    sh.innerHTML = '<style>' +
      ':host{all:initial}*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}' +
      '#root{position:fixed;left:0;top:0;transform-origin:0 0;pointer-events:none;font-family:system-ui,-apple-system,"Apple SD Gothic Neo",sans-serif;color:#fff;-webkit-user-select:none;user-select:none;word-break:keep-all}#root>*{pointer-events:auto}' +
      '#mic{position:absolute;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:2px solid rgba(255,255,255,.4);background:rgba(20,21,28,.62);color:#fff;display:flex;align-items:center;justify-content:center;touch-action:none;cursor:pointer}' +
      '#mic .x{display:none;stroke:#fff}#mic.off .x{display:block}#mic.live{background:#1f9d55;border-color:#8ff0b5}#mic.off{background:#c43b4c;border-color:#ffb3bd}#mic.wait{opacity:.65}#mic.say{box-shadow:0 0 0 5px rgba(143,240,181,.55)}' +
      '#who{position:absolute;display:flex;gap:4px;pointer-events:none!important;max-width:60%;flex-wrap:wrap}#who b,#tip{font-size:13px;line-height:1.3;padding:4px 9px;border-radius:999px;background:rgba(20,21,28,.78)}#who b{font-weight:700;white-space:nowrap;max-width:9em;overflow:hidden;text-overflow:ellipsis}#who b:before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:#5df08f;margin-right:5px;vertical-align:1px}' +
      '#tip{position:absolute;left:50%;top:max(12px,env(safe-area-inset-top));transform:translateX(-50%);border-radius:14px;padding:9px 14px;font-size:15px;font-weight:700;background:rgba(20,21,28,.94);display:none;align-items:center;gap:10px;max-width:92%;width:max-content}#tip.on{display:flex}#tip button{font:inherit;font-size:14px;color:#fff;background:#3a3e4e;border:0;border-radius:10px;padding:8px 12px;white-space:nowrap}' +
      '#shade{position:absolute;inset:0;background:rgba(8,9,14,.62);display:none;align-items:center;justify-content:center;padding:10px}#shade.on{display:flex}' +
      '#panel{width:min(430px,100%);max-height:100%;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-x pan-y;background:#1b1d27;border:2px solid #303446;border-radius:20px;padding:14px 16px;display:flex;flex-direction:column;gap:10px}' +
      '#panel>*{flex:none}#top{display:flex;align-items:center;justify-content:space-between}h3{font-size:18px}p{font-size:14px;line-height:1.5;color:#b9bdce}p.bad{color:#ff9db0;font-weight:700}p.wait{color:#ffd23a;font-weight:700}' +
      '#panel button{font:inherit;font-weight:800;font-size:16px;color:#fff;border:0;border-radius:13px;padding:12px;background:#2f3344;cursor:pointer;text-align:center;min-height:46px}#panel button small{display:block;font-weight:500;font-size:13px;opacity:.9;margin-top:3px;line-height:1.35}#panel button.main{background:#ff3d8b}#panel button.on{background:#1f9d55}#panel button.no{background:#c43b4c}#panel button.x{background:none;color:#b9bdce;min-height:44px;padding:4px 10px}#panel button:disabled{opacity:.5}' +
      '.row{display:flex;gap:8px}.row>*{flex:1}.seg{background:#12131a;border-radius:14px;padding:4px;gap:4px}#panel .seg button{background:none;color:#b9bdce;font-size:14px;padding:9px 6px;min-height:42px}#panel .seg button.on{background:#3b4057;color:#fff}' +
      '#list{display:flex;flex-wrap:wrap;gap:6px}#list span{font-size:14px;background:#262938;border-radius:999px;padding:6px 11px;color:#d6d9e6}#list span.say{background:#1f9d55;color:#fff}#list i{font-style:normal;color:#9a9fb3;font-size:12px;margin-left:5px}audio{display:none}#edge{position:fixed;visibility:hidden;pointer-events:none!important;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)}' +
      '</style>'; root.id = 'root'; sh.appendChild(root);
    function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
    var ui = { mic: el('button'), who: el('div'), tip: el('div'), shade: el('div'), panel: el('div'), edge: el('div') }; ui.mic.id = 'mic'; ui.mic.type = 'button'; ui.mic.innerHTML = MIC; ui.mic.setAttribute('aria-label', '음성 대화'); ui.who.id = 'who'; ui.tip.id = 'tip'; ui.shade.id = 'shade'; ui.panel.id = 'panel'; ui.edge.id = 'edge';
    ui.shade.appendChild(ui.panel); [ui.edge, ui.mic, ui.who, ui.tip, ui.shade].forEach(function (e) { root.appendChild(e); });
    // 게임의 손가락 조작과 안 섞이게: 여기서 누른 것은 게임으로 안 넘어감
    ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'click', 'contextmenu', 'keydown', 'keyup'].forEach(function (e) { root.addEventListener(e, function (ev) { ev.stopPropagation(); }, { passive: true }); });

    var turned = false, W = 0, H = 0, spot = null;
    // 폰을 세워 든 채 눕힌 그림을 그리는 게임(회전 잠금)에서는 버튼과 글자도 같이 눕힘: 화면을 덮은 판이 90도 돌아가 있는지 봄
    function isTurned() {
      if (innerHeight <= innerWidth) return false; var L = document.querySelectorAll('#game,#pad,#stage,#wrap,.rot,.rotated,.turn');
      for (var i = 0; i < L.length; i++) { var c = getComputedStyle(L[i]); if (c.display === 'none' || c.visibility === 'hidden') continue; var m = /^matrix\(([^,]+), ([^,]+),/.exec(c.transform); if (m && Math.abs(m[1]) < 0.01 && m[2] > 0.9 && L[i].getBoundingClientRect().height > innerHeight * 0.8) return true; }
      return false;
    }
    function place() {
      var t = isTurned(), w = t ? innerHeight : innerWidth, h = t ? innerWidth : innerHeight; if (t === turned && w === W && h === H && spot) return;
      turned = t; W = w; H = h; root.style.width = w + 'px'; root.style.height = h + 'px'; root.style.transform = t ? 'rotate(90deg) translateY(-100%)' : '';
      put();
    }
    function put() {
      var key = o.game + (W > H ? '' : '_v'), saved = (jget(localStorage, AT) || {})[key], d = SPOT[o.game] || [5, 20]; spot = saved || (W > H ? d : TALL); var c = getComputedStyle(ui.edge), e = [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft].map(parseFloat); if (turned) e = [e[1], e[2], e[3], e[0]]; // (폰의 카메라 구멍 · 둥근 모서리에 안 가리게: 위 · 오른쪽 · 아래 · 왼쪽)
      var x = Math.min(W - e[1] - 26, Math.max(e[3] + 26, saved ? W * spot[0] / 100 : e[3] + (W - e[1] - e[3]) * spot[0] / 100)), y = Math.min(H - e[2] - 26, Math.max(e[0] + 26, saved ? H * spot[1] / 100 : e[0] + (H - e[0] - e[2]) * spot[1] / 100)); ui.mic.style.left = x + 'px'; ui.mic.style.top = y + 'px';
      var right = x > W * 0.6; ui.who.style.left = right ? 'auto' : x + 28 + 'px'; ui.who.style.right = right ? W - x + 28 + 'px' : 'auto'; ui.who.style.top = y - 13 + 'px'; ui.who.style.justifyContent = right ? 'flex-end' : 'flex-start';
    }
    // 누르면: 들어와 있으면 마이크 켜고 끄기, 아니면 안내판. 끌면: 자리 옮기기. 꾹 누르면: 안내판
    var drag = null, skip = false; function local(ev) { return turned ? [ev.clientY, innerWidth - ev.clientX] : [ev.clientX, ev.clientY]; }
    ui.mic.addEventListener('pointerdown', function (ev) { skip = false; var p = local(ev); drag = { id: ev.pointerId, x: p[0], y: p[1], moved: false, at: now(), t: setTimeout(function () { if (drag && !drag.moved) { drag = null; skip = true; panel(true); } }, 550) }; try { ui.mic.setPointerCapture(ev.pointerId); } catch (e) { /* 일부 브라우저 */ } });
    ui.mic.addEventListener('pointermove', function (ev) {
      if (!drag || ev.pointerId !== drag.id) return; var p = local(ev); if (!drag.moved && Math.hypot(p[0] - drag.x, p[1] - drag.y) < 12) return; drag.moved = skip = true;
      var m = jget(localStorage, AT) || {}; m[o.game + (W > H ? '' : '_v')] = [Math.round(Math.min(98, Math.max(2, p[0] / W * 100)) * 10) / 10, Math.round(Math.min(96, Math.max(4, p[1] / H * 100)) * 10) / 10]; jset(localStorage, AT, m); put();
    });
    ui.mic.addEventListener('pointerup', function (ev) { if (!drag || ev.pointerId !== drag.id) return; clearTimeout(drag.t); drag = null; if (!skip && ev.isPrimary === false) { skip = true; press(); } }); // (다른 손가락이 스틱을 쥐고 있으면 브라우저가 click을 안 만듦 → 손을 뗄 때 바로)
    function press() { if (me && !busy && GUM) mute(me.mic); else panel(true); }
    ui.mic.addEventListener('click', function () { if (skip) skip = false; else press(); }); // (손가락을 뗄 때 열면, 뒤따라오는 click이 방금 열린 안내판을 눌러 버림)
    ui.mic.addEventListener('pointercancel', function () { if (drag) clearTimeout(drag.t); drag = null; });
    var fresh = false; ui.shade.addEventListener('pointerdown', function () { fresh = false; }, true); ui.shade.addEventListener('click', function (ev) { if (fresh && ev.detail) { ev.stopPropagation(); ev.preventDefault(); } }, true); // (꾹 눌러 열었을 때, 손을 떼면서 생긴 click이 방금 열린 안내판을 누르지 않게)
    ui.shade.addEventListener('click', function (ev) { if (ev.target === ui.shade) panel(false); });
    var tipT = 0;
    function say(t, more) { ui.tip.textContent = ''; ui.tip.appendChild(document.createTextNode(t)); if (more) { var b = el('button', '', '설정'); b.type = 'button'; b.onclick = function () { ui.tip.classList.remove('on'); panel(true); }; ui.tip.appendChild(b); } ui.tip.classList.add('on'); clearTimeout(tipT); tipT = setTimeout(function () { ui.tip.classList.remove('on'); }, more ? 2600 : 4200); draw(); }
    function panel(on) { if (on && !ui.shade.classList.contains('on')) fresh = true; ui.shade.classList.toggle('on', on); if (on) ui.tip.classList.remove('on'); else msg = ''; draw(); }
    function name(i) { var p = (st.list || []).filter(function (x) { return x.id === i; })[0]; return p ? p.name : ''; }
    function who() { ui.who.textContent = ''; Object.keys(talk).forEach(function (i) { var n = name(Number(i)); if (n) ui.who.appendChild(el('b', '', n)); }); }
    function people() {
      var box = ui.panel.querySelector('#list'); if (!box) return; box.textContent = '';
      (st.list || []).forEach(function (p) { var s = el('span', talk[p.id] || (p.id === id && now() - mine < 500 && me && me.mic) ? 'say' : '', p.name + (p.id === id ? ' (나)' : '')), w = p.id !== id && me && me.how === 'room' && p.room ? '같은 방' : !p.mic ? (p.ear ? '듣기만' : '쉬는 중') : ''; if (w) s.appendChild(el('i', '', w)); box.appendChild(s); });
    }
    function btn(cls, text, sub, f) { var b = el('button', cls, text); b.type = 'button'; if (sub) b.appendChild(el('small', '', sub)); b.onclick = f; b.disabled = !!busy; return b; }
    function draw() {
      if (!ui) return; ui.mic.className = !me ? '' : (me.mic ? 'live' : 'off') + (busy || !up ? ' wait' : ''); if (!ui.shade.classList.contains('on')) return;
      var P = ui.panel, top = P.scrollTop; P.textContent = ''; var h = el('div'); h.id = 'top'; h.appendChild(el('h3', '', '음성 대화')); h.appendChild(btn('x', '닫기', '', function () { panel(false); })); h.lastChild.disabled = false; P.appendChild(h);
      if (msg) P.appendChild(el('p', 'bad', msg)); if (busy) P.appendChild(el('p', 'wait', busy));
      if (msg && KAKAO) P.appendChild(btn('main', BY + ' 열기', '', function () { msg = ''; hop(me ? me.how : lastHow, true); }));
      if (!me) {
        P.appendChild(el('p', '', quiet ? '듣기만 할게요. 지금 어디에 있어요?' : !GUM && !o.out && !window.isSecureContext ? '지금 어디에 있어요? 누르면 마이크를 쓸 수 있는 주소로 옮겨 가요. 하던 게임은 이어져요.' : '지금 어디에 있어요?'));
        P.appendChild(btn('main', '다른 곳에 있어요', quiet ? '모두의 목소리를 들어요' : '모두와 이야기해요', function () { join('away', !quiet); }));
        P.appendChild(btn('main', '큰 화면과 같은 방에 있어요', quiet ? '멀리 있는 친구 목소리만 들어요' : '멀리 있는 친구하고만 이야기해요. 같은 방 목소리는 그냥 들리니까요', function () { join('room', !quiet); }));
        P.appendChild(btn('', quiet ? '마이크도 쓸래요' : '말은 안 하고 듣기만', '', function () { quiet = !quiet; draw(); })); P.scrollTop = top; return;
      }
      if (!busy && !up) P.appendChild(el('p', tries > 2 ? 'bad' : 'wait', tries > 2 ? (o.out ? '소리가 안 이어져요. 공유기 설정에서 UPnP를 켜거나, 큰 화면과 같은 와이파이로 바꿔 보세요' : '소리가 안 이어져요. 와이파이를 껐다 켜 보세요') : '소리를 잇고 있어요'));
      var r = el('div', 'row'); r.appendChild(btn(me.mic ? 'on' : 'no', me.mic ? '마이크 켜짐' : '마이크 꺼짐', me.mic ? '누르면 꺼요' : GUM ? '누르면 켜요' : '누르면 옮겨 가서 켜요', function () { mute(me.mic); }));
      r.appendChild(btn(me.ear ? 'on' : 'no', me.ear ? '듣기 켜짐' : '듣기 꺼짐', me.ear ? '누르면 안 들려요' : '누르면 들려요', function () { me.ear = !me.ear; keepMe(); outs.forEach(function (a) { a.muted = !me.ear; if (me.ear && a.srcObject) go(a); }); tell(); })); P.appendChild(r);
      var g = el('div', 'row seg'); [['away', '다른 곳에 있어요'], ['room', '큰 화면과 같은 방']].forEach(function (x) { g.appendChild(btn(me.how === x[0] ? 'on' : '', x[1], '', function () { me.how = x[0]; keepMe(); tell(); })); }); P.appendChild(g);
      P.appendChild(el('p', '', hint())); var l = el('div'); l.id = 'list'; P.appendChild(l); people();
      P.appendChild(btn('', '나가기', '', function () { leave(); panel(false); })); P.scrollTop = top;
    }
    function hint() {
      var L = (st.list || []).filter(function (p) { return p.id !== id; }), far = L.filter(function (p) { return !(me.how === 'room' && p.room); });
      if (!L.length) return '아직 나 혼자예요. 다른 폰에서도 마이크 버튼을 눌러 주세요';
      if (!far.length) return '모두 같은 방에 있어서 폰으로는 소리를 안 보내요. 서로 떨어져 있으면 \'다른 곳에 있어요\'를 골라 주세요';
      if (me.how === 'away' && st.near && L.some(function (p) { return !p.room; })) return '소리가 울리거나 삑 소리가 나면, 한방에 모인 사람은 모두 \'큰 화면과 같은 방\'을 골라 주세요';
      if (IOS && me.mic) return '아이폰은 마이크를 켜 둔 동안 게임 소리가 작아져요. 끄면 잠시 뒤 돌아와요';
      return '버튼을 끌면 자리를 옮길 수 있어요. 한 번 누르면 마이크를 켜고 꺼요';
    }
    function show() { var on = st.on && !!document.body; if (on && !host.parentNode) { document.body.appendChild(host); spot = null; place(); draw(); } else if (!on && host.parentNode) { host.remove(); } }
    window.addEventListener('resize', function () { spot = null; place(); });

    // ---------- 허브에서 온 소식 ----------
    var came = null; // 방금 https 주소로 옮겨 온 폰이 들고 온 것 (허브가 준 표가 맞는지 물어보는 중)
    function again0(s) { join(s.how, !!s.mic && GUM); if (me) { me.ear = s.ear !== false; keepMe(); } } // 다른 화면에서 켜 두었던 그대로
    return {
      hello: function () { if (!busy) rejoin(); },
      take: function (m) {
        if (m.do === 'state') {
          var was = st.on; st = m; show();
          if (!m.on) { if (me) leave(true); if (was) panel(false); return; }
          if (!was) { var s = jget(sessionStorage, SAVE); if (s && !me && (s.how === 'room' || s.how === 'away')) { if (s.pass != null) { came = s; o.send({ t: 'v', do: 'pass', pass: s.pass }); } else again0(s); } else if (!me) say('음성 대화가 켜졌어요. 마이크 버튼을 눌러 보세요'); }
          who(); draw(); return;
        }
        if (m.do === 'in') { id = m.id; slots = m.slots || []; if (again && !m.up && pc) { drop(); waitAt = 0; } again = false; return draw(); } // (허브가 내 길을 모름: 허브를 새로 켰음 → 새로 이음)
        if (m.do === 'pass') { var c = came; came = null; if (!c || me) return; delete c.pass; if (m.ok) return again0(c); jset(sessionStorage, SAVE, null); return panel(true); } // (표가 안 맞음: 마이크를 저절로 켜지 않고 물어봄)
        if (m.do === 'full') { leave(true); msg = '자리가 다 찼어요'; return panel(true); }
        if (m.do === 'lost') return rejoin(); // (허브가 나를 잊음)
        if (m.do === 'slot') { slots = m.slots || []; return who(); }
        if (m.do === 'door') { if (m.link) return fly(m.link, m.pass); stay('마이크를 쓸 수 있는 주소가 아직 안 열렸어요. 잠깐 뒤에 다시 눌러 주세요'); return; }
        if (m.id !== turn || !pc) return;
        if (m.do === 'fail') return redial();
        if (m.do === 'answer') return void pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).catch(function () { redial(); });
        if (m.do === 'cand') pc.addIceCandidate({ candidate: m.c, sdpMid: tx.mid, sdpMLineIndex: 0 }).catch(function () { /* 하나쯤은 없어도 됨 */ });
      }
    };
  };
})();
