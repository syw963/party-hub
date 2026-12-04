// 효과음: 전부 웹 오디오로 직접 만듦 (소리 파일 없음). 브라우저 규칙 때문에 화면을 한 번 눌러야 소리가 켜짐.
export function createSfx() {
  let ac = null, master = null, noiseBuf = null, chargeOsc = null;
  function on() {
    if (ac) { if (ac.state === 'suspended') ac.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    ac = new AC(); master = ac.createGain(); master.gain.value = 0.7; master.connect(ac.destination);
    noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t0 = () => ac.currentTime;
  function tone(freq, dur, type, vol, at, slide) {
    const o = ac.createOscillator(), g = ac.createGain(), t = t0() + (at || 0);
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
  }
  function noise(dur, vol, fType, freq, at, q) {
    const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(), t = t0() + (at || 0);
    s.buffer = noiseBuf; f.type = fType || 'highpass'; f.frequency.value = freq || 3000; f.Q.value = q || 0.7;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + dur + 0.02);
  }
  // 쇠붙이 부딪힘: 서로 안 맞는 높은 배음 몇 개 + 짧은 잡음
  function metal(vol, base, at) { [1, 1.47, 2.09, 2.83].forEach((m, i) => tone(base * m, 0.35 - i * 0.06, 'sine', vol / (i + 1.2), at)); noise(0.05, vol * 0.9, 'highpass', 4000, at); }
  const S = {
    on,
    swing() { if (!ac) return; noise(0.16, 0.25, 'bandpass', 1800, 0, 1.2); },
    heavy() { if (!ac) return; noise(0.28, 0.4, 'bandpass', 900, 0, 0.9); tone(160, 0.25, 'sawtooth', 0.12, 0, 70); },
    blocked() { if (!ac) return; metal(0.35, 1500); },
    parried() { if (!ac) return; metal(0.5, 1250); metal(0.4, 1900, 0.07); },
    touch(kind) {
      if (!ac) return;
      tone(90, 0.22, 'sine', 0.6, 0, 45); noise(0.08, 0.4, 'lowpass', 900);
      // 점수 알림 (두 음 '삐-익')
      tone(988, 0.16, 'square', 0.12, 0.08); tone(1319, 0.42, 'square', 0.12, 0.24);
      if (kind === 'break') metal(0.45, 900);
    },
    double() { if (!ac) return; metal(0.4, 1400); tone(660, 0.3, 'triangle', 0.15, 0.1); tone(660, 0.3, 'triangle', 0.15, 0.3); },
    charge() {
      if (!ac) return; S.chargeOff();
      const o = ac.createOscillator(), g = ac.createGain(); o.type = 'triangle';
      o.frequency.setValueAtTime(140, t0()); o.frequency.linearRampToValueAtTime(420, t0() + 0.5);
      g.gain.setValueAtTime(0.0001, t0()); g.gain.exponentialRampToValueAtTime(0.09, t0() + 0.08);
      o.connect(g); g.connect(master); o.start(); chargeOsc = { o, g };
    },
    chargeOff() { if (!chargeOsc) return; const { o, g } = chargeOsc; chargeOsc = null; try { g.gain.setTargetAtTime(0.0001, t0(), 0.03); o.stop(t0() + 0.15); } catch (e) { /* 무시 */ } },
    go() { if (!ac) return; tone(784, 0.12, 'square', 0.1); tone(1175, 0.3, 'square', 0.1, 0.12); },
    ready() { if (!ac) return; tone(523, 0.12, 'square', 0.08); },
    cheer() { if (!ac) return; noise(0.7, 0.18, 'bandpass', 1100 + Math.random() * 600, 0, 0.6); noise(0.5, 0.1, 'bandpass', 2400, 0.1, 0.8); },
    win() { if (!ac) return; [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.35, 'square', 0.09, i * 0.11)); noise(1.6, 0.2, 'bandpass', 1300, 0.3, 0.5); },
  };
  return S;
}
