// 다리: 밖(LTE · 다른 와이파이)의 폰이 이 컴퓨터의 문(out/gate.js)까지 오는 길. Cloudflare의 빠른 터널(cloudflared)을 씀.
//  - 가입 · 요금 없음. 켤 때마다 https://아무-낱말-넷.trycloudflare.com 주소가 새로 생기고, 끄면 없어짐. 공유기 설정은 안 건드림
//  - cloudflared가 이 컴퓨터에 없으면 공식 배포 주소에서 한 번만 받아 data/bin에 둠 (정해 둔 버전, 지문이 맞을 때만 씀)
//  - 죽으면 다시 켬. 그러면 주소가 바뀌니 큰 화면에 새 QR을 보여 줌 (열쇠는 그대로)
// 쓰는 법: const T = start({ port: 문의 포트, dir: data/bin, say(상태, 글, 주소) }); T.stop();   상태: 'starting' | 'on' | 'error'
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns');
const { spawn, execFile } = require('child_process');

// 지문(SHA-256)은 https://github.com/cloudflare/cloudflared/releases/tag/<버전> 의 'SHA256 Checksums'에서 옮겨 적은 것.
// 맥용(.tgz)에 적힌 지문은 묶음이 아니라 그 안의 프로그램 것임 (cloudflared 저장소의 github_release.py가 풀어서 잼). 버전을 올릴 때는 지문도 같이 바꿀 것
const VER = '2026.12.2', BASE = `https://github.com/cloudflare/cloudflared/releases/download/${VER}/`;
const FILES = {
  'darwin-arm64': ['cloudflared-darwin-arm64.tgz', 'fc141a98e7ea45a691b9c5b72fde614b1e5f17bf4ae3e499084a8da6d6595082'],
  'darwin-x64': ['cloudflared-darwin-amd64.tgz', '9baf2bba0c2d8e7cf4e78e7a452cd69a045d4c02d4b46e2267d2bb8e5230bbe7'],
  'linux-x64': ['cloudflared-linux-amd64', '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'],
  'linux-arm64': ['cloudflared-linux-arm64', '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947'],
  'win32-x64': ['cloudflared-windows-amd64.exe', '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'],
};
const SAY = {
  net: '인터넷이 안 되거나 이 와이파이에서 막혀 있어요. 폰 핫스팟으로 바꾸고 다시 눌러 보세요',
  get: '필요한 프로그램을 받지 못했어요. 잠시 뒤에 다시 눌러 주세요',
  none: '이 컴퓨터에서는 쓸 수 없어요',
  start: '바깥 주소를 만들지 못했어요. 잠시 뒤에 다시 눌러 주세요',
  busy: '지금은 바깥 주소를 만들 수 없대요. 5분쯤 뒤에 다시 눌러 주세요',
  cut: '인터넷이 끊겨서 다시 잇고 있어요',
  lost: '바깥 주소가 끊겨서 새로 만들고 있어요',
  moved: '주소가 바뀌었어요. 새 QR이나 새 링크로 다시 들어와 주세요',
  gone: '연결이 끊겼어요. 인터넷을 확인하고 다시 눌러 주세요',
};
const START_MS = 20000, CUT_MS = 60000, WAIT = [1, 3, 6, 12, 30, 60, 60, 60]; // 처음 이어질 때까지 · 끊긴 뒤 기다려 주는 시간 · 다시 켜기 전에 쉬는 시간(초)
const EXE = process.platform === 'win32' ? '.exe' : '', sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bad = (say, why) => Object.assign(new Error(why || say), { say });

// ---------- cloudflared 찾기 · 받기 ----------
const runs = (file) => new Promise((ok) => { // 켜지는지 보고 버전(연도)을 돌려줌. 안 켜지면 0
  execFile(file, ['--version'], { timeout: 15000, windowsHide: true }, (e, out) => { const m = /version (\d{4})\./.exec(String(out)); ok(e ? 0 : m ? Number(m[1]) : 1); });
});
async function find(dir, say) {
  if (process.env.CLOUDFLARED) return process.env.CLOUDFLARED;
  const mine = path.join(dir, 'cloudflared-' + VER + EXE);
  for (const d of [mine, path.join(dir, 'cloudflared' + EXE), ...[...(process.env.PATH || '').split(path.delimiter).filter(Boolean), '/opt/homebrew/bin', '/usr/local/bin'].map((p) => path.join(p, 'cloudflared' + EXE))]) {
    if (await fs.promises.access(d, fs.constants.X_OK).then(() => true, () => false) && (await runs(d)) >= 2025) return d; // (너무 옛것은 이제 안 이어질 수 있어서 새로 받음)
  }
  return install(dir, say);
}
async function install(dir, say, from = { base: BASE, files: FILES, ver: VER }) {
  const [name, want] = from.files[process.platform + '-' + (process.platform === 'win32' ? 'x64' : process.arch)] || []; // (윈도우는 ARM이어도 x64용이 돌아감)
  if (!name) throw bad(SAY.none);
  const to = path.join(dir, 'cloudflared-' + from.ver + EXE), tmp = path.join(dir, 'tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex'));
  try {
    await fs.promises.mkdir(tmp, { recursive: true });
    for (const f of await fs.promises.readdir(dir)) if (f.startsWith('tmp-') && !f.startsWith('tmp-' + process.pid + '-')) await fs.promises.rm(path.join(dir, f), { recursive: true, force: true }).catch(() => {}); // (받다가 꺼진 것)
    const file = path.join(tmp, name), sum = await download(from.base + name, file, say);
    let bin = file, ok = sum === want;
    if (name.endsWith('.tgz')) {
      await new Promise((done, no) => execFile('tar', ['-xzf', file, '-C', tmp, 'cloudflared'], (e) => (e ? no(e) : done())));
      bin = path.join(tmp, 'cloudflared'); ok = ok || (await sha(bin)) === want;
    }
    if (!ok) throw bad(SAY.get, '받은 파일의 지문이 달라요');
    await fs.promises.chmod(bin, 0o755);
    if (!(await runs(bin))) throw bad(SAY.get, '받은 프로그램이 안 켜져요');
    for (const f of await fs.promises.readdir(dir)) if (/^cloudflared-\d/.test(f) && f !== path.basename(to)) await fs.promises.rm(path.join(dir, f), { force: true }).catch(() => {}); // (예전 버전)
    await fs.promises.rename(bin, to); return to;
  } catch (e) {
    const c = (e.cause && e.cause.code) || e.code || '';
    throw e.say ? e : bad(/^(ENOTFOUND|EAI_|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ECONNREFUSED|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT)/.test(c) ? SAY.net : SAY.get, e.message + (c ? ' (' + c + ')' : ''));
  } finally { fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}
async function download(url, file, say) {
  const stop = new AbortController(); let timer = 0, got = 0, told = 0; const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), 25000); }; // (25초 동안 아무것도 안 오면 그만둠)
  const h = crypto.createHash('sha256'), out = fs.createWriteStream(file); let broke = null, wake = () => {}; out.on('error', (e) => { broke = e; stop.abort(); wake(); }); out.on('drain', () => wake());
  try {
    alive(); const res = await fetch(url, { signal: stop.signal }); if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
    const all = Number(res.headers.get('content-length')) || 0;
    for await (const b of res.body) {
      alive(); got += b.length; h.update(b); if (got > 200e6) throw new Error('너무 커요');
      if (!out.write(b) && !broke) await new Promise((r) => { wake = r; });
      if (Date.now() - told > 700) { told = Date.now(); say('starting', '필요한 프로그램을 한 번만 받아요' + (all ? ` (${Math.floor((got / all) * 100)}%)` : '')); }
    }
    await new Promise((r) => { wake = r; out.end(r); }); if (broke) throw broke; if (all && got !== all) throw new Error('받다가 끊겼어요');
    return h.digest('hex');
  } finally { clearTimeout(timer); out.destroy(); }
}
const sha = (file) => new Promise((ok, no) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', (b) => h.update(b)).on('error', no).on('end', () => ok(h.digest('hex'))); });

// ---------- 새 주소가 알려질 때까지 ----------
// 새 주소가 인터넷 주소록(DNS)에 실리기 전에 폰이 물어보면 '없는 주소'라는 답을 통신사가 한동안 외워 둠 → QR을 다시 찍어도 안 열림.
// 그래서 주소록 주인(trycloudflare.com의 DNS 서버)에게 바로 물어서 실린 것을 본 뒤에 QR을 보여 줌. 못 물어보면 잠깐 기다렸다가 그냥 보여 줌
async function listed(host, live) {
  const R = new dns.promises.Resolver({ timeout: 1200, tries: 1 }), until = Date.now() + 10000; let miss = 0;
  try {
    const own = process.env.OUT_DNS ? process.env.OUT_DNS.split(',') : [].concat(...await Promise.all((await R.resolveNs('trycloudflare.com')).slice(0, 3).map((n) => R.resolve4(n).catch(() => []))));
    R.setServers(own);
  } catch { return sleep(3000); }
  while (live() && Date.now() < until) {
    try { if ((await R.resolve4(host)).length) return; } catch (e) { if (!/^(ENOTFOUND|ENODATA)$/.test(e.code) && ++miss > 2) return; } // (답이 '없음'이면 더 기다림)
    await sleep(500);
  }
}

// ---------- 켜고 지켜보기 ----------
const kids = new Set(); process.on('exit', () => { for (const c of kids) try { c.kill('SIGKILL'); } catch { /* 이미 꺼짐 */ } }); // (허브가 꺼지면 언제나 같이 꺼짐)
function start({ port, dir, say, log = () => {} }) {
  let stopped = false, child = null, lastUrl = '';
  const kill = (c) => { if (!c) return; try { c.kill('SIGTERM'); } catch { /* 이미 꺼짐 */ } setTimeout(() => { if (kids.has(c)) try { c.kill('SIGKILL'); } catch { /* 이미 꺼짐 */ } }, 1500).unref(); };
  const tell = (st, msg, url) => { if (!stopped) try { say(st, msg || '', url || ''); } catch (e) { log(e.message); } };

  // cloudflared를 한 번 켬. 꺼지면 { on: 이어진 적이 있는지, why: 'net' | 'busy' | 'start' | 'none', last: 마지막 줄 }
  function once(bin, cfg, slow) {
    return new Promise((done) => {
      const env = {}; for (const k in process.env) if (!/^(TUNNEL_|NO_AUTOUPDATE$|NO_TLS_VERIFY$)/.test(k)) env[k] = process.env[k]; // (다른 터널을 쓰는 사람의 설정이 섞이지 않게)
      // --config: ~/.cloudflared/config.yml이 있으면 그 안의 주소 규칙대로 가 버려서, 우리 빈 설정을 줌 · http2: UDP를 막는 인터넷에서는 기본(QUIC)이 끝없이 다시 해 보기만 함
      const c = child = spawn(bin, ['tunnel', '--config', cfg, '--no-autoupdate', '--management-diagnostics=false', '--metrics', '127.0.0.1:0', '--grace-period', '1s', ...(slow ? ['--protocol', 'http2'] : []), '--url', 'http://127.0.0.1:' + port], { stdio: ['ignore', 'pipe', 'pipe'], env, windowsHide: true });
      let url = '', up = false, on = false, rest = '', seen = '', last = '', over = false, timer = setTimeout(() => kill(c), START_MS);
      const end = (why) => { if (over) return; over = true; clearTimeout(timer); kids.delete(c); if (child === c) child = null; done({ on, why, last }); };
      kids.add(c); c.on('error', () => end('none'));
      const line = (s) => {
        if (/ERR|failed|error/i.test(s) && !/precheck|event=0$/.test(s)) last = s.replace(/^\S+Z ERR /, '').slice(0, 200);
        seen = (seen + '\n' + s).slice(-6000);
        const m = /https:\/\/((?!api\.)[a-z0-9-]+\.trycloudflare\.com)(?=\s|$)/.exec(s); if (m && !url) url = m[0]; // (주소가 상자 안에 한 줄로 나옴)
        if (/Registered tunnel connection/.test(s) && url && !up) {
          up = true; clearTimeout(timer);
          (on ? Promise.resolve() : listed(url.slice(8), () => !over && !stopped)).then(() => { if (over || stopped || !up) return; const moved = lastUrl && lastUrl !== url; on = true; lastUrl = url; tell('on', moved ? SAY.moved : '', url); });
        } else if (up && /Retrying connection in up to|Lost connection with the edge|Unregistered tunnel connection|Connection terminated/.test(s)) { // 인터넷이 잠깐 끊김: 같은 주소로 다시 이어질 수 있으니 기다려 봄
          up = false; clearTimeout(timer); let n = 0; timer = setInterval(() => { if (++n >= CUT_MS / 1000) kill(c); }, 1000); tell('starting', SAY.cut); // (1초씩 셈: 컴퓨터가 잔 시간은 안 치게)
        }
      };
      const read = (b) => { const L = (rest + b).split('\n'); rest = L.pop().slice(-2000); for (const s of L) line(s.trimEnd()); };
      c.stdout.on('data', read); c.stderr.on('data', read);
      c.on('close', () => { if (rest) line(rest); end(url ? 'start' : /no such host|network is unreachable|no route to host|server misbehaving|i\/o timeout|connection refused|network is down|Client\.Timeout/.test(seen) ? 'net' : /status 429|1015/.test(seen) ? 'busy' : 'start'); });
    });
  }
  (async () => {
    tell('starting', '준비하고 있어요');
    const bin = await find(dir, tell); if (stopped) return;
    const cfg = path.join(dir, 'empty.yml'); await fs.promises.mkdir(dir, { recursive: true }); await fs.promises.writeFile(cfg, '{}\n');
    for (let fails = 0, ever = false, slow = false, said = ''; !stopped;) {
      tell('starting', ever ? SAY.lost : '바깥 주소를 만들고 있어요 (10초쯤)');
      const r = await once(bin, cfg, slow); if (stopped) return;
      if (r.last && r.last !== said) log(said = r.last);
      if (r.on) { ever = true; fails = 0; } else slow = !slow; // (이어졌던 방법은 그대로, 안 되면 다른 방법으로)
      if (!ever && (r.why === 'net' || r.why === 'busy' || r.why === 'none' || fails >= 1)) return tell('error', SAY[r.why === 'none' ? 'start' : r.why]);
      if (fails >= WAIT.length) return tell('error', SAY.gone);
      tell('starting', ever ? SAY.lost : '한 번 더 해 보고 있어요'); await sleep((ever ? WAIT[fails] : 0.5) * 1000); fails++;
    }
  })().catch((e) => { log(e.message); tell('error', e.say || SAY.start); });
  return { stop() { stopped = true; kill(child); } };
}

module.exports = { start, install, find, VER, FILES, SAY };
