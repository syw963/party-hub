// FENCE PARTY 서버: 1대1 펜싱. 노트북은 큰 화면(서버 · 판정), 폰은 터치 컨트롤러.
// - 메인 화면(노트북): http://localhost:PORT/host
// - 폰: http://<노트북 주소>:PORT/  (터치만 쓰니까 HTTPS · WebRTC 없이 카트 · 페인트볼처럼 웹소켓으로 주고받음)
// - 판정은 전부 서버가 함 (찌르기가 닿는 순간, 막기 시간 창, 점수). 폰은 '무엇을 눌렀는지'만 보냄.
// - 대기열: 들어온 순서대로 줄을 서고, 이긴 사람이 남아서 다음 도전자를 받음 (연승 제한 있음)
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { exec } = require('child_process');
const { WebSocketServer } = require('ws');
const qrcode = require('qrcode-generator');

const PUBLIC_DIR = path.join(__dirname, 'public');
let port = Number(process.env.PORT) || 3003;
const MAX_PLAYERS = 8;

// ---------- 규칙 (시간은 ms, 거리는 m) ----------
const TICK_MS = 1000 / 60;
const PISTE = 6.5;          // 피스트(경기장) 반 길이
const START_X = 2.0;        // 시작 자리 (가운데에서)
const MIN_GAP = 0.7;        // 두 사람이 이보다 가까워지지 않음
const BODY = 0.22;          // 몸 중심에서 앞면까지
const REACH0 = 1.5;         // 가만히 있을 때 몸 중심에서 칼끝까지
const SPEED_F = 2.2, SPEED_B = 1.7; // 앞으로 / 뒤로 걷는 빠르기 (m/s)
// wind: 준비 동작 · act: 칼이 뻗는 구간(이때만 닿음) · rec: 거두는 시간(빈틈) · ext: 팔이 더 뻗는 길이 · step: 몸이 앞으로 나가는 길이
const ATK = {
  lunge: { wind: 70, act: 140, rec: 300, ext: 0.45, step: 0.6 },
  riposte: { wind: 0, act: 130, rec: 260, ext: 0.45, step: 0.5 },
  heavy: { wind: 130, act: 170, rec: 560, ext: 0.6, step: 1.0 },
};
const PARRY_WIN = 150;      // 막기(패리): 찌르기가 닿기 전 이 시간 안에 쓸었으면 성공
const PARRY_LATE = 40;      // 닿은 뒤 이만큼 늦게 온 막기도 봐줌 (와이파이 지연 여유). 판정은 닿고 나서 이만큼 뒤에 내림
const PARRY_REC = 260;      // 막기 뒤 빈틈 (막기만 계속 누르지 못하게)
const STUN_PARRIED = 520;   // 막힌 쪽이 굳는 시간
const RIPOSTE_WIN = 700;    // 막은 쪽의 반격 찬스 (이 안에 찌르면 준비 동작 없이 바로 나감)
const RECOIL_MS = 260;      // 같은 높이 칼에 막혀 튕겨 나는 시간
const CHARGE_MIN = 450;     // 강한 찌르기: 이만큼 모아야 나감
const CHARGE_MAX = 2000;    // 이만큼 모으면 저절로 나감
const DOUBLE_MS = 40;       // 두 사람 칼이 이 안에 같이 닿으면 동시 찌르기 (점수 없음)
const HITSTOP_TOUCH = 100, HITSTOP_CLASH = 60; // 맞았을 때 / 칼끼리 부딪혔을 때 잠깐 멈춤
const TOUCH_PAUSE = 1500, READY_MS = 1100, OVER_MS = 4500;
const MAX_STREAK = 3;       // 이만큼 연속으로 이기면 (3명 이상일 때) 줄 뒤로 가서 쉬어요
const COLORS = ['#2f8bff', '#ff3d5a', '#3ddc5b', '#ffc21a', '#b05cff', '#ff8a1a', '#1fd6c8', '#ff5cc8'];

// ---------- 허브(party-hub) ----------
// 허브로 켜지면 HUB_URL이 넘어옴. 로그인은 허브에서 하고, 여기는 폰이 가져온 표(token)를 허브에 물어 누구인지 앎.
const HUB_URL = process.env.HUB_URL || null, HUB_PORT = Number(process.env.HUB_PORT) || 0, HUB_DIR = process.env.HUB_DIR || null;
function hubWho(token, cb) {
  if (!HUB_URL || typeof token !== 'string' || token.length < 10 || token.length > 100) return cb(null);
  let done = false; const fin = (v) => { if (!done) { done = true; cb(v); } };
  const req = http.get(HUB_URL + '/api/who?t=' + encodeURIComponent(token), (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => { try { const j = JSON.parse(b); fin(typeof j.id === 'string' ? j.id : null); } catch { fin(null); } }); });
  req.on('error', () => fin(null)); req.setTimeout(3000, () => { req.destroy(); fin(null); });
}

// ---------- 네트워크 주소 ----------
const isV4 = (a) => a.family === 'IPv4' || a.family === 4;
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces() || {})) for (const a of list || []) if (isV4(a) && !a.internal && !a.address.startsWith('169.254.')) out.push({ name, address: a.address });
  const rank = (n) => (n === 'en0' ? 0 : /^en\d+$/.test(n) ? 1 : /^(eth|wl)/.test(n) ? 2 : 3);
  return out.sort((a, b) => rank(a.name) - rank(b.name));
}
function joinUrl() {
  const lan = lanAddresses();
  return `http://${process.env.HOST_IP || (lan[0] && lan[0].address) || 'localhost'}:${HUB_PORT || port}/`; // (허브로 켰으면 QR은 허브 주소)
}
function isLocal(addr) {
  const a = String(addr || '').replace(/^::ffff:/, '');
  if (!a) return false;
  if (a === '127.0.0.1' || a === '::1') return true;
  for (const list of Object.values(os.networkInterfaces() || {})) for (const i of list || []) if (i.address === a) return true;
  return false;
}

// ---------- 사람 · 대기열 ----------
const players = new Map(); // key(폰이 만든 비밀 값) → { key, id, name, color, ws, up, acct, bot, wins, streak, lostAt }
const byId = (id) => { for (const p of players.values()) if (p.id === id) return p; return null; };
let nextId = 1;
let order = [];             // 줄 선 순서 (아이디). [0] 대 [1]이 지금 경기
const hosts = new Set();
let phase = 'lobby';        // lobby → ready → fight → touch → (ready … ) → over → ready (다음 경기)
let phaseEnd = 0;
let target = 5;             // 몇 점 먼저 내면 이기는지
let bout = null;            // { L, R } 펜서 둘
let lastWin = null;         // 직전 경기 결과 (화면 표시용)
let simT = 0, lastReal = Date.now(), freezeUntil = 0;
const cleanName = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);
const validKey = (k) => typeof k === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(k);
function freeColor() { const used = new Set([...players.values()].map((p) => p.color)); return COLORS.find((c) => !used.has(c)) || COLORS[nextId % COLORS.length]; }

// ---------- 펜서 ----------
function fencer(p, side) {
  return { id: p.id, p, side, face: side === 'L' ? 1 : -1, x: side === 'L' ? -START_X : START_X, mv: 0, line: 1, st: 'idle', stT: 0, stEnd: 0, atk: null, parryAt: -1e9, ripUntil: -1e9, chgAt: 0, score: 0 };
}
function setSt(f, st, dur) { f.st = st; f.stT = simT; f.stEnd = dur ? simT + dur : 0; }
function other(f) { return bout && (f === bout.L ? bout.R : bout.L); }
const fighting = () => phase === 'fight' && bout;
// 칼이 지금 얼마나 뻗었는지 (0..1) — 공격 중일 때
function extK(f) {
  if (f.st !== 'atk' || !f.atk) return 0;
  const s = ATK[f.atk.type], e = simT - f.stT;
  if (f.atk.hold) return 1; // 닿아서 판정을 기다리는 중
  if (e < s.wind) return 0;
  if (e < s.wind + s.act) return Math.min(1, (e - s.wind) / (s.act * 0.6));
  return Math.max(0, 1 - (e - s.wind - s.act) / s.rec);
}
const tipX = (f) => f.x + f.face * (REACH0 + extK(f) * ATK[f.atk ? f.atk.type : 'lunge'].ext);

function startAttack(f, type) {
  f.atk = { type, contactAt: 0, done: false, hold: false, prevK: 0 };
  setSt(f, 'atk');
  fxAll({ k: type === 'heavy' ? 'heavy' : 'swing', side: f.side });
}
function act(f, a, v) {
  if (a === 'line') { const n = Number(v); if (n === 0 || n === 1 || n === 2) f.line = n; return; }
  if (!fighting()) return;
  const free = f.st === 'idle';
  if (a === 'lunge') {
    if (!free && f.st !== 'charge') return;
    startAttack(f, simT < f.ripUntil ? 'riposte' : 'lunge'); f.ripUntil = -1e9;
  } else if (a === 'parry') {
    if (!free && f.st !== 'charge') return;
    f.parryAt = simT; setSt(f, 'parry', PARRY_WIN + PARRY_REC);
    // 이미 닿아서 판정을 기다리는 상대 찌르기가 있으면 바로 확인 (늦게 온 막기 여유)
  } else if (a === 'charge') {
    if (!free) return;
    f.chgAt = simT; setSt(f, 'charge');
    fxAll({ k: 'charge', side: f.side });
  } else if (a === 'release') {
    if (f.st !== 'charge') return;
    if (simT - f.chgAt >= CHARGE_MIN) startAttack(f, 'heavy');
    else { setSt(f, 'idle'); fxAll({ k: 'chargeoff', side: f.side }); }
  } else if (a === 'cancel') {
    if (f.st === 'charge') { setSt(f, 'idle'); fxAll({ k: 'chargeoff', side: f.side }); }
  }
}

function step(dt) {
  const { L, R } = bout;
  for (const f of [L, R]) {
    // 상태가 끝났는지
    if (f.stEnd && simT >= f.stEnd) setSt(f, 'idle');
    if (f.st === 'charge' && simT - f.chgAt >= CHARGE_MAX) startAttack(f, 'heavy');
    if (f.st === 'atk' && !f.atk.hold) {
      const s = ATK[f.atk.type];
      const k = extK(f), e = simT - f.stT;
      if (e < s.wind + s.act) { f.x += f.face * s.step * Math.max(0, k - f.atk.prevK); f.atk.prevK = Math.max(f.atk.prevK, k); }
      if (e >= s.wind + s.act + s.rec) { f.atk = null; setSt(f, 'idle'); }
    }
    // 걷기 (screen 방향: +1 오른쪽)
    let sp = 0;
    if (f.st === 'idle') sp = 1; else if (f.st === 'charge') sp = 0.45; else if (f.st === 'parry') sp = 0.6;
    if (sp && f.mv) f.x += f.mv * (f.mv * f.face > 0 ? SPEED_F : SPEED_B) * sp * dt;
    if (f.st === 'recoil') f.x -= f.face * 1.2 * dt;
  }
  // 겹치지 않게 · 피스트 밖으로 안 나가게
  if (R.x - L.x < MIN_GAP) { const mid = (L.x + R.x) / 2; L.x = mid - MIN_GAP / 2; R.x = mid + MIN_GAP / 2; }
  if (L.x < -PISTE) L.x = -PISTE; if (R.x > PISTE) R.x = PISTE;
  if (R.x - L.x < MIN_GAP) { if (L.x <= -PISTE) R.x = L.x + MIN_GAP; else L.x = R.x - MIN_GAP; }

  // 칼끝이 상대 몸에 닿았는지 (뻗는 구간에서만)
  for (const f of [L, R]) {
    if (f.st !== 'atk' || f.atk.done || f.atk.contactAt) continue;
    const s = ATK[f.atk.type], e = simT - f.stT;
    if (e < s.wind || e >= s.wind + s.act) continue;
    const o = other(f);
    if (f.face * (tipX(f) - (o.x - o.face * BODY)) >= 0) { f.atk.contactAt = simT; f.atk.hold = true; }
  }
  // 판정 (닿고 PARRY_LATE 뒤. 막기가 이미 들어와 있으면 바로)
  const due = (f) => f.st === 'atk' && f.atk.hold && !f.atk.done && (simT - f.atk.contactAt >= PARRY_LATE || parryOk(other(f), f.atk.contactAt));
  const dL = due(L), dR = due(R);
  if (dL || dR) {
    const pend = (f) => f.st === 'atk' && f.atk.hold && !f.atk.done;
    if (pend(L) && pend(R) && Math.abs(L.atk.contactAt - R.atk.contactAt) <= DOUBLE_MS) {
      // 둘 다 같이 닿음 → 동시 찌르기: 점수 없이 다시
      L.atk.done = R.atk.done = true;
      return point(null, 'double');
    }
    resolve(dL ? L : R);
  }
}
function parryOk(d, contactAt) { return d.parryAt >= contactAt - PARRY_WIN && d.parryAt <= contactAt + PARRY_LATE; }

function resolve(a) {
  const d = other(a), type = a.atk.type;
  a.atk.done = true; a.atk.hold = false;
  const parried = parryOk(d, a.atk.contactAt);
  if (type === 'heavy') {
    // 강한 찌르기는 막기 · 같은 높이 칼로 못 막음 (가드 브레이크). 대신 늦고, 빗나가면 빈틈이 큼
    const guarded = parried || (d.line === a.line && (d.st === 'idle' || d.st === 'parry'));
    return point(a, guarded ? 'break' : 'heavy');
  }
  if (parried) {
    setSt(a, 'stun', STUN_PARRIED); a.atk = null;
    setSt(d, 'idle'); d.ripUntil = simT + RIPOSTE_WIN;
    freezeUntil = Date.now() + HITSTOP_CLASH;
    fxAll({ k: 'parried', side: d.side, x: (a.x + d.x) / 2 });
    fxTo(d, 'parry_ok'); fxTo(a, 'parried');
    return;
  }
  if (d.line === a.line && (d.st === 'idle' || d.st === 'recoil')) {
    setSt(a, 'recoil', RECOIL_MS); a.atk = null;
    freezeUntil = Date.now() + HITSTOP_CLASH;
    fxAll({ k: 'blocked', side: d.side, x: (a.x + d.x) / 2, line: a.line });
    fxTo(d, 'block_ok'); fxTo(a, 'blocked');
    return;
  }
  point(a, type === 'riposte' ? 'riposte' : 'lunge');
}

function point(a, kind) {
  const now = Date.now();
  freezeUntil = now + HITSTOP_TOUCH;
  phase = 'touch'; phaseEnd = now + HITSTOP_TOUCH + TOUCH_PAUSE;
  if (!a) { fxAll({ k: 'double', x: (bout.L.x + bout.R.x) / 2 }); fxTo(bout.L, 'blocked'); fxTo(bout.R, 'blocked'); }
  else {
    a.score++;
    const d = other(a);
    fxAll({ k: 'touch', side: a.side, kind, x: d.x - d.face * BODY, line: a.line, score: [bout.L.score, bout.R.score] });
    fxTo(a, 'hit'); fxTo(d, kind === 'break' ? 'broken' : 'hurt');
  }
  pushAll();
}

function resetBoutPositions() {
  for (const f of [bout.L, bout.R]) { f.x = f.side === 'L' ? -START_X : START_X; f.atk = null; setSt(f, 'idle'); f.ripUntil = -1e9; f.parryAt = -1e9; }
}

// ---------- 경기 진행 ----------
function startBout() {
  order = order.filter((id) => byId(id));
  if (order.length < 2) { bout = null; phase = 'lobby'; return pushAll(); }
  const a = byId(order[0]), b = byId(order[1]);
  for (const q of [a, b]) if (q.bot) { q.bot.jobs = []; q.bot.reacting = false; }
  bout = { L: fencer(a, 'L'), R: fencer(b, 'R') };
  phase = 'ready'; phaseEnd = Date.now() + READY_MS + 900;
  fxAll({ k: 'bout' });
  console.log(`  경기: ${a.name} 대 ${b.name}`);
  pushAll();
}
function endBout(winSide) {
  const W = bout[winSide], Lo = other(W);
  W.p.wins++; W.p.streak++; Lo.p.streak = 0;
  lastWin = { name: W.p.name, color: W.p.color, score: [bout.L.score, bout.R.score], streak: W.p.streak };
  console.log(`  ${W.p.name} 승 (${bout.L.score}:${bout.R.score})`);
  // 진 사람은 줄 맨 뒤로, 이긴 사람은 남음 (연승 제한에 걸리면 이긴 사람도 맨 뒤로)
  order = order.filter((id) => id !== W.id && id !== Lo.id);
  if (W.p.streak >= MAX_STREAK && order.length >= 1) { order.push(Lo.id, W.id); W.p.streak = 0; lastWin.rest = true; }
  else order = [W.id, ...order, Lo.id];
}
function forfeit(f) { // 경기 중인 사람이 오래 끊김 → 상대 승
  const o = other(f); o.score = Math.max(o.score, target);
  phase = 'over'; phaseEnd = Date.now() + OVER_MS;
  endBout(o.side); fxAll({ k: 'over', side: o.side, forfeit: true }); pushAll();
}

function tick() {
  const real = Date.now(), dt = Math.min(100, real - lastReal); lastReal = real;
  if (bout && phase !== 'lobby') {
    for (const f of [bout.L, bout.R]) if (!f.p.bot && !f.p.up && real - f.p.lostAt > 10000 && phase !== 'over') return forfeit(f);
    if (real >= freezeUntil) {
      if (phase === 'fight') { simT += dt; bots(real); step(dt / 1000); }
      if (phase === 'touch' && real >= phaseEnd) {
        const w = bout.L.score >= target ? 'L' : bout.R.score >= target ? 'R' : null;
        if (w) { phase = 'over'; phaseEnd = real + OVER_MS; endBout(w); fxAll({ k: 'over', side: w }); }
        else { resetBoutPositions(); phase = 'ready'; phaseEnd = real + READY_MS; }
        pushAll();
      } else if (phase === 'ready' && real >= phaseEnd) { phase = 'fight'; fxAll({ k: 'go' }); pushAll(); }
      else if (phase === 'over' && real >= phaseEnd) startBout();
    }
  }
  hostFrame(real);
}
setInterval(tick, TICK_MS);

// ---------- 연습 상대 (봇) ----------
let botSeq = 0;
function addBot() {
  if (players.size >= MAX_PLAYERS) return;
  const id = nextId++; botSeq++;
  const p = { key: 'bot' + id, id, name: '연습 로봇 ' + botSeq, color: freeColor(), ws: null, up: true, acct: null, bot: { next: 0, jobs: [], want: 2.6 }, wins: 0, streak: 0, lostAt: 0 };
  players.set(p.key, p); order.push(id); pushAll();
}
function bots(real) {
  for (const f of [bout.L, bout.R]) {
    const B = f.p.bot; if (!B) continue;
    for (let i = B.jobs.length - 1; i >= 0; i--) if (real >= B.jobs[i].at) { const j = B.jobs.splice(i, 1)[0]; j.fn(); }
    if (real < B.next) continue;
    B.next = real + 60 + Math.random() * 60;
    const o = other(f), gap = Math.abs(o.x - f.x);
    const lungeReach = REACH0 + ATK.lunge.ext + ATK.lunge.step + BODY;
    if (simT < f.ripUntil && f.st === 'idle') { act(f, 'lunge'); continue; }
    // 상대가 찌르러 오면: 막기(시간 맞추기) 또는 같은 높이로 막기
    if (o.st === 'atk' && o.atk && !o.atk.done && !B.reacting) {
      B.reacting = true;
      const r = Math.random();
      if (o.atk.type === 'heavy') { f.mv = -f.face; B.jobs.push({ at: real + 400, fn: () => { B.reacting = false; } }); }
      else if (r < 0.4) B.jobs.push({ at: real + 40 + Math.random() * 90, fn: () => { act(f, 'parry'); B.reacting = false; } });
      else if (r < 0.65) { f.line = o.line; B.jobs.push({ at: real + 300, fn: () => { B.reacting = false; } }); }
      else B.jobs.push({ at: real + 300, fn: () => { B.reacting = false; } });
      continue;
    }
    if (o.st === 'charge') { // 모으는 중: 빈틈이면 찌르고, 아니면 물러남
      if (gap < lungeReach - 0.05 && Math.random() < 0.3 && f.st === 'idle') act(f, 'lunge'); else f.mv = -f.face;
      continue;
    }
    if (f.st === 'charge') continue;
    if (Math.random() < 0.02) f.line = Math.floor(Math.random() * 3);
    if (Math.random() < 0.04) B.want = lungeReach - 0.5 + Math.random() * 0.9; // (가끔은 찌를 수 있는 거리까지 들어감)
    const diff = gap - B.want;
    f.mv = Math.abs(diff) < 0.15 ? 0 : diff > 0 ? f.face : -f.face;
    const heavyReach = REACH0 + ATK.heavy.ext + ATK.heavy.step + BODY;
    if (f.st === 'idle' && gap > lungeReach && gap < heavyReach - 0.3 && o.st !== 'atk' && Math.random() < 0.012) { act(f, 'charge'); B.jobs.push({ at: real + 480 + Math.random() * 250, fn: () => act(f, 'release') }); }
    else if (f.st === 'idle' && gap < lungeReach - 0.08 && Math.random() < 0.13) {
      if (Math.random() < 0.1) { act(f, 'charge'); B.jobs.push({ at: real + 520 + Math.random() * 300, fn: () => act(f, 'release') }); }
      else act(f, 'lunge');
    } else if (f.st === 'idle' && o.st === 'atk' && o.atk && o.atk.done && gap < lungeReach && Math.random() < 0.5) act(f, 'lunge'); // 빗나간 상대를 벌함
  }
}

// ---------- 보내기 ----------
function send(ws, m) { if (ws && ws.readyState === 1) ws.send(typeof m === 'string' ? m : JSON.stringify(m)); }
function fxAll(m) { const s = JSON.stringify(Object.assign({ t: 'fx' }, m)); for (const ws of hosts) send(ws, s); }
function fxTo(f, k) { if (f.p.ws) send(f.p.ws, { t: 'fx', k }); }
function fv(f) {
  return { id: f.id, name: f.p.name, color: f.p.color, side: f.side, score: f.score, x: Math.round(f.x * 1000) / 1000, st: f.st, e: Math.round(simT - f.stT), ext: Math.round(extK(f) * 100) / 100, type: f.atk ? f.atk.type : null, line: f.line, chg: f.st === 'charge' ? Math.min(1, (simT - f.chgAt) / CHARGE_MIN) : 0, rip: simT < f.ripUntil, mv: f.mv };
}
function queueList() { return order.map((id) => byId(id)).filter(Boolean).map((p) => ({ id: p.id, name: p.name, color: p.color, bot: !!p.bot, up: !!p.up, wins: p.wins, streak: p.streak, acct: p.acct })); }
function hostSnap() {
  return { t: 'snap', phase, target, cd: Math.max(0, phaseEnd - Date.now()), queue: queueList(), bout: bout ? { L: fv(bout.L), R: fv(bout.R) } : null, last: lastWin, url: joinUrl(), max: MAX_PLAYERS };
}
let lastHost = 0;
function hostFrame(real) { // 경기 중엔 초당 30번, 아니면 바뀔 때만
  if (!hosts.size) return;
  if (bout && phase !== 'lobby' && real - lastHost >= 33) { lastHost = real; const s = JSON.stringify(hostSnap()); for (const ws of hosts) send(ws, s); }
}
let pushTimer = null;
function pushAll() { // 폰 · 메인 화면에 상태 알림 (모아서)
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const s = JSON.stringify(hostSnap()); for (const ws of hosts) send(ws, s);
    for (const p of players.values()) if (p.ws) phoneState(p);
  }, 30);
}
function phoneState(p) {
  const pos = order.indexOf(p.id);
  const f = bout && (bout.L.id === p.id ? bout.L : bout.R.id === p.id ? bout.R : null);
  const o = f && other(f);
  const m = {
    t: 'me', phase, target, pos, n: order.length,
    side: f ? f.side : null, score: f ? f.score : 0, line: f ? f.line : 1,
    opp: o ? { name: o.p.name, color: o.p.color, score: o.score } : null,
    fight: bout ? [{ name: bout.L.p.name, color: bout.L.p.color, score: bout.L.score }, { name: bout.R.p.name, color: bout.R.p.color, score: bout.R.score }] : null,
    next: !f && order[2] === p.id, wins: p.wins, streak: p.streak, last: lastWin,
  };
  const s = JSON.stringify(m);
  if (s !== p.lastSent) { p.lastSent = s; send(p.ws, s); }
}

// ---------- 메시지 ----------
function onHost(ws, m) {
  if (m.t === 'start') { if (phase === 'lobby' && order.length >= 2) { if ([3, 5, 7].includes(m.target)) target = m.target; startBout(); } return; }
  if (m.t === 'target') { if ([3, 5, 7].includes(m.v) && phase === 'lobby') { target = m.v; pushAll(); } return; }
  if (m.t === 'stop') { bout = null; phase = 'lobby'; lastWin = null; pushAll(); return; }
  if (m.t === 'bot') { addBot(); return; }
  if (m.t === 'unbot') { // 대기열 뒤쪽 봇부터 뺌 (경기 중인 봇은 그대로)
    const ids = order.slice().reverse().map(byId).filter((p) => p && p.bot && !(bout && (bout.L.id === p.id || bout.R.id === p.id)));
    if (ids[0]) { players.delete(ids[0].key); order = order.filter((x) => x !== ids[0].id); pushAll(); }
    return;
  }
  if (m.t === 'kick') { // 끊긴 사람 빼기
    const p = byId(m.id); if (!p || (bout && (bout.L.id === p.id || bout.R.id === p.id))) return;
    players.delete(p.key); order = order.filter((x) => x !== p.id); pushAll();
  }
}
function onPhone(ws, m) {
  if (m.t === 'auth' && HUB_URL) return hubWho(m.hub, (id) => { ws.acct = id || null; if (ws.player) ws.player.acct = ws.acct; send(ws, { t: 'acct', ok: !!id, id: id || null }); pushAll(); });
  if (m.t === 'hello') {
    const p = validKey(m.key) ? players.get(m.key) : null;
    if (p) attach(ws, p); else send(ws, { t: 'you', id: null, full: players.size >= MAX_PLAYERS });
    return;
  }
  if (m.t === 'join') {
    if (!validKey(m.key)) return;
    const name = cleanName(m.name);
    if (!name) return send(ws, { t: 'error', code: 'bad_name' });
    let p = players.get(m.key);
    if (!p) {
      if (players.size >= MAX_PLAYERS) return send(ws, { t: 'error', code: 'full' });
      p = { key: m.key, id: nextId++, name, color: freeColor(), ws: null, up: false, acct: ws.acct || null, bot: null, wins: 0, streak: 0, lostAt: 0 };
      players.set(m.key, p); order.push(p.id);
      console.log(`  + ${name}`);
    } else p.name = name;
    attach(ws, p); return;
  }
  const p = ws.player; if (!p) return;
  const f = bout && (bout.L.id === p.id ? bout.L : bout.R.id === p.id ? bout.R : null);
  if (m.t === 'in') { if (f) { const v = Number(m.mv); f.mv = v > 0.3 ? 1 : v < -0.3 ? -1 : 0; } return; }
  if (m.t === 'act') { if (f && typeof m.a === 'string') { act(f, m.a, m.v); if (m.a === 'line') pushAll(); } return; }
  if (m.t === 'cheer') { const now = Date.now(); if (!f && now - (p.cheerAt || 0) > 350) { p.cheerAt = now; fxAll({ k: 'cheer', side: m.side === 'R' ? 'R' : 'L', color: p.color }); } return; }
  if (m.t === 'leave') {
    if (f) return; // 경기 중엔 못 나감
    players.delete(p.key); order = order.filter((x) => x !== p.id); ws.player = null; send(ws, { t: 'you', id: null }); pushAll();
  }
}
function attach(ws, p) {
  if (p.ws && p.ws !== ws) { try { p.ws.close(); } catch { /* 무시 */ } }
  p.ws = ws; p.up = true; p.lastSent = ''; ws.player = p;
  if (ws.acct) p.acct = ws.acct;
  send(ws, { t: 'you', id: p.id, name: p.name, color: p.color });
  pushAll();
}

// ---------- HTTP ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
function sendFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}
const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (p.includes('\0')) { res.writeHead(400); return res.end(); }
  if (p === '/') return sendFile(res, path.join(PUBLIC_DIR, 'play.html'));
  if (p === '/host') {
    if (!isLocal(req.socket.remoteAddress)) { res.writeHead(302, { Location: '/' }); return res.end(); }
    return sendFile(res, path.join(PUBLIC_DIR, 'host.html'));
  }
  if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (p === '/hub.js') { // 허브 연결 스크립트 (허브 없이 켰으면 window.HUB = null)
    res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store' });
    if (!HUB_URL) return res.end('window.HUB = null;');
    let boot = ''; try { boot = fs.readFileSync(path.join(HUB_DIR || '', 'public', 'hubboot.js'), 'utf8'); } catch { /* 허브 파일을 못 찾음 */ }
    return res.end('window.HUB_CFG = ' + JSON.stringify({ port: HUB_PORT, game: process.env.HUB_GAME || 'fence' }) + ';\n' + (boot || 'window.HUB = null;'));
  }
  if (p === '/api/info') { res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ url: joinUrl() })); }
  if (p === '/qr.svg') {
    const qr = qrcode(0, 'M'); qr.addData(joinUrl()); qr.make();
    res.writeHead(200, { 'Content-Type': TYPES['.svg'], 'Cache-Control': 'no-store' });
    return res.end(qr.createSvgTag({ cellSize: 8, margin: 0, scalable: true }));
  }
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  sendFile(res, file);
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 });
wss.on('error', () => {});
wss.on('connection', (ws, req) => {
  ws.local = isLocal(req.socket.remoteAddress); ws.isAlive = true; ws.player = null; ws.role = null; ws.acct = null;
  try { req.socket.setNoDelay(true); } catch { /* 무시 */ }
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(String(raw)); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'host') { if (!ws.local) return send(ws, { t: 'error', code: 'host_local_only' }); ws.role = 'host'; hosts.add(ws); return send(ws, hostSnap()); }
    if (ws.role === 'host') return onHost(ws, m);
    onPhone(ws, m);
  });
  ws.on('close', () => {
    hosts.delete(ws);
    const p = ws.player;
    if (p && p.ws === ws) {
      p.ws = null; p.up = false; p.lostAt = Date.now();
      const f = bout && (bout.L.id === p.id ? bout.L : bout.R.id === p.id ? bout.R : null);
      if (f) f.mv = 0;
      setTimeout(() => { // 경기 중이 아니면 30초 뒤에 줄에서 뺌
        if (p.up || players.get(p.key) !== p) return;
        if (bout && (bout.L.id === p.id || bout.R.id === p.id)) return;
        players.delete(p.key); order = order.filter((x) => x !== p.id); console.log(`  - ${p.name} (연결 끊김)`); pushAll();
      }, 30000);
      pushAll();
    }
  });
});
setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; try { ws.ping(); } catch { /* 무시 */ } } }, 5000).unref();

// ---------- 시작 ----------
let tries = 0;
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && tries < 10) { tries++; port++; server.listen(port, '0.0.0.0'); }
  else { console.error('서버를 켤 수 없어요:', err.message); process.exit(1); }
});
server.on('listening', () => {
  const hostUrl = `http://localhost:${port}/host`;
  console.log('');
  console.log('  FENCE PARTY 서버가 켜졌어요');
  console.log('');
  console.log(`  메인 화면 (이 컴퓨터) : ${hostUrl}`);
  console.log(`  폰 접속 주소          : ${joinUrl()}`);
  if (!lanAddresses().length) console.log('  ! 와이파이 주소를 찾지 못했어요. 와이파이에 연결돼 있는지 확인해 주세요.');
  console.log('  끄려면 Ctrl + C');
  console.log('');
  if (process.platform === 'darwin' && !process.env.NO_OPEN) exec(`open "${hostUrl}"`);
});
server.listen(port, '0.0.0.0');
