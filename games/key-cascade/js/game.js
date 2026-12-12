/* 游戏状态、判定与计分。
 *
 * 曲目进度跑在「听到的时钟」上（见 audio.js），所以看到的、听到的、判定的
 * 是同一条时间轴。特效则走墙钟并按时限回收——按帧数计寿命的特效，一旦标签页
 * 被节流就再也收不掉。 */

import {
  audibleNow, toAudioTime, noteOn, noteOff, playNote, allNotesOff,
} from './audio.js';

export const JUDGMENTS = [
  { name: 'Perfect', cn: '完美', window: 0.050, points: 300, weight: 1.00, color: '#ffe066' },
  { name: 'Great',   cn: '优秀', window: 0.095, points: 200, weight: 0.78, color: '#60e8a8' },
  { name: 'Good',    cn: '良好', window: 0.155, points: 100, weight: 0.45, color: '#39c5bb' },
];
export const MISS = { name: 'Miss', cn: '失误', window: 0.195, points: 0, weight: 0, color: '#ff6b8a' };
export const MISS_WINDOW = MISS.window;

const BY_NAME = Object.fromEntries([...JUDGMENTS, MISS].map((j) => [j.name, j]));
const MAX_MULT = 8;
const COMBO_STEP = 8;

export function judgeDelta(delta) {
  const a = Math.abs(delta);
  for (const j of JUDGMENTS) if (a <= j.window) return j.name;
  return a <= MISS.window ? 'Miss' : null;
}

export function gradeFor(accuracy) {
  if (accuracy >= 0.97) return 'S';
  if (accuracy >= 0.92) return 'A';
  if (accuracy >= 0.84) return 'B';
  if (accuracy >= 0.72) return 'C';
  if (accuracy >= 0.55) return 'D';
  return 'F';
}

export class Game {
  /** @param {{song: object|null, fallTime: number, mode: 'song'|'listen'|'free'}} opts */
  constructor({ song, fallTime, mode }) {
    this.song = song;
    this.mode = mode;
    this.fallTime = fallTime;
    this.leadIn = fallTime + 1.0;
    this.endTime = song ? song.duration + 2.2 : Infinity;
    this.notes = song
      ? song.notes.map((n) => ({ ...n, state: 'pending', delta: 0 }))
      : [];

    this.state = 'playing';           // playing | paused | done
    this.t = -this.leadIn;
    this.origin = null;               // 曲目位置 0 对应的 audible 时间

    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.counts = { Perfect: 0, Great: 0, Good: 0, Miss: 0 };
    this.accSum = 0;
    this.judged = 0;

    this.cursor = 0;                  // 第一个还没判定的音符
    this.schedCursor = 0;             // 演示模式：第一个还没排程的音符
    this.scheduled = [];

    this.glow = new Map();            // midi -> { until, color }
    this.held = new Map();            // midi -> voice
    this.particles = [];
    this.popups = [];
    this.lastEffectTick = 0;

    this.pulse = 0;                   // 判定线的命中脉冲 0..1
    this.pulseColor = '#39c5bb';
    this.pulseAt = 0;
  }

  get multiplier() {
    return Math.min(MAX_MULT, 1 + Math.floor(this.combo / COMBO_STEP));
  }

  get accuracy() {
    return this.judged ? this.accSum / this.judged : 1;
  }

  get progress() {
    if (!this.song) return 0;
    return Math.max(0, Math.min(1, this.t / this.song.duration));
  }

  /** 还有几秒开始；开始后为负。 */
  get countIn() {
    return -this.t;
  }

  /* ------------------------------------------------------------- 主循环 */

  update(audible) {
    if (this.state !== 'playing') return;
    if (this.origin === null) this.origin = audible + this.leadIn;
    this.t = audible - this.origin;

    if (this.mode === 'listen' && this.song && !this.song.audio) this.scheduleAhead();

    while (this.cursor < this.notes.length) {
      const n = this.notes[this.cursor];
      if (n.state !== 'pending') { this.cursor++; continue; }
      if (this.mode === 'listen' && this.t >= n.time) {
        // 演示模式不打分、不弹判定字，只在琴键上闪一下，让人看旋律
        n.state = 'hit';
        this.flash(n.midi, '#8ff0e7');
        this.cursor++;
        continue;
      }
      if (this.t > n.time + MISS_WINDOW) {
        this.resolve(n, 'Miss', this.t - n.time);
        this.cursor++;
        continue;
      }
      break;
    }

    if (this.song && this.t >= this.endTime) this.finish();
  }

  /** 提前把临近的音符交给音频图，让发声精确到采样，而不是被帧率量化。 */
  scheduleAhead() {
    const horizon = this.t + 0.35;
    while (this.schedCursor < this.notes.length) {
      const n = this.notes[this.schedCursor];
      if (n.time > horizon) break;
      const when = toAudioTime(this.origin + n.time);
      const v = playNote(n.midi, 0.85, n.dur, when);
      if (v) this.scheduled.push(v);
      this.schedCursor++;
    }
    if (this.scheduled.length > 24) this.scheduled.splice(0, this.scheduled.length - 24);
  }

  /* ---------------------------------------------------------------- 输入 */

  /** 玩家按下琴键。返回判定名，自由弹奏返回 null。 */
  pressKey(midi, audible = audibleNow()) {
    if (!this.held.has(midi)) {
      const v = noteOn(midi, 0.95);
      if (v) this.held.set(midi, v);
    }

    if (this.state !== 'playing' || this.mode !== 'song' || this.origin === null) {
      this.flash(midi, '#8a92c8');
      return null;
    }

    const t = audible - this.origin;
    const note = this.bestCandidate(midi, t);
    if (!note) {
      this.flash(midi, '#8a92c8');
      return null;
    }

    const delta = t - note.time;
    const name = judgeDelta(delta) || 'Miss';
    this.resolve(note, name, delta);
    return name;
  }

  releaseKey(midi) {
    const v = this.held.get(midi);
    if (v) {
      noteOff(v);
      this.held.delete(midi);
    }
  }

  bestCandidate(midi, t) {
    let best = null;
    let bestAbs = Infinity;
    for (let i = this.cursor; i < this.notes.length; i++) {
      const n = this.notes[i];
      if (n.time - t > MISS_WINDOW) break;
      if (n.state !== 'pending' || n.midi !== midi) continue;
      const a = Math.abs(t - n.time);
      if (a <= MISS_WINDOW && a < bestAbs) { best = n; bestAbs = a; }
    }
    return best;
  }

  /* --------------------------------------------------------------- 计分 */

  resolve(note, name, delta) {
    const j = BY_NAME[name];
    note.state = name === 'Miss' ? 'missed' : 'hit';
    note.delta = delta;
    this.counts[name]++;
    this.accSum += j.weight;
    this.judged++;

    this.pulse = 1;
    this.pulseColor = j.color;

    if (name === 'Miss') {
      this.combo = 0;
    } else {
      this.combo++;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      this.score += Math.round(j.points * this.multiplier);
      this.flash(note.midi, j.color);
      this.burst(note.midi, j.color);
    }
    this.popup(name, j.color, note.midi);
  }

  /* --------------------------------------------------------------- 特效 */

  flash(midi, color) {
    this.glow.set(midi, { until: performance.now() + 240, color });
  }

  burst(midi, color) {
    const now = performance.now();
    const count = 7;
    for (let i = 0; i < count; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
      const sp = 90 + Math.random() * 170;
      this.particles.push({
        midi, color,
        ox: (Math.random() - 0.5) * 0.7,   // 轨道宽度的比例
        y: 0,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        born: now,
        die: now + 480 + Math.random() * 260,
      });
    }
    if (this.particles.length > 240) this.particles.splice(0, this.particles.length - 240);
  }

  popup(name, color, midi) {
    const now = performance.now();
    // 同一瞬间连续判定（长串 Miss / 和弦）时向上错开，避免文字叠在一起
    const recent = this.popups.filter((p) => now - p.born < 260).length;
    this.popups.push({ name, color, midi, born: now, die: now + 620, slot: Math.min(3, recent) });
    if (this.popups.length > 12) this.popups.shift();
  }

  /** 特效按墙钟推进，单帧步长封顶，卡顿不会把粒子瞬移；回收看截止时间不看帧数。 */
  tickEffects(nowMs) {
    const prev = this.lastEffectTick || nowMs;
    const dt = Math.min(0.05, Math.max(0, (nowMs - prev) / 1000));
    this.lastEffectTick = nowMs;

    for (const p of this.particles) {
      p.vy += 620 * dt;
      p.ox += (p.vx * dt) / 120;
      p.y += p.vy * dt;
    }
    this.particles = this.particles.filter((p) => nowMs < p.die);
    this.popups = this.popups.filter((p) => nowMs < p.die);
    for (const [midi, g] of this.glow) if (nowMs >= g.until) this.glow.delete(midi);

    if (this.pulse > 0) this.pulse = Math.max(0, this.pulse - dt * 3.4);
  }

  /** 清掉所有瞬时特效——页面被隐藏时用，避免画面停在半截等永远不会来的帧。 */
  clearEffects() {
    this.particles.length = 0;
    this.popups.length = 0;
    this.glow.clear();
    this.lastEffectTick = 0;
    this.pulse = 0;
  }

  /* ----------------------------------------------------------- 状态切换 */

  pause() {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.pausedAt = this.t;
    this.releaseAll();
    this.schedCursor = this.cursor;
    this.scheduled.forEach((v) => noteOff(v));
    this.scheduled.length = 0;
  }

  resume(audible = audibleNow()) {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    this.origin = audible - this.pausedAt;
    this.lastEffectTick = 0;
  }

  finish() {
    if (this.state === 'done') return;
    this.state = 'done';
    this.releaseAll();
    allNotesOff();
  }

  releaseAll() {
    for (const v of this.held.values()) noteOff(v);
    this.held.clear();
  }

  summary() {
    return {
      song: this.song,
      score: this.score,
      maxCombo: this.maxCombo,
      accuracy: this.accuracy,
      counts: { ...this.counts },
      grade: gradeFor(this.accuracy),
    };
  }
}
