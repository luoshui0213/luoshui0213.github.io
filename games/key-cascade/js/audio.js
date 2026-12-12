/* 合成钢琴音色 + 游戏主时钟。
 *
 * 全项目的时间规则：AudioContext.currentTime 是交给输出设备的时间，不是
 * 听者此刻听到的时间。玩家能感知的一切——音符位置、判定线、判定结果——
 * 都取自 audibleNow()；任何排进音频图的时间都走 toAudioTime()。
 * 延迟补偿只出现在这两个函数里。
 */

const MAX_LATENCY = 0.4;      // 容错上限，秒
const MAX_VOICES_HI = 20;
const MAX_VOICES_LO = 12;

let ctx = null;
let master = null;
let dry = null;
let wet = null;
let muted = false;
let volume = 0.75;
let lite = false;

/* 曲目音频（AudioBuffer）单独走一条总线，跟合成琴音一起受总音量/静音控制。 */
let songBuf = null;
let songSrc = null;
let songBus = null;

/** 正在发声的 voice，按创建先后排列。 */
const voices = [];

export function isReady() {
  return !!ctx && ctx.state === 'running';
}

/** 创建（或恢复）音频图。必须从用户手势里调用。 */
export function ensureAudio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC({ latencyHint: 'interactive' });
    buildGraph();
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

/** 省电档：少几层泛音，混响降到很轻。 */
export function setAudioQuality(tier) {
  lite = tier === 0;
  if (wet) wet.gain.value = lite ? 0.06 : 0.2;
}

function buildGraph() {
  master = ctx.createGain();
  master.gain.value = muted ? 0 : volume;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 22;
  comp.ratio.value = 4;
  comp.attack.value = 0.004;
  comp.release.value = 0.22;

  dry = ctx.createGain();
  dry.gain.value = 0.86;
  dry.connect(comp);

  if (!lite) {
    const convolver = ctx.createConvolver();
    convolver.buffer = makeImpulse(1.9, 2.6);
    wet = ctx.createGain();
    wet.gain.value = 0.2;
    wet.connect(convolver).connect(comp);
  } else {
    wet = ctx.createGain();
    wet.gain.value = 0.06;
    wet.connect(comp);
  }

  comp.connect(master).connect(ctx.destination);
}

/** 廉价的衰减噪声脉冲响应：足够让音色不像测试信号，又不用带音频文件。 */
function makeImpulse(seconds, decay) {
  const rate = ctx.sampleRate;
  const len = Math.max(1, Math.floor(rate * seconds));
  const buf = ctx.createBuffer(2, len, rate);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
  }
  return buf;
}

/* --------------------------------------------------------------- 时钟 */

/** 本机输出延迟，每次现取：播放开始前为 0，换输出设备后会变。 */
function latency() {
  if (!ctx) return 0;
  let l = ctx.outputLatency;
  if (!Number.isFinite(l) || l <= 0) l = ctx.baseLatency;
  if (!Number.isFinite(l) || l <= 0) return 0;
  return Math.min(l, MAX_LATENCY);
}

/** 听者此刻听到的音频时间。游戏里所有时间都按它算。 */
let anchorAudible = null;
let anchorPerf = 0;

export function audibleNow() {
  const perf = performance.now() / 1000;
  if (ctx && ctx.state === 'running') {
    anchorAudible = ctx.currentTime - latency();
    anchorPerf = perf;
    return anchorAudible;
  }
  // 挂起的上下文 currentTime 是冻住的，会让游戏所有时钟停摆且没有报错。
  // 从这里开始用墙钟往前推，至少还能继续跑。
  if (anchorAudible === null) {
    anchorAudible = ctx ? ctx.currentTime : 0;
    anchorPerf = perf;
  }
  return anchorAudible + (perf - anchorPerf);
}

/** 把「听到的时间」换算成「排程时间」。 */
export function toAudioTime(audible) {
  return audible + latency();
}

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/* -------------------------------------------------------------- 发音 */

const PARTIALS_HI = [
  // [harmonic, gain, detune cents]
  [1, 1.00, 0],
  [2, 0.36, 3],
  [3, 0.15, -4],
  [4, 0.075, 5],
  [6, 0.030, -6],
];

const PARTIALS_LO = [
  [1, 1.00, 0],
  [2, 0.32, 2],
  [3, 0.12, -3],
];

/**
 * 起一个音。
 * @param {number} midi
 * @param {number} vel      0..1
 * @param {number} [when]   音频上下文时间，默认现在
 * @returns {object|null}   供 noteOff() 使用的 voice
 */
export function noteOn(midi, vel = 1, when) {
  if (!ctx) return null;
  const t0 = Math.max(when ?? ctx.currentTime, ctx.currentTime);
  const f = midiToFreq(midi);

  const amp = ctx.createGain();
  amp.gain.value = 0;

  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  tone.Q.value = 0.5;
  tone.frequency.setValueAtTime(Math.min(14000, f * 9 + 1800), t0);
  tone.frequency.exponentialRampToValueAtTime(Math.max(380, f * 3.2), t0 + 0.7);

  const partials = lite ? PARTIALS_LO : PARTIALS_HI;
  const oscs = partials.map(([mult, gain, det]) => {
    const o = ctx.createOscillator();
    o.type = mult === 1 ? 'triangle' : 'sine';
    o.frequency.value = f * mult;
    o.detune.value = det;
    const g = ctx.createGain();
    g.gain.value = gain;
    o.connect(g).connect(tone);
    o.start(t0);
    return o;
  });

  tone.connect(amp);
  amp.connect(dry);
  amp.connect(wet);

  // 高音区压低一点，别把混音顶上去。
  const peak = 0.26 * vel * (1 - Math.max(0, midi - 60) / 96);
  amp.gain.setValueAtTime(0, t0);
  amp.gain.linearRampToValueAtTime(peak, t0 + 0.006);
  amp.gain.exponentialRampToValueAtTime(peak * 0.32, t0 + 0.38);
  amp.gain.exponentialRampToValueAtTime(peak * 0.055, t0 + 2.2);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + 6);

  const voice = { midi, amp, tone, oscs, t0, stopAt: t0 + 6.2 };
  oscs.forEach((o) => o.stop(voice.stopAt));
  oscs[0].onended = () => teardown(voice);

  voices.push(voice);
  const cap = lite ? MAX_VOICES_LO : MAX_VOICES_HI;
  while (voices.length > cap) noteOff(voices[0]);
  return voice;
}

/** 松开琴键：像钢琴抬键一样把音压下去。 */
export function noteOff(voice, when) {
  if (!voice || !ctx || voice.released) return;
  voice.released = true;
  const t = Math.max(when ?? ctx.currentTime, ctx.currentTime);
  const g = voice.amp.gain;
  if (typeof g.cancelAndHoldAtTime === 'function') {
    g.cancelAndHoldAtTime(t);
  } else {
    const held = Math.max(g.value, 0.0001);
    g.cancelScheduledValues(t);
    g.setValueAtTime(held, t);
  }
  g.exponentialRampToValueAtTime(0.0001, t + 0.14);
  voice.stopAt = t + 0.2;
  voice.oscs.forEach((o) => {
    try { o.stop(voice.stopAt); } catch { /* 已经停了 */ }
  });
}

function teardown(voice) {
  const i = voices.indexOf(voice);
  if (i >= 0) voices.splice(i, 1);
  try {
    voice.amp.disconnect();
    voice.tone.disconnect();
    voice.oscs.forEach((o) => o.disconnect());
  } catch { /* 已经断开 */ }
}

/** 固定长度的音符（曲目回放、试听）。 */
export function playNote(midi, vel = 1, dur = 0.5, when) {
  const t0 = when ?? (ctx ? ctx.currentTime : 0);
  const voice = noteOn(midi, vel, t0);
  if (voice) noteOff(voice, t0 + Math.max(0.08, dur));
  return voice;
}

export function allNotesOff() {
  [...voices].forEach((v) => noteOff(v));
}

/* ------------------------------------------------------------ 曲目音频 */

export function setSongBuffer(buf) {
  songBuf = buf || null;
}

export function hasSongBuffer() {
  return !!songBuf;
}

/** 从 offset 秒处开始播；when 是 AudioContext 时间。 */
export function startSong(when, offset = 0) {
  if (!ctx || !songBuf) return false;
  stopSong();
  if (!songBus) {
    songBus = ctx.createGain();
    songBus.gain.value = 0.46;
    songBus.connect(master);
  }
  songSrc = ctx.createBufferSource();
  songSrc.buffer = songBuf;
  songSrc.connect(songBus);
  const at = Math.max(when || ctx.currentTime, ctx.currentTime);
  try {
    songSrc.start(at, Math.max(0, offset));
  } catch {
    songSrc = null;
    return false;
  }
  return true;
}

export function stopSong() {
  if (!songSrc) return;
  try { songSrc.onended = null; songSrc.stop(); } catch { /* 已经停了 */ }
  try { songSrc.disconnect(); } catch { /* 已经断开 */ }
  songSrc = null;
}

/* ------------------------------------------------------------------ 输出 */

export function setVolume(v) {
  volume = Math.min(1, Math.max(0, v));
  applyGain();
}

export function getVolume() {
  return volume;
}

export function setMuted(m) {
  muted = !!m;
  applyGain();
}

export function isMuted() {
  return muted;
}

function applyGain() {
  if (!master) return;
  const target = muted ? 0 : volume;
  master.gain.setTargetAtTime(target, ctx.currentTime, 0.02);
}
