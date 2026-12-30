// The drawing itself: what strokes exist, how they are packed into bytes, and how they
// are painted. Both devices hold the same list of strokes in the same order, so both
// always end up with the same picture.

export const PEN = 0, MARKER = 1, ERASER = 2, CLEAR = 3;
export const M = { LIVE: 1, ITEM: 2, HIDE: 3, IDS: 4, STATE: 5, CURSOR: 6, CANCEL: 7 };

export const keyOf = (a, b) => a + '.' + b;
const f = Math.fround;

// Pencil pressure (0-255) to a width factor, in small steps so that runs of equal width
// can be painted as one path.
const PRESS = Array.from({ length: 256 }, (_, p) => Math.round((.28 + 1.44 * (p / 255) ** .9) / .05) * .05);

export function newItem(a, b, t, tool, color, size) {
  return { a, b, key: keyOf(a, b), t, tool, color, size: f(size), hv: 0, hidden: false, x: [], y: [], p: [], bb: [Infinity, Infinity, -Infinity, -Infinity], drawn: 1 };
}
export function addPoint(it, x, y, p) {
  x = f(x); y = f(y);
  it.x.push(x); it.y.push(y); it.p.push(p);
  const b = it.bb, r = it.size * .9 + 1;
  if (x - r < b[0]) b[0] = x - r;
  if (y - r < b[1]) b[1] = y - r;
  if (x + r > b[2]) b[2] = x + r;
  if (y + r > b[3]) b[3] = y + r;
}

/* ---------- bytes ---------- */

const HEAD = 22;
function head(v, type, it) {
  v.setUint8(0, type); v.setUint32(1, it.a); v.setUint32(5, it.b); v.setUint32(9, it.t);
  v.setUint8(13, it.tool); v.setUint32(14, it.color); v.setFloat32(18, it.size);
}
function points(v, o, it, from, to) {
  for (let i = from; i < to; i++, o += 9) { v.setFloat32(o, it.x[i]); v.setFloat32(o + 4, it.y[i]); v.setUint8(o + 8, it.p[i]); }
}
export function packItem(it) {
  const n = it.x.length, m = new Uint8Array(HEAD + 7 + n * 9), v = new DataView(m.buffer);
  head(v, M.ITEM, it);
  v.setUint16(HEAD, it.hv); v.setUint8(HEAD + 2, it.hidden ? 1 : 0); v.setUint32(HEAD + 3, n);
  points(v, HEAD + 7, it, 0, n);
  return m;
}
// Part of a stroke that is still being drawn. Repeats the header, so any packet can be the first to arrive.
export function packLive(it, from, to) {
  const m = new Uint8Array(HEAD + 3 + (to - from) * 9), v = new DataView(m.buffer);
  head(v, M.LIVE, it);
  v.setUint16(HEAD, from); v.setUint8(HEAD + 2, to - from);
  points(v, HEAD + 3, it, from, to);
  return m;
}
const view = m => new DataView(m.buffer, m.byteOffset, m.byteLength);
function readHead(v) { return newItem(v.getUint32(1), v.getUint32(5), v.getUint32(9), v.getUint8(13), v.getUint32(14), v.getFloat32(18)); }
export function readItem(m) {
  const v = view(m), it = readHead(v), n = v.getUint32(HEAD + 3);
  it.hv = v.getUint16(HEAD); it.hidden = !!v.getUint8(HEAD + 2);
  for (let i = 0, o = HEAD + 7; i < n; i++, o += 9) addPoint(it, v.getFloat32(o), v.getFloat32(o + 4), v.getUint8(o + 8));
  return it;
}
export function readLive(m) {
  const v = view(m), it = readHead(v), from = v.getUint16(HEAD), n = v.getUint8(HEAD + 2), pts = [];
  for (let i = 0, o = HEAD + 3; i < n; i++, o += 9) pts.push([v.getFloat32(o), v.getFloat32(o + 4), v.getUint8(o + 8)]);
  return { it, from, pts };
}

/* ---------- paint ---------- */

const css = c => '#' + c.toString(16).padStart(6, '0');
const widthAt = (it, i) => it.tool === PEN ? it.size * PRESS[it.p[i]] : it.size;

function style(c, it) {
  c.lineCap = c.lineJoin = 'round';
  c.globalCompositeOperation = it.tool === ERASER ? 'destination-out' : 'source-over';
  c.globalAlpha = it.tool === MARKER ? .38 : 1;
  c.strokeStyle = it.tool === ERASER ? '#000' : css(it.color);
}

// Piece i of a stroke runs from the middle of points i-2,i-1 to the middle of i-1,i,
// bending through point i-1. Pieces from..to-1 are added; `begin(width)` starts a new path.
function trace(it, from, to, begin) {
  const { x, y } = it;
  let w = -1, path;
  for (let i = from; i < to; i++) {
    const wi = widthAt(it, i - 1);
    if (wi !== w) {
      path = begin(w = wi);
      i === 1 ? path.moveTo(x[0], y[0]) : path.moveTo((x[i - 2] + x[i - 1]) / 2, (y[i - 2] + y[i - 1]) / 2);
    }
    path.quadraticCurveTo(x[i - 1], y[i - 1], (x[i - 1] + x[i]) / 2, (y[i - 1] + y[i]) / 2);
  }
}
function tail(it, path) {
  const { x, y } = it, n = x.length;
  if (n === 1) { path.moveTo(x[0], y[0]); path.lineTo(x[0] + .01, y[0]); }
  else { path.moveTo((x[n - 2] + x[n - 1]) / 2, (y[n - 2] + y[n - 1]) / 2); path.lineTo(x[n - 1], y[n - 1]); }
}
function pathsOf(it) {
  if (it.paths) return it.paths;
  const out = [], n = it.x.length;
  const begin = w => { const p = new Path2D(); out.push([w, p]); return p; };
  trace(it, 1, n, begin);
  const last = out[out.length - 1], w = widthAt(it, n - 1);
  tail(it, last && last[0] === w ? last[1] : begin(w));
  return it.paths = out;
}
function paint(c, it) {
  style(c, it);
  for (const [w, p] of pathsOf(it)) { c.lineWidth = w; c.stroke(p); }
}
function paintPieces(c, it, from, to, withTail) {
  style(c, it);
  let open = false;
  const begin = w => { if (open) c.stroke(); c.beginPath(); c.lineWidth = w; open = true; return c; };
  trace(it, from, to, begin);
  if (withTail) tail(it, begin(widthAt(it, it.x.length - 1)));
  if (open) c.stroke();
}

const hit = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const after = (p, q) => p.t - q.t || p.a - q.a || p.b - q.b;
const mix = (a, b, s) => { let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + s * 0x10001, 0xc2b2ae35); h ^= h >>> 15; return Math.imul(h, 0x27d4eb2f) ^ (h >>> 13); };
const mixItem = it => mix(it.a, it.b, it.hv * 2 + (it.hidden ? 1 : 0));
const ALL = 'all';

export class Board {
  constructor(ink, top) {
    this.ink = ink; this.top = top;
    this.ic = ink.getContext('2d'); this.tc = top.getContext('2d');
    this.items = []; this.byKey = new Map(); this.live = new Map();
    this.hash = 0; this.clock = 0;
    this.view = { x: 0, y: 0, s: 1 };       // where we want to be: screen = world * s + (x, y)
    this.done = { x: 0, y: 0, s: 1 };       // where the ink canvas was last painted
    this.dirty = ALL; this.cost = 0; this.used = null; this.ahead = null;
    this.flush = this.flush.bind(this);
  }
  resize(w, h) {
    this.w = w; this.h = h;
    this.dpr = Math.min(devicePixelRatio || 1, 2);
    for (const c of [this.ink, this.top]) { c.width = Math.round(w * this.dpr); c.height = Math.round(h * this.dpr); }
    this.used = null;                       // resizing empties both canvases
    this.dirty = ALL; this.soon();
  }
  soon() { if (!this.raf) this.raf = requestAnimationFrame(this.flush); }

  /* --- what is on the page --- */

  tickClock(t) { if (t > this.clock) this.clock = t; }

  // A finished stroke. Returns true if it was new or changed something.
  add(it) {
    this.tickClock(it.t);
    const live = this.live.get(it.key), have = this.byKey.get(it.key);
    this.live.delete(it.key);
    if (have) return this.hide(it.key, it.hv, it.hidden);
    if (!it.x.length && it.tool !== CLEAR) return false;
    let i = this.items.length;
    while (i && after(this.items[i - 1], it) > 0) i--;
    this.items.splice(i, 0, it);
    this.byKey.set(it.key, it);
    this.hash ^= mixItem(it);
    if (it.hidden) { if (live) this.touch(live.bb); }
    else if (it.tool === CLEAR) this.touch(ALL);
    else {
      let clean = this.dirty !== ALL && !(live && live.gap);
      for (let k = i + 1; clean && k < this.items.length; k++) { const o = this.items[k]; if (!o.hidden && (o.tool === CLEAR || hit(o.bb, it.bb))) clean = false; }
      if (clean) for (const o of this.live.values()) if (o.tool !== MARKER && hit(o.bb, it.bb)) clean = false;
      if (!clean) this.touch(it.bb);
      else {
        this.toWorld(this.ic, this.done);
        if (live && it.tool !== MARKER) paintPieces(this.ic, it, live.drawn, it.x.length, true);
        else paint(this.ic, it);
      }
    }
    this.soon();
    return true;
  }
  // Undo and redo. The higher version wins, so both sides agree whatever the order of arrival.
  hide(key, hv, hidden) {
    const it = this.byKey.get(key);
    if (!it || hv < it.hv || (hv === it.hv && (hidden === it.hidden || !hidden))) return false;
    this.hash ^= mixItem(it);
    it.hv = hv; it.hidden = hidden;
    this.hash ^= mixItem(it);
    this.touch(it.tool === CLEAR ? ALL : it.bb);
    return true;
  }
  touch(bb) {
    if (bb === ALL || this.dirty === ALL) this.dirty = ALL;
    else if (!this.dirty) this.dirty = bb.slice();
    else { const d = this.dirty; this.dirty = [Math.min(d[0], bb[0]), Math.min(d[1], bb[1]), Math.max(d[2], bb[2]), Math.max(d[3], bb[3])]; }
    this.soon();
  }

  // Someone else's stroke, still in progress.
  liveFrom({ it, from, pts }) {
    if (this.byKey.has(it.key)) return null;               // late packet for a finished stroke
    this.tickClock(it.t);
    let s = this.live.get(it.key);
    if (!s) this.live.set(it.key, s = it);
    const n = s.x.length;
    if (from > n && pts.length) {                          // packets lost: bridge the hole until the finished stroke arrives
      s.gap = true;
      const [x1, y1, p1] = pts[0], x0 = n ? s.x[n - 1] : x1, y0 = n ? s.y[n - 1] : y1;
      for (let i = n; i < from; i++) { const k = (i - n + 1) / (from - n + 1); addPoint(s, x0 + (x1 - x0) * k, y0 + (y1 - y0) * k, p1); }
    }
    for (let i = Math.max(0, s.x.length - from); i < pts.length; i++) addPoint(s, ...pts[i]);
    this.soon();
    return s;
  }
  cancel(key) {
    const s = this.live.get(key);
    if (!s) return;
    this.live.delete(key);
    this.touch(s.bb);
  }
  // The latest "delete all" that is in force, if any. Everything before it is off the page.
  cleared() {
    for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i].tool === CLEAR && !this.items[i].hidden) return this.items[i];
  }
  visible() { return this.items.slice(this.items.indexOf(this.cleared()) + 1).filter(it => !it.hidden); }
  bounds() {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { tool, bb } of this.visible()) if (tool !== ERASER) { b[0] = Math.min(b[0], bb[0]); b[1] = Math.min(b[1], bb[1]); b[2] = Math.max(b[2], bb[2]); b[3] = Math.max(b[3], bb[3]); }
    return b[0] < b[2] ? b : null;
  }

  /* --- painting --- */

  toWorld(c, v) { const d = this.dpr; c.setTransform(v.s * d, 0, 0, v.s * d, v.x * d, v.y * d); }

  // Paints everything that changed. Called straight from pen events, so ink shows up in the same frame.
  flush() {
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
    const v = this.view, r = this.done;
    if (v.x !== r.x || v.y !== r.y || v.s !== r.s) {
      if (this.cost < 9 || this.settled) { Object.assign(r, v); this.dirty = ALL; this.ink.style.transform = ''; }
      else {                                               // heavy page: slide the finished picture, repaint when the fingers rest
        const k = v.s / r.s;
        this.ink.style.transform = `translate(${v.x - r.x * k}px,${v.y - r.y * k}px) scale(${k})`;
        clearTimeout(this.settle);
        this.settle = setTimeout(() => { this.settled = true; this.flush(); }, 110);
      }
    }
    this.settled = false;
    if (this.dirty) this.repaint();
    for (const s of this.live.values()) {
      if (s.tool === MARKER || s.x.length <= s.drawn) continue;
      this.toWorld(this.ic, this.done);
      paintPieces(this.ic, s, s.drawn, s.x.length, false);
      s.drawn = s.x.length;
    }
    this.paintTop();
  }
  repaint() {
    const c = this.ic, { x, y, s } = this.done, d = this.dpr, W = this.ink.width, H = this.ink.height;
    const all = this.dirty === ALL, t = performance.now();
    let L = 0, T = 0, R = W, B = H;
    if (!all) {
      const b = this.dirty;
      L = Math.max(0, Math.floor((b[0] * s + x) * d) - 1); T = Math.max(0, Math.floor((b[1] * s + y) * d) - 1);
      R = Math.min(W, Math.ceil((b[2] * s + x) * d) + 1); B = Math.min(H, Math.ceil((b[3] * s + y) * d) + 1);
    }
    this.dirty = null;
    if (R <= L || B <= T) return;
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.beginPath(); c.rect(L, T, R - L, B - T); c.clip();
    c.clearRect(L, T, R - L, B - T);
    this.toWorld(c, this.done);
    const area = [(L / d - x) / s, (T / d - y) / s, (R / d - x) / s, (B / d - y) / s];
    for (const it of this.visible()) if (hit(it.bb, area)) paint(c, it);
    for (const l of this.live.values()) if (l.tool !== MARKER && l.drawn > 1 && hit(l.bb, area)) paintPieces(c, l, 1, l.drawn, false);
    c.restore();
    if (all) this.cost = this.cost * .5 + (performance.now() - t) * .5;
  }
  use(l, t, r, b) {                                        // remember which part of the top layer is in use
    const { x, y, s } = this.view, d = this.dpr, u = this.used ||= [Infinity, Infinity, -Infinity, -Infinity];
    u[0] = Math.min(u[0], Math.floor((l * s + x) * d) - 2); u[1] = Math.min(u[1], Math.floor((t * s + y) * d) - 2);
    u[2] = Math.max(u[2], Math.ceil((r * s + x) * d) + 2); u[3] = Math.max(u[3], Math.ceil((b * s + y) * d) + 2);
  }
  paintTop() {
    const c = this.tc;
    if (this.used) {                                       // wipe only what was painted last time, not the whole screen
      const [l, t, r, b] = this.used;
      c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(l, t, r - l, b - t); this.used = null;
    }
    for (const s of this.live.values()) {
      if (s.tool === ERASER || !s.x.length) continue;
      this.toWorld(c, this.view);
      if (s.tool === MARKER) { this.use(...s.bb); paintPieces(c, s, 1, s.x.length, true); continue; }
      const n = s.x.length, pad = s.size * .9 + 1;
      for (let i = Math.max(0, n - 2); i < n; i++) this.use(s.x[i] - pad, s.y[i] - pad, s.x[i] + pad, s.y[i] + pad);
      paintPieces(c, s, 1, 1, true);                       // from the last finished piece to the tip
      if (s === this.ahead?.it && this.ahead.pts.length) { // where the pencil is about to be
        c.beginPath(); c.moveTo(s.x[s.x.length - 1], s.y[s.y.length - 1]);
        for (const [x, y] of this.ahead.pts) { c.lineTo(x, y); this.use(x - pad, y - pad, x + pad, y + pad); }
        c.stroke();
      }
    }
  }

  picture() {
    const b = this.bounds();
    if (!b) return null;
    const w = b[2] - b[0] + 80, h = b[3] - b[1] + 80, k = Math.min(2, 4096 / Math.max(w, h));
    const a = document.createElement('canvas'), o = document.createElement('canvas');
    a.width = o.width = Math.ceil(w * k); a.height = o.height = Math.ceil(h * k);
    const c = a.getContext('2d'), z = o.getContext('2d');
    c.setTransform(k, 0, 0, k, (40 - b[0]) * k, (40 - b[1]) * k);
    for (const it of this.visible()) paint(c, it);
    z.fillStyle = '#fff'; z.fillRect(0, 0, o.width, o.height); z.drawImage(a, 0, 0);
    return o;
  }
}
