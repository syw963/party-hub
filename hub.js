// PARTY HUB: 카트 파티 · 페인트볼 파티 · 펜싱 파티 · 범퍼 파티 · 동굴 탐험대 · 꼬리 뺏기를 한 번에 켜고, 메인 화면에서 게임을 고르면 폰이 다 같이 넘어가게 하는 런처.
// 계정(아이디 · 비밀번호)도 여기 하나로 관리해요. 두 게임은 폰이 가져온 '표(token)'를 이 허브에 물어보고 누구인지 알아요.
//  - 처음 켤 때 카트 파티의 계정(아이디 · 비밀번호)을 그대로 가져와요. 카트의 점수 · 코스 기록은 카트 폴더에 그대로 남아 이어져요.
//  - 페인트볼 기록(개인 코드)은 계정으로 처음 들어갈 때 연결돼요 (자세한 건 README).
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, exec } = require('child_process');
const { WebSocketServer } = require('ws');
const qrcode = require('qrcode-generator');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ACC_FILE = path.join(DATA_DIR, 'accounts.json');
let port = Number(process.env.PORT) || 3000;
let LINK = null, voice = null; // 폰과 곧장 잇는 길 · 음성 대화 (부품을 확인한 뒤에 켬, 맨 아래 '시작')

// ---------- 게임 폴더 찾기 (허브 폴더 옆) ----------
function findDir(envName, re) {
  if (process.env[envName]) return path.resolve(process.env[envName]);
  let names = [];
  try { names = fs.readdirSync(ROOT); } catch { /* 없음 */ }
  const hit = names.filter((n) => re.test(n) && fs.existsSync(path.join(ROOT, n, 'server.js'))).sort((a, b) => a.length - b.length)[0];
  return hit ? path.join(ROOT, hit) : null;
}
const GAMES = [
  { id: 'kart', name: '카트 파티', desc: '드리프트 레이싱', dir: findDir('KART_DIR', /^kart-party/i) },
  { id: 'paint', name: '페인트볼 파티', desc: '1인칭 페인트볼', dir: findDir('PAINT_DIR', /^paintball-party/i) },
  { id: 'fence', name: '펜싱 파티', desc: '1대1 찌르기 대결 (시제품)', dir: findDir('FENCE_DIR', /^fence-party/i) },
  { id: 'bump', name: '범퍼 파티', desc: '원판 밖으로 밀어내기 (시제품)', dir: findDir('BUMP_DIR', /^bump-party/i) },
  { id: 'cave', name: '동굴 탐험대', desc: '30스테이지를 함께 깨는 협력 탐험', dir: findDir('CAVE_DIR', /^cave-party/i) },
  { id: 'tail', name: '꼬리 뺏기', desc: '뒤에서 덮쳐 꼬리 뺏기 (시제품)', dir: findDir('TAIL_DIR', /^tail-party/i) },
  { id: 'hide', name: '민사고 숨바꼭질', desc: '캠퍼스에 숨고 물건으로 변신 (시제품)', dir: findDir('HIDE_DIR', /^hide-party/i) },
];

// ---------- 네트워크 주소 ----------
const isV4 = (a) => a.family === 'IPv4' || a.family === 4;
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces() || {})) for (const a of list || []) if (isV4(a) && !a.internal && !a.address.startsWith('169.254.')) out.push({ name, address: a.address });
  // 맥이 인터넷 공유로 와이파이를 직접 만들면 폰들은 bridge100(보통 192.168.2.1) 쪽에 있음 → 맨 앞. (192.168.64부터는 가상 컴퓨터가 쓰는 자리라 뺌)
  // 아이폰을 USB로 꽂은 쪽(172.20.10.x)은 다른 폰이 닿을 수 없으니 뒤로. 단, en0이면 맥이 아이폰 핫스팟에 붙은 것이라 그대로
  const rank = ({ name: n, address: a }) => (/^bridge1\d\d$/.test(n) && /^192\.168\.([2-9]|[1-5]\d|6[0-3])\./.test(a) ? 0 : n === 'en0' ? 1 : a.startsWith('172.20.10.') ? 4 : /^en\d+$/.test(n) ? 2 : /^(eth|wl)/.test(n) ? 3 : 5);
  return out.sort((a, b) => rank(a) - rank(b));
}
function lanHost() { const lan = lanAddresses(); return process.env.HOST_IP || (lan[0] && lan[0].address) || 'localhost'; }
function joinUrl() { return `http://${lanHost()}:${port}/`; }
function isLocal(sock) {
  if (sock.partyOut) return false; // 밖(LTE · 다른 와이파이)에서 문(out/gate.js)을 거쳐 온 사람
  const a = (sock.remoteAddress || '').replace(/^::ffff:/, '');
  if (!a) return false;
  if (a === '127.0.0.1' || a === '::1') return true;
  for (const list of Object.values(os.networkInterfaces() || {})) for (const i of list || []) if (i.address === a) return true;
  return false;
}

// ---------- 계정 ----------
// 카트 파티와 같은 방식: 비밀번호는 소금을 쳐서 해시로 저장 (와이파이로는 그대로 오가요 — 집에서 하는 게임이라 간단하게)
let accounts = {};
try { const v = JSON.parse(fs.readFileSync(ACC_FILE, 'utf8')); if (v && typeof v === 'object') accounts = v; } catch { /* 처음 실행 */ }
let saveTimer = null;
function saveAccounts(now) {
  clearTimeout(saveTimer);
  const go = () => {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(ACC_FILE + '.tmp', JSON.stringify(accounts, null, 1)); fs.renameSync(ACC_FILE + '.tmp', ACC_FILE); }
    catch (e) { console.log('  계정 저장 실패: ' + e.message); }
  };
  if (now) go(); else saveTimer = setTimeout(go, 200);
}
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 24).toString('hex');
const has = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(accounts, id);
const validId = (id) => /^[A-Za-z0-9_가-힣]{2,16}$/.test(id) && id !== '__proto__' && id !== 'constructor';
const byToken = (t) => (typeof t === 'string' && t.length > 10 ? Object.keys(accounts).find((k) => accounts[k].token === t) || null : null);

// 카트 파티의 계정을 가져옴: 허브에 없는 아이디만 (아이디 · 비밀번호 · 표). 카트 파일은 건드리지 않음.
// 허브를 쓰기 전에 카트에서 따로 가입한 계정도, 허브를 다시 켤 때마다 들어와요.
function importKart() {
  const g = GAMES[0]; if (!g.dir) return 0;
  let src = null;
  try { src = JSON.parse(fs.readFileSync(path.join(g.dir, 'data', 'accounts.json'), 'utf8')); } catch { return 0; }
  if (!src || typeof src !== 'object') return 0;
  let n = 0;
  for (const [id, a] of Object.entries(src)) {
    if (!validId(id) || has(id) || !a || typeof a.salt !== 'string' || typeof a.pw !== 'string') continue;
    accounts[id] = { salt: a.salt, pw: a.pw, token: typeof a.token === 'string' && a.token.length > 10 ? a.token : crypto.randomBytes(16).toString('hex'), made: a.made || Date.now(), from: 'kart' };
    n++;
  }
  if (n) saveAccounts(true);
  return n;
}

// ---------- 게임 서버 켜기 ----------
function portFree(p) {
  return new Promise((resolve) => {
    const s = net.createServer(); s.unref();
    s.once('error', () => resolve(false));
    s.listen(p, '0.0.0.0', () => s.close(() => resolve(true)));
  });
}
async function pickPort(from, taken) { for (let p = from; p < from + 40; p++) if (!taken.includes(p) && (await portFree(p))) return p; return 0; }

function startGame(g) {
  if (!g.dir || !g.port) return;
  if (!fs.existsSync(path.join(g.dir, 'node_modules'))) { g.up = false; g.err = '설치가 안 돼 있어요 (npm install)'; return; }
  const env = Object.assign({}, process.env, {
    PORT: String(g.port), NO_OPEN: '1', HUB_URL: `http://127.0.0.1:${port}`, HUB_PORT: String(port), HUB_GAME: g.id, HUB_DIR: __dirname,
  });
  delete env.DATA_DIR; delete env.RECORDS_FILE; // (허브용 설정이 게임으로 새지 않게)
  const child = spawn(process.execPath, ['server.js'], { cwd: g.dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  g.child = child; g.up = false; g.err = '';
  const tag = `  [${g.name}] `;
  const relay = (buf) => { for (const line of String(buf).split('\n')) if (line.trim()) console.log(tag + line.trim()); };
  child.stdout.on('data', (b) => { relay(b); if (!g.up && /켜졌어요/.test(String(b))) { g.up = true; pushState(); } });
  child.stderr.on('data', relay);
  child.on('exit', (code) => {
    g.up = false; g.child = null; pushState();
    if (shuttingDown) return;
    g.crashes = (g.crashes || 0) + 1;
    g.err = '꺼졌어요 (코드 ' + code + ')';
    if (g.crashes <= 5) { console.log(tag + '꺼져서 다시 켜요…'); setTimeout(() => startGame(g), 1500); }
  });
  setTimeout(() => { if (g.child === child && !g.up) { g.up = true; pushState(); } }, 4000); // ('켜졌어요'를 못 봐도 몇 초 뒤엔 켜진 걸로)
}

// ---------- 상태 ----------
let current = null; // 메인 화면에서 고른 게임 ('kart' | 'paint' | 'fence' | 'bump' | 'cave' | 'tail' | 'hide' | null)
const clients = new Set();
function people() {
  const out = [];
  for (const ws of clients) if (ws.role === 'p' || ws.role === 'g') out.push({ name: ws.name || '', id: ws.acct || null, where: ws.role === 'g' ? ws.game : 'hub', mic: ws.voice && ws.voice.up && ws.voice.mic ? 1 : 0 });
  return out;
}
function state() {
  return { t: 'state', game: current, games: GAMES.map((g) => ({ id: g.id, name: g.name, desc: g.desc, port: g.port || 0, up: !!g.up, missing: !g.dir, err: g.err || '' })), people: people(), accounts: Object.keys(accounts).length };
}
function send(ws, m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }
let pushTimer = null;
function pushState() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => { pushTimer = null; const s = state(); for (const ws of clients) if (ws.role === 'h' || ws.role === 'p') send(ws, s); pushOut(); }, 50);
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
  let u;
  try { u = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end(); }
  let p; try { p = decodeURIComponent(u.pathname); } catch { res.writeHead(400); return res.end(); }
  if (p.includes('\0')) { res.writeHead(400); return res.end(); }
  if (p === '/') return sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
  if (p === '/host') {
    if (!isLocal(req.socket)) { res.writeHead(302, { Location: '/' }); return res.end(); }
    return sendFile(res, path.join(PUBLIC_DIR, 'host.html'));
  }
  if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (p === '/api/who') { // 게임 서버가 묻는 곳: 이 표(token)는 누구 거예요? (이 컴퓨터에서 온 질문만 받음)
    if (!isLocal(req.socket)) { res.writeHead(403); return res.end(); }
    const id = byToken(u.searchParams.get('t'));
    res.writeHead(id ? 200 : 404, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(id ? { id } : { id: null }));
  }
  if (p === '/qr.svg') {
    const qr = qrcode(0, 'M'); qr.addData(joinUrl()); qr.make();
    res.writeHead(200, { 'Content-Type': TYPES['.svg'], 'Cache-Control': 'no-store' });
    return res.end(qr.createSvgTag({ cellSize: 8, margin: 0, scalable: true }));
  }
  if (p === '/out-qr.svg') { // 밖에서 들어오는 QR (열쇠가 들어 있어서 이 컴퓨터에만)
    const link = isLocal(req.socket) ? outLink() : ''; if (!link) { res.writeHead(404); return res.end(); }
    const qr = qrcode(0, 'M'); qr.addData(link); qr.make();
    res.writeHead(200, { 'Content-Type': TYPES['.svg'], 'Cache-Control': 'no-store' });
    return res.end(qr.createSvgTag({ cellSize: 8, margin: 0, scalable: true }));
  }
  if (p === '/api/info') { res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ url: joinUrl() })); }
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  sendFile(res, file);
});

// ---------- WebSocket ----------
// role: 'p' 허브 화면의 폰 · 'h' 허브 메인 화면 · 'g' 게임 화면의 폰 · 'gh' 게임 메인 화면 (게임 화면 쪽은 hubboot.js가 붙음)
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 }); // (음성 대화를 잇는 글이 4000자쯤)
wss.on('error', () => {});
wss.on('connection', (ws, req) => {
  ws.local = isLocal(req.socket); ws.out = req.socket.partyOut || ''; ws.own = !!ws.out || ownPage(req); ws.mine = ws.local && ws.own; ws.role = null; ws.acct = null; ws.name = ''; ws.voice = null; ws.host = LINK.myIp(req); ws.isAlive = true;
  clients.add(ws); ws.on('error', () => {}); // (이상한 소식을 보낸 폰 하나 때문에 허브가 꺼지지 않게)
  ws.on('pong', () => { ws.isAlive = true; if (ws.out) send(ws, { t: 'beat' }); }); // (beat: 밖에서 온 폰이 죽은 연결을 알아채게)
  ws.on('message', (data) => { let m; try { m = JSON.parse(String(data)); } catch { return; } if (m && typeof m === 'object') try { onMessage(ws, m); } catch (e) { console.log('  ! 이상한 소식을 버렸어요: ' + e.message); } });
  ws.on('close', () => { clients.delete(ws); if (voice) voice.gone(ws); pushState(); });
});
const cleanName = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);
function reply(ws, o) { send(ws, Object.assign({ t: 'acct' }, o)); }
function onMessage(ws, m) {
  if (m.t === 'hi') {
    const role = ['p', 'h', 'g', 'gh'].includes(m.role) ? m.role : 'p';
    if ((role === 'h' || role === 'gh') && !ws.local) return send(ws, { t: 'error', code: 'host_local_only' });
    ws.role = role; ws.game = typeof m.game === 'string' ? m.game : null; ws.name = cleanName(m.name);
    ws.acct = byToken(m.token);
    if (role === 'p') reply(ws, ws.acct ? { ok: true, id: ws.acct } : { ok: false, quiet: true, code: m.token ? 'expired' : 'none' });
    send(ws, state()); if (big(ws)) send(ws, outState()); send(ws, talkState(ws)); // (꺼져 있어도 알려 줌: 폰이 잠든 사이에 껐으면, 깨어난 폰이 마이크를 놓게)
    // 게임 화면에 있는데 메인 화면이 다른 게임을 골라 둔 상태면 바로 그쪽으로 보냄
    if ((role === 'g' || role === 'gh') && current && current !== ws.game) sendGo(ws);
    return pushState();
  }
  if (m.t === 'net') return onNet(ws, m);
  if (m.t === 'netview') { ws.netview = !!m.on && ws.local; return pushNet(); }
  if (m.t === 'out') return big(ws) && setOut(!!m.on);
  if (m.t === 'v') return onVoice(ws, m);
  if (m.t === 'name') { ws.name = cleanName(m.name); return pushState(); }
  if (m.t === 'signup' || m.t === 'login') {
    if (ws.role !== 'p') return;
    const id = typeof m.id === 'string' ? m.id.trim() : '', pw = typeof m.pw === 'string' ? m.pw : '';
    if (!validId(id)) return reply(ws, { ok: false, code: 'bad_id' });
    if (pw.length < 1 || pw.length > 64) return reply(ws, { ok: false, code: 'bad_pw' });
    if (ws.out && (outTry.full(ws.out) || (m.t === 'signup' ? outJoin : outWrong).full(ws.out))) return reply(ws, { ok: false, code: 'slow' }); // (밖에서 비밀번호를 마구 넣어 보거나, 맞는 비밀번호로도 허브를 붙들어 두지 못하게)
    if (ws.out) outTry.hit(ws.out);
    if (m.t === 'signup') {
      if (has(id)) return reply(ws, { ok: false, code: 'taken' });
      if (Object.keys(accounts).length >= 500) return reply(ws, { ok: false, code: 'full' });
      const salt = crypto.randomBytes(8).toString('hex');
      accounts[id] = { salt, pw: hashPw(pw, salt), token: crypto.randomBytes(16).toString('hex'), made: Date.now() };
      saveAccounts(); if (ws.out) outJoin.hit(ws.out);
      console.log(`  + 새 계정: ${id}`);
    } else if (!has(id) || accounts[id].pw !== hashPw(pw, accounts[id].salt)) { if (ws.out) outWrong.hit(ws.out); return reply(ws, { ok: false, code: 'wrong' }); }
    ws.acct = id;
    reply(ws, { ok: true, id, token: accounts[id].token });
    return pushState();
  }
  if (m.t === 'logout') { ws.acct = null; reply(ws, { ok: true, out: true }); return pushState(); }
  if (m.t === 'pick') { // 메인 화면에서 게임 고르기
    if (!ws.local || (ws.role !== 'h' && ws.role !== 'gh')) return;
    const g = GAMES.find((x) => x.id === m.game);
    if (!g || !g.port) return;
    current = g.id;
    console.log(`  > 게임: ${g.name}`);
    for (const c of clients) if (c.role && c.role !== 'h' && !(c.role !== 'p' && c.game === g.id)) sendGo(c);
    for (const c of clients) if (c.role === 'h') sendGo(c);
    return pushState();
  }
  if (m.t === 'home') { // 메인 화면이 허브로 돌아옴: 고른 게임을 비움 (폰은 지금 게임에 그대로 있다가, 다음 게임을 고르면 넘어감)
    if (!ws.local) return;
    current = null; return pushState();
  }
}
function sendGo(ws) { const g = GAMES.find((x) => x.id === current); if (g && g.port) send(ws, { t: 'go', game: g.id, port: g.port }); }
setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; try { ws.ping(); } catch { /* 무시 */ } } }, 5000).unref();

// ---------- 폰별 연결 상태 ----------
// 게임 화면의 폰이 5초마다 보내 줌(hubboot.js): 어느 길로 이어졌는지 · 왕복 시간 · 그동안 가장 길게 끊긴 시간 · 화면 초당 장수.
// 큰 화면의 '연결 상태'에 보여 주고, data/net/날짜.log에 적어 둠 (누가 언제 왜 끊겼는지 나중에 보려고. 2주 지난 것은 지움)
const NET_DIR = path.join(DATA_DIR, 'net'), num = (v, max) => (Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v))) : null);
let netLog = null, netDay = '';
function onNet(ws, m) {
  if (ws.role !== 'g' || Date.now() - (ws.netAt || 0) < 2000) return;
  const now = Date.now(), r = { at: now, p: ['fast', 'ws', 'old'].includes(m.p) ? m.p : '?', r: num(m.r, 9999), g: num(m.g, 60000), n: num(m.n, 999), f: num(m.f, 999), s: num(m.s, 60000) };
  ws.netAt = now; ws.net = (ws.net || []).filter((x) => now - x.at < 60000); ws.net.push(r);
  const d = new Date(now), day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((v) => String(v).padStart(2, '0')).join('-');
  try {
    if (day !== netDay) {
      fs.mkdirSync(NET_DIR, { recursive: true }); if (netLog) netLog.end(); netDay = day;
      for (const f of fs.readdirSync(NET_DIR)) if (/^\d{4}-\d\d-\d\d\.log$/.test(f) && now - Date.parse(f.slice(0, 10)) > 14 * 864e5) fs.unlinkSync(path.join(NET_DIR, f));
      netLog = fs.createWriteStream(path.join(NET_DIR, day + '.log'), { flags: 'a' }); netLog.on('error', () => { netLog = null; });
    }
    if (netLog) netLog.write([d.toTimeString().slice(0, 8), ws.game || '-', (ws.name || '-').replace(/\s/g, '_'), 'path=' + r.p, 'rtt=' + r.r, 'gap=' + r.g, 'cuts=' + r.n, 'fps=' + r.f, 'slow=' + r.s].join(' ') + '\n');
  } catch { netLog = null; }
}
// 최근 1분을 한 줄로. why: 'good' 좋음 · 'slow' 폰이 느림(화면이 그만큼 멈춰 있었음) · 'cut' 신호가 끊김
function netRow(ws) {
  const L = (ws.net || []).filter((x) => Date.now() - x.at < 60000); if (!L.length) return null;
  const max = (k) => Math.max(...L.map((x) => x[k] || 0)), last = L[L.length - 1], worst = L.reduce((a, b) => ((b.g || 0) > (a.g || 0) ? b : a));
  const gap = max('g'), fps = Math.round(L.reduce((a, x) => a + (x.f || 0), 0) / L.length);
  return { name: ws.name || '(닉네임 없음)', out: !!ws.out, path: last.p, rtt: last.r, gap, cuts: L.reduce((a, x) => a + (x.n || 0), 0), fps, slow: max('s'), why: gap >= 200 ? ((worst.s || 0) > gap * 0.7 ? 'slow' : 'cut') : fps && fps < 25 ? 'slow' : 'good' };
}
function pushNet() {
  const to = [...clients].filter((c) => c.netview && c.readyState === 1); if (!to.length) return;
  const m = { t: 'net', list: [...clients].filter((c) => c.role === 'g').map(netRow).filter(Boolean) }; for (const c of to) send(c, m);
}
setInterval(pushNet, 2000).unref();

// ---------- 다른 네트워크에서 들어오기 (꺼져 있는 게 기본) ----------
// 큰 화면의 버튼으로 켜면: 문(out/gate.js, 이 컴퓨터 안에만 열림, 켤 때마다 새 열쇠) + 다리(out/tunnel.js, Cloudflare를 거쳐 밖에서 문까지).
// 같은 와이파이로 하는 길과는 따로라서, 여기서 무슨 일이 나도 게임은 그대로 함
let GATE = null, TUNNEL = null; try { GATE = require('./out/gate.js'); TUNNEL = require('./out/tunnel.js'); } catch (e) { console.log('  ! 밖에서 들어오기를 쓸 수 없어요: ' + e.message); }
const never = { full: () => true, hit() {} }, outWrong = GATE ? GATE.limiter(8, 40, 60000) : never, outJoin = GATE ? GATE.limiter(12, Infinity, 3600000) : never, outTry = GATE ? GATE.limiter(30, Infinity, 60000) : never; // 밖에서: 틀린 비밀번호 1분에 8번(모두 합쳐 40번) · 가입 1시간에 12번 · 맞든 틀리든 1분에 30번 (한 통신사의 여러 폰이 같은 주소로 보일 수 있음)
const out = { st: 'off', msg: '', url: '', gate: null, tunnel: null, turn: 0, last: '' };
const outLog = (s) => console.log('  [밖에서 들어오기] ' + s);
const outLink = () => (out.st === 'on' && out.gate ? out.url + '/~in/' + out.gate.key : '');
const big = (ws) => ws.mine && (ws.role === 'h' || ws.role === 'gh');
// 우리 큰 화면이 연 웹소켓인지: 이 컴퓨터의 브라우저로 연 다른 사이트가 몰래 켜거나 열쇠를 보지 못하게
function ownPage(req) {
  try { const a = new URL(req.headers.origin).hostname, b = new URL('http://' + req.headers.host).hostname; return a === b && (a === 'localhost' || /\.local$/.test(a) || net.isIP(a.replace(/^\[|\]$/g, '')) > 0); } catch { return false; }
}
function outState() { return { t: 'out', st: out.st, msg: out.msg, link: outLink(), n: [...clients].filter((c) => c.out && (c.role === 'p' || c.role === 'g')).length }; }
function pushOut() { const m = outState(), s = JSON.stringify(m); if (s === out.last) return; out.last = s; for (const c of clients) if (big(c)) send(c, m); }
function outSay(st, msg, url) { if (st !== out.st) outLog({ off: '껐어요', starting: '켜는 중…', on: '켜졌어요', error: msg }[st]); out.st = st; out.msg = msg || ''; out.url = url || ''; pushOut(); talkDoor(); }
function closeOut() { out.turn++; const { gate, tunnel, awake } = out; out.gate = out.tunnel = out.awake = null; if (awake) awake.kill(); try { if (tunnel) tunnel.stop(); } catch (e) { outLog(e.message); } try { if (gate) gate.close(); } catch (e) { outLog(e.message); } }
async function setOut(on) {
  if (!on) { if (out.st === 'off') return; closeOut(); return outSay('off'); }
  if (out.st === 'on' || out.st === 'starting' || shuttingDown) return;
  if (!GATE || !TUNNEL) return outSay('error', '필요한 파일이 없어요. 허브 폴더를 새로 받아 주세요');
  closeOut(); const my = out.turn; outSay('starting', '준비하고 있어요');
  if (process.platform === 'darwin') { out.awake = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }); out.awake.on('error', () => {}); } // (폰만 쓰고 있으면 맥은 아무도 없는 줄 알고 잠듦 → 켜 둔 동안만 안 자게)
  try {
    const g = GATE.create({ hub: server, games: GAMES, pub: PUBLIC_DIR, hubPort: port, log: outLog }); await g.open(); if (my !== out.turn) return g.close(); out.gate = g;
    out.tunnel = TUNNEL.start({ port: g.port, dir: path.join(DATA_DIR, 'bin'), log: outLog, say: (st, msg, url) => { if (my !== out.turn) return; if (st === 'error') closeOut(); outSay(st, msg, url); } });
  } catch (e) { outLog(e.message); if (my === out.turn) { closeOut(); outSay('error', '켜지 못했어요. 다시 눌러 주세요'); } }
}

// ---------- 음성 대화 (꺼져 있는 게 기본) ----------
// 큰 화면의 버튼으로 켜면 폰마다 마이크 버튼이 생김. 소리를 나눠 주는 일은 link/voice.js, 폰 쪽은 public/voice.js.
// 폰 브라우저는 https 주소에서만 마이크를 켜 줌 → '밖에서 들어오기'의 주소(https)를 같이 켜고, 같은 와이파이의 폰은 마이크를 켤 때 그 주소로 옮겨 감 (소리와 게임 소식은 그래도 폰과 이 컴퓨터가 곧장 주고받음)
const talk = { on: false, up: false, msg: '', wait: 0, passes: new Map() }; // on: 켜 두기로 함 · up: 폰에 보여 줘도 됨(https 주소가 한 번 열림) · passes: 옮겨 가는 폰에 준 한 번짜리 표 → 쓸 수 있는 때까지
function talkState(ws) {
  const list = talk.up && voice ? voice.list() : [], m = { t: 'v', do: 'state', on: talk.up, door: out.st === 'on', n: list.filter((p) => p.up && p.mic).length };
  if (big(ws)) return Object.assign(m, { st: talk.up ? 'on' : talk.on ? 'starting' : talk.msg ? 'error' : 'off', msg: talk.msg || (talk.on && !talk.up ? out.msg : ''), list });
  if (ws.voice) { m.list = list.map((p) => ({ id: p.id, name: p.name, mic: p.mic && p.up, ear: p.ear && p.up, room: p.room })); m.near = voice.near(ws); }
  return m;
}
function sendTalk(ws) { const m = talkState(ws), s = JSON.stringify(m); if (s === ws.talkSent) return; ws.talkSent = s; send(ws, m); }
function pushTalk() { if (!talk.wait) talk.wait = setTimeout(() => { talk.wait = 0; for (const c of clients) if (c.role) sendTalk(c); pushState(); }, 80); }
function setTalk(on) {
  if (on === talk.on) return;
  if (on && !(voice && LINK.ok)) { talk.msg = '필요한 부품이 없어요. 인터넷에 연결하고 허브를 다시 켜 주세요'; return pushTalk(); }
  talk.on = on; talk.msg = ''; console.log('  [음성 대화] ' + (on ? '켜는 중…' : '껐어요'));
  if (on && out.st !== 'on') setOut(true); if (!on) { talk.up = false; voice.close(); }
  talkDoor(); pushTalk();
}
function talkDoor() { // https 주소가 켜지고 꺼질 때마다
  if (!talk.on) return; if (out.st === 'on' && !talk.up) { talk.up = true; console.log('  [음성 대화] 켜졌어요'); }
  if (out.st === 'off' || out.st === 'error') { const why = out.msg; setTalk(false); talk.msg = why; }
  pushTalk();
}
function onVoice(ws, m) {
  if (m.do === 'power') return big(ws) && setTalk(!!m.on);
  if (m.do === 'view') { ws.talkView = !!m.on && big(ws); return sendTalk(ws); }
  if (!talk.up || !voice || !ws.own || (ws.role !== 'p' && ws.role !== 'g')) return; // (own: 폰에 열린 다른 사이트가 몰래 들어와 듣거나 바깥 주소를 알아내지 못하게)
  if (m.do === 'door') { // 같은 와이파이의 폰이 https 주소로 옮겨 가려고 물음. 표: 옮겨 온 폰만 묻지 않고 마이크를 켬 (누가 만든 링크를 눌렀다고 마이크가 켜지지 않게)
    const t = Date.now(), link = outLink(), pass = link ? crypto.randomBytes(9).toString('hex') : ''; for (const [k, end] of talk.passes) if (end < t) talk.passes.delete(k); if (pass && talk.passes.size < 200) talk.passes.set(pass, t + 120000);
    return send(ws, { t: 'v', do: 'door', link, pass });
  }
  if (m.do === 'pass') { const end = talk.passes.get(m.pass); talk.passes.delete(m.pass); return send(ws, { t: 'v', do: 'pass', ok: end > Date.now() }); }
  voice.take(ws, m);
}
setInterval(() => { if (talk.up) for (const c of clients) if (c.talkView) sendTalk(c); }, 300).unref(); // (큰 화면에서 누가 말하는지 보고 있을 때만)

// ---------- 빠른 길 부품 ----------
// 게임들이 쓰는 link/server.js의 부품(node-datachannel). 허브만 새로 받고 설치를 안 했으면 여기서 설치 (인터넷이 없거나 안 되면 웹소켓으로 그대로 함)
function ensureLink() {
  const have = () => { try { require('node-datachannel'); return true; } catch { return false; } }; // (이름만 있고 맥용 알맹이를 못 받은 때도 있어서 정말로 불러 봄)
  if (have() || process.env.LINK_RTC === '0') return Promise.resolve();
  console.log('  끊김을 줄이는 부품을 한 번만 설치해요 (몇 초)...');
  return new Promise((resolve) => {
    const npm = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--fetch-retries=1', '--fetch-retry-mintimeout=1000', '--fetch-timeout=15000'], { cwd: __dirname, stdio: 'ignore', shell: process.platform === 'win32' });
    npm.on('error', resolve); npm.on('exit', resolve); setTimeout(resolve, 12000); // (느린 인터넷이면 기다리지 않고 켬. 설치는 뒤에서 마저 하고 다음에 켤 때부터 씀. 도중에 끄면 부품 폴더가 깨질 수 있어 안 끔)
  }).then(() => { if (!have()) console.log('  ! 아직 설치하지 못했어요. 게임은 그대로 되고, 끊김 줄이기만 빠져요. (인터넷에 연결한 뒤 다시 켜 보세요)'); });
}

// ---------- 시작 ----------
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return; shuttingDown = true;
  setTalk(false); setOut(false); for (const g of GAMES) if (g.child) try { g.child.kill(); } catch { /* 무시 */ }
  saveAccounts(true);
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown); process.on('SIGHUP', shutdown); // (SIGHUP: 터미널 창을 닫음)

(async () => {
  if (!(await portFree(port))) { const p2 = await pickPort(port + 1, []); if (!p2) { console.error('  쓸 수 있는 포트가 없어요'); process.exit(1); } port = p2; }
  const taken = [port];
  for (const g of GAMES) { if (!g.dir) continue; g.port = await pickPort(port + 1, taken); taken.push(g.port); }
  const imported = importKart();
  await ensureLink();
  LINK = require('./link/server.js'); LINK.usePort(port);
  try { voice = require('./link/voice.js').create({ link: LINK, send, info: (ws) => ({ name: ws.name || '손님', out: !!ws.out, host: ws.host }), changed: pushTalk }); } catch (e) { console.log('  ! 음성 대화를 쓸 수 없어요: ' + e.message); }
  server.listen(port, '0.0.0.0', () => {
    const hostUrl = `http://localhost:${port}/host`;
    console.log('');
    console.log('  PARTY HUB가 켜졌어요');
    console.log('');
    console.log(`  메인 화면 (이 컴퓨터) : ${hostUrl}`);
    console.log(`  폰 접속 주소          : ${joinUrl()}`);
    if (!lanAddresses().length) console.log('  ! 와이파이 주소를 찾지 못했어요. 와이파이에 연결돼 있는지 확인해 주세요.');
    for (const g of GAMES) console.log(`  ${g.name.padEnd(8)}: ${g.dir ? g.dir + ' (포트 ' + g.port + ')' : '폴더를 못 찾았어요 — 허브 폴더 옆에 두세요'}`);
    console.log(`  계정 ${Object.keys(accounts).length}개${imported ? ` (카트 파티에서 ${imported}개 가져옴)` : ''} · ${ACC_FILE}`);
    console.log('  끊김 줄이기           : ' + (LINK.ok ? '켜짐' : '꺼짐 (' + LINK.why + ')'));
    console.log('  끄려면 Ctrl + C (게임들도 같이 꺼져요)');
    console.log('');
    for (const g of GAMES) startGame(g);
    if (process.platform === 'darwin' && !process.env.NO_OPEN) exec(`open "${hostUrl}"`);
  });
})();
