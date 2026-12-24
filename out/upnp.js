// 공유기에 문 하나 열기: 다른 네트워크(LTE)의 폰이 이 맥으로 바로 올 수 있게, 공유기에게 'UDP 이 포트로 오는 건 나한테 줘'라고 부탁함.
//
//   const m = await require('./out/upnp.js').open(포트, { ms: 3500 });   // 못 열면 null. 절대 안 던짐
//   m = { ip, port, how: 'upnp' | 'natpmp', close() }                    // ip · port는 바깥에서 보이는 것. 공유기 주소가 바뀌면 이 값도 바뀌니, 쓸 때마다 m.ip · m.port로 읽기
//   await m.close();                                                     // 문 닫기 (길어야 0.8초. 프로그램을 끄기 전에 기다려 주면 깔끔히 닫힘)
//
// 부탁하는 말이 두 가지라 동시에 해 보고 먼저 되는 쪽을 씀: UPnP(국내 공유기 대부분) · NAT-PMP(RFC 6886, 애플 공유기 등)
// 문은 1시간짜리로 열고 반쯤 지나면 다시 부탁함 → 맥이 갑자기 꺼져도 문이 저절로 닫힘. (1시간짜리를 못 여는 공유기만 '계속'으로 엶)
// 공유기의 바깥 주소가 진짜가 아니면(통신사가 한 번 더 나눠 쓰는 주소) 열어도 소용없으니 null
// 여기서 여는 소켓 · 타이머는 프로그램이 꺼지는 것을 막지 않음. 잘 되는지 보기: node out/upnp.js
'use strict';
const dgram = require('dgram');
const http = require('http');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

const LEASE = 3600;             // 문을 여는 시간(초)
const TICK_MS = 30000;          // 다시 부탁할 때가 됐는지 보는 간격. 시계로 재서, 맥이 자다 깨도 곧바로 다시 엶
const CLOSE_MS = 800;
const MAX_XML = 128 * 1024;     // 공유기 답은 여기까지만 읽음
// 공유기 찾는 말: [언제(ms), 무엇을]. 하나씩 천천히 답하는 공유기가 많아서, 한꺼번에 많이 물으면 뒤에 묻는 진짜 부탁까지 몇 초씩 밀림 → 조금씩, 답이 오면 그만
const IGD = 'device:InternetGatewayDevice:', FIND = [[0, [IGD + 1, IGD + 2]], [300, [IGD + 1, IGD + 2]], [900, [IGD + 1, 'service:WANIPConnection:1', 'service:WANPPPConnection:1']], [1900, [IGD + 1, IGD + 2, 'service:WANIPConnection:1', 'service:WANIPConnection:2', 'service:WANPPPConnection:1']]];

const now = () => performance.now();
const later = (f, ms) => { const t = setTimeout(f, ms); t.unref(); return t; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), limit = (ms) => clamp(Number(ms) || 3500, 200, 30000);
const other = () => 30000 + Math.floor(Math.random() * 30000);

// ---------- 주소 ----------
const num = (ip) => { const p = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || '').trim()); if (!p) return -1; let n = 0; for (const x of p.slice(1)) { if (x > 255) return -1; n = n * 256 + Number(x); } return n; };
const inNet = (ip, net, bits) => Math.floor(num(ip) / 2 ** (32 - bits)) === Math.floor(num(net) / 2 ** (32 - bits));
const HIDDEN = [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]; // 인터넷에서 안 보이는 주소
const isPublic = (ip) => num(ip) >= 0 && !HIDDEN.some(([n, b]) => inNet(ip, n, b));
const maskBits = (m) => { let n = num(m), b = 32; if (n < 0) return 24; while (b && n % 2 === 0) { n /= 2; b--; } return b; };
const near = (ip, i) => num(ip) >= 0 && inNet(ip, i.address, i.bits); // 같은 공유기 안인지
function lan() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces() || {})) for (const a of list || []) {
    if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || a.address.startsWith('169.254.')) continue;
    const bits = maskBits(a.netmask); if (bits < 31) out.push({ address: a.address, bits }); // (31 · 32: VPN 같은 1대1 연결)
  }
  return out.slice(0, 8);
}
// 공유기(기본 게이트웨이) 주소. 못 알아내면 ''
function gateway() {
  if (process.platform === 'linux') {
    try {
      const rows = fs.readFileSync('/proc/net/route', 'utf8').split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((r) => r[1] === '00000000' && r[7] === '00000000' && parseInt(r[3], 16) & 2);
      rows.sort((a, b) => a[6] - b[6]); if (rows[0]) return Promise.resolve(rows[0][2].match(/../g).reverse().map((h) => parseInt(h, 16)).join('.'));
    } catch { /* 없음 */ }
    return Promise.resolve('');
  }
  if (process.platform !== 'darwin') return Promise.resolve('');
  return new Promise((res) => {
    const t = later(() => { try { c.kill(); } catch { /* 이미 끝남 */ } res(''); }, 800);
    const c = execFile('/sbin/route', ['-n', 'get', 'default'], (e, s) => { clearTimeout(t); const m = /gateway:\s*(\d+\.\d+\.\d+\.\d+)/.exec(String(s || '')); res(m ? m[1] : ''); });
    c.unref(); for (const p of [c.stdout, c.stderr]) if (p && p.unref) p.unref();
  });
}

// ---------- NAT-PMP ----------
// 공유기와 UDP로 한 마디씩. 답이 없으면 0.25초 → 0.5초 → 1초… 뒤에 다시 물음. 그 문이 아예 없으면(거절) 바로 그만둠
function talk(gw, port) {
  const s = dgram.createSocket('udp4'); let w = null, bad = null, up = false;
  const fail = (e) => { bad = e; if (w) w.no(e); };
  s.on('error', fail); s.unref();
  s.on('message', (b) => {
    if (!w || b.length < 4 || b[1] !== w.op) return;
    if (b[0] !== 0 || b.readUInt16BE(2) !== 0) return w.no(new Error('공유기가 거절함 ' + b[0] + '/' + b.readUInt16BE(2)));
    if (b.length >= w.len && (w.op !== 129 || b.readUInt16BE(8) === w.inside)) w.ok(b);
  });
  try { s.connect(port, gw, () => { up = true; if (w) w.go(); }); } catch (e) { bad = e; }
  const send = (b) => { try { s.send(b, (e) => { if (e) fail(e); }); } catch (e) { fail(e); } };
  const want = (inside, outside, life) => { const b = Buffer.alloc(12); b[1] = 1; b.writeUInt16BE(inside, 4); b.writeUInt16BE(outside, 6); b.writeUInt32BE(life, 8); return b; };
  const ask = (b, len, ms, inside) => new Promise((ok, no) => {
    if (bad) return no(bad); if (w) w.no(new Error('그만둠'));
    let d = 250, t = null; const end = later(() => q.no(new Error('답이 없음')), ms);
    const stop = (f) => (x) => { clearTimeout(t); clearTimeout(end); if (w === q) w = null; f(x); };
    const q = w = { op: 128 + b[1], len, inside, ok: stop(ok), no: stop(no), go: () => { t = later(q.go, d); d *= 2; send(b); } };
    if (up) q.go();
  });
  return {
    ip: async (ms) => (await ask(Buffer.from([0, 0]), 12, ms)).subarray(8, 12).join('.'),
    map: async (inside, outside, life, ms) => { const b = await ask(want(inside, outside, life), 16, ms, inside); return { port: b.readUInt16BE(10), life: b.readUInt32BE(12) }; },
    del: (inside, ms) => { if (!up) return Promise.resolve(); bad = null; const p = ask(want(inside, 0, 0), 16, ms, inside); return p.catch(() => {}); }, // (첫 마디는 부르는 즉시 나감)
    close() { try { s.close(); } catch { /* 이미 닫힘 */ } },
  };
}

// ---------- UPnP ----------
// 공유기에 글 하나 묻기. 연결은 늘 '찾았을 때 답한 그 주소'로만 하고, 크기 · 시간을 정해 둠. 닫는 꼬리표가 오면 연결이 안 끊겨도 다 받은 것으로 침
function ask(R, url, ms, soap) {
  return new Promise((ok, no) => {
    let s = '', st = 0, over = false, req = null, t = null; const port = Number(url.port) || 80;
    const end = (e) => { if (over) return; over = true; clearTimeout(t); if (req) req.destroy(); if (st) ok({ st, s }); else no(e || new Error('답이 없음')); };
    const headers = { Host: port === 80 ? R.host : R.host + ':' + port, 'User-Agent': 'UPnP/1.1', Connection: 'close', ...(soap ? { 'Content-Type': 'text/xml; charset="utf-8"', 'Content-Length': Buffer.byteLength(soap.body), SOAPAction: soap.action } : {}) };
    t = later(() => end(new Error('답이 늦음')), ms);
    req = http.request({ host: R.host, port, path: url.pathname + url.search, method: soap ? 'POST' : 'GET', headers, agent: false, localAddress: R.me, insecureHTTPParser: true }, (r) => {
      st = r.statusCode;
      r.on('data', (b) => { s += b.toString('latin1'); if (s.length > MAX_XML) { s = s.slice(0, MAX_XML); end(); } else if (/<\/(?:[\w.-]{1,40}:)?(?:root|Envelope)\s{0,20}>/i.test(s.slice(-b.length - 80))) end(); });
      r.on('end', () => end()); r.on('close', () => end()); r.on('error', () => end());
    });
    req.on('socket', (k) => { k.unref(); k.setNoDelay(true); }); req.on('error', end); req.end(soap ? soap.body : undefined);
  });
}
// 꼬리표 하나의 값. 공유기마다 글이 조금씩 틀려서(이름 앞머리 · 따옴표 없는 속성 · CDATA) 너그럽게 찾음. 글자 수를 정해 둔 건 이상한 글에 오래 붙잡히지 않으려고
function tag(s, name) {
  const m = new RegExp('<(?:[\\w.-]{1,40}:)?' + name + '(?:\\s[^<>]{0,300})?>\\s{0,200}(?:<!\\[CDATA\\[)?([^<\\]]{0,1000})', 'i').exec(s);
  return m ? m[1].trim().replace(/&(lt|gt|quot|apos);/g, (_, x) => ({ lt: '<', gt: '>', quot: '"', apos: "'" })[x]).replace(/&amp;/g, '&') : '';
}
const urlOf = (u, base) => { try { const x = new URL(u, base); return x.protocol === 'http:' ? x : null; } catch { return null; } };
// 공유기 설명서에서 '인터넷 연결' 담당 찾기 → [{ type, urls }]. 주소는 될 만한 것을 차례로(URLBase가 틀린 공유기 · 앞에 /가 빠진 공유기)
function services(xml, loc) {
  let s = ''; for (let i = 0; ;) { const a = xml.indexOf('<!--', i); s += xml.slice(i, a < 0 ? undefined : a); if (a < 0) break; const b = xml.indexOf('-->', a); if (b < 0) break; i = b + 3; }
  const root = tag(s, 'URLBase'), bases = [root && (/^https?:/i.test(root) ? root : 'http://' + root), loc].filter(Boolean), out = [];
  for (const part of s.split(/<(?:[\w.-]{1,40}:)?service(?:\s[^<>]{0,200})?>/i).slice(1, 80)) {
    const type = tag(part, 'serviceType'), ctl = tag(part, 'controlURL'), urls = [];
    if (!ctl || !/^urn:[\w.:-]{1,80}:WAN(IP|PPP)Connection:\d$/i.test(type)) continue;
    for (const b of bases) for (const c of /^(https?:|\/)/i.test(ctl) ? [ctl] : [ctl, '/' + ctl]) { const u = urlOf(c, b); if (u && !urls.some((v) => v.port === u.port && v.pathname === u.pathname && v.search === u.search)) urls.push(u); }
    if (urls.length) out.push({ type, urls });
  }
  return out.sort((a, b) => /WANPPP/i.test(a.type) - /WANPPP/i.test(b.type)).slice(0, 6);
}
async function call(R, act, args, ms) {
  const body = `<?xml version="1.0"?>\r\n<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${act} xmlns:u="${R.type}">${Object.entries(args).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</u:${act}></s:Body></s:Envelope>\r\n`;
  const r = await ask(R, R.url, ms, { body, action: `"${R.type}#${act}"` }), code = Number(tag(r.s, 'errorCode')) || 0;
  return { ok: r.st === 200 && !code && !/<(?:[\w.-]{1,40}:)?Fault[\s>]/i.test(r.s), code, st: r.st, s: r.s };
}
const outIp = async (R, ms) => tag((await call(R, 'GetExternalIPAddress', {}, ms)).s, 'NewExternalIPAddress');
const unmap = (R, port, ms) => call(R, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'UDP' }, ms).catch(() => {});
// 문 열기 → 열린 바깥 포트(못 열면 0). 이미 남이 쓰는 포트면 다른 포트로 세 번까지. sent(포트, 약속): 부탁이 나갔음(답을 못 받아도 나중에 지울 수 있게), sent(포트, null): 확실히 안 열림
async function map(R, inside, want, ms, sent) {
  for (const port of [want, other(), other(), other()]) {
    if (ms() <= 0) return 0;
    // 먼저 누가 쓰는지 물어봄: 남의 문을 덮어쓰거나, 겹쳐 열고도 '됐다'고 하는 공유기가 있음
    const had = await call(R, 'GetSpecificPortMappingEntry', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'UDP' }, Math.min(800, ms())).catch(() => null);
    if (had && had.ok) { const c = tag(had.s, 'NewInternalClient'); if (num(c) > 0 && (c !== R.me || Number(tag(had.s, 'NewInternalPort')) !== inside)) continue; }
    let code = 0;
    for (const life of R.life ? [R.life, 0] : [0]) {
      if (ms() <= 0) return 0;
      const p = call(R, 'AddPortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'UDP', NewInternalPort: inside, NewInternalClient: R.me, NewEnabled: 1, NewPortMappingDescription: 'game ' + port, NewLeaseDuration: life }, 2500); // (시간이 다 돼도 답은 끝까지 들음: 늦게라도 열리면 지워야 하니까)
      sent(port, p); const r = await p;
      if (r.ok) { R.life = life; return port; }
      sent(port, null); code = R.why = r.code; if (code === 725) R.life = 0;
      if (code !== 725 && code !== 402 && code !== 501) break; // 725: '계속'만 됨. (402 · 501로 답하는 공유기도 있음)
    }
    if (code !== 718 && code !== 501) return 0; // 718: 남이 쓰는 포트
  }
  return 0;
}

// ---------- 열린 문 지키기 ----------
// D: find가 연 문 { how, ip, port, life, renew(), del(), free() }. again(): 처음부터 다시 찾기 (공유기가 다시 켜지면 묻는 자리가 바뀌기도 함)
function keep(D, tick, again) {
  let at = Date.now(), busy = null, shut = null, miss = 0;
  const m = { ip: D.ip, port: D.port, how: D.how, close() {
    if (shut) return shut; clearInterval(t);
    const go = busy ? busy.then(() => D.del()) : D.del(); // (다시 부탁하던 중이면 그 뒤에 지워야 문이 안 남음)
    return shut = Promise.race([Promise.resolve(go).catch(() => {}), new Promise((r) => later(r, CLOSE_MS))]).then(() => {});
  } };
  const fresh = async () => {
    let ok = await D.renew().catch(() => false);
    if (!ok && ++miss >= 2 && !shut) { const n = await again(); if (n) { D.free(); D = n; ok = true; } }
    if (ok) { at = Date.now(); miss = 0; m.ip = D.ip; m.port = D.port; m.how = D.how; }
  };
  const t = setInterval(() => { if (!busy && Math.abs(Date.now() - at) >= (D.life || LEASE) * 500) busy = fresh().catch(() => {}).then(() => { busy = null; }); }, tick); // 반쯤 지났으면. 안 되면 다음번에 또
  t.unref(); return m;
}

// 공유기를 찾아 문을 엶 → 연 문 또는 null. way: 지난번에 된 길 { gw } 또는 { host, loc, i } (있으면 찾지 않고 거기에만 물음). lab: 시험할 때만 씀 { ifs: [{ address, bits }], gw, ssdp: [주소, 포트], pmp: 포트, lease: 초, tick: ms, share: 지난번 길 같이 쓰기 }
function find(inside, { ms = 3500, log = () => {}, lab = {} }, way) {
  return new Promise((res) => {
    const t0 = now(), total = limit(ms), left = () => total - (now() - t0), ifs = lab.ifs || lan(), lease = lab.lease || LEASE;
    const socks = [], timers = [], maybe = new Set(), seen = new Set(); let over = false, jobs = 0, line = Promise.resolve(), packets = 0;
    if (!ifs.length) return res(null);
    const finish = (win) => {
      if (over) return; over = true; for (const t of timers) clearTimeout(t); for (const s of socks) try { s.close(); } catch { /* 이미 닫힘 */ }
      for (const undo of maybe) undo(win); // 부탁은 나갔는데 답을 못 들은 것: 열렸을지도 모르니 지움 (이긴 쪽과 같은 포트면 그대로 둠)
      res(win);
    };
    // 문 여는 건 한 번에 한 쪽만: 한 공유기에 두 말로 같은 포트를 열면, 진 쪽을 지울 때 이긴 쪽 문까지 닫혀 버림
    const turn = (f) => { const p = line.then(() => (over ? null : f())); line = p.catch(() => {}); return p; };
    const work = (name, f) => { jobs++; f().catch((e) => log(name + ': ' + ((e && e.message) || e))).then(() => { jobs--; idle(); }); };
    const idle = () => { if (!jobs && (way || (seen.size && now() - t0 > 1300))) finish(null); }; // 공유기를 만났고 할 만한 건 다 해 봤으면 끝까지 안 기다림
    timers.push(later(() => { log('시간이 다 됨'); finish(null); }, total), later(idle, 1350));

    // NAT-PMP
    const pmp = async (gw) => {
      let T = talk(gw, lab.pmp || 5351), hold = false;
      try {
        const ip = await T.ip(left()); log(`NAT-PMP ${gw}: 바깥 주소 ${ip}`);
        if (!isPublic(ip)) return;
        await turn(async () => {
          const undo = (win) => { if (win) T.close(); else T.del(inside, 1500).then(() => T.close()); }; maybe.add(undo); hold = true;
          const r = await T.map(inside, inside, lease, clamp(left(), 200, 1800)); if (over) return; maybe.delete(undo);
          if (!r.port || !r.life) { hold = false; return; } log(`NAT-PMP ${gw}: 열림 ${r.port} (${r.life}초)`);
          const D = { how: 'natpmp', way: { gw }, ip, port: r.port, life: r.life, free: () => T.close(), del: () => T.del(inside, CLOSE_MS - 50).then(() => T.close()), async renew() {
            let N = talk(gw, lab.pmp || 5351); // (맥의 주소가 바뀌었을 수 있으니 새로)
            try { const a = await N.ip(2000), x = isPublic(a) && await N.map(inside, D.port, lease, 2000); if (!x || !x.port || !x.life) return false; Object.assign(D, x, { ip: a }); const old = T; T = N; N = old; return true; } finally { N.close(); }
          } };
          finish(D);
        });
      } finally { if (!hold) T.close(); }
    };

    // UPnP
    const igd = async (host, loc, i) => {
      const R0 = { host, me: i.address }, d = await ask(R0, loc, clamp(left(), 200, 2500)), list = d.st === 200 ? services(d.s, loc) : [];
      log(`UPnP ${host}: 설명서 ${d.st}, 인터넷 연결 담당 ${list.length}개`);
      for (const { type, urls } of list) {
        const R = { ...R0, type, url: null, life: lease }; let ip = '';
        for (const u of urls) { if (over) return; R.url = u; const r = await call(R, 'GetExternalIPAddress', {}, clamp(left(), 200, 1500)).catch(() => null); if (r && (r.ok || r.code)) { ip = tag(r.s, 'NewExternalIPAddress'); break; } }
        log(`UPnP ${host} ${type.split(':').slice(-2).join(':')}: 바깥 주소 ${ip || '모름'}`);
        if (!isPublic(ip)) continue;
        await turn(async () => {
          let undo = null; const sent = (p, wait) => { maybe.delete(undo); undo = wait && ((win) => { const del = () => unmap(R, p, 1500); if (!win || win.port !== p) wait.then((r) => { if (r.ok) del(); }, del); }); if (undo) maybe.add(undo); };
          const port = await map(R, inside, inside, () => (over ? 0 : left()), sent); if (over) return; if (!port) return log(`UPnP ${host}: 공유기가 거절함 ${R.why || ''}`); maybe.delete(undo); log(`UPnP ${host}: 열림 ${port} (${R.life || '계속'})`);
          const D = { how: 'upnp', way: { host, loc, i }, ip, port, life: R.life, free() {}, del: () => unmap(R, D.port, CLOSE_MS - 50), async renew() {
            if (!lab.ifs) { const k = lan(), x = k.find((a) => a.address === R.me) || k.find((a) => near(host, a)); if (!x) return false; R.me = x.address; } // (맥의 주소가 바뀌었으면 새 주소로)
            const a = await outIp(R, 2000), t = now(), p = isPublic(a) && await map(R, inside, D.port, () => 8000 - (now() - t), () => {}); if (!p) return false; Object.assign(D, { ip: a, port: p, life: R.life }); return true;
          } };
          finish(D);
        });
        if (over) return;
      }
    };
    if (way) return void (way.gw ? work('NAT-PMP ' + way.gw, () => pmp(way.gw)) : work('UPnP ' + way.host, () => igd(way.host, way.loc, way.i)));

    const heard = (b, r, i) => {
      if (over || ++packets > 300 || seen.size >= 8 || !near(r.address, i)) return;
      const s = b.toString('latin1'), m = /^location[ \t]*:[ \t]*["'<]?([^\s"'<>]{1,500})/im.exec(s), st = /^st[ \t]*:[ \t]*(\S+)/im.exec(s);
      if (!m || !/^HTTP\/1\.\d\s+200/i.test(s) || (st && !/InternetGatewayDevice|WAN(IP|PPP)?Conn|WANDevice/i.test(st[1]))) return;
      const loc = urlOf(/^\w+:\/\//.test(m[1]) ? m[1] : 'http://' + m[1]), key = loc && r.address + ' ' + loc.port + loc.pathname + loc.search; // (주소 칸에 엉뚱한 주소가 적혀 있어도 답한 공유기에게 물음)
      if (!loc || seen.has(key)) return; seen.add(key); log(`UPnP 찾음 ${r.address} ${loc.port || 80}${loc.pathname}`); work('UPnP ' + r.address, () => igd(r.address, loc, i));
    };
    const [group, gport] = lab.ssdp || ['239.255.255.250', 1900], gws = [];
    for (const i of ifs) {
      const s = dgram.createSocket('udp4'); socks.push(s); s.unref(); s.on('error', () => {}); s.on('message', (b, r) => heard(b, r, i));
      const shout = (what) => { if (over || seen.size) return; for (const to of [group, ...gws.filter((g) => near(g, i))]) for (const st of what) try { s.send(`M-SEARCH * HTTP/1.1\r\nHOST: ${group}:${gport}\r\nST: urn:schemas-upnp-org:${st}\r\nMAN: "ssdp:discover"\r\nMX: 1\r\n\r\n`, gport, to, () => {}); } catch { /* 끊긴 연결 */ } };
      try { s.bind(0, i.address, () => { if (over) return; try { s.setMulticastInterface(i.address); s.setMulticastTTL(2); } catch { /* 여러 곳에 묻기를 못 하는 연결 */ } for (const [t, what] of FIND) t ? timers.push(later(() => shout(what), t)) : shout(what); }); } catch { /* 없는 연결 */ }
    }
    work('공유기 찾기', async () => {
      const g = lab.gw || await gateway(); if (over) return; if (num(g) > 0) gws.push(g);
      for (const i of ifs) if (!gws.some((x) => near(x, i))) gws.push(i.address.replace(/\d+$/, '1'));
      for (const x of gws.slice(0, 4)) if (!ifs.some((i) => i.address === x) || lab.gw) work('NAT-PMP ' + x, () => pmp(x));
    });
  });
}
// 폰마다 문을 하나씩 열면 공유기를 여러 번 찾게 됨 → 한 번 된 길을 기억해 두고, 찾는 중이면 그 결과를 같이 씀. 부탁은 한 줄로 서서
let known = null, scout = null, queue = Promise.resolve();
async function open(port, opts) {
  try {
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const o = opts || {}, t0 = now(), left = () => limit(o.ms) - (now() - t0), alone = !!o.lab && !o.lab.share; let D = null;
    const done = (d) => d && keep(d, (o.lab && o.lab.tick) || TICK_MS, () => find(port, { ...o, ms: 3500 }));
    if (alone) return done(await find(port, o));
    for (let k = 0; k < 2 && !D && left() > 200; k++) {
      if (scout && !(await Promise.race([scout, new Promise((r) => later(r, left()))]))) return null;
      const way = known; if (!way) break;
      D = await (queue = queue.then(() => (left() > 200 ? find(port, { ...o, ms: Math.min(1500, left()) }, way) : null)).catch(() => null));
      if (!D && known === way && left() > 200) known = null; // (공유기가 바뀌었거나 다시 켜짐)
    }
    if (!D && !known && left() > 200) { const p = scout = find(port, { ...o, ms: left() }).then((d) => { if (d) known = d.way; return d; }).catch(() => null).then((d) => { if (scout === p) scout = null; return d; }); D = await p; }
    return done(D);
  } catch { return null; }
}

module.exports = { open, isPublic };

if (require.main === module) { // 잘 되는지 보기: 문을 하나 열었다가 바로 닫음
  const wait = setInterval(() => {}, 1000);
  open(Number(process.argv[2]) || other(), { log: (s) => console.log('  ' + s) }).then(async (m) => { console.log(m ? `열렸어요 → ${m.ip}:${m.port} (${m.how})` : '못 열었어요 (공유기에서 UPnP를 켜야 하거나, 통신사가 나눠 쓰는 주소예요)'); if (m) { await m.close(); console.log('다시 닫았어요'); } clearInterval(wait); });
}
