// 빠른 길(서버 쪽): 위치처럼 '새것이 오면 옛것은 쓸모없는' 소식을, 하나가 늦어도 뒤의 것이 기다리지 않게 보냄. 여섯 게임이 같이 씀.
//
// 웹소켓은 하나가 사라지면 그것이 다시 올 때까지 뒤에 온 것도 모두 기다림 → 와이파이가 0.2초만 끊겨도 화면은 0.3~1초 넘게 멈춤.
// 그래서 폰마다 길을 둘 둠
//   확실한 길(웹소켓)     : 참가 · 점수 · 쏘기 · 맞힘처럼 빠지면 안 되는 것. 예전 그대로 ws.send
//   빠른 길(WebRTC 데이터) : 위치 · 스틱처럼 자주 가는 것. 늦은 것 · 사라진 것은 건너뜀. fast(ws, 글)
// 빠른 길이 안 열리는 폰(막힌 공유기 · 부품이 없음)은 저절로 웹소켓으로 감. 이때도 폰이 못 받고 있으면 새로 안 쌓음(LIMIT_*).
//
// 쓰는 법 (게임 서버)
//   const LINK = (() => { try { return require(path.join(process.env.HUB_DIR, 'link', 'server.js')); } catch { return null; } })();
//   wss.on('connection', (ws, req) => { if (LINK) LINK.attach(ws, req); … });      // 폰이 빠른 길로 보낸 것도 ws의 'message'로 똑같이 들어옴
//   if (LINK) LINK.fast(p.ws, 글); else p.ws.send(글);      // 한 박자에 한 번만 (잇달아 두 번 부르면 뒤의 것은 버려질 수 있음)
// 폰 쪽은 public/hubboot.js의 PartyLink. 순서 번호가 붙어 있어서 뒤늦게 온 옛것은 양쪽 모두 버림
//
// 밖에서 온 폰(LTE · 다른 와이파이, out/gate.js의 문을 거쳐 옴)은 웹소켓이 인터넷을 멀리 돌아서 옴(미국을 거쳐 0.3초 가까이 걸리기도 함).
// 그래서 폰과 이 컴퓨터를 UDP로 곧장 잇고(아래 '마당'), 확실한 소식(ws.send)도 곧장 가는 길과 웹소켓 둘 다로 보냄 → 먼저 온 것을 순서대로 하나씩만 씀. 게임은 그대로 ws.send를 쓰면 됨
'use strict';
const dgram = require('dgram');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const PING_DEAD_MS = 1500;   // 빠른 길에서 이만큼 아무것도 안 오면 웹소켓으로도 보냄 (폰이 1초마다 한 번은 보냄)
const LIMIT_N = 8, LIMIT_MS = 300; // 웹소켓으로 갈 때: 폰이 못 받은 것이 8개 넘게, 0.3초 넘게 쌓이면 새로 안 쌓음 (살았는지 보려고 0.3초에 하나만)
const STUCK_MS = 300;        // 빠른 길이 이만큼 막혀 있으면 웹소켓으로도 보내 봄
const DEAF_MS = 500;         // 폰의 소식은 오는데 폰이 내 것을 이만큼 못 받고 있으면 웹소켓으로도 보냄
const MARK = '\u0002';       // 웹소켓에서 '이건 빠른 길 소식'이라는 표시 (게임 소식은 { 나 [ 로 시작)
const SURE = '\u0003';       // 웹소켓에서 '번호 붙은 확실한 소식'이라는 표시 (밖에서 온 폰만)
const MAX_IN = 8 * 1024;
const OUT_HEAD = 'x-party-out'; // 문이 붙여 주는 '이 사람의 진짜 주소'
const STUN = (process.env.OUT_STUN || 'stun.l.google.com:19302,stun.cloudflare.com:3478').split(',').map((s) => s.trim().split(':')); // 공유기 바깥에서 본 내 주소를 알려 주는 곳

// 문을 거쳐 온 연결은 이 컴퓨터 안(127.0.0.1)에서 온 것으로 보임 → 게임들이 '이 컴퓨터의 큰 화면'으로 잘못 알지 않게 진짜 주소로 바꿔 둠 (게임 서버 안에서만. 허브는 스스로 함)
if (process.env.HUB_DIR && !http.Server.prototype.partyOut) {
  const emit = http.Server.prototype.emit; http.Server.prototype.partyOut = true;
  http.Server.prototype.emit = function (ev, req) {
    if ((ev === 'request' || ev === 'upgrade' || ev === 'checkContinue' || ev === 'checkExpectation') && req && req.headers[OUT_HEAD]) {
      const s = req.socket, ip = String(req.headers[OUT_HEAD]).slice(0, 64); delete req.headers[OUT_HEAD];
      if (/^(::ffff:)?127\.|^::1$/.test(s.partyOut ? '127.' : s.remoteAddress || '')) { s.partyOut = ip; Object.defineProperty(s, 'remoteAddress', { value: ip, configurable: true }); }
    }
    return emit.apply(this, arguments);
  };
}

let rtc = null, why = '';
if (process.env.LINK_RTC === '0') why = '꺼 둠 (LINK_RTC=0)';
else {
  try {
    rtc = require('node-datachannel');
    // 끊겼다 돌아왔을 때 바로 이어지게: 0.1~0.2초마다 다시 해 봄(기본은 두 배씩 늘려 10초까지 쉼), 10번이면 포기하던 것도 100번까지(0.2초씩이면 2초 만에 길을 닫아 버림)
    // 확인 신호는 모아서(패킷 수 줄이기). 진짜 크롬으로 0.15~3초 끊어 보니 돌아온 뒤 0.03초 안에 새 위치가 옴 (웹소켓은 0.1~0.6초)
    rtc.setSctpSettings({ initialRetransmitTimeout: 150, minRetransmitTimeout: 100, maxRetransmitTimeout: 200, maxRetransmitAttempts: 100, delayedSackTime: 100, heartbeatInterval: 5000 });
  } catch (e) { rtc = null; why = e && e.code === 'MODULE_NOT_FOUND' ? '부품(node-datachannel)이 없음 → 허브 폴더에서 npm install' : String((e && e.message) || e).split('\n')[0]; }
}

const now = () => performance.now();
const myIp = (req) => { const a = String((req && req.socket && req.socket.localAddress) || '').replace(/^::ffff:/, ''); return /^\d+(\.\d+){3}$/.test(a) ? a : ''; }; // 폰이 이 서버를 연 주소
// 부품(node-datachannel)은 이 컴퓨터 안(127.0.0.1)에만 열고, 폰과는 우리 문(UDP) 하나로 주고받아 옮겨 줌. 이유 둘:
//  - 부품이 직접 보내면 패킷에 '덜 급함' 표시(DSCP AF11)가 붙는데 바꿀 길이 없음. 이 표시를 '배경 작업'으로 다루는 공유기가 많아 붐빌 때 뒤로 밀림 → 옮겨 보내면 표시가 없어짐
//  - 폰에게 알려 줄 주소가 하나로 정해짐: 폰이 이 게임을 연 바로 그 주소. (맥에 연결이 여럿이어도, 폰이 자기 주소를 숨겨도 상관없음)
// 폰의 주소마다 안쪽 소켓을 하나씩 두고 부품과 이어 줌. send(b, 포트, 주소) = 우리 문으로 내보내기
function relay(send) {
  const phones = new Map(); let inPort = 0, shut = false, last = ''; // phones: 폰의 '주소:포트' → 안쪽 소켓 · last: 마지막으로 온 주소
  return {
    to(port) { inPort = port; }, at: () => last,
    take(b, r) {
      if (!inPort || shut) return; last = r.address; const k = r.address + ':' + r.port; let s = phones.get(k);
      if (!s) { if (phones.size >= 8) return; s = dgram.createSocket('udp4'); phones.set(k, s); s.on('error', () => {}); s.on('message', (x) => {
        const go = () => { if (!shut) send(x, r.port, r.address); }; go();
        // 부품은 5초마다 딱 한 번 '아직 있니?'(STUN 물음)를 보내고 30초 동안 답이 없으면 길을 닫음. 자주 끊기는 곳에서는 그 한 번이 번번이 사라질 수 있어서 세 번 더 보내 줌
        if (x.length > 20 && x[0] === 0 && x[1] === 1) for (const ms of [800, 1700, 2600]) setTimeout(go, ms).unref();
      }); s.bind(0, '127.0.0.1'); }
      s.send(b, inPort, '127.0.0.1', () => {});
    },
    close() { if (shut) return; shut = true; for (const s of phones.values()) try { s.close(); } catch { /* 이미 닫힘 */ } },
  };
}
function door(host, ready) {
  const out = dgram.createSocket('udp4'); let shut = false; const R = relay((b, port, ip) => { if (!shut) out.send(b, port, ip, () => {}); });
  out.on('error', () => {}); out.on('message', R.take);
  out.bind(0, host, () => { if (!shut) ready(out.address().port); });
  return { to: R.to, at: R.at, close() { if (shut) return; shut = true; R.close(); try { out.close(); } catch { /* 이미 닫힘 */ } } };
}

// ---------- 마당: 밖에서 온 폰들이 두드리는 UDP 문 하나 ----------
// 집 공유기는 밖에서 먼저 온 것을 막음. 지나오게 하는 방법 셋을 한꺼번에 씀 (하나만 돼도 이어짐)
//  1. 공유기에 '이 포트로 온 것은 이 컴퓨터로'를 부탁(UPnP, out/upnp.js)  2. 폰의 바깥 주소로 먼저 한 번 보내 두면(punch) 공유기가 그 폰의 답은 들여보냄  3. 알고 보니 같은 와이파이면 그 주소로 곧장
// 게임마다 하나만 열어서 모든 폰이 같이 씀. 누구 것인지는 첫 물음(STUN)에 적힌 이름표(ufrag)로 가림. 이름표가 안 맞는 것은 모두 버림
const COOKIE = 0x2112a442, privateIp = (a) => /^(0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^(22[4-9]|2[3-5]\d)\./.test(a);
function stunAttr(b, want) { // STUN 글에서 한 칸 꺼내기
  for (let i = 20; i + 4 <= b.length;) { const t = b.readUInt16BE(i), n = b.readUInt16BE(i + 2); if (i + 4 + n > b.length) return null; if (t === want) return b.subarray(i + 4, i + 4 + n); i += 4 + n + ((4 - (n & 3)) & 3); }
  return null;
}
function stunMapped(b) { const a = stunAttr(b, 0x20); if (!a || a.length < 8 || a[1] !== 1) return null; return [4, 5, 6, 7].map((i) => a[i] ^ b[i]).join('.') + ':' + (a.readUInt16BE(2) ^ (COOKIE >>> 16)); }
function stunAsk(type) { const b = Buffer.alloc(20); b.writeUInt16BE(type, 0); b.writeUInt32BE(COOKIE, 4); crypto.randomFillSync(b, 8, 12); return b; }
let yard = null, yardPort = 0;
function openYard() {
  if (yard) return yard;
  const sock = dgram.createSocket('udp4'), doors = new Map(), from = new Map(), asks = new Map(), pub = new Map(), subs = new Set(); let port = 0, map = null, shut = false, used = now(), last = '';
  const list = () => { // 폰에게 알려 줄 주소들
    if (!port) return []; const out = new Set();
    for (const L of Object.values(os.networkInterfaces() || {})) for (const a of L || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal && !a.address.startsWith('169.254.') && out.size < 4) out.add(a.address + ':' + port);
    if (map) out.add(map.ip + ':' + map.port); for (const a of pub.values()) out.add(a);
    return [...out];
  };
  const tell = () => { const s = list().join(); if (s !== last) { last = s; for (const f of subs) f(); } };
  const send = (b, p, ip) => { if (!shut) sock.send(b, p, ip, () => {}); };
  const ask = () => { for (const [h, p] of STUN) { const b = stunAsk(1), id = b.toString('hex', 8); asks.set(id, h); setTimeout(() => asks.delete(id), 5000).unref(); send(b, Number(p) || 3478, h); } };
  const Y = yard = {
    list, use() { used = now(); }, watch(f) { subs.add(f); return () => subs.delete(f); },
    door() { // 폰 하나의 자리
      const R = relay(send); let name = ''; const D = { seats: 0,
        to: R.to, at: R.at, take: R.take, name(u) { name = u; doors.set(u, D); },
        punch(ip, p) { for (const ms of [0, 60, 150, 350, 700, 1200, 2000, 3500, 5500]) setTimeout(() => { if (!D.shut) send(stunAsk(0x11), p, ip); }, ms).unref(); }, // (0x11: 답이 필요 없는 인사)
        close() { if (D.shut) return; D.shut = true; if (doors.get(name) === D) doors.delete(name); for (const [k, d] of from) if (d === D) from.delete(k); R.close(); used = now(); },
      }; return D;
    },
    close() { shut = true; if (yard === Y) yard = null; clearInterval(timer); if (map) try { map.close(); } catch { /* 무시 */ } try { sock.close(); } catch { /* 이미 닫힘 */ } },
  };
  let want = yardPort || Number(process.env.PORT) || 0; // (게임과 같은 번호로: 켤 때마다 번호가 바뀌면, 문을 '계속'으로만 여는 공유기에 쓰지 않는 문이 쌓임. 누가 쓰고 있으면 아무 번호나)
  sock.on('error', () => { if (port) return; if (!want) return Y.close(); want = 0; sock.bind(0, '0.0.0.0'); });
  sock.on('message', (b, r) => {
    const k = r.address + ':' + r.port; let d = from.get(k);
    if (b.length >= 20 && b[0] < 2 && b.readUInt32BE(4) === COOKIE) {
      const t = b.readUInt16BE(0);
      if (t === 0x101) { const id = b.toString('hex', 8, 20), h = asks.get(id); if (h) { asks.delete(id); const a = stunMapped(b); if (a) { pub.set(h, a); tell(); } return; } }
      if (t === 1) { const u = stunAttr(b, 6), e = u && doors.get(u.toString().split(':')[0]); if (e && e !== d && e.seats < 8) { e.seats++; from.set(k, e); d = e; } } // (폰 하나에 주소 8개까지: 한 폰이 자리를 다 차지해 남의 길을 끊지 못하게)
    }
    if (d) d.take(b, r);
  });
  sock.once('listening', () => {
    port = sock.address().port; tell(); ask(); for (const ms of [250, 800]) setTimeout(() => { if (!shut && !pub.size) ask(); }, ms).unref();
    if (process.env.OUT_UPNP !== '0') { let U = null; try { U = require('../out/upnp.js'); } catch { /* 없음 */ } if (U) U.open(port).then((m) => { if (!m) return; if (shut) return m.close(); map = m; tell(); }).catch(() => {}); }
  });
  sock.bind(want, '0.0.0.0'); sock.unref();
  const timer = setInterval(() => { ask(); tell(); if (!doors.size && now() - used > 180000) Y.close(); }, 20000); timer.unref(); // (자주 물어서 공유기가 내 자리를 안 치우게. 3분 동안 아무도 없으면 닫음)
  return Y;
}

function attach(ws, req) {
  if (ws.link) return ws.link;
  const out = !!(req && req.socket && req.socket.partyOut);
  const L = ws.link = { on: false, out, sure: null, outN: 0, inN: 0, hold: new Map(), send0: ws.send.bind(ws), rtc: false, seq: 0, ack: 0, ackAt: 0, headAt: 0, got: 0, meet: null, knocks: { n: 0, at: 0 }, dc: null, seen: 0, stuck: 0, deaf: 0, slowAt: 0, tryAt: 0, rest: 0, pongAt: now(), host: myIp(req), sentAt: new Float64Array(64), n: { fast: 0, slow: 0, skip: 0, late: 0 }, rtt: null };
  ws.on('message', (raw, bin) => { if (!bin) onText(ws, L, raw); });
  ws.on('pong', () => { L.pongAt = now(); if (out) raw(ws, SURE); }); // (밖에서 온 폰에게 5초마다 빈 글: 폰이 죽은 웹소켓을 알아채게)
  ws.on('close', () => drop(L)); // (폰이 나가면 문도 닫음)
  raw(ws, JSON.stringify({ t: 'link', v: 1, rtc: !!(rtc && (out || L.host)) }));
  if (out) { if (rtc) openYard().use(); ws.send = (x, ...rest) => (typeof x === 'string' ? sendBoth(L, x, rest) : L.send0(x, ...rest)); }
  return L;
}
function raw(ws, s) { if (ws.readyState === 1) (ws.link ? ws.link.send0(s) : ws.send(s)); }
// 확실한 소식을 두 길로 (웹소켓에는 늘 있으니 곧장 가는 쪽이 끊겨도 빠지는 것은 없음). 큰 것은 웹소켓으로만
function sendBoth(L, x, rest) {
  const s = (++L.outN) + '|' + x, d = L.sure; L.send0(SURE + s, ...rest);
  if (d && (s.length < 5000 || Buffer.byteLength(s) < 15000)) try { if (d.bufferedAmount() < 200000) d.sendMessage(s); } catch { L.sure = null; }
}
function takeSure(ws, L, s) { // 먼저 온 것을 번호 순서대로 하나씩만
  const i = s.indexOf('|'), n = Number(s.slice(0, i)); if (!(i > 0) || !Number.isInteger(n) || !(n > L.inN) || n > L.inN + 500) return; // (번호가 정수가 아니면 끝없이 쌓일 수 있음)
  if (!L.hold.has(n)) L.hold.set(n, s.slice(i + 1));
  while (L.hold.has(L.inN + 1)) { const x = L.hold.get(++L.inN); L.hold.delete(L.inN); if (x.charCodeAt(0) > 3) ws.emit('message', Buffer.from(x), false); }
}
function onText(ws, L, buf) {
  if (buf.length < 2) return;
  if (buf[0] === 2) return take(ws, L, buf.toString('utf8', 1)); // (MARK)
  if (buf[0] === 3) return L.out && takeSure(ws, L, buf.toString('utf8', 1)); // (SURE)
  if (buf[0] !== 123 || buf.length > MAX_IN) return;             // {
  if (buf.indexOf('"t":"link"') < 0 && buf.indexOf('"t":"rtc"') < 0) return;
  let m; try { m = JSON.parse(buf.toString()); } catch { return; }
  if (m.t === 'link') { L.on = true; return; }
  if (m.t === 'rtc' && rtc) { try { signal(ws, L, m); } catch (e) { drop(L); } }
}
// '번호,받은 번호|글' : 받은 번호(ack)는 상대가 마지막으로 받은 내 소식
function take(ws, L, s) {
  const i = s.indexOf('|'), c = s.indexOf(','); if (i < 0 || c < 0 || c > i) return;
  const seq = Number(s.slice(0, c)), ack = Number(s.slice(c + 1, i));
  L.headAt = now(); if (ack > L.ack && ack <= L.seq) { L.ack = ack; L.ackAt = L.headAt; }
  if (!seq || i + 1 >= s.length || s.charCodeAt(i + 1) < 4) return; // (받았다는 확인만 · 겹겹이 싼 것은 안 받음)
  if (seq <= L.got) { L.n.late++; return; } // 더 새것이 이미 왔음
  L.got = seq; ws.emit('message', Buffer.from(s.slice(i + 1)), false);
}
function signal(ws, L, m) {
  if (m.type === 'cand') return L.meet && L.meet.knock(m.c);
  if (m.type !== 'offer' || typeof m.sdp !== 'string' || !(L.host || L.out)) return;
  drop(L);
  const P = L.meet = meet({ out: L.out, host: L.host, sdp: m.sdp, knocks: L.knocks, say: (a) => raw(ws, JSON.stringify(Object.assign({ t: 'rtc', id: m.id }, a))) }), pc = P.pc;
  pc.onDataChannel((dc) => {
    if (L.meet !== P) return; L.seen = now();
    if (dc.getLabel() === 'sure') { if (!L.out) return; dc.onMessage((x) => { if (L.sure !== dc) return; L.seen = now(); if (typeof x === 'string' && x.length <= MAX_IN) takeSure(ws, L, x); }); dc.onClosed(() => { if (L.sure === dc) L.sure = null; }); dc.onError(() => {}); L.sure = dc; return; }
    dc.onMessage((x) => { // (isAlive: 게임들이 5초마다 보는 '살아 있음'. 웹소켓만 잠깐 막힌 폰을 내보내지 않게. 12초 넘게 막혀 있으면 끊고 새로 잇는 편이 빠름)
      if (L.dc !== dc) return; L.seen = now(); if (L.seen - L.pongAt < 12000) ws.isAlive = true; if (typeof x !== 'string' || x.length > MAX_IN) return;
      if (x[0] === '?') { try { dc.sendMessage('!' + x.slice(1) + ',' + L.got); } catch { /* 닫히는 중 */ } const a = x.split(','), r = parseInt(a[1], 10), k = parseInt(a[2], 10); if (r >= 0) L.rtt = r; L.headAt = L.seen; if (k > L.ack && k <= L.seq) { L.ack = k; L.ackAt = L.seen; } return; } // 폰이 1초마다: 살아 있는지 · 왕복 시간
      take(ws, L, x);
    });
    dc.onClosed(() => { if (L.dc === dc) L.dc = null; });
    dc.onError(() => {});
    L.dc = dc; L.stuck = 0;
  });
  P.go();
}
function drop(L) { const P = L.meet; L.meet = L.dc = L.sure = null; if (P) P.close(); }

// 폰이 보낸 제안(offer)에 답하고 문을 열어 둠. 게임 소식(위)과 음성 대화(link/voice.js)가 같이 씀. pc에 들을 것을 다 달아 둔 뒤 go()
// o: out 밖에서 온 폰 · host 폰이 연 이 컴퓨터의 주소(같은 와이파이) · sdp 제안 · knocks { n, at } 두드린 횟수(다시 이어도 이어서 셈) · say(답) · fix(답 글) 답을 고쳐 보내야 할 때
function meet(o) {
  const pc = new rtc.PeerConnection('phone', { iceServers: [], bindAddress: '127.0.0.1', maxMessageSize: 16 * 1024 }), K = o.knocks || { n: 0, at: 0 };
  let port = 0, sdp = '', inside = false, told = null, unwatch = null, shut = false;
  const answer = () => { // 문 · 답 · 안쪽 포트가 다 정해지면, 폰에게는 우리 문의 주소만 알려 줌
    if (!sdp || !inside || shut) return; let bare = sdp.replace(/a=(candidate|end-of-candidates)[^\r\n]*\r?\n/g, '');
    const u = /a=ice-ufrag:(\S+)/.exec(bare); if (o.fix) bare = o.fix(bare);
    if (o.out) { // 밖에서 온 폰: 아는 주소를 모두 알려 주고, 나중에 더 알게 되면(공유기가 늦게 답함) 그때마다 보탬
      if (!u || told) return; told = []; D.name(u[1]);
      const fresh = () => yardNow.list().filter((a) => !told.includes(a)).map((a) => { const n = told.push(a); return `candidate:${n} 1 UDP ${2130706431 - n * 256} ${a.replace(':', ' ')} typ host`; });
      o.say({ type: 'answer', sdp: put(bare, fresh()) });
      unwatch = yardNow.watch(() => { if (!shut) for (const c of fresh()) o.say({ cand: c }); }); return;
    }
    if (port) o.say({ type: 'answer', sdp: put(bare, [`candidate:1 1 UDP 2130706431 ${o.host} ${port} typ host`], true) });
  };
  const yardNow = o.out ? openYard() : null, D = o.out ? yardNow.door() : door(o.host, (p) => { port = p; answer(); });
  const P = {
    pc, get at() { return D.at(); }, // (at: 폰의 소식이 마지막으로 온 주소)
    go() {
      if (o.out) { yardNow.use(); const t = now(); K.n = Math.max(0, K.n - (t - K.at) / 1000); K.at = t; for (const c of o.sdp.match(/a=candidate[^\r\n]*/g) || []) P.knock(c); } // (폰보다 먼저 두드려야 함: 폰이 먼저 오면 어떤 공유기는 그 뒤로도 막음)
      pc.onLocalDescription((s) => { sdp = s; answer(); });
      pc.onLocalCandidate((c) => { const p = / UDP \d+ 127\.0\.0\.1 (\d+) /i.exec(c); if (p && !inside) { D.to(Number(p[1])); inside = true; answer(); } });
      pc.setRemoteDescription(o.sdp.replace(/a=candidate[^\r\n]*\r?\n/g, ''), 'offer'); // (폰의 주소는 안 씀: 폰이 우리 문을 두드리면 그때 앎)
    },
    knock(c) { // 폰의 바깥 주소로 먼저 두드림 (여섯 곳까지, 1초에 하나씩 다시 채워짐. 인터넷 주소만)
      if (!o.out || shut) return; const p = / udp \d+ (\d+\.\d+\.\d+\.\d+) (\d+) typ (?:srflx|host)/i.exec(String(c || '')); if (!p || !(p[2] > 1023 && p[2] < 65536) || (privateIp(p[1]) && !process.env.OUT_STUN) || K.n >= 6) return;
      K.n++; D.punch(p[1], Number(p[2]));
    },
    close() { if (shut) return; shut = true; if (unwatch) unwatch(); setImmediate(() => { try { pc.close(); } catch { /* 이미 닫힘 */ } }); setTimeout(() => D.close(), 300); }, // (닫는다는 인사가 나갈 틈)
  };
  return P;
}
const put = (sdp, cands, end) => { const L = cands.map((c) => 'a=' + c + '\r\n').join('') + (end ? 'a=end-of-candidates\r\n' : ''); const i = sdp.indexOf('\r\nm=', sdp.indexOf('\r\nm=') + 4); return i < 0 ? sdp + L : sdp.slice(0, i + 2) + L + sdp.slice(i + 2); }; // (주소는 첫 칸(m=)의 끝에)

// 자주 가는 소식 하나 보내기. 못 보냈으면(밀려 있으면) false: 다음 박자에 더 새것을 보내면 됨
function fast(ws, text) {
  if (!ws || ws.readyState !== 1) return false;
  const L = ws.link;
  if (!L || !L.on) { if (ws.bufferedAmount > 4096) return false; ws.send(text); return true; } // (예전 화면을 띄워 둔 폰)
  const t = now();
  if (t - L.tryAt > 150) L.rest = 3; L.tryAt = t; // (대기실처럼 서버가 쉬었다 보내는 것 → 폰이 '끊긴 시간'으로 세지 않게 별표를 붙임)
  const head = ',' + L.got + (L.rest > 0 ? (L.rest--, '*|') : '|') + text;
  // 빠른 길이 조용하거나(폰 전파가 끊겼거나 길이 죽음) 폰이 내 것만 못 받고 있으면 둘 다로 보냄: 먼저 살아난 쪽으로 이어지고, 겹친 것은 폰이 번호를 보고 버림
  // (deaf: 한 번 그러면 3초 동안. 웹소켓으로 하나 받았다고 바로 죽은 길로 돌아가지 않게)
  const wait = L.seq - L.ack; if (wait >= LIMIT_N && t - L.ackAt > DEAF_MS && t - L.headAt < STUCK_MS) L.deaf = t + 3000;
  const quiet = t - L.seen > PING_DEAD_MS || t < L.deaf;
  let n = 0, sent = false; const num = () => { if (!n) { n = ++L.seq; L.sentAt[n & 63] = t; } return n; };
  if (L.dc) {
    try {
      if (!(L.dc.bufferedAmount() > 0)) { L.stuck = 0; L.dc.sendMessage(num() + head); L.n.fast++; sent = true; if (!quiet) return true; }
      else if (!L.stuck) L.stuck = t;
      if (!quiet && t - L.stuck < STUCK_MS) { L.n.skip++; return false; }
    } catch { L.dc = null; } // (막 닫힘)
  }
  const behind = wait >= 64 || (wait >= LIMIT_N && t - L.sentAt[(L.ack + 1) & 63] > (L.out ? 600 : LIMIT_MS)); // (밖에서 돌아오는 길은 갔다 오는 데만 0.3초가 넘기도 함)
  if (ws.bufferedAmount > 4096 || (behind && t - L.slowAt < LIMIT_MS)) { if (!sent) L.n.skip++; return sent; }
  L.slowAt = t; L.send0(MARK + num() + head); L.n.slow++; return true;
}
const path = (ws) => { const L = ws && ws.link; return !L || !L.on ? 'old' : L.dc && now() - L.seen < PING_DEAD_MS ? 'fast' : 'ws'; };

module.exports = { attach, fast, path, meet, usePort: (p) => { yardPort = p; }, myIp, privateIp, ok: !!rtc, why };
