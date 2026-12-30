// How alike are two drawings? Plain arithmetic on the strokes, so both devices always get the same answer.
// A drawing is a list of strokes { x: [], y: [], color } on a 1000 x 1000 card.

const PALETTE = [0x1d1c1a, 0xe8442e, 0xf58a07, 0xffc917, 0x2fa84f, 0x1677e8, 0x7a3fd0, 0xf0589b];
const near = c => {
  let best = 0, d = Infinity;
  PALETTE.forEach((p, i) => { const k = ((c >> 16) - (p >> 16)) ** 2 + ((c >> 8 & 255) - (p >> 8 & 255)) ** 2 + ((c & 255) - (p & 255)) ** 2; if (k < d) { d = k; best = i; } });
  return best;
};

function read(strokes) {
  const pts = [], ink = PALETTE.map(() => 0);
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const s of strokes) {
    const c = near(s.color);
    for (let i = 0; i < s.x.length; i++) {
      const x0 = s.x[Math.max(0, i - 1)], y0 = s.y[Math.max(0, i - 1)], dx = s.x[i] - x0, dy = s.y[i] - y0;
      const steps = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) / 10));
      for (let k = 1; k <= steps; k++) {
        const x = x0 + dx * k / steps, y = y0 + dy * k / steps;
        pts.push([x, y]); ink[c]++;
        l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y);
      }
    }
  }
  return { pts, ink, cx: (l + r) / 2, cy: (t + b) / 2, w: r - l, h: b - t };
}

// The drawing's shape alone: scaled to the same size, centred, on a 40 x 40 grid.
function cells(d) {
  const k = 36 / Math.max(d.w, d.h, 40), on = new Set();
  for (const [x, y] of d.pts) on.add(Math.round((x - d.cx) * k + 20) * 64 + Math.round((y - d.cy) * k + 20));
  return [...on].map(n => [n >> 6, n & 63]);
}
function away(p, q) {                                          // average distance from p's ink to the nearest ink of q
  let sum = 0;
  for (const [x, y] of p) { let m = Infinity; for (const [u, v] of q) { const d = (x - u) * (x - u) + (y - v) * (y - v); if (d < m) m = d; } sum += Math.sqrt(m); }
  return sum / p.length;
}

export function score(a, b) {
  const p = read(a), q = read(b);
  if (!p.pts.length || !q.pts.length) { const both = !p.pts.length && !q.pts.length ? 100 : 0; return { place: both, size: both, colour: both, shape: both, total: both }; }
  const dx = p.cx - q.cx, dy = p.cy - q.cy, big = d => Math.max(30, Math.sqrt(d.w * d.w + d.h * d.h));
  const place = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / 450);
  const size = Math.min(big(p), big(q)) / Math.max(big(p), big(q));
  const colour = p.ink.reduce((s, n, i) => s + Math.min(n / p.pts.length, q.ink[i] / q.pts.length), 0);
  const c = cells(p), d = cells(q), shape = Math.max(0, 1 - (away(c, d) + away(d, c)) / 2 / 4);
  const pc = n => Math.round(n * 100);
  return { place: pc(place), size: pc(size), colour: pc(colour), shape: pc(shape), total: pc(place * .2 + size * .15 + colour * .2 + shape * .45) };
}
