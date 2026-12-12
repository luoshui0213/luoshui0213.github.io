/* 双八度键盘（C4–B5）的几何与输入映射。 */

export const LOW_MIDI = 60;   // C4
export const HIGH_MIDI = 83;  // B5

const BLACK_CLASSES = new Set([1, 3, 6, 8, 10]);
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export function isBlack(midi) {
  return BLACK_CLASSES.has(((midi % 12) + 12) % 12);
}

export function noteName(midi) {
  return NOTE_NAMES[((midi % 12) + 12) % 12];
}

export function fullNoteName(midi) {
  return noteName(midi) + (Math.floor(midi / 12) - 1);
}

export const WHITE_COUNT = (() => {
  let n = 0;
  for (let m = LOW_MIDI; m <= HIGH_MIDI; m++) if (!isBlack(m)) n++;
  return n;
})();

/* 经典虚拟钢琴键位：低八度在 ZXCVBNM 行，升号在 SDGHJ；高八度在 QWERTYU，
 * 升号在 2 3 5 6 7。用 KeyboardEvent.code，非 QWERTY 布局也能认。 */
const CODE_MAP = {
  KeyZ: 60, KeyS: 61, KeyX: 62, KeyD: 63, KeyC: 64, KeyV: 65, KeyG: 66,
  KeyB: 67, KeyH: 68, KeyN: 69, KeyJ: 70, KeyM: 71,
  KeyQ: 72, Digit2: 73, KeyW: 74, Digit3: 75, KeyE: 76, KeyR: 77, Digit5: 78,
  KeyT: 79, Digit6: 80, KeyY: 81, Digit7: 82, KeyU: 83,
};

/* 事件只有 `key` 没有 `code` 时的兜底。 */
const KEY_MAP = {};
for (const [code, midi] of Object.entries(CODE_MAP)) {
  const ch = code.startsWith('Key') ? code.slice(3).toLowerCase() : code.slice(5);
  KEY_MAP[ch] = midi;
}

export function midiForEvent(e) {
  if (e.code && Object.prototype.hasOwnProperty.call(CODE_MAP, e.code)) return CODE_MAP[e.code];
  const k = (e.key || '').toLowerCase();
  if (Object.prototype.hasOwnProperty.call(KEY_MAP, k)) return KEY_MAP[k];
  return null;
}

export const KEY_LABELS = (() => {
  const out = {};
  for (const [code, midi] of Object.entries(CODE_MAP)) {
    out[midi] = code.startsWith('Key') ? code.slice(3) : code.slice(5);
  }
  return out;
})();

/**
 * 为 w × h 的舞台算键盘与音符轨道。
 * 每次 resize 重算，不做缓存。
 */
export function layout(w, h) {
  const kbH = Math.max(72, Math.min(h * 0.31, 168));
  const hitY = h - kbH;
  const whiteW = w / WHITE_COUNT;
  const blackW = Math.max(9, Math.min(whiteW * 0.62, 46));
  const blackH = kbH * 0.62;

  const keys = [];
  const whites = [];
  const blacks = [];
  const byMidi = new Map();

  let wi = 0;
  for (let midi = LOW_MIDI; midi <= HIGH_MIDI; midi++) {
    const black = isBlack(midi);
    const key = black
      ? { midi, black: true, x: wi * whiteW - blackW / 2, w: blackW, y: hitY, h: blackH }
      : { midi, black: false, x: wi * whiteW, w: whiteW, y: hitY, h: kbH };
    key.cx = key.x + key.w / 2;
    // 下落音符比琴键略窄，相邻轨道才分得开。
    key.laneX = black ? key.x : key.x + whiteW * 0.11;
    key.laneW = black ? key.w : whiteW * 0.78;
    keys.push(key);
    byMidi.set(midi, key);
    (black ? blacks : whites).push(key);
    if (!black) wi++;
  }

  return { w, h, kbH, hitY, whiteW, blackW, blackH, keys, whites, blacks, byMidi };
}

/** 这个点落在哪个琴键上？黑键在上层，优先命中。 */
export function keyAt(lay, x, y) {
  if (y < lay.hitY) return null;
  for (const k of lay.blacks) {
    if (x >= k.x && x <= k.x + k.w && y <= k.y + k.h) return k;
  }
  for (const k of lay.whites) {
    if (x >= k.x && x <= k.x + k.w) return k;
  }
  return null;
}

/** 判定线上方：按 x 落在哪一列，返回该列琴键。
 *  手机可以直接点下落中的音符所在列来击打，不必把手指挪到键盘上。 */
export function laneKeyAt(lay, x) {
  for (const k of lay.blacks) {
    if (x >= k.x && x <= k.x + k.w) return k;
  }
  for (const k of lay.whites) {
    if (x >= k.x && x <= k.x + k.w) return k;
  }
  return null;
}
