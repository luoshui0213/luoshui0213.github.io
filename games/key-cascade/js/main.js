/* 接线：布局、输入、面板、存档、画质与主循环。 */

import {
  ensureAudio, audibleNow, setVolume, setMuted, allNotesOff, setAudioQuality,
  toAudioTime, setSongBuffer, startSong, stopSong,
} from './audio.js';
import { TRACKS, trackById } from './songs.js';
import { prepareTrack, cachedSong } from './chart.js';
import { layout, keyAt, laneKeyAt, midiForEvent } from './piano.js';
import { Game, JUDGMENTS, MISS } from './game.js';
import { draw } from './render.js';

const STORE_KEY = 'key-cascade/v2';
const MIN_W = 260;
const MIN_H = 180;
const DPR_CAP = [1.35, 2, 2.6];

const el = (id) => document.getElementById(id);
const dom = {
  stage: el('stage'),
  canvas: el('canvas'),
  overlay: el('overlay'),
  panels: {
    menu: el('panel-menu'),
    pause: el('panel-pause'),
    results: el('panel-results'),
    loading: el('panel-loading'),
  },
  songlist: el('songlist'),
  score: el('stat-score'),
  combo: el('stat-combo'),
  mult: el('stat-mult'),
  acc: el('stat-acc'),
  progress: el('progress-fill'),
  nowPlaying: el('now-playing'),
  btnPause: el('btn-pause'),
  btnSongs: el('btn-songs'),
  btnMute: el('btn-mute'),
  selSpeed: el('sel-speed'),
  selLabels: el('sel-labels'),
  selQuality: el('sel-quality'),
  rngVolume: el('rng-volume'),
  rngOffset: el('rng-offset'),
  offsetVal: el('offset-val'),
  rotateTip: el('rotate-tip'),
  resGrade: el('res-grade'),
  resSong: el('res-song'),
  resScore: el('res-score'),
  resBest: el('res-best'),
  resBreakdown: el('res-breakdown'),
  loadSong: el('load-song'),
  loadFill: el('load-fill'),
  loadBar: el('load-bar'),
  loadNote: el('load-note'),
};

const c2d = dom.canvas.getContext('2d');
const coarsePointer = matchMedia('(pointer: coarse)').matches;

/* ------------------------------------------------------------------- 状态 */

const state = {
  screen: 'menu',        // menu | playing | paused | results
  songId: TRACKS[0].id,
  speed: 2.6,
  labels: coarsePointer ? 'notes' : 'keyboard',
  volume: 0.75,
  muted: false,
  offsetMs: 0,
  quality: 'auto',       // auto | '0' | '1' | '2'
  bests: {},
};

let game = null;
let lay = null;
let dpr = 1;

/* 画质：自动档从机器上限往下试，掉帧就降，稳了就升；手动档固定。 */
const perfCeil = detectPerfCeil();
let tier = perfCeil;
let fps = 60;
let fpsFrames = 0;
let fpsAt = performance.now();
let lowSec = 0;
let upSec = 0;

function detectPerfCeil() {
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 4;
  if (cores <= 4 || mem <= 3) return 0;
  if (cores <= 6 || mem <= 4) return 1;
  return 2;
}

function applyQuality() {
  if (state.quality !== 'auto') {
    tier = Number(state.quality) || 0;
  } else {
    tier = Math.max(0, Math.min(tier, perfCeil));
  }
  setAudioQuality(tier);
  resize();
}

/* -------------------------------------------------------------- 存档 */

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved && typeof saved === 'object') {
      if (TRACKS.some((t) => t.id === saved.songId)) state.songId = saved.songId;
      if (Number.isFinite(saved.speed)) state.speed = saved.speed;
      if (['keyboard', 'notes', 'off'].includes(saved.labels)) state.labels = saved.labels;
      if (Number.isFinite(saved.volume)) state.volume = saved.volume;
      if (Number.isFinite(saved.offsetMs)) state.offsetMs = saved.offsetMs;
      if (['auto', '0', '1', '2'].includes(saved.quality)) state.quality = saved.quality;
      state.muted = !!saved.muted;
      if (saved.bests && typeof saved.bests === 'object') state.bests = saved.bests;
    }
  } catch { /* 隐私模式 / 存储被清，用默认值就好 */ }
}

function saveState() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      songId: state.songId,
      speed: state.speed,
      labels: state.labels,
      volume: state.volume,
      muted: state.muted,
      offsetMs: state.offsetMs,
      quality: state.quality,
      bests: state.bests,
    }));
  } catch { /* 写不进去就算了 */ }
}

const bestKey = (songId, speed) => `${songId}@${speed}`;

function bestFor(songId) {
  return state.bests[bestKey(songId, state.speed)] || null;
}

/* -------------------------------------------------------------- 布局 */

function resize() {
  const rect = dom.stage.getBoundingClientRect();
  const w = Math.max(MIN_W, Math.floor(rect.width));
  const h = Math.max(MIN_H, Math.floor(rect.height));
  dpr = Math.min(DPR_CAP[tier] || 2, window.devicePixelRatio || 1);
  dom.canvas.width = Math.round(w * dpr);
  dom.canvas.height = Math.round(h * dpr);
  c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  lay = layout(w, h);

  const portrait = window.innerHeight > window.innerWidth;
  dom.rotateTip.hidden = !(coarsePointer && portrait);
}

/** 指针位置换算成舞台坐标。画布是拉伸铺满的，极小屏也映射得准。 */
function pointerPos(e) {
  const rect = dom.canvas.getBoundingClientRect();
  const sx = rect.width ? lay.w / rect.width : 1;
  const sy = rect.height ? lay.h / rect.height : 1;
  return { x: (e.clientX - rect.left) * sx, y: (e.clientY - rect.top) * sy };
}

/* 音画偏移：正值把画面/判定整体往后挪，用来补设备没上报的音频延迟。 */
function now() {
  return audibleNow() - state.offsetMs / 1000;
}

/* -------------------------------------------------------------- 面板 */

function setScreen(next) {
  state.screen = next;
  dom.overlay.hidden = next === 'playing';
  dom.panels.menu.hidden = next !== 'menu';
  dom.panels.pause.hidden = next !== 'paused';
  dom.panels.results.hidden = next !== 'results';
  dom.panels.loading.hidden = next !== 'loading';
  dom.btnPause.disabled = next !== 'playing' && next !== 'paused';
  dom.btnPause.textContent = next === 'paused' ? '▶' : '❚❚';
  syncHud();
}

function openMenu() {
  if (loadCtl) loadCtl.abort();
  if (game) game.finish();
  stopSong();
  allNotesOff();
  game = new Game({ song: null, fallTime: state.speed, mode: 'free' });
  renderSongList();
  setScreen('menu');
}

let loadCtl = null;

function setLoad(ratio, note) {
  const pct = Math.max(0, Math.min(100, Math.round(ratio)));
  dom.loadFill.style.width = `${pct}%`;
  dom.loadBar.setAttribute('aria-valuenow', String(pct));
  if (note) dom.loadNote.textContent = note;
}

async function startRun(mode) {
  ensureAudio();
  stopSong();

  if (mode === 'free') {
    game = new Game({ song: null, fallTime: state.speed, mode });
    setScreen('playing');
    return;
  }

  const track = trackById(state.songId);
  if (loadCtl) loadCtl.abort();
  const ctl = new AbortController();
  loadCtl = ctl;
  dom.loadSong.textContent = `${track.title} · ${track.artist}`;
  setLoad(4, '正在连接音频…');
  setScreen('loading');

  try {
    const { song, buffer } = await prepareTrack(track, {
      signal: ctl.signal,
      onPhase: (phase) => {
        if (phase === 'decode') setLoad(62, '正在解码音频…');
        else if (phase === 'analyze') setLoad(78, '正在分析节拍…');
        else if (phase === 'chart') setLoad(93, '正在铺谱面…');
      },
      onProgress: ({ loaded, total, phase }) => {
        if (phase !== 'download') return;
        const mb = (bytes) => (bytes / 1048576).toFixed(1);
        if (total) {
          setLoad(6 + Math.min(52, (loaded / total) * 52),
            `正在下载音频 ${mb(loaded)} / ${mb(total)} MB`);
        } else {
          setLoad(6 + Math.min(46, (loaded / 1048576) * 1.4),
            `正在下载音频 ${mb(loaded)} MB`);
        }
      },
    });

    if (ctl.signal.aborted) return;
    ensureAudio();
    setSongBuffer(buffer);
    game = new Game({ song, fallTime: state.speed, mode });
    setScreen('playing');
    // 画面与音频共用同一条时间轴：曲目 0 秒 = origin
    game.origin = now() + game.leadIn;
    startSong(toAudioTime(game.origin), 0);
    syncHud();
  } catch (e) {
    if (ctl.signal.aborted) return;
    toast(`「${track.title}」没加载成功：${e && e.message ? e.message : '网络或格式问题'}`);
    openMenu();
  } finally {
    if (loadCtl === ctl) loadCtl = null;
  }
}

function togglePause() {
  if (state.screen === 'playing') {
    game.pause();
    stopSong();
    setScreen('paused');
  } else if (state.screen === 'paused') {
    game.resume(now());
    if (game.song && game.song.audio) {
      startSong(toAudioTime(game.origin), Math.max(0, game.pausedAt));
    }
    setScreen('playing');
  }
}

function finishRun() {
  stopSong();
  const s = game.summary();
  if (game.mode === 'listen' || !s.song) { openMenu(); return; }

  const key = bestKey(s.song.id, state.speed);
  const prev = state.bests[key];
  const isBest = s.score > 0 && (!prev || s.score > prev.score);
  if (isBest) {
    state.bests[key] = { score: s.score, accuracy: s.accuracy, grade: s.grade };
    saveState();
  }

  dom.resGrade.textContent = s.grade;
  dom.resGrade.dataset.grade = s.grade;
  dom.resSong.textContent = `${s.song.title} · ${speedLabel()}`;
  dom.resScore.textContent = s.score.toLocaleString();
  dom.resBest.hidden = !isBest;

  const rows = [
    ...JUDGMENTS.map((j) => [j.cn, s.counts[j.name]]),
    [MISS.cn, s.counts.Miss],
    ['最大连击', s.maxCombo],
    ['准确率', `${(s.accuracy * 100).toFixed(1)}%`],
  ];
  dom.resBreakdown.replaceChildren(...rows.map(([label, value]) => {
    const li = document.createElement('li');
    const l = document.createElement('span');
    l.className = 'bk-label';
    l.textContent = label;
    const v = document.createElement('span');
    v.className = 'bk-value';
    v.textContent = String(value);
    li.append(l, v);
    return li;
  }));

  setScreen('results');
}

function speedLabel() {
  const opt = [...dom.selSpeed.options].find((o) => Number(o.value) === state.speed);
  return opt ? opt.textContent : '标准';
}

/* ------------------------------------------------------------ 曲目列表 */

function renderSongList() {
  const items = TRACKS.map((song) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'song';
    btn.dataset.id = song.id;
    btn.setAttribute('aria-selected', String(song.id === state.songId));

    const main = document.createElement('span');
    main.className = 'song-main';
    const title = document.createElement('span');
    title.className = 'song-title';
    title.textContent = song.title;
    const sub = document.createElement('span');
    sub.className = 'song-sub';
    const chart = cachedSong(song.id);
    sub.textContent = chart
      ? `${song.artist} · ${Math.round(chart.duration)} 秒 · ${chart.notes.length} 音符`
      : `${song.artist} · 音频谱面`;
    main.append(title, sub);

    const stars = document.createElement('span');
    stars.className = 'stars';
    const level = chart ? chart.level : 3;
    stars.title = `难度 ${level} / 5`;
    stars.textContent = '★'.repeat(level) + '☆'.repeat(5 - level);

    const best = document.createElement('span');
    best.className = 'song-best';
    const b = bestFor(song.id);
    best.textContent = b ? `${b.grade} · ${b.score.toLocaleString()}` : '';

    const meta = document.createElement('span');
    meta.className = 'song-meta';
    meta.append(stars, best);

    btn.append(main, meta);
    btn.addEventListener('click', () => {
      state.songId = song.id;
      saveState();
      renderSongList();
    });
    li.append(btn);
    return li;
  });
  dom.songlist.replaceChildren(...items);
}

/* ---------------------------------------------------------------- HUD */

function syncHud() {
  if (!game) return;
  const showStats = game.mode === 'song' && state.screen !== 'menu';
  setText(dom.score, showStats ? game.score.toLocaleString() : '0');
  setText(dom.combo, showStats ? String(state.screen === 'results' ? game.maxCombo : game.combo) : '0');
  setText(dom.mult, `×${game.multiplier}`);
  dom.mult.classList.toggle('on', showStats && game.multiplier > 1);
  setText(dom.acc, showStats && (game.judged || state.screen === 'results')
    ? `${(game.accuracy * 100).toFixed(1)}%` : '—');
  dom.progress.style.width = `${(game.song ? game.progress : 0) * 100}%`;

  let label = '自由弹奏';
  if (game.song) {
    label = game.mode === 'listen' ? `演示 · ${game.song.title}` : game.song.title;
  }
  setText(dom.nowPlaying, state.screen === 'menu' ? '选择曲目' : label);
}

function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

/* ---------------------------------------------------------------- 输入 */

const heldKeys = new Set();

function onKeyDown(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    if (state.screen === 'playing' || state.screen === 'paused') togglePause();
    return;
  }

  const midi = midiForEvent(e);
  if (midi === null) return;
  if (e.target && e.target.closest && e.target.closest('input, select, textarea')) return;

  // 先把键吃掉：不让页面滚动，也不让当前焦点控件抢动作。
  e.preventDefault();
  if (e.repeat || heldKeys.has(midi)) return;

  heldKeys.add(midi);
  ensureAudio();
  game.pressKey(midi, now());
  syncHud();
}

function onKeyUp(e) {
  const midi = midiForEvent(e);
  if (midi === null) return;
  heldKeys.delete(midi);
  game.releaseKey(midi);
}

const pointerKeys = new Map();   // pointerId -> midi

function onPointerDown(e) {
  const { x, y } = pointerPos(e);
  // 键盘区域按真实琴键，判定线上方按所在轨道——手机点音符也能打。
  const key = y >= lay.hitY ? keyAt(lay, x, y) : laneKeyAt(lay, x);
  ensureAudio();
  if (!key) return;
  e.preventDefault();
  dom.canvas.setPointerCapture?.(e.pointerId);
  pointerKeys.set(e.pointerId, key.midi);
  game.pressKey(key.midi, now());
  syncHud();
}

function onPointerMove(e) {
  if (!pointerKeys.has(e.pointerId)) return;
  const { x, y } = pointerPos(e);
  const key = y >= lay.hitY ? keyAt(lay, x, y) : laneKeyAt(lay, x);
  const current = pointerKeys.get(e.pointerId);
  if (!key || key.midi === current) return;
  game.releaseKey(current);
  pointerKeys.set(e.pointerId, key.midi);
  game.pressKey(key.midi, now());
  syncHud();
}

function onPointerUp(e) {
  const midi = pointerKeys.get(e.pointerId);
  if (midi === undefined) return;
  pointerKeys.delete(e.pointerId);
  game.releaseKey(midi);
}

function releaseEverything() {
  heldKeys.clear();
  pointerKeys.clear();
  if (game) game.releaseAll();
}

/* ------------------------------------------------------------ 横屏全屏 */

let toastEl = null;

function toast(msg) {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    toastEl.setAttribute('role', 'status');
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastEl._t);
  toastEl._t = setTimeout(() => toastEl.classList.remove('show'), 3400);
}

async function tryLandscape() {
  let locked = false;
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    }
  } catch { /* 部分浏览器拒绝全屏，继续试方向锁 */ }
  try {
    if (screen.orientation && typeof screen.orientation.lock === 'function') {
      await screen.orientation.lock('landscape');
      locked = true;
    }
  } catch { /* 内核不支持方向锁 */ }

  setTimeout(resize, 250);
  if (!locked && window.innerHeight > window.innerWidth) {
    toast('系统没放行自动旋转：打开手机的「自动旋转」再点一次');
  }
}

/* -------------------------------------------------------------- 主循环 */

function frame(nowMs) {
  requestAnimationFrame(frame);

  // 每秒统计一次帧率，自动档据此升降画质
  fpsFrames++;
  if (nowMs - fpsAt >= 1000) {
    fps = (fpsFrames * 1000) / (nowMs - fpsAt);
    fpsFrames = 0;
    fpsAt = nowMs;
    adaptQuality();
  }

  if (!game || !lay) return;

  if (game.state === 'playing') game.update(now());
  game.tickEffects(nowMs);

  if (game.state === 'done' && (state.screen === 'playing' || state.screen === 'paused')) {
    finishRun();
  }

  draw(c2d, game, lay, { labels: state.labels, quality: tier });
  syncHud();
}

function adaptQuality() {
  if (state.quality !== 'auto') return;
  if (state.screen !== 'playing') { lowSec = 0; upSec = 0; return; }

  if (fps < 46) {
    lowSec++;
    upSec = 0;
    if (lowSec >= 2 && tier > 0) {
      tier--;
      applyQuality();
      lowSec = 0;
    }
  } else if (fps > 56) {
    upSec++;
    lowSec = 0;
    if (upSec >= 5 && tier < perfCeil) {
      tier++;
      applyQuality();
      upSec = 0;
    }
  } else {
    lowSec = 0;
    upSec = 0;
  }
}

/* -------------------------------------------------------------- 绑定 */

function bindControls() {
  const click = (node, fn) => node.addEventListener('click', (e) => {
    e.currentTarget.blur();        // 免得之后回车/空格又触发一次
    fn(e);
  });

  click(dom.btnPause, togglePause);
  click(dom.btnSongs, openMenu);
  click(dom.btnMute, () => {
    state.muted = !state.muted;
    setMuted(state.muted);
    dom.btnMute.textContent = state.muted ? '🔇' : '🔊';
    dom.btnMute.setAttribute('aria-pressed', String(state.muted));
    saveState();
  });

  click(el('btn-play'), () => startRun('song'));
  click(el('btn-listen'), () => startRun('listen'));
  click(el('btn-free'), () => startRun('free'));
  click(el('btn-resume'), togglePause);
  click(el('btn-restart'), () => startRun(game.mode === 'free' ? 'free' : game.mode));
  click(el('btn-pause-songs'), openMenu);
  click(el('btn-again'), () => startRun('song'));
  click(el('btn-results-songs'), openMenu);
  click(el('btn-load-cancel'), () => {
    if (loadCtl) loadCtl.abort();
    openMenu();
  });
  click(el('btn-rotate-menu'), tryLandscape);
  click(el('btn-rotate-pause'), tryLandscape);

  dom.selSpeed.addEventListener('change', () => {
    state.speed = Number(dom.selSpeed.value);
    saveState();
    renderSongList();
  });
  dom.selLabels.addEventListener('change', () => {
    state.labels = dom.selLabels.value;
    saveState();
  });
  dom.selQuality.addEventListener('change', () => {
    state.quality = dom.selQuality.value;
    if (state.quality === 'auto') {
      tier = perfCeil;
    } else {
      tier = Number(state.quality);
    }
    saveState();
    applyQuality();
  });
  dom.rngVolume.addEventListener('input', () => {
    state.volume = Number(dom.rngVolume.value) / 100;
    setVolume(state.volume);
    saveState();
  });
  dom.rngOffset.addEventListener('input', () => {
    state.offsetMs = Number(dom.rngOffset.value);
    dom.offsetVal.textContent = `${state.offsetMs}ms`;
    saveState();
  });

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', releaseEverything);

  dom.canvas.addEventListener('pointerdown', onPointerDown);
  dom.canvas.addEventListener('pointermove', onPointerMove);
  dom.canvas.addEventListener('pointerup', onPointerUp);
  dom.canvas.addEventListener('pointercancel', onPointerUp);
  dom.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // 页面被隐藏时帧就停了，暂停和面板必须在这里直接推给 DOM，不能等循环。
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      releaseEverything();
      stopSong();
      allNotesOff();
      if (game) game.clearEffects();
      if (state.screen === 'playing') {
        game.pause();
        setScreen('paused');
      }
    }
  });

  document.addEventListener('fullscreenchange', () => setTimeout(resize, 200));
}

function applySettingsToControls() {
  dom.selSpeed.value = String(state.speed);
  if (!dom.selSpeed.value) { state.speed = 2.6; dom.selSpeed.value = '2.6'; }
  dom.selLabels.value = state.labels;
  dom.selQuality.value = state.quality;
  dom.rngVolume.value = String(Math.round(state.volume * 100));
  dom.rngOffset.value = String(state.offsetMs);
  dom.offsetVal.textContent = `${state.offsetMs}ms`;
  dom.btnMute.textContent = state.muted ? '🔇' : '🔊';
  dom.btnMute.setAttribute('aria-pressed', String(state.muted));
}

function init() {
  loadState();
  applySettingsToControls();
  setVolume(state.volume);
  setMuted(state.muted);
  applyQuality();

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(resize).observe(dom.stage);
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 120));

  bindControls();
  openMenu();
  requestAnimationFrame(frame);
}

init();

// 方便在控制台里查状态，也给自动化测试留个入口。
window.KeyCascade = {
  get game() { return game; },
  get layout() { return lay; },
  get state() { return state; },
  get tier() { return tier; },
  startRun, openMenu, togglePause, resize, tryLandscape,
};
