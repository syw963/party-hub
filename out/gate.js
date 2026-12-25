// 문: 밖(LTE · 다른 와이파이)에서 온 폰이 지나는 곳. 다리(out/tunnel.js)가 이리로 데려오면, 열쇠를 보고 허브나 지금 있는 게임으로 넘겨줌.
//  - 이 컴퓨터 안(127.0.0.1)에만 열리고, 허브의 버튼으로 켤 때만 있음. 같은 와이파이의 폰은 여기를 안 지남
//  - 밖에서는 주소가 하나뿐이라 쿠키 party_at('hub' 또는 게임 이름)이 '/', '/game.js', '/ws'에 누가 답할지 정함. 열쇠는 쿠키 party_key
//  - /~in/열쇠 들어오기 · /~go/게임 넘어가기 · /~hub/ws 허브 웹소켓(어느 게임에 있든) · /~hub/voice.js 음성 대화 · 나머지는 그대로 넘김
//  - 큰 화면(/host) · 방 만들기(/edit) · /api처럼 이 컴퓨터에서만 쓰는 것은 여기서 막고, 넘길 때 '밖에서 온 사람'이라고 표시함(x-party-out) → 허브와 게임도 큰 화면 자격을 안 줌
'use strict';
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MAX_WS = 40;                    // 밖에서 온 웹소켓은 모두 합쳐 이만큼 (폰 하나가 둘: 게임 · 허브)
const TRY_EACH = 10, TRY_ALL = 100;   // 틀린 열쇠: 1분에 한 사람이 · 모두 합쳐서
const NOWHERE = '0.0.0.0';            // 누구인지 모를 때 쓰는 주소 (어느 컴퓨터의 주소도 될 수 없는 것)
const STUN = (process.env.OUT_STUN || 'stun.l.google.com:19302,stun.cloudflare.com:3478').split(',').map((s) => 'stun:' + s.trim());
const CLOSED = /^\/(host|edit|api\/(?!info$)|(sound\.html|practice\.html|qr\.svg|out-qr\.svg|sw\.js)$)/i; // (맥은 파일 이름의 대소문자를 안 가려서 i. sw.js: 한 게임의 오프라인 저장이 같은 주소의 다른 게임까지 붙잡지 않게)

// 1분(ms)에 한 사람이 each번, 모두 합쳐 all번까지. IPv6은 한 집이 주소를 수없이 가지니 앞쪽 반만 봄
function limiter(each, all, ms) {
  let m = new Map(), n = 0, at = Date.now();
  const id = (ip) => { if (Date.now() - at > ms) { m = new Map(); n = 0; at = Date.now(); } return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip; };
  return { mine: (ip) => (m.get(id(ip)) || 0) >= each, full: (ip) => (m.get(id(ip)) || 0) >= each || n >= all, hit(ip) { const k = id(ip); n++; if (m.size < 5000) m.set(k, (m.get(k) || 0) + 1); } };
}

const newKey = () => { let s = ''; while (s.length < 20) for (const b of crypto.randomBytes(32)) if (b < 248 && s.length < 20) s += 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]; return s; };
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
const cookie = (req, k) => { const m = new RegExp('(?:^|;)\\s*' + k + '=([^;\\s]*)').exec(req.headers.cookie || ''); return m ? m[1] : ''; };

// 이 컴퓨터의 주소들 (가끔만 새로 봄)
let own = new Set(), ownAt = 0;
function isOwn(a) { if (!ownAt || Date.now() - ownAt > 10000) { ownAt = Date.now(); own = new Set([].concat(...Object.values(os.networkInterfaces() || {})).map((x) => x.address)); } return own.has(a); }
// 온 사람의 주소: Cloudflare가 적어 줌. 없거나 이 컴퓨터의 주소면 '모름'으로 (그대로 넘기면 게임이 큰 화면으로 잘못 앎)
function visitor(req) {
  const a = String(req.headers['cf-connecting-ip'] || '').trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  return net.isIP(a) && !/^(127|0)\.|^::(1$|$|ffff:)/.test(a) && !isOwn(a) ? a : NOWHERE;
}
// 주소를 한 번만 풀어 보고, 본 그대로 다시 적어서 넘김: /%68ost · //host · /x/../host처럼 문이 본 것과 게임이 본 것이 달라지지 않게
function clean(url) {
  const i = url.indexOf('?'); let p = i < 0 ? url : url.slice(0, i); if (p[0] !== '/') return null;
  try { p = decodeURIComponent(p); } catch { return null; }
  if (!/^[\x20-\x5b\x5d-\x7e]*$/.test(p)) return null; // (한글 · 역슬래시 · 널 문자: 이런 이름의 파일은 없음)
  p = path.posix.normalize(p).replace(/^\/+/, '/');
  return { p, url: p.split('/').map(encodeURIComponent).join('/') + (i < 0 ? '' : url.slice(i)) };
}

const HEAD = { 'CDN-Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };
function page(res, code, title, text, link) {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>PARTY HUB</title><link rel="icon" href="data:,"><style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;box-sizing:border-box;background:#12131a;color:#f2f3f7;font-family:system-ui,-apple-system,'Apple SD Gothic Neo',sans-serif;text-align:center;word-break:keep-all}h1{font-size:24px;margin:0}p{color:#9a9fb3;font-size:16px;line-height:1.6;margin:0}a{color:#fff;background:#ff3d8b;border-radius:14px;padding:14px 22px;font-weight:800;text-decoration:none}</style></head><body><h1>${title}</h1><p>${text}</p>${link ? '<a href="' + link[0] + '">' + link[1] + '</a>' : ''}</body></html>`);
}
const no = (res) => { res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end(); };
const refuse = (sock, code) => { try { sock.end(`HTTP/1.1 ${code} ${http.STATUS_CODES[code]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); } catch { /* 이미 닫힘 */ } setTimeout(() => sock.destroy(), 1000).unref(); };
// 폰이 보낸 머리말 중 게임이 쓰는 것만 넘김 (쿠키 · 열쇠 · 폰이 지어낸 x-party-out은 안 넘어감)
const PASS = ['accept', 'accept-encoding', 'accept-language', 'if-none-match', 'if-modified-since', 'range', 'if-range', 'user-agent'], PASS_WS = ['origin', 'user-agent', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol'];
const pick = (h, L) => { const o = {}; for (const k of L) if (typeof h[k] === 'string') o[k] = h[k]; if (o['if-none-match']) o['if-none-match'] = o['if-none-match'].replace(/\bW\/(?=")/g, ''); return o; }; // (W/: Cloudflare가 다시 압축하며 붙임. 떼야 게임이 '그대로예요'로 답함)

// hub: 허브의 http 서버 · games: 허브의 게임 목록 · pub: 허브의 public 폴더 · hubPort: 허브 포트
function create({ hub, games, pub, hubPort, log = () => {} }) {
  const key = newKey(), keyHash = hash(key), tries = limiter(TRY_EACH, TRY_ALL, 60000), olds = limiter(60, 600, 60000), socks = new Set(), known = new Map(), asking = new Map(), told = new Set();
  const same = (k) => crypto.timingSafeEqual(hash(k), keyHash), inside = (req) => same(cookie(req, 'party_key'));
  const stale = (req, ip) => { if (!cookie(req, 'party_key')) return false; const full = olds.full(ip); olds.hit(ip); return full; }; // (열쇠 쿠키가 틀림. 예전 열쇠를 든 폰은 스스로 자꾸 다시 이으니, /~in 과는 따로 셈: 새 QR을 찍으면 바로 들어오게)
  const setCookie = (req, k, v) => `${k}=${v}; Path=/; Max-Age=43200; HttpOnly; SameSite=Lax${/^https/.test(req.headers['x-forwarded-proto'] || '') ? '; Secure' : ''}`;
  const game = (id) => games.find((g) => g.id === id && g.dir && g.port);

  // 밖에서 온 사람을 정말 '밖'으로 아는 게임에만 들여보냄: 표시를 모르는 게임이면 밖의 사람이 큰 화면 행세를 할 수 있음 → 표시를 달고 /host를 열어 봐서, 열리면 안 됨. 게임이 새로 켜질 때마다 한 번
  const tag = (g) => g.port + ':' + ((g.child && g.child.pid) || 0), fit = (g) => known.get(g.id) === tag(g);
  function check(g) {
    if (fit(g)) return Promise.resolve(true); if (asking.has(g.id)) return asking.get(g.id);
    const t = tag(g), p = (async () => {
      const src = await fs.promises.readFile(path.join(g.dir, 'server.js'), 'utf8').catch(() => ''); if (!/\bLINK\.attach\(/.test(src)) return false;
      const code = await new Promise((ok) => { const r = http.get({ host: '127.0.0.1', port: g.port, path: '/host', agent: false, timeout: 3000, headers: { 'x-party-out': NOWHERE } }, (a) => { a.resume(); ok(a.statusCode); }); r.on('timeout', () => r.destroy()); r.on('error', () => ok(0)); });
      if (code === 200 && !told.has(t)) { told.add(t); log(g.name + ': 밖에서 온 사람을 가려내지 못해서 밖에서는 못 들어가요 (게임과 허브를 최신으로 맞춰 주세요)'); } if (code < 300 || code > 499) return false;
      known.set(g.id, t); return true;
    })().catch(() => false).finally(() => asking.delete(g.id));
    asking.set(g.id, p); return p;
  }

  function onRequest(req, res) {
    const ip = visitor(req); for (const k in HEAD) res.setHeader(k, HEAD[k]);
    req.on('error', () => {}); res.on('error', () => {});
    const get = req.method === 'GET' || req.method === 'HEAD'; if (!get) res.shouldKeepAlive = false; // (보내온 것은 안 읽고 끊음)
    const c = clean(req.url), into = c && get && /^\/~in\/([^/]*)\/?$/.exec(c.p);
    if (into) {
      if (tries.mine(ip)) return page(res, 429, '잠깐만요', '여러 번 틀려서 잠깐 쉬어요. 1분 뒤에 다시 해 주세요');
      if (!same(into[1])) { const full = tries.full(ip); tries.hit(ip); return page(res, full ? 429 : 403, '열쇠가 안 맞아요', '예전 링크일 수 있어요.<br>큰 화면의 QR을 다시 찍거나, 새 링크를 받아 주세요'); }
      if (req.headers['x-forwarded-proto'] === 'http' && /^[a-z0-9.-]+$/i.test(req.headers.host || '')) { res.writeHead(302, { Location: 'https://' + req.headers.host + c.url, 'Cache-Control': 'no-store' }); return res.end(); } // (비밀번호가 안 가려진 채 다니지 않게)
      const to = (/[?&]to=([a-z]+)/.exec(req.url) || [])[1], g = game(to), open = (at) => { res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store', 'Set-Cookie': [setCookie(req, 'party_key', key), setCookie(req, 'party_at', at)] }); res.end(); };
      return g ? void check(g).then((ok) => open(ok ? to : 'hub')) : open('hub'); // (?to=게임: 하던 게임으로 바로. 같은 와이파이의 폰이 마이크를 켜려고 옮겨 올 때)
    }
    if (!inside(req)) { const full = stale(req, ip); return page(res, full ? 429 : 403, 'PARTY HUB', '큰 화면의 QR을 찍거나, 받은 링크로 들어와 주세요'); }
    if (!c || !get || CLOSED.test(c.p)) return no(res);
    const go = /^\/~go\/([a-z]+)\/?$/.exec(c.p);
    if (go) {
      const id = go[1], g = game(id), move = () => { res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store', 'Set-Cookie': setCookie(req, 'party_at', id) }); res.end(); };
      if (id === 'hub') return move(); if (!g) return no(res);
      return void check(g).then((ok) => (ok ? move() : page(res, 503, g.name, '아직 준비가 안 됐어요.<br>잠시 뒤에 다시 해 주세요', ['/~go/hub', '처음으로'])));
    }
    if (c.p === '/~hub/voice.js') return fs.readFile(path.join(pub, 'voice.js'), (e, b) => { if (e) return no(res); res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'private, no-cache' }); res.end(b); });
    if (c.p.startsWith('/~')) return no(res);
    const g = game(cookie(req, 'party_at'));
    if (!g) return toHub(req, res, c, ip);
    if (c.p === '/hub.js') return fs.readFile(path.join(pub, 'hubboot.js'), 'utf8', (e, boot) => { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' }); res.end('window.HUB_CFG = ' + JSON.stringify({ port: hubPort, game: g.id, out: 1, stun: STUN }) + ';\n' + (e ? 'window.HUB = null;' : boot)); });
    check(g).then((ok) => { if (ok) return toGame(req, res, g, c.url, ip); if (c.p === '/') return page(res, 503, g.name, '게임이 다시 켜지는 중이에요.<br>잠시 뒤에 다시 열어 주세요', ['/~go/hub', '처음으로']); no(res); }).catch(() => res.destroy());
  }
  function toHub(req, res, c, ip) { // 허브는 같은 프로그램 안이라 그대로 건네줌
    if (c.p === '/') return fs.readFile(path.join(pub, 'index.html'), 'utf8', (e, t) => { if (e) return no(res); res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-cache' }); res.end(t.replace('<head>', '<head><script>window.PARTY_OUT=1</script>')); });
    req.socket.partyOut = ip; req.url = c.url; res.setHeader('Cache-Control', 'private, no-cache'); hub.emit('request', req, res);
  }
  function toGame(req, res, g, url, ip) {
    const up = http.request({ host: '127.0.0.1', port: g.port, method: req.method, path: url, agent: false, headers: Object.assign(pick(req.headers, PASS), { 'x-party-out': ip }) }, (r) => {
      const h = Object.assign({}, r.headers); for (const k of ['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'set-cookie']) delete h[k];
      if (!h['cache-control']) h['cache-control'] = 'private, no-cache';
      res.writeHead(r.statusCode, h); r.on('error', () => res.destroy()); r.on('aborted', () => res.destroy()); r.pipe(res);
    });
    up.setTimeout(30000, () => up.destroy()); up.on('error', () => { if (res.headersSent) return res.destroy(); res.writeHead(502, { 'Cache-Control': 'no-store' }); res.end(); });
    res.on('close', () => up.destroy()); up.end();
  }

  function onUpgrade(req, sock, head) {
    const ip = visitor(req); sock.on('error', () => {});
    if (!inside(req)) return refuse(sock, stale(req, ip) ? 429 : 403);
    const c = clean(req.url), g = game((/[?&]at=([a-z]+)/.exec(req.url) || [])[1] || cookie(req, 'party_at')), home = c && (c.p === '/~hub/ws' || (c.p === '/ws' && !g));
    if (!c || req.method !== 'GET' || !(home || c.p === '/ws')) return refuse(sock, 404);
    if (socks.size >= MAX_WS) return refuse(sock, 503);
    socks.add(sock); sock.on('close', () => socks.delete(sock)); sock.setNoDelay(true);
    if (home) { sock.partyOut = ip; req.url = '/ws'; return void hub.emit('upgrade', req, sock, head); }
    check(g).then((ok) => { if (ok && !sock.destroyed) splice(req, sock, head, g, ip); else refuse(sock, 503); }).catch(() => sock.destroy());
  }
  // 웹소켓은 내용을 안 보고 그대로 잇기만 함. 폰이 느리면 게임 쪽도 저절로 느려져서(pipe) 여기에 안 쌓임 → 게임이 '밀렸다'는 것을 알고 옛 위치를 건너뜀
  function splice(req, sock, head, g, ip) {
    const up = net.connect(g.port, '127.0.0.1'), end = (s) => { s.end(); setTimeout(() => s.destroy(), 1000).unref(); };
    const h = Object.assign({ host: '127.0.0.1:' + g.port, connection: 'Upgrade', upgrade: 'websocket' }, pick(req.headers, PASS_WS), { 'x-party-out': ip });
    up.setNoDelay(true); up.on('error', () => {}); up.on('close', () => end(sock)); sock.on('close', () => end(up)); if (sock.destroyed) return up.destroy();
    up.on('connect', () => { up.write('GET /ws HTTP/1.1\r\n' + Object.keys(h).map((k) => k + ': ' + h[k] + '\r\n').join('') + '\r\n', 'latin1'); if (head.length) up.write(head); sock.pipe(up); up.pipe(sock); });
  }

  const server = http.createServer(), safe = (f, drop) => (a, b, c) => { try { f(a, b, c); } catch (e) { log(e.message); try { drop(a, b); } catch { /* 이미 닫힘 */ } } };
  server.on('request', safe(onRequest, (q, r) => r.destroy())); server.on('upgrade', safe(onUpgrade, (q, s) => s.destroy()));
  server.on('clientError', (e, s) => s.destroy()); server.on('connect', (q, s) => s.destroy());
  return {
    key, get port() { const a = server.address(); return a ? a.port : 0; }, get sockets() { return socks.size; },
    open: () => new Promise((ok, no2) => { server.once('error', no2); server.listen(0, '127.0.0.1', () => { server.removeListener('error', no2); server.on('error', (e) => log(e.message)); ok(server.address().port); }); }),
    close() { try { server.close(); server.closeAllConnections && server.closeAllConnections(); } catch { /* 이미 닫힘 */ } for (const s of socks) s.destroy(); },
  };
}

module.exports = { create, limiter };
