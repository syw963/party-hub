// 음성 대화(허브 쪽): 폰의 마이크 소리를 받아서, 들어야 할 폰들에게 나눠 줌. 일곱 게임과 허브 화면이 같이 씀 (폰 쪽은 public/voice.js).
//
// 폰마다 이 컴퓨터와 길(WebRTC) 하나만 염: 올라오는 칸 하나(내 마이크) + 내려오는 칸 SLOTS개(다른 사람 목소리). 폰끼리 직접 잇지 않는 까닭은,
// 여덟 명이면 길이 28개가 되어 와이파이가 막히기 때문 (와이파이는 크기가 아니라 '개수'에 막힘). 개수를 줄이려고 셋을 함
//  - 소리를 0.04초씩 묶어 보냄(PTIME) → 1초에 25개  · 말을 안 하는 사람 것은 안 나눠 줌  · 한 폰에 한꺼번에 세 사람까지
// 소리의 크기는 폰이 묶음마다 겉에 적어 줌(RFC 6464) → 여기서는 소리를 풀지도 저장하지도 않고, 겉봉(RTP)만 고쳐서 넘김
//
// 울림 막기: 큰 화면 앞에 모여 있는 사람(room)끼리는 서로 안 보냄(그냥 들림. 보내면 폰 스피커 → 옆 폰 마이크로 돌고 돌아 삑 소리가 남).
// 멀리 있는 사람에게는 방 안의 폰 가운데 가장 크게 들린 하나만 보내고(여러 마이크에 같은 말이 들어가 울리지 않게), 멀리 있는 사람이 말하는 동안은 방 안의 작은 소리를 막음
//
// 쓰는 법 (hub.js):  const V = create({ link, send(ws, 글), info(ws) → { name, out, host }, changed() });
//   V.take(ws, m)  폰이 보낸 { t:'v', … } · V.gone(ws) 웹소켓이 끊김 · V.list() 지금 이야기하는 사람들 · V.close()
'use strict';
const SLOTS = 3;             // 한 폰이 한꺼번에 듣는 사람 수
const PTIME = 40;            // 소리를 몇 ms씩 묶을지. 길면 와이파이가 편하고, 짧으면 목소리가 빨리 감
const BITRATE = 24000;       // 한 사람 목소리의 1초 크기(비트)
const OPEN_DB = 50;          // 이보다 크면 말하는 것 (0 = 가장 큼, 127 = 조용함. 보통 말소리는 20~40)
const DUCK_DB = 36;          // 멀리 있는 사람이 말하는 동안, 방 안의 마이크는 이보다 커야 통과
const ABOVE = 8;             // 그 폰의 평소 잡음보다 이만큼은 커야 말하는 것
const HANG_MS = 600;         // 말이 끊겨도 이만큼은 계속 보냄 (말끝 · 숨 쉬는 틈이 잘리지 않게)
const PRE = 2;               // 말을 시작하기 바로 앞의 묶음 두 개도 같이 보냄 (첫소리 'ㅅ · ㅎ'이 잘리지 않게)
const LEAD_MS = 300, LEAD_DB = 6; // 방 안의 대표 마이크: 0.3초 쉬었거나, 6만큼 더 큰 폰이 나타나면 바뀜
const GONE_MS = 6000, HOLD_MS = 60000; // 허브와 끊긴 폰을 기다려 주는 시간 (소리 길도 끊김 · 소리 길은 살아 있음)
const MAX = 16, MAX_SDP = 12000, LEVEL = 'urn:ietf:params:rtp-hdrext:ssrc-audio-level';
const now = () => performance.now();

// 소리 묶음(RTP)의 겉봉 읽기: { pt, seq, ts, db 크기, at 소리가 시작하는 곳, end 끝 }. 이상하면 null
function open(b, levelId) {
  if (b.length < 13 || b[0] >> 6 !== 2) return null;
  let at = 12 + (b[0] & 15) * 4, end = b.length, db = -1;
  if (b[0] & 16) {
    if (at + 4 > end) return null; const kind = b.readUInt16BE(at), stop = at + 4 + b.readUInt16BE(at + 2) * 4; if (stop > end) return null;
    if (kind === 0xbede) for (let i = at + 4; i < stop;) { const id = b[i] >> 4, n = (b[i] & 15) + 1; if (!b[i]) { i++; continue; } if (id === 15) break; if (id === levelId && i + 1 < stop) db = b[i + 1] & 127; i += 1 + n; }
    at = stop;
  }
  if (b[0] & 32) end -= b[b.length - 1];
  return end > at ? { pt: b[1] & 127, seq: b.readUInt16BE(2), ts: b.readUInt32BE(4), db, at, end } : null;
}
// 폰이 보낸 제안에서 필요한 것만: 칸(m=)마다 이름표(mid) · opus 번호 · 크기를 적는 자리 번호
function read(sdp) {
  const L = sdp.split(/\r?\nm=/).slice(1).map((s) => ({ audio: s.startsWith('audio'), mid: (/\na=mid:(\S+)/.exec(s) || [])[1], pt: Number((/\na=rtpmap:(\d+) opus\/48000/i.exec(s) || [])[1]), level: Number((new RegExp('\\na=extmap:(\\d+)(?:/\\w+)? ' + LEVEL.replace(/\./g, '\\.')).exec(s) || [])[1]) || 0 }));
  return L.length > 1 && L.length <= SLOTS + 1 && L.every((m) => m.audio && m.mid && /^[\w-]{1,16}$/.test(m.mid) && m.pt >= 96 && m.pt < 128) ? L : null;
}
// 폰에게 줄 답: 부품이 만든 것에서 열쇠만 꺼내 새로 적음 (소리를 몇 ms씩 묶을지, 조용하면 쉬기, 목소리마다 정해 둔 번호)
function write(sdp, L, ssrc) {
  const g = (re) => (re.exec(sdp) || [''])[0], same = [g(/a=ice-ufrag:\S+/), g(/a=ice-pwd:\S+/), g(/a=fingerprint:[^\r\n]+/), g(/a=setup:\w+/)];
  const out = ['v=0', 'o=- 1 1 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE ' + L.map((m) => m.mid).join(' '), 'a=ice-options:trickle ice2', 'a=msid-semantic: WMS *'];
  L.forEach((m, i) => {
    out.push(`m=audio 9 UDP/TLS/RTP/SAVPF ${m.pt}`, 'c=IN IP4 0.0.0.0', 'a=mid:' + m.mid, ...same, 'a=rtcp-mux', i ? 'a=sendonly' : 'a=recvonly', `a=rtpmap:${m.pt} opus/48000/2`, `a=fmtp:${m.pt} minptime=10;useinbandfec=1;usedtx=1;stereo=0;maxaveragebitrate=${BITRATE}`, 'a=ptime:' + PTIME, 'a=maxptime:' + PTIME);
    if (!i && m.level) out.push(`a=extmap:${m.level} ${LEVEL}`);
    if (i) out.push(`a=msid:v${i} v${i}`, `a=ssrc:${ssrc[i - 1]} cname:hub`);
  });
  return out.join('\r\n') + '\r\n';
}

function create({ link, send, info, changed = () => {} }) {
  const all = new Map(); let nextId = 1, lead = null, awayAt = -1e9, timer = 0; // all: 폰의 열쇠(k) → 사람 · lead: 방 안의 대표 마이크 · awayAt: 멀리 있는 사람이 마지막으로 말한 때
  const say = (P, m) => { if (P.ws) send(P.ws, Object.assign({ t: 'v' }, m)); };
  const talking = (P, t) => P.mic && t - P.voice < HANG_MS;

  function person(ws, k) {
    let P = all.get(k);
    if (!P) {
      if (all.size >= MAX) { const old = [...all.values()].filter((x) => !x.ws).sort((a, b) => a.lostAt - b.lostAt)[0]; if (!old) return null; out(old); } // (끊긴 채 남아 있던 자리부터 비움)
      P = { k, id: nextId++, ws: null, name: '', out: false, room: false, mic: false, ear: true, meet: null, up: false, tracks: [], pt: 111, level: 0, slots: [], noise: 55, voice: -1e9, loud: 127, seq: -1, pre: [], got: 0, gotAt: 0, lostAt: 0 };
      all.set(k, P); if (!timer) { timer = setInterval(tidy, 1000); timer.unref(); }
    }
    if (P.ws && P.ws !== ws) P.ws.voice = null; P.ws = ws; P.lostAt = 0; ws.voice = P; return P;
  }
  function take(ws, m) {
    if (m.do === 'in') { // 들어오기: k 이 화면의 열쇠(끊겼다 다시 이어도 같은 사람으로) · room 큰 화면과 같은 방인지 · mic · ear
      if (typeof m.k !== 'string' || !/^[\w-]{8,40}$/.test(m.k)) return; if (ws.voice && ws.voice.k !== m.k) out(ws.voice);
      const P = person(ws, m.k); if (!P) return send(ws, { t: 'v', do: 'full' });
      set(P, m); say(P, { do: 'in', id: P.id, up: !!P.meet, slots: ids(P) }); return changed();
    }
    const P = ws.voice; if (!P) { if (m.do === 'offer' || m.do === 'set') send(ws, { t: 'v', do: 'lost' }); return; } // (오래 끊겨 있어서 내보낸 폰: 다시 들어오라고 함)
    if (m.do === 'set') { set(P, m); return changed(); }
    if (m.do === 'out') { out(P); return changed(); }
    if (m.do === 'offer' && typeof m.sdp === 'string' && m.sdp.length < MAX_SDP) { try { dial(P, m); } catch { hang(P); say(P, { do: 'fail', id: m.id }); } return; }
    if (m.do === 'cand' && P.meet) P.meet.knock(m.c);
  }
  function set(P, m) {
    if (typeof m.room === 'boolean') P.room = m.room; if (typeof m.ear === 'boolean') P.ear = m.ear;
    if (typeof m.mic === 'boolean') { P.mic = m.mic; if (!P.mic) { P.voice = -1e9; P.pre.length = 0; } }
    for (const A of all.values()) for (const s of A.slots) if (s.who && (s.who === P || A === P) && !hears(s.who, A)) free(A, s); // (이제 안 들려야 할 목소리는 바로 비움)
  }
  function dial(P, m) {
    const L = read(m.sdp), i = info(P.ws); if (!L || !link.ok || !(i.host || i.out)) return say(P, { do: 'fail', id: m.id });
    const t = now(), ws = P.ws, K = ws.voiceTry || (ws.voiceTry = { n: 0, at: 0, last: -1e9 }); if (t - K.last < 300) return say(P, { do: 'fail', id: m.id }); K.last = t; // (K: 두드린 횟수. 열쇠를 바꿔 가며 해도 이어서 셈)
    hang(P); P.pt = L[0].pt; P.level = L[0].level; P.seq = -1; P.pre.length = 0;
    const ssrc = []; while (ssrc.length < L.length - 1) { const n = 1 + Math.floor(Math.random() * 0x7ffffffe); if (!ssrc.includes(n)) ssrc.push(n); }
    P.slots = ssrc.map((n, k) => ({ ssrc: n, pt: L[k + 1].pt, mid: L[k + 1].mid, track: null, who: null, at: -1e9, seq: Math.floor(Math.random() * 30000), ts: Math.floor(Math.random() * 1e9), dSeq: 0, dTs: 0, wall: 0 }));
    const M = P.meet = link.meet({ out: i.out, host: i.host, sdp: m.sdp, knocks: K, say: (a) => say(P, a.sdp ? { do: 'answer', id: m.id, sdp: a.sdp } : { do: 'cand', id: m.id, c: a.cand }), fix: (s) => write(s, L, ssrc) });
    M.pc.onTrack((t) => { // (붙잡아 두지 않으면 부품이 치워 버림)
      if (P.meet !== M) return; P.tracks.push(t); t.onError(() => {}); const s = P.slots.find((x) => x.mid === t.mid());
      if (s) { s.track = t; t.onMessage(() => {}); } else t.onMessage((b) => { if (P.meet === M) try { sound(P, b); } catch { /* 이상한 묶음 하나는 버림 */ } });
    });
    M.pc.onStateChange((s) => { if (P.meet !== M) return; if (s === 'connected') { P.up = true; changed(); } else if (s === 'failed' || s === 'closed' || s === 'disconnected') { hang(P); say(P, { do: 'fail', id: m.id }); changed(); } });
    M.go();
  }
  function hang(P) { // 소리 길만 닫음
    const M = P.meet; P.meet = null; P.up = false; P.voice = -1e9; P.tracks = []; P.slots = []; for (const A of all.values()) for (const s of A.slots) if (s.who === P) free(A, s); if (lead === P) lead = null; if (M) M.close();
  }
  function out(P) { hang(P); all.delete(P.k); if (P.ws) P.ws.voice = null; P.ws = null; if (!all.size) { clearInterval(timer); timer = 0; } }
  function free(A, s) { s.who = null; s.at = -1e9; say(A, { do: 'slot', slots: ids(A) }); }
  const ids = (A) => A.slots.map((x) => (x.who ? x.who.id : 0)); // 칸마다 누구 목소리인지
  const hears = (from, to) => from !== to && from.mic && to.ear && !(from.room && to.room);

  // ---------- 소리 묶음 하나가 왔을 때 ----------
  function sound(P, b) {
    if (b.length > 1500 || (b[1] >= 192 && b[1] <= 223)) return; // (1초마다 오는 통계(RTCP)는 안 씀)
    const t = now(); if (t - P.gotAt > 1000) { P.gotAt = t; P.got = 0; } if (++P.got > 130 || !P.mic) return;
    const r = open(b, P.level); if (!r || r.pt !== P.pt) return;
    const step = P.seq < 0 ? 1 : ((r.seq - P.seq + 0x8000) & 0xffff) - 0x8000; if (step <= 0 && step > -50) { if (talking(P, t)) spread(P, b, r, t); return; } P.seq = r.seq; // (뒤늦게 온 것: 크기는 안 봄)
    const db = r.db < 0 ? 40 : r.db; // (크기를 안 적어 주는 폰은 늘 말하는 것으로 봄)
    P.noise += db > P.noise ? (db - P.noise) * 0.15 : -0.02; P.noise = Math.min(OPEN_DB + ABOVE, Math.max(38, P.noise)); // 평소 잡음: 조용해지면 금방, 시끄러워지면 천천히 따라감
    P.loud = db < P.loud ? db : P.loud + (db - P.loud) * 0.2;
    const was = talking(P, t), need = P.room && t - awayAt < 250 ? DUCK_DB : OPEN_DB;
    if (db <= need && (r.db < 0 || db <= P.noise - ABOVE)) { P.voice = t; if (!P.room) awayAt = t; }
    if (!talking(P, t)) { P.pre.push({ b: Buffer.from(b), r }); if (P.pre.length > PRE) P.pre.shift(); return; }
    if (P.room && P !== lead && P.voice === t) { if (!lead || !talking(lead, t) || t - lead.voice > LEAD_MS || P.loud < lead.loud - LEAD_DB) lead = P; }
    if (!was) { for (const A of all.values()) for (const s of A.slots) if (s.who === P) s.fresh = true; for (const x of P.pre) spread(P, x.b, x.r, t); P.pre.length = 0; }
    spread(P, b, r, t);
  }
  function spread(P, b, r, t) { for (const A of all.values()) if (A.up && hears(P, A) && (!P.room || P === lead)) pass(P, A, b, r, t); }
  // 한 사람에게: 목소리마다 칸 하나를 잡아 두고, 번호와 시각이 이어지게 겉봉을 고쳐 보냄 (칸의 주인이 바뀌어도 폰에게는 끊김 없는 한 줄기)
  function pass(P, A, b, r, t) {
    let s = A.slots.find((x) => x.who === P);
    if (!s && P.room && (s = A.slots.find((x) => x.track && x.who && x.who.room))) { s.who = P; s.fresh = true; say(A, { do: 'slot', slots: ids(A) }); } // (방 안의 소리는 늘 하나만 오니, 대표 마이크가 바뀌어도 같은 칸을 이어 씀)
    if (!s) {
      for (const x of A.slots) if (x.track && (!x.who || t - x.at > HANG_MS) && (!s || x.at < s.at)) s = x; if (!s) return; // (세 사람이 이미 말하는 중)
      const other = s.who !== P; s.who = P; s.fresh = true; if (other) say(A, { do: 'slot', slots: ids(A) });
    }
    if (s.fresh) { // 새로 말을 시작함: 번호는 바로 이어지고, 시각은 그동안 흐른 만큼
      s.fresh = false; s.dSeq = (s.seq + 1 - r.seq) & 0xffff; s.dTs = (s.ts + Math.max(PTIME, Math.min(60000, t - s.wall)) * 48 - r.ts) >>> 0; s.first = true;
    }
    const seq = (r.seq + s.dSeq) & 0xffff, ts = (r.ts + s.dTs) >>> 0, x = Buffer.allocUnsafe(12 + r.end - r.at);
    x[0] = 0x80; x[1] = s.pt | (s.first ? 128 : 0); x.writeUInt16BE(seq, 2); x.writeUInt32BE(ts, 4); x.writeUInt32BE(s.ssrc, 8); b.copy(x, 12, r.at, r.end); s.first = false;
    const d = (seq - s.seq) & 0xffff; if (d > 0 && d < 0x8000) { s.seq = seq; s.ts = ts; s.wall = t; } s.at = t;
    try { s.track.sendMessageBinary(x); } catch { /* 닫히는 중 */ }
  }

  function tidy() { // 1초마다: 허브와 끊긴 채 소리도 안 오는 폰은 내보냄
    const t = now(); let n = 0; for (const P of [...all.values()]) if (!P.ws && t - P.lostAt > (P.up ? HOLD_MS : GONE_MS)) { out(P); n++; } if (n) changed();
  }
  return {
    take, gone(ws) { const P = ws.voice; if (P && P.ws === ws) { P.ws = null; P.lostAt = now(); } ws.voice = null; },
    list() { const t = now(); return [...all.values()].map((P) => { if (P.ws) P.name = info(P.ws).name; return { id: P.id, name: P.name, mic: P.mic, ear: P.ear, room: P.room, up: P.up, talk: talking(P, t) }; }); },
    // 폰이 이 컴퓨터와 같은 와이파이에 있는지 (밖에서 오는 주소로 들어왔어도, 소리가 오는 주소를 보면 앎)
    near: (ws) => { const P = ws.voice, a = P && P.meet && P.meet.at; return a ? link.privateIp(a) : null; },
    close() { for (const P of [...all.values()]) out(P); },
  };
}

module.exports = { create, open, read, write, SLOTS, PTIME };
