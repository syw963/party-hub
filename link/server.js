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
'use strict';
const dgram = require('dgram');
const PING_DEAD_MS = 1500;   // 빠른 길에서 이만큼 아무것도 안 오면 웹소켓으로도 보냄 (폰이 1초마다 한 번은 보냄)
const LIMIT_N = 8, LIMIT_MS = 300; // 웹소켓으로 갈 때: 폰이 못 받은 것이 8개 넘게, 0.3초 넘게 쌓이면 새로 안 쌓음 (살았는지 보려고 0.3초에 하나만)
const STUCK_MS = 300;        // 빠른 길이 이만큼 막혀 있으면 웹소켓으로도 보내 봄
const DEAF_MS = 500;         // 폰의 소식은 오는데 폰이 내 것을 이만큼 못 받고 있으면 웹소켓으로도 보냄
const MARK = '\u0002';       // 웹소켓에서 '이건 빠른 길 소식'이라는 표시 (게임 소식은 { 나 [ 로 시작)
const MAX_IN = 8 * 1024;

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
function door(ws, L, pc, ready) {
  const out = dgram.createSocket('udp4'), phones = new Map(); let inPort = 0, shut = false; // phones: 폰의 '주소:포트' → 안쪽 소켓
  out.on('error', () => {}); out.on('message', (b, r) => {
    if (!inPort || shut) return; const k = r.address + ':' + r.port; let s = phones.get(k);
    if (!s) { if (phones.size >= 8) return; s = dgram.createSocket('udp4'); phones.set(k, s); s.on('error', () => {}); s.on('message', (x) => {
      const go = () => { if (!shut) out.send(x, r.port, r.address, () => {}); }; go();
      // 부품은 5초마다 딱 한 번 '아직 있니?'(STUN 물음)를 보내고 30초 동안 답이 없으면 길을 닫음. 자주 끊기는 곳에서는 그 한 번이 번번이 사라질 수 있어서 세 번 더 보내 줌
      if (x.length > 20 && x[0] === 0 && x[1] === 1) for (const ms of [800, 1700, 2600]) setTimeout(go, ms).unref();
    }); s.bind(0, '127.0.0.1'); }
    s.send(b, inPort, '127.0.0.1', () => {});
  });
  out.bind(0, L.host, () => { if (!shut) ready(out.address().port); });
  return { to(port) { inPort = port; }, close() { if (shut) return; shut = true; try { out.close(); } catch { /* 이미 닫힘 */ } for (const s of phones.values()) try { s.close(); } catch { /* 이미 닫힘 */ } } };
}

function attach(ws, req) {
  if (ws.link) return ws.link;
  const L = ws.link = { on: false, rtc: false, seq: 0, ack: 0, ackAt: 0, headAt: 0, got: 0, pc: null, dc: null, seen: 0, stuck: 0, deaf: 0, slowAt: 0, tryAt: 0, rest: 0, door: null, pongAt: now(), host: myIp(req), sentAt: new Float64Array(64), n: { fast: 0, slow: 0, skip: 0, late: 0 }, rtt: null };
  ws.on('message', (raw, bin) => { if (!bin) onText(ws, L, raw); });
  ws.on('pong', () => { L.pongAt = now(); }); ws.on('close', () => drop(L));
  raw(ws, JSON.stringify({ t: 'link', v: 1, rtc: !!(rtc && L.host) }));
  return L;
}
function raw(ws, s) { if (ws.readyState === 1) ws.send(s); }
function onText(ws, L, buf) {
  if (buf.length < 2) return;
  if (buf[0] === 2) return take(ws, L, buf.toString('utf8', 1)); // (MARK)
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
  if (!seq || i + 1 >= s.length || s.charCodeAt(i + 1) === 2) return; // (받았다는 확인만 · 겹겹이 싼 것은 안 받음)
  if (seq <= L.got) { L.n.late++; return; } // 더 새것이 이미 왔음
  L.got = seq; ws.emit('message', Buffer.from(s.slice(i + 1)), false);
}
function signal(ws, L, m) {
  if (m.type !== 'offer' || typeof m.sdp !== 'string' || !L.host) return;
  drop(L);
  const pc = L.pc = new rtc.PeerConnection('phone', { iceServers: [], bindAddress: '127.0.0.1', maxMessageSize: 16 * 1024 });
  let port = 0, sdp = '', inside = false;
  const answer = () => { // 문 · 답 · 안쪽 포트가 다 정해지면, 폰에게는 우리 문의 주소만 알려 줌
    if (!port || !sdp || !inside || L.pc !== pc) return;
    raw(ws, JSON.stringify({ t: 'rtc', id: m.id, type: 'answer', sdp: sdp.replace(/a=(candidate|end-of-candidates)[^\r\n]*\r?\n/g, '') + `a=candidate:1 1 UDP 2130706431 ${L.host} ${port} typ host\r\na=end-of-candidates\r\n` }));
  };
  const D = L.door = door(ws, L, pc, (p) => { port = p; answer(); });
  pc.onLocalDescription((s) => { sdp = s; answer(); });
  pc.onLocalCandidate((c) => { const p = / UDP \d+ 127\.0\.0\.1 (\d+) /i.exec(c); if (p && !inside) { D.to(Number(p[1])); inside = true; answer(); } });
  pc.onDataChannel((dc) => {
    if (L.pc !== pc) return; L.seen = now();
    dc.onMessage((x) => { // (isAlive: 게임들이 5초마다 보는 '살아 있음'. 웹소켓만 잠깐 막힌 폰을 내보내지 않게. 12초 넘게 막혀 있으면 끊고 새로 잇는 편이 빠름)
      if (L.dc !== dc) return; L.seen = now(); if (L.seen - L.pongAt < 12000) ws.isAlive = true; if (typeof x !== 'string' || x.length > MAX_IN) return;
      if (x[0] === '?') { try { dc.sendMessage('!' + x.slice(1) + ',' + L.got); } catch { /* 닫히는 중 */ } const a = x.split(','), r = parseInt(a[1], 10), k = parseInt(a[2], 10); if (r >= 0) L.rtt = r; L.headAt = L.seen; if (k > L.ack && k <= L.seq) { L.ack = k; L.ackAt = L.seen; } return; } // 폰이 1초마다: 살아 있는지 · 왕복 시간
      take(ws, L, x);
    });
    dc.onClosed(() => { if (L.dc === dc) L.dc = null; });
    dc.onError(() => {});
    L.dc = dc; L.stuck = 0;
  });
  pc.setRemoteDescription(m.sdp.replace(/a=candidate[^\r\n]*\r?\n/g, ''), 'offer'); // (폰의 주소는 안 씀: 폰이 우리 문을 두드리면 그때 앎)
}
function drop(L) {
  const pc = L.pc, D = L.door; L.pc = L.dc = L.door = null; if (!pc) return;
  setImmediate(() => { try { pc.close(); } catch { /* 이미 닫힘 */ } }); if (D) setTimeout(() => D.close(), 300); // (닫는다는 인사가 나갈 틈)
}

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
  const behind = wait >= 64 || (wait >= LIMIT_N && t - L.sentAt[(L.ack + 1) & 63] > LIMIT_MS);
  if (ws.bufferedAmount > 4096 || (behind && t - L.slowAt < LIMIT_MS)) { if (!sent) L.n.skip++; return sent; }
  L.slowAt = t; ws.send(MARK + num() + head); L.n.slow++; return true;
}
const path = (ws) => { const L = ws && ws.link; return !L || !L.on ? 'old' : L.dc && now() - L.seen < PING_DEAD_MS ? 'fast' : 'ws'; };

module.exports = { attach, fast, path, ok: !!rtc, why };
