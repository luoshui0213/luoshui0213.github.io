/* Canvas 渲染。坐标一律用 CSS 像素，DPR 变换由 main.js 设置。
 *
 * 性能要点：渐变、发光贴图、键盘底色都缓存起来复用；每帧不再创建
 * CanvasGradient，也不再给每个音符加 shadowBlur（那是手机掉帧的大头）。
 * 三档画质只影响光效与粒子数量，不影响判定。 */

import { KEY_LABELS, noteName } from './piano.js';

const FONT = '"Inter", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, -apple-system, "Segoe UI", Arial, sans-serif';

const NOTE_WHITE = ['#8ff0e7', '#17786f'];
const NOTE_WHITE_MISS = ['#5d6f70', '#2f3f42'];
const NOTE_BLACK = ['#c8a8ff', '#5c31b8'];
const NOTE_BLACK_MISS = ['#5a5270', '#332d45'];

export const RENDER_TIERS = {
  0: { glow: 0,    rim: 1, inner: false, particles: 3, shadow: 0,  keyGlow: 0.34 },
  1: { glow: 0.55, rim: 1, inner: false, particles: 6, shadow: 10, keyGlow: 0.55 },
  2: { glow: 0.85, rim: 1, inner: true,  particles: 9, shadow: 16, keyGlow: 0.7 },
};

/* 同一份 layout 复用同一批缓存；resize 后 layout 换了，缓存自然重来。 */
function cacheOf(lay) {
  if (!lay._cache) {
    lay._cache = {
      hg: null, hgKey: '',
      whiteG: null, whiteKey: '',
      blackG: null, blackKey: '',
      notes: new Map(),
      hitG: null, hitKey: '',
    };
  }
  return lay._cache;
}

const glowCache = new Map();

export function draw(c, game, lay, opts) {
  const tier = RENDER_TIERS[opts.quality] || RENDER_TIERS[1];
  const { w, h, hitY } = lay;
  const k = cacheOf(lay);

  c.clearRect(0, 0, w, h);

  drawHighway(c, lay, k);
  if (game.song) {
    drawBeatLines(c, game, lay);
    drawNotes(c, game, lay, tier, k);
  }
  drawHitLine(c, game, lay, tier, k);
  drawKeyboard(c, game, lay, opts.labels, tier, k);
  drawParticles(c, game, lay, tier);
  drawPopups(c, game, lay, tier);

  if (game.pulse > 0) {
    c.fillStyle = rgba(game.pulseColor, 0.055 * game.pulse);
    c.fillRect(0, hitY - 52, w, 52);
  }

  if (game.mode === 'free') {
    centreText(c, w, hitY, '自由弹奏', '按任意键、点琴键，或点下落中的音符');
  } else if (game.t < 0) {
    drawCountIn(c, game, lay);
  }
}

/* ---------------------------------------------------------------- 背景 */

function drawHighway(c, lay, k) {
  const { w, hitY } = lay;
  const key = `${w}|${hitY}`;
  if (k.hgKey !== key) {
    const g = c.createLinearGradient(0, 0, 0, hitY);
    g.addColorStop(0, '#04060b');
    g.addColorStop(0.52, '#071018');
    g.addColorStop(0.86, '#0a181b');
    g.addColorStop(1, '#0d2324');
    k.hg = g;
    k.hgKey = key;
  }
  c.fillStyle = k.hg;
  c.fillRect(0, 0, w, hitY);

  // 白键轨道分隔线
  c.strokeStyle = 'rgba(127,230,222,0.055)';
  c.lineWidth = 1;
  c.beginPath();
  for (const n of lay.whites) {
    const x = Math.round(n.x) + 0.5;
    c.moveTo(x, 0);
    c.lineTo(x, hitY);
  }
  c.stroke();

  // 黑键轨道后面一点点紫光
  c.fillStyle = 'rgba(176,132,255,0.045)';
  for (const n of lay.blacks) c.fillRect(n.x, 0, n.w, hitY);
}

function drawBeatLines(c, game, lay) {
  const { w, hitY } = lay;
  const spb = 60 / game.song.bpm;
  const pps = hitY / game.fallTime;
  const first = Math.floor(game.t / spb) - 1;
  const last = Math.ceil((game.t + game.fallTime) / spb) + 1;

  for (let b = first; b <= last; b++) {
    const y = hitY - (b * spb - game.t) * pps;
    if (y < -2 || y > hitY) continue;
    const bar = b % 4 === 0;
    c.strokeStyle = bar ? 'rgba(127,230,222,0.12)' : 'rgba(127,230,222,0.04)';
    c.lineWidth = bar ? 1.3 : 1;
    c.beginPath();
    c.moveTo(0, Math.round(y) + 0.5);
    c.lineTo(w, Math.round(y) + 0.5);
    c.stroke();
  }
}

/* ------------------------------------------------------------------ 音符 */

function drawNotes(c, game, lay, tier, k) {
  const { hitY } = lay;
  const pps = hitY / game.fallTime;

  for (let i = game.notes.length - 1; i >= 0; i--) {
    const n = game.notes[i];
    const bottom = hitY - (n.time - game.t) * pps;
    if (bottom < -60 || bottom > hitY + 80) continue;

    const key = lay.byMidi.get(n.midi);
    if (!key) continue;

    let alpha = 1;
    if (n.state === 'hit') {
      alpha = Math.max(0, 1 - (game.t - n.time) * 6);
      if (alpha <= 0.03) continue;
    } else if (n.state === 'missed') {
      alpha = 0.18;
    }

    const missed = n.state === 'missed';
    const isBlackKey = key.black;
    const c1 = missed ? (isBlackKey ? NOTE_BLACK_MISS[0] : NOTE_WHITE_MISS[0]) : (isBlackKey ? NOTE_BLACK[0] : NOTE_WHITE[0]);
    const c2 = missed ? (isBlackKey ? NOTE_BLACK_MISS[1] : NOTE_WHITE_MISS[1]) : (isBlackKey ? NOTE_BLACK[1] : NOTE_WHITE[1]);

    // 音符是「击打块」，不是按 dur 拉长的柱子：统一短块，长音只留一截尾巴提示。
    const lane = key.laneW;
    const lw = lane * 0.86;
    const lx = key.laneX + (lane - lw) / 2;
    const height = Math.max(17, Math.min(44, lw * 1.5, hitY * 0.085));
    const stem = Math.min(14, Math.max(0, n.dur * pps * 0.8 - height));
    const top = bottom - height;

    c.save();
    c.globalAlpha = alpha;

    if (stem > 4) {
      const sw = Math.max(3, lw * 0.22);
      c.fillStyle = rgba(c1, 0.46);
      roundRect(c, lx + (lw - sw) / 2, top - stem, sw, stem + 6, sw / 2);
      c.fill();
    }

    // 靠近判定线才画外发光，远处省一层填充
    if (tier.glow > 0 && !missed && bottom > hitY - 300) {
      const sprite = glowSprite(c1);
      c.globalAlpha = alpha * tier.glow;
      c.drawImage(sprite, lx - lw * 0.6, top - height * 0.55, lw * 2.2, height * 2.1);
      c.globalAlpha = alpha;
    }

    const grad = noteGradient(c, k, c1, c2, height);
    c.translate(lx, top);
    c.fillStyle = grad;
    roundRect(c, 0, 0, lw, height, Math.min(7, lw * 0.22));
    c.fill();

    if (tier.inner && height > 30 && !missed) {
      c.fillStyle = 'rgba(255,255,255,0.07)';
      c.fillRect(3, 6, lw - 6, Math.max(2, height * 0.1));
    }

    // 顶面高光 + 底部判定边
    c.fillStyle = `rgba(255,255,255,${missed ? 0.18 : 0.4})`;
    roundRect(c, 2, 0.5, lw - 4, Math.max(2, Math.min(3.4, height * 0.16)), 2);
    c.fill();

    c.fillStyle = `rgba(255,255,255,${missed ? 0.14 : 0.62})`;
    roundRect(c, 1, height - 3, lw - 2, 3, 1.5);
    c.fill();

    c.restore();
  }
}

function noteGradient(c, k, c1, c2, height) {
  const gk = `${c1}|${c2}|${Math.round(height)}`;
  let g = k.notes.get(gk);
  if (!g) {
    g = c.createLinearGradient(0, 0, 0, height);
    g.addColorStop(0, c1);
    g.addColorStop(0.62, mixHex(c1, c2, 0.55));
    g.addColorStop(1, c2);
    if (k.notes.size > 300) k.notes.clear();
    k.notes.set(gk, g);
  }
  return g;
}

function glowSprite(color) {
  let sprite = glowCache.get(color);
  if (sprite) return sprite;

  const size = 64;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const g = cv.getContext('2d');
  const rg = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  rg.addColorStop(0, rgba(color, 0.85));
  rg.addColorStop(0.38, rgba(color, 0.42));
  rg.addColorStop(0.72, rgba(color, 0.11));
  rg.addColorStop(1, rgba(color, 0));
  g.fillStyle = rg;
  g.fillRect(0, 0, size, size);

  glowCache.set(color, cv);
  return cv;
}

function drawHitLine(c, game, lay, tier, k) {
  const { w, hitY } = lay;
  const key = `${w}|${hitY}`;
  if (k.hitKey !== key) {
    const g = c.createLinearGradient(0, hitY - 30, 0, hitY);
    g.addColorStop(0, 'rgba(57,197,187,0)');
    g.addColorStop(1, 'rgba(57,197,187,0.2)');
    k.hitG = g;
    k.hitKey = key;
  }
  c.fillStyle = k.hitG;
  c.fillRect(0, hitY - 30, w, 30);

  c.save();
  if (tier.shadow) {
    c.shadowColor = 'rgba(57,197,187,0.85)';
    c.shadowBlur = tier.shadow * (0.6 + game.pulse * 0.7);
  }
  c.strokeStyle = game.pulse > 0.35 ? game.pulseColor : '#7fe6de';
  c.lineWidth = 1.8 + game.pulse * 2.2;
  c.beginPath();
  c.moveTo(0, hitY - 1);
  c.lineTo(w, hitY - 1);
  c.stroke();
  c.restore();
}

/* ---------------------------------------------------------------- 键盘 */

function drawKeyboard(c, game, lay, labels, tier, k) {
  const { hitY, kbH, w } = lay;
  const now = performance.now();

  c.fillStyle = '#03050a';
  c.fillRect(0, hitY, w, kbH);

  // 白键底色（所有白键共用一条竖向渐变）
  const wKey = `${hitY}|${kbH}`;
  if (k.whiteKey !== wKey) {
    const g = c.createLinearGradient(0, hitY, 0, hitY + kbH);
    g.addColorStop(0, '#f4fbfa');
    g.addColorStop(0.7, '#dfe9e9');
    g.addColorStop(1, '#b9c8ca');
    k.whiteG = g;
    k.whiteKey = wKey;
  }
  const bKey = `${hitY}|${kbH}`;
  if (k.blackKey !== bKey) {
    const g = c.createLinearGradient(0, hitY, 0, hitY + kbH);
    g.addColorStop(0, '#2b2b44');
    g.addColorStop(0.7, '#15151f');
    g.addColorStop(1, '#08080f');
    k.blackG = g;
    k.blackKey = bKey;
  }

  for (const n of lay.whites) {
    const glow = game.glow.get(n.midi);
    const on = glow && now < glow.until;

    c.fillStyle = k.whiteG;
    roundRect(c, n.x + 0.5, n.y, n.w - 1, n.h, 5);
    c.fill();

    if (on) {
      c.save();
      const gl = c.createLinearGradient(0, n.y, 0, n.y + n.h);
      gl.addColorStop(0, rgba(glow.color, Math.min(0.8, tier.keyGlow * 1.6)));
      gl.addColorStop(0.4, rgba(glow.color, Math.min(0.3, tier.keyGlow * 0.55)));
      gl.addColorStop(1, rgba(glow.color, 0));
      c.fillStyle = gl;
      roundRect(c, n.x + 0.5, n.y, n.w - 1, n.h, 5);
      c.fill();
      c.restore();
    }

    c.strokeStyle = 'rgba(6,10,14,0.5)';
    c.lineWidth = 1;
    c.stroke();

    if (labels !== 'off' && n.w > 15) {
      c.fillStyle = on ? 'rgba(6,14,14,0.9)' : 'rgba(26,40,44,0.6)';
      c.font = `600 ${Math.min(13, Math.max(10, n.w * 0.46))}px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'alphabetic';
      c.fillText(labelFor(n.midi, labels), n.cx, n.y + n.h - 8);
    }
  }

  for (const n of lay.blacks) {
    const glow = game.glow.get(n.midi);
    const on = glow && now < glow.until;

    c.fillStyle = k.blackG;
    roundRect(c, n.x, n.y - 2, n.w, n.h, 4);
    c.fill();

    if (on) {
      c.save();
      const gl = c.createLinearGradient(0, n.y - 2, 0, n.y + n.h);
      gl.addColorStop(0, rgba(glow.color, Math.min(0.85, tier.keyGlow * 1.7)));
      gl.addColorStop(0.5, rgba(glow.color, Math.min(0.34, tier.keyGlow * 0.6)));
      gl.addColorStop(1, rgba(glow.color, 0));
      c.fillStyle = gl;
      roundRect(c, n.x, n.y - 2, n.w, n.h, 4);
      c.fill();
      c.restore();
    }

    c.strokeStyle = 'rgba(0,0,0,0.75)';
    c.lineWidth = 1;
    c.stroke();

    if (labels !== 'off' && n.w > 19) {
      c.fillStyle = on ? 'rgba(4,10,12,0.85)' : 'rgba(220,240,250,0.55)';
      c.font = `600 ${Math.min(10, n.w * 0.5)}px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'alphabetic';
      c.fillText(labelFor(n.midi, labels), n.cx, n.y + n.h - 6);
    }
  }
}

function labelFor(midi, mode) {
  if (mode === 'notes') return noteName(midi);
  return KEY_LABELS[midi] || '';
}

/* ------------------------------------------------------------------ 特效 */

function drawParticles(c, game, lay, tier) {
  const now = performance.now();
  const limit = tier.particles ? tier.particles * 26 : 0;
  c.save();
  let drawn = 0;
  for (const p of game.particles) {
    if (drawn >= limit) break;
    const key = lay.byMidi.get(p.midi);
    if (!key) continue;
    const life = 1 - (now - p.born) / (p.die - p.born);
    if (life <= 0) continue;
    c.globalAlpha = Math.max(0, life) * 0.85;
    c.fillStyle = p.color;
    const s = 1.6 + life * 3;
    const x = key.cx + p.ox * key.laneW;
    const y = lay.hitY + p.y;
    if (tier.particles >= 9) {
      c.beginPath();
      c.arc(x, y, s, 0, Math.PI * 2);
      c.fill();
    } else {
      c.fillRect(x - s / 2, y - s / 2, s, s);
    }
    drawn++;
  }
  c.restore();
}

function drawPopups(c, game, lay, tier) {
  const now = performance.now();
  c.save();
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (const p of game.popups) {
    const key = lay.byMidi.get(p.midi);
    if (!key) continue;
    const kk = (now - p.born) / (p.die - p.born);
    if (kk >= 1) continue;
    c.globalAlpha = 1 - kk * kk;
    c.fillStyle = p.color;
    c.font = `800 ${13 + (1 - kk) * 3}px ${FONT}`;
    const x = Math.max(30, Math.min(lay.w - 30, key.cx));
    c.fillText(cnOf(p.name), x, lay.hitY - 36 - kk * 26 - (p.slot || 0) * 21);
  }
  c.restore();
}

const CN = { Perfect: '完美', Great: '优秀', Good: '良好', Miss: '失误' };
function cnOf(name) { return CN[name] || name; }

function drawCountIn(c, game, lay) {
  const remaining = -game.t;
  if (remaining > 3.2) {
    centreText(c, lay.w, lay.hitY, '准备', game.song ? game.song.title : '');
    return;
  }
  const n = Math.max(1, Math.ceil(remaining));
  const frac = 1 - (n - remaining);
  c.save();
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.globalAlpha = 0.55 + 0.45 * (1 - frac);
  c.fillStyle = '#eafffd';
  c.font = `800 ${Math.min(96, lay.hitY * 0.32)}px ${FONT}`;
  c.lineWidth = 3;
  c.strokeStyle = 'rgba(57,197,187,0.45)';
  c.strokeText(String(n), lay.w / 2, lay.hitY * 0.44);
  c.fillText(String(n), lay.w / 2, lay.hitY * 0.44);
  c.restore();
}

function centreText(c, w, hitY, title, sub) {
  c.save();
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = 'rgba(226,248,246,0.85)';
  c.font = `700 ${Math.min(28, hitY * 0.1)}px ${FONT}`;
  c.fillText(title, w / 2, hitY * 0.42);
  if (sub) {
    c.fillStyle = 'rgba(136,150,170,0.9)';
    c.font = `400 ${Math.min(14, hitY * 0.058)}px ${FONT}`;
    c.fillText(sub, w / 2, hitY * 0.42 + Math.min(32, hitY * 0.09));
  }
  c.restore();
}

/* -------------------------------------------------------------------- 工具 */

function roundRect(c, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  if (typeof c.roundRect === 'function') {
    c.beginPath();
    c.roundRect(x, y, w, h, rr);
    return;
  }
  c.beginPath();
  c.moveTo(x + rr, y);
  c.arcTo(x + w, y, x + w, y + h, rr);
  c.arcTo(x + w, y + h, x, y + h, rr);
  c.arcTo(x, y + h, x, y, rr);
  c.arcTo(x, y, x + w, y, rr);
  c.closePath();
}

function hexToRgb(s) {
  let v = s.replace('#', '');
  if (v.length === 3) v = v.split('').map((x) => x + x).join('');
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}

function rgba(s, a) {
  const [r, g, b] = hexToRgb(s);
  return `rgba(${r},${g},${b},${a})`;
}

function mixHex(a, b, amount) {
  const pa = hexToRgb(a);
  const pb = hexToRgb(b);
  const ch = (i) => Math.round(pa[i] + (pb[i] - pa[i]) * amount);
  return `rgb(${ch(0)},${ch(1)},${ch(2)})`;
}
