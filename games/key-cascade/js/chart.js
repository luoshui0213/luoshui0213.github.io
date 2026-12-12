/* 音频曲目：下载 → 解码 → 起音检测 → 生成谱面。
 *
 * musicGame.html 的内置曲库只有音频/MV，没有现成谱面，所以这里按 musicGame
 * 同一套思路在本地分析：20ms 帧取 RMS，自适应阈值找起音，再按能量强弱铺音符。
 * 谱面只落在 14 个白键轨道上（黑键留给自由弹奏），读谱比 24 个半音轨清楚。
 *
 * 同一时间只保留一首歌的解码音频（一首歌约 20MB 内存），谱面本身很小，会一直缓存。 */

const DECODE_RATE = 22050;
const MAX_BYTES = 80 * 1024 * 1024;
const LANES = 14;
const WHITE_MIDI = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83];

const chartCache = new Map();     // id -> song 对象（含 notes）
let loaded = null;                // { id, buffer } 只留最近一首

let decodeCtx = null;
function decodeContext() {
  if (decodeCtx) return decodeCtx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try { decodeCtx = new AC({ sampleRate: DECODE_RATE }); } catch { decodeCtx = new AC(); }
  return decodeCtx;
}

const yieldMain = () => new Promise((r) => setTimeout(r, 0));

function abortError() {
  try { return new DOMException('aborted', 'AbortError'); } catch { return new Error('aborted'); }
}

/**
 * @param {object} track  songs.js 里的一条
 * @param {{onProgress?:Function, onPhase?:Function, signal?:AbortSignal}} opts
 * @returns {Promise<{song:object, buffer:AudioBuffer|null, cached:boolean}>}
 */
export async function prepareTrack(track, opts = {}) {
  const { onProgress = () => {}, onPhase = () => {}, signal } = opts;

  if (loaded && loaded.id === track.id) {
    const song = chartCache.get(track.id);
    if (song) {
      onPhase('ready', 1);
      return { song, buffer: loaded.buffer, cached: true };
    }
  }

  onPhase('download', 0);
  const { buffer, size } = await downloadAndDecode(track, { onProgress, onPhase, signal });
  if (signal && signal.aborted) throw abortError();

  onPhase('analyze', 0);
  const analysis = await analyzeBuffer(buffer, signal);
  if (signal && signal.aborted) throw abortError();

  onPhase('chart', 0);
  const song = buildSong(track, buffer, analysis);
  chartCache.set(track.id, song);
  loaded = { id: track.id, buffer };

  onPhase('ready', 1);
  return { song, buffer, cached: false };
}

export function cachedSong(id) {
  return chartCache.get(id) || null;
}

export function dropBuffer() {
  loaded = null;
}

/* --------------------------------------------------------------- 下载 / 解码 */

async function downloadAndDecode(track, { onProgress, onPhase, signal }) {
  const ctrl = new AbortController();
  const outer = signal;
  const onAbort = () => ctrl.abort();
  if (outer) {
    if (outer.aborted) throw abortError();
    outer.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), 60000);

  let ab = null;
  let size = 0;
  try {
    const res = await fetch(track.url, { signal: ctrl.signal, cache: 'force-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;

    if (res.body && res.body.getReader) {
      const reader = res.body.getReader();
      const chunks = [];
      size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.byteLength;
        if (size > MAX_BYTES) {
          try { reader.cancel(); } catch { /* ignore */ }
          throw new Error('音频太大，先用 musicGame 的下载按钮存到本地吧');
        }
        onProgress({ loaded: size, total, phase: 'download' });
      }
      if (signal && signal.aborted) throw abortError();
      ab = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) { ab.set(c, at); at += c.byteLength; }
      ab = ab.buffer;
    } else {
      ab = await res.arrayBuffer();
      size = ab.byteLength;
      if (size > MAX_BYTES) throw new Error('音频太大');
      onProgress({ loaded: size, total: size, phase: 'download' });
    }

    onPhase('decode', 0.4);
    const ac = decodeContext();
    if (!ac) throw new Error('浏览器不支持 Web Audio');
    const buf = await new Promise((ok, bad) => {
      try {
        const p = ac.decodeAudioData(ab, ok, bad);
        if (p && p.then) p.then(ok, bad);
      } catch (e) { bad(e); }
    });
    if (!buf || !buf.duration) throw new Error('这个音频格式解码不了');
    onProgress({ loaded: size, total: size, phase: 'decode' });
    return { buffer: buf, size };
  } catch (e) {
    if (signal && signal.aborted) throw abortError();
    if (e && e.name === 'AbortError') throw new Error('加载超时，换个网络再试');
    throw e;
  } finally {
    clearTimeout(timer);
    if (outer) outer.removeEventListener('abort', onAbort);
  }
}

/* ------------------------------------------------------------------ 起音检测 */

async function analyzeBuffer(buf, signal) {
  const ch = buf.getChannelData(0);
  const sr = buf.sampleRate;
  const hop = Math.max(1, Math.floor(sr * 0.02));       // 20ms 一帧
  const frames = Math.floor(ch.length / hop);
  const env = new Float32Array(frames);
  let envMax = 0;

  for (let i = 0; i < frames; i++) {
    const s = i * hop;
    const e = Math.min(ch.length, s + hop);
    let sum = 0;
    for (let j = s; j < e; j++) { const v = ch[j]; sum += v * v; }
    env[i] = Math.sqrt(sum / Math.max(1, e - s));
    if (env[i] > envMax) envMax = env[i];
    if ((i & 1023) === 1023) {
      await yieldMain();
      if (signal && signal.aborted) throw abortError();
    }
  }

  const onsets = [];
  const levels = [];
  const WIN = 8;
  let acc = 0;
  for (let i = 0; i < frames; i++) {
    if (i > 0) acc += env[i - 1];
    if (i > WIN) acc -= env[i - WIN - 1];
    const cnt = Math.min(WIN, i);
    const avg = cnt ? acc / cnt : 0;
    const th = Math.max(avg * 1.35, 0.0015);
    const t = (i * hop) / sr;
    if (env[i] > th && env[i] > 0.002
      && (onsets.length === 0 || t - onsets[onsets.length - 1] > 0.13)) {
      onsets.push(t);
      levels.push(envMax > 0 ? Math.min(1, env[i] / envMax) : 0.5);
    }
    if ((i & 1023) === 1023) {
      await yieldMain();
      if (signal && signal.aborted) throw abortError();
    }
  }

  // 用起音间隔估一个大致 BPM，给均匀补谱和界面显示用
  const gaps = [];
  for (let i = 1; i < onsets.length; i++) {
    const g = onsets[i] - onsets[i - 1];
    if (g > 0.28 && g < 1.2) gaps.push(g);
  }
  gaps.sort((a, b) => a - b);
  let bpm = 120;
  if (gaps.length > 4) {
    bpm = 60 / gaps[Math.floor(gaps.length / 2)];
    while (bpm < 75) bpm *= 2;
    while (bpm > 190) bpm /= 2;
  }
  bpm = Math.round(bpm);
  if (!Number.isFinite(bpm) || bpm < 60 || bpm > 220) bpm = 120;

  return { bpm, onsets, levels, envMax };
}

/* -------------------------------------------------------------------- 谱面 */

function buildSong(track, buffer, analysis) {
  const duration = buffer.duration;
  const notes = buildChart(analysis, duration);

  let rate = notes.length / Math.max(1, duration);
  const level = Math.max(1, Math.min(5, Math.round(1 + rate * 1.6)));

  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    notes,
    duration,
    bpm: analysis.bpm,
    level,
    audio: true,
  };
}

function buildChart(analysis, duration) {
  const MIN_GAP = 0.15;
  const RATE = 2.2;                 // 每秒目标音符
  const notes = [];
  const laneFree = new Array(LANES).fill(0);
  let lastLane = Math.floor(Math.random() * LANES);

  let { onsets, levels } = analysis;

  // 能量按分位归一化，强弱拍才有区别
  if (levels && levels.length === onsets.length) {
    const sorted = levels.slice().sort((a, b) => a - b);
    const q30 = sorted[Math.floor((sorted.length - 1) * 0.3)] || 0;
    const q70 = sorted[Math.floor((sorted.length - 1) * 0.7)] || 0.001;
    const span = Math.max(0.001, q70 - q30);
    levels = levels.map((v) => Math.max(0, Math.min(1, (v - q30) / span)));
  } else {
    levels = onsets.map(() => 0.5);
  }

  function pickLane(t, strength, avoid) {
    const free = [];
    for (let l = 0; l < LANES; l++) if (t >= laneFree[l]) free.push(l);
    if (!free.length) return -1;
    let pool = free.filter((l) => l !== avoid);
    if (!pool.length) pool = free;

    // 常规走位限制在上一轨附近，避免整屏乱飞；强拍允许大跳
    if (strength < 0.75) {
      const near = pool.filter((l) => Math.abs(l - lastLane) <= 5);
      if (near.length) pool = near;
    } else if (Math.random() < 0.4) {
      const far = pool.filter((l) => Math.abs(l - lastLane) > 3);
      if (far.length) pool = far;
    }
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function add(t, strength, opts = {}) {
    if (t < 1.0 || t > duration - 0.9) return false;
    if (!opts.allowChord && t - (opts.prevT ?? -99) < MIN_GAP) return false;
    const lane = opts.lane !== undefined ? opts.lane : pickLane(t, strength, opts.avoid);
    if (lane < 0 || lane >= LANES) return false;
    if (opts.lane === undefined && t < laneFree[lane]) return false;

    notes.push({
      time: t,
      midi: WHITE_MIDI[lane],
      lane,
      dur: 0.22,
      strength,
      state: 'pending',
    });
    lastLane = lane;
    laneFree[lane] = t + MIN_GAP + 0.1;
    return true;
  }

  let prev = -99;
  for (let i = 0; i < onsets.length; i++) {
    const strength = levels[i] ?? 0.5;
    if (Math.random() > 0.58 + strength * 0.55) continue;
    if (!add(onsets[i], strength, { prevT: prev, avoid: lastLane })) continue;
    prev = onsets[i];

    // 强拍偶尔加一个和弦音
    if (strength > 0.62 && Math.random() < 0.3) {
      const lane = pickLane(onsets[i], strength, lastLane);
      if (lane >= 0) add(onsets[i], strength, { allowChord: true, lane });
    }
  }

  // 起音太稀（比如纯音乐/慢歌）才补一点，避免整首没几个音符；
  // 不按固定 RATE 硬填，免得在安静段塞进一串凭空出现的音符。
  const target = Math.max(notes.length, Math.floor(duration * 2.0));
  if (notes.length < target) {
    const step = Math.max(MIN_GAP + 0.06, (duration - 2) / Math.max(1, target - notes.length));
    let t = 1.4;
    let guard = 0;
    while (t < duration - 0.9 && notes.length < target && guard++ < 6000) {
      const strength = 0.25 + Math.random() * 0.5;
      if (!add(t, strength, { prevT: prev })) { t += 0.09; continue; }
      prev = t;
      t += step;
    }
  }

  notes.sort((a, b) => a.time - b.time);

  // 同一时刻同轨只留一个，免得判定互相抢
  const out = [];
  for (const n of notes) {
    const last = out[out.length - 1];
    if (last && last.lane === n.lane && Math.abs(last.time - n.time) < 0.08) continue;
    out.push(n);
  }
  return out;
}
