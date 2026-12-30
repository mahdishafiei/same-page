import { Link } from './net.js';
import { Board, PEN, MARKER, ERASER, CLEAR, M, newItem, addPoint, packItem, readItem, packLive, readLive } from './board.js';

const $ = id => document.getElementById(id);
const GAME = 20;                                               // messages for the game on the back of the page; older versions ignore them
const query = new URLSearchParams(location.search);          // ?ns= and ?relay= exist for testing only
const NS = query.get('ns') || '';
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('samepage' + NS + ':' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('samepage' + NS + ':' + k, JSON.stringify(v)); } catch {} },
};

/* ---------- which page are we on ---------- */

const newRoom = () => [...crypto.getRandomValues(new Uint8Array(16))].map(x => 'abcdefghjkmnpqrstuvwxyz23456789-'[x & 31]).join('').replace(/-/g, 'w');
const invited = location.hash.length > 8;
const room = invited ? location.hash.slice(1) : store.get('room') || newRoom();
if (!invited) history.replaceState(null, '', location.pathname + location.search + '#' + room);
const firstTime = !invited && store.get('room') !== room || store.get('fresh') === room;
store.set('room', room);
store.set('fresh', null);
addEventListener('hashchange', () => location.reload());

/* ---------- drawing and connection ---------- */

const topCanvas = $('top');
const board = new Board($('ink'), topCanvas);
const view = board.view;
const myName = () => store.get('name', '');

const link = new Link({
  secret: room,
  info: { name: myName() },
  relayOnly: query.has('relay'),
  onPeer, onMessage,
  onState: showStatus,
});
const me = link.me;
let count = 0;
const friends = new Map();                                     // peer id -> { peer, el, color, x, y, view }

/* ---------- keep the page on this device ---------- */

let db;
const dbReady = new Promise(done => {
  try {
    const q = indexedDB.open('samepage' + NS, 1);
    q.onupgradeneeded = () => q.result.createObjectStore('strokes');
    q.onsuccess = () => {
      db = q.result;
      const all = db.transaction('strokes').objectStore('strokes').getAll(IDBKeyRange.bound([room], [room, []]));
      all.onsuccess = () => { for (const b of all.result) try { board.add(readItem(new Uint8Array(b))); } catch {} done(); };
      all.onerror = () => done();
    };
    q.onerror = q.onblocked = () => done();
  } catch { done(); }
});
const unsaved = new Set();
let saving = 0;
function keep(it) {
  unsaved.add(it);
  saving ||= setTimeout(saveNow, 400);
}
function saveNow() {
  clearTimeout(saving); saving = 0;
  if (!db || !unsaved.size) return;
  try {
    const s = db.transaction('strokes', 'readwrite').objectStore('strokes');
    for (const it of unsaved) s.put(packItem(it).buffer, [room, it.key]);
    unsaved.clear();
  } catch {}
}

/* ---------- messages ---------- */

const bytes = (type, n) => { const m = new Uint8Array(1 + n); m[0] = type; return [m, new DataView(m.buffer)]; };

function sendState(p) {                                        // fingerprint of my page + where I am looking
  const [m, v] = bytes(M.STATE, 20);
  v.setInt32(1, board.hash); v.setUint32(5, board.items.length);
  v.setFloat32(9, (board.w / 2 - view.x) / view.s); v.setFloat32(13, (board.h / 2 - view.y) / view.s); v.setFloat32(17, view.s);
  link.sure(m, p);
}
function sendIds(p, ask) {
  const [m, v] = bytes(M.IDS, 1 + board.items.length * 11);
  m[1] = ask ? 1 : 0;
  let o = 2;
  for (const it of board.items) { v.setUint32(o, it.a); v.setUint32(o + 4, it.b); v.setUint16(o + 8, it.hv); v.setUint8(o + 10, it.hidden ? 1 : 0); o += 11; }
  link.sure(m, p);
}
function onIds(p, m) {
  const v = new DataView(m.buffer, m.byteOffset, m.byteLength), theirs = new Map();
  let missing = false;
  for (let o = 2; o + 11 <= m.length; o += 11) {
    const key = v.getUint32(o) + '.' + v.getUint32(o + 4), hv = v.getUint16(o + 8), hidden = v.getUint8(o + 10), mine = board.byKey.get(key);
    theirs.set(key, hv * 2 + hidden);
    if (!mine || mine.hv * 2 + (mine.hidden ? 1 : 0) < hv * 2 + hidden) missing = true;
  }
  for (const it of board.items) { const t = theirs.get(it.key); if (t === undefined || t < it.hv * 2 + (it.hidden ? 1 : 0)) link.sure(packItem(it), p); }
  if (missing && m[1]) sendIds(p, false);
}
function sendHide(it) {
  const [m, v] = bytes(M.HIDE, 11);
  v.setUint32(1, it.a); v.setUint32(5, it.b); v.setUint16(9, it.hv); m[11] = it.hidden ? 1 : 0;
  link.sure(m); keep(it);
}
let hoverAt = 0;
function sendCursor(x, y, on) {
  const now = performance.now();
  if (on && now - hoverAt < 30) return;
  hoverAt = now;
  const [m, v] = bytes(M.CURSOR, 9);
  v.setFloat32(1, x); v.setFloat32(5, y); m[9] = on ? 1 : 0;
  link.live(m);
}

function onMessage(p, m) {
  const v = new DataView(m.buffer, m.byteOffset, m.byteLength), fr = friends.get(p.id);
  switch (m[0]) {
    case M.LIVE: {
      const s = board.liveFrom(readLive(m));
      if (s && fr) movePen(fr, s.x[s.x.length - 1], s.y[s.y.length - 1]);
      if (api.onLive) api.onLive(s);
      break;
    }
    case M.ITEM: {
      const it = readItem(m), fresh = !board.byKey.has(it.key) && it.a === p.id;
      if (!board.add(it)) break;
      keep(board.byKey.get(it.key));
      if (it.tool === CLEAR) { showUndo(); if (fresh && board.cleared() === it) toast(`${nameOf(p)} deleted everything`, () => restore(it.key)); }
      break;
    }
    case M.HIDE: {
      const key = v.getUint32(1) + '.' + v.getUint32(5);
      if (board.hide(key, v.getUint16(9), !!m[11])) { keep(board.byKey.get(key)); showUndo(); }
      break;
    }
    case M.CANCEL: board.cancel(v.getUint32(1) + '.' + v.getUint32(5)); break;
    case M.CURSOR: if (fr) m[9] ? movePen(fr, v.getFloat32(1), v.getFloat32(5)) : idlePen(fr); break;
    case M.IDS: onIds(p, m); break;
    case GAME: onGame(p, m); break;
    case M.STATE: {
      if (fr) fr.view = [v.getFloat32(9), v.getFloat32(13), v.getFloat32(17)];
      const same = v.getInt32(1) === board.hash && v.getUint32(5) === board.items.length;
      p.off = same ? 0 : (p.off || 0) + 1;
      if (p.off > 1) { p.off = 0; sendIds(p, true); }          // twice in a row: something really is missing
    }
  }
}

setInterval(() => { if (!document.hidden) for (const p of link.peers.values()) { p.beat = (p.beat || 0) + 1; if (p.direct || p.beat % 2) sendState(p); } }, 2500);

function onPeer(p, what) {
  if (what === 'gone') {
    const fr = friends.get(p.id);
    if (fr) { fr.el.remove(); friends.delete(p.id); toast(`${nameOf(p)} left`); }
    for (const s of [...board.live.values()]) if (s.a === p.id) board.cancel(s.key);
  } else {
    if (!friends.has(p.id)) {
      const el = document.createElement('div'), b = document.createElement('button');
      el.className = 'pen idle'; el.append(b);
      const used = [...friends.values()].map(x => x.color);
      const color = ['#e8442e', '#0a7cff', '#a03bd6', '#0f9d63', '#d98200'].find(c => !used.includes(c)) || '#666';
      el.style.setProperty('--c', color);
      $('pens').append(el);
      const fr = { peer: p, el, b, color };
      b.onclick = () => goTo(fr);
      friends.set(p.id, fr);
      toast(`${nameOf(p)} is here`);
      if ($('sheet').open && document.activeElement !== $('name')) $('sheet').close();
      stayAwake();
      // Compare pages now over the direct link if it is up within a moment, otherwise over the backup route.
      p.syncT = setTimeout(() => { p.syncT = 0; if (link.peers.get(p.id) === p) { sendIds(p, true); sendState(p); } }, 2500);
    }
    friends.get(p.id).b.textContent = nameOf(p);
    if (what === 'new' || what === 'direct') tellSide(p);
    if (what === 'direct') { clearTimeout(p.syncT); p.syncT = 0; sendIds(p, true); sendState(p); }
  }
  showStatus();
  if (what !== 'rtt') game?.refresh();
}
const nameOf = p => (typeof p.info?.name === 'string' && p.info.name.trim().slice(0, 20)) || 'Friend';

function showStatus() {
  const ps = [...link.peers.values()], w = $('who');
  let state = 'wait', text = innerWidth < 480 ? 'Waiting' : 'Waiting for your friend', ms = '', tip = 'Tap to invite';
  if (ps.length) {
    const direct = ps.every(p => p.direct), rtt = Math.max(...ps.map(p => p.rtt));
    state = direct ? 'here' : 'relay';
    text = ps.length === 1 ? nameOf(ps[0]) : ps.length + ' friends';
    ms = rtt ? Math.max(1, Math.round(rtt / 2)) + ' ms' : '';
    tip = (direct ? 'Connected directly.' : 'Using the slower backup route.') + ' Tap to go where they are drawing.';
  } else if (!navigator.onLine) { state = 'off'; text = 'You are offline'; tip = ''; }
  else if (!link.online) text = 'Connecting';
  w.dataset.state = state; w.title = tip;
  if ($('whoName').textContent !== text) $('whoName').textContent = text;
  if ($('whoMs').textContent !== ms) $('whoMs').textContent = ms;
  $('invite').hidden = ps.length > 0;
}

/* ---------- friend's pen on my screen ---------- */

function movePen(fr, x, y) {
  fr.x = x; fr.y = y; fr.on = true;
  clearTimeout(fr.t);
  fr.t = setTimeout(() => idlePen(fr), 2500);
  placePen(fr);
}
function idlePen(fr) { fr.on = false; fr.el.classList.add('idle'); fr.el.classList.remove('away'); }
function placePen(fr) {
  if (!fr.on) return;
  let x = fr.x * view.s + view.x, y = fr.y * view.s + view.y;
  const away = x < -10 || y < -10 || x > board.w + 10 || y > board.h + 10;
  if (away) { x = Math.min(board.w - 60, Math.max(60, x)); y = Math.min(board.h - 130, Math.max(110, y)); }
  fr.el.className = away ? 'pen away' : 'pen';
  fr.el.style.transform = `translate(${x}px,${y}px)`;
}
function goTo(fr) {
  const v = fr.view;
  if (fr.on) fly(fr.x, fr.y, v ? v[2] : view.s);
  else if (v) fly(...v);
}

/* ---------- moving around the page ---------- */

const clampZoom = s => Math.min(10, Math.max(.08, s));
function moved() {
  board.soon();
  const p = $('paper').style;
  let g = 32 * view.s;
  while (g < 18) g *= 2;
  while (g > 80) g /= 2;
  p.backgroundSize = g + 'px ' + g + 'px';
  p.backgroundPosition = `${view.x - g / 2}px ${view.y - g / 2}px`;
  for (const fr of friends.values()) placePen(fr);
}
function lookAt(x, y, s) { view.s = clampZoom(s); view.x = board.w / 2 - x * view.s; view.y = board.h / 2 - y * view.s; moved(); }
let flight = 0;
function fly(x, y, s) {
  cancelAnimationFrame(flight);
  const x0 = (board.w / 2 - view.x) / view.s, y0 = (board.h / 2 - view.y) / view.s, s0 = view.s, t0 = performance.now();
  s = clampZoom(s);
  const step = t => {
    const k = Math.min(1, Math.max(0, (t - t0) / 260)), e = 1 - (1 - k) ** 3;
    lookAt(x0 + (x - x0) * e, y0 + (y - y0) * e, s0 * (s / s0) ** e);
    if (k < 1) flight = requestAnimationFrame(step);
  };
  flight = requestAnimationFrame(step);
}
function fitAll() {
  const b = board.bounds();
  if (!b) return fly(0, 0, Math.min(board.w, board.h) / 820);
  fly((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, Math.min(1.5, (board.w - 60) / (b[2] - b[0]), (board.h - 220) / (b[3] - b[1])));
}
function resize() {
  const w = innerWidth, h = innerHeight;
  if (w === board.w && h === board.h) return;
  const had = board.w, cx = had ? (board.w / 2 - view.x) / view.s : 0, cy = had ? (board.h / 2 - view.y) / view.s : 0;
  board.resize(w, h);
  lookAt(cx, cy, had ? view.s : Math.min(w, h) / 820);
}
addEventListener('resize', () => { resize(); game?.fit(); });
resize();

/* ---------- tools ---------- */

const RANGE = [[1, 26], [12, 80], [10, 140]];                  // pen, highlighter, eraser
const COLORS = ['#1d1c1a', '#e8442e', '#f58a07', '#ffc917', '#2fa84f', '#1677e8', '#7a3fd0', '#f0589b'];
const set = Object.assign({ tool: PEN, color: ['#1d1c1a', '#ffc917'], at: [22, 25, 25] }, store.get('tools', {}));
const sizeOf = () => { const [a, b] = RANGE[set.tool]; return a * (b / a) ** (set.at[set.tool] / 100); };
const colorNow = () => set.color[set.tool === MARKER ? 1 : 0];
function showTools() {
  for (const b of $('tools').children) b.setAttribute('aria-pressed', +b.dataset.tool === set.tool);
  const c = colorNow();
  document.documentElement.style.setProperty('--now', c);
  $('tools').children[0].style.setProperty('--now', set.color[0]);
  $('tools').children[1].style.setProperty('--now', set.color[1]);
  $('sizer').value = set.at[set.tool];
  $('size').style.setProperty('--at', `calc(13px + (100% - 26px) * ${set.at[set.tool] / 100})`);
  for (const el of $('inks').children) {
    const own = el.tagName === 'LABEL', on = own ? !COLORS.includes(c) : el.dataset.c === c;
    el.setAttribute('aria-checked', on);
    if (own) { el.style.setProperty('--c', c); el.firstElementChild.value = c; }
  }
  $('inks').style.opacity = set.tool === ERASER ? .4 : 1;
  topCanvas.classList.toggle('erase', set.tool === ERASER);
  if (set.tool !== ERASER) $('ring').hidden = true;
  store.set('tools', set);
}
function pick(tool) { set.tool = tool; showTools(); }
function tint(c) { if (set.tool === ERASER) set.tool = PEN; set.color[set.tool === MARKER ? 1 : 0] = c; showTools(); }
const NAMES = ['Black', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple', 'Pink'];
COLORS.forEach((c, i) => {
  const b = document.createElement('button');
  b.dataset.c = c; b.style.setProperty('--c', c); b.setAttribute('role', 'radio'); b.setAttribute('aria-label', NAMES[i]);
  b.append(document.createElement('i')); b.onclick = () => tint(c);
  $('inks').append(b);
});
{
  const l = document.createElement('label'), i = document.createElement('input');
  i.type = 'color'; i.setAttribute('aria-label', 'Any colour'); i.oninput = () => tint(i.value);
  l.setAttribute('role', 'radio'); l.append(i, document.createElement('i')); l.title = 'Any colour';
  $('inks').append(l);
}
$('inks').setAttribute('role', 'radiogroup'); $('inks').setAttribute('aria-label', 'Colour');
for (const b of $('tools').children) b.onclick = () => pick(+b.dataset.tool);
let blobT;
$('sizer').oninput = e => {
  set.at[set.tool] = +e.target.value; showTools();
  const b = $('blob'), d = Math.max(2, sizeOf() * view.s);
  b.hidden = false; b.style.width = b.style.height = d + 'px';
  b.style.background = set.tool === ERASER ? '#e67b87' : colorNow(); b.style.opacity = set.tool === MARKER ? .5 : 1;
  clearTimeout(blobT); blobT = setTimeout(() => { b.hidden = true; }, 700);
};
showTools();

/* ---------- undo, redo, clear ---------- */

const undos = [], redos = [];
// My newest stroke that is still on the page, or my "delete all" if that is what emptied it.
function nextUndo() {
  const on = new Set(board.visible()).add(board.cleared());
  for (let i = undos.length - 1; i >= 0; i--) if (on.has(board.byKey.get(undos[i]))) return i;
  return -1;
}
function showUndo() { $('undo').disabled = nextUndo() < 0; $('redo').disabled = !redos.length; }
function flip(from, to, hidden) {
  while (from.length) {
    const it = board.byKey.get(from.pop());
    if (!it || it.hidden === hidden) continue;
    board.hide(it.key, it.hv + 1, hidden);
    to.push(it.key); sendHide(it);
    break;
  }
  showUndo();
}
function undo() {
  const i = nextUndo();
  if (i >= 0) { undos.push(...undos.splice(i, 1)); flip(undos, redos, true); }
}
const redo = () => flip(redos, undos, false);
$('undo').onclick = undo; $('redo').onclick = redo;
function finish(it) {
  board.add(it); link.sure(packItem(it)); keep(it);
  undos.push(it.key); redos.length = 0; showUndo();
}

/* ---------- pen, finger, mouse ---------- */

let stroke = null;                                             // { id, type, it, sent, at }
let pencil = store.get('pencil', false);                       // an Apple Pencil has been used here
let finger = store.get('finger', null);                        // null = decide by whether a pencil is in use
const fingerDraws = () => finger ?? !pencil;
let penAt = -1e9;
const touches = new Map();
let pinch = null, tap = null, drag = null, space = false;

const wx = x => (x - view.x) / view.s, wy = y => (y - view.y) / view.s;

function begin(e, type) {
  const it = newItem(me, ++count, ++board.clock, set.tool, parseInt(colorNow().slice(1), 16), sizeOf());
  stroke = { id: e.pointerId, type, it, sent: 0, at: performance.now(), way: 0, force: null };
  board.live.set(it.key, it);
  document.body.classList.add('drawing');
  extend([e]);
}
function extend(events, ahead) {
  const { it } = stroke, near = .45 / view.s;
  for (const e of events) {
    const x = wx(e.clientX), y = wy(e.clientY), n = it.x.length;
    const raw = stroke.type === 'pen' ? e.pressure : .5;
    if (n) {
      const d = Math.hypot(x - it.x[n - 1], y - it.y[n - 1]);
      if (d < near) continue;
      stroke.way += d * view.s;
    }
    stroke.force = stroke.force === null ? raw : stroke.force * .62 + raw * .38;
    addPoint(it, x, y, Math.min(255, Math.round(stroke.force * 255)));
  }
  const n = it.x.length;
  if (n > stroke.sent) {
    // Each packet repeats the last few points, so a lost one leaves no hole.
    for (let from = Math.max(0, stroke.sent - 6); from < n; from += 200) link.live(packLive(it, from, Math.min(n, from + 200)));
    stroke.sent = n;
  }
  board.ahead = it.tool === PEN && ahead?.length ? { it, pts: ahead.slice(0, 3).map(e => [wx(e.clientX), wy(e.clientY)]) } : null;
  board.flush();
  if (n > 4500) {                                              // very long line: finish it and carry on in a new one
    const { id, type, force } = stroke, last = { pointerId: id, clientX: it.x[n - 1] * view.s + view.x, clientY: it.y[n - 1] * view.s + view.y, pressure: force };
    end(); begin(last, type);
  }
}
function end() {
  if (!stroke) return;
  const { it } = stroke;
  stroke = null; board.ahead = null;
  document.body.classList.remove('drawing');
  finish(it);
}
function scrap() {
  if (!stroke) return;
  const { it } = stroke;
  stroke = null; board.ahead = null;
  document.body.classList.remove('drawing');
  board.cancel(it.key);
  const [m, v] = bytes(M.CANCEL, 8);
  v.setUint32(1, it.a); v.setUint32(5, it.b);
  link.sure(m);
}
function ring(e) {
  const r = $('ring'), on = set.tool === ERASER && e;
  r.hidden = !on;
  if (!on) return;
  const d = sizeOf() * view.s;
  r.style.width = r.style.height = d + 'px';
  r.style.transform = `translate(${e.clientX - d / 2}px,${e.clientY - d / 2}px)`;
}

function startPinch() {
  const [a, b] = [...touches.values()];
  pinch = { a, b, d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, wx: wx((a.x + b.x) / 2), wy: wy((a.y + b.y) / 2), s: view.s };
}

topCanvas.addEventListener('pointerdown', e => {
  e.preventDefault();
  cancelAnimationFrame(flight);
  if (!$('menu').hidden) closeMenu();
  document.activeElement?.blur?.();
  try { topCanvas.setPointerCapture(e.pointerId); } catch {}

  if (e.pointerType === 'pen') {
    penAt = performance.now();
    if (!pencil) { pencil = true; store.set('pencil', true); showFinger(); }
    if (stroke && stroke.type !== 'pen') scrap();              // that was the palm
    else if (stroke) end();
    pinch = tap = drag = null; touches.clear();
    begin(e, 'pen'); ring(e);
    return;
  }
  if (e.pointerType === 'mouse') {
    if (e.button === 1 || (e.button === 0 && space)) drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    else if (e.button === 0 && !stroke) { begin(e, 'mouse'); ring(e); }
    return;
  }
  // Touch. While the pencil is busy, or just was, touches are the resting hand.
  if (stroke?.type === 'pen' || performance.now() - penAt < 350) return;
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touches.size === 1) {
    tap = { n: 1, at: performance.now(), x: e.clientX, y: e.clientY, ok: true };
    if (fingerDraws()) { begin(e, 'touch'); ring(e); }
  } else {
    if (tap) { tap.n = Math.max(tap.n, touches.size); if (performance.now() - tap.at > 260) tap.ok = false; }
    if (stroke) {
      if (performance.now() - stroke.at < 350 || stroke.way < 24) scrap();
      else { touches.delete(e.pointerId); return; }            // already well into a line: ignore the stray finger
    }
    ring(null);
    if (touches.size === 2) startPinch();
  }
});

topCanvas.addEventListener('pointermove', e => {
  if (e.pointerType === 'pen') penAt = performance.now();
  if (stroke && e.pointerId === stroke.id) {
    const all = e.getCoalescedEvents?.();
    extend(all?.length ? all : [e], stroke.type === 'pen' ? e.getPredictedEvents?.() : null);
    ring(e);
    return;
  }
  if (drag && e.pointerId === drag.id) {
    view.x += e.clientX - drag.x; view.y += e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY;
    return moved();
  }
  const t = touches.get(e.pointerId);
  if (t) {
    t.x = e.clientX; t.y = e.clientY;
    if (pinch) {
      const { a, b } = pinch, d = Math.hypot(a.x - b.x, a.y - b.y) || 1, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      view.s = clampZoom(pinch.s * d / pinch.d);
      if (tap && (Math.abs(d - pinch.d) > 14 || Math.hypot(mx - pinch.mx, my - pinch.my) > 12)) tap.ok = false;
      view.x = mx - pinch.wx * view.s; view.y = my - pinch.wy * view.s;
      moved();
    }
    return;
  }
  if (e.pointerType !== 'touch') { ring(e); if (link.peers.size) sendCursor(wx(e.clientX), wy(e.clientY), true); }   // hovering
});

function up(e, cancelled) {
  if (e.pointerType === 'pen') penAt = performance.now();
  if (stroke && e.pointerId === stroke.id) {
    if (cancelled && stroke.type === 'touch' && stroke.way < 24) scrap(); else end();
    if (e.pointerType !== 'mouse') ring(null);
  }
  if (drag && e.pointerId === drag.id) drag = null;
  if (!touches.delete(e.pointerId)) return;
  if (cancelled) tap = null;
  if (touches.size === 2) startPinch(); else if (touches.size < 2) pinch = null;
  if (!touches.size) {
    if (tap?.ok && tap.n > 1 && performance.now() - tap.at < 380) tap.n === 2 ? undo() : tap.n === 3 && redo();
    tap = null;
  }
}
topCanvas.addEventListener('pointerup', e => up(e, false));
topCanvas.addEventListener('pointercancel', e => up(e, true));
topCanvas.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch' && !stroke) { ring(null); if (link.peers.size) sendCursor(0, 0, false); } });

topCanvas.addEventListener('wheel', e => {
  e.preventDefault();
  if (stroke) return;
  if (e.ctrlKey || e.metaKey) {
    const x = wx(e.clientX), y = wy(e.clientY);
    view.s = clampZoom(view.s * Math.exp(-e.deltaY * .01));
    view.x = e.clientX - x * view.s; view.y = e.clientY - y * view.s;
  } else { view.x -= e.deltaX; view.y -= e.deltaY; }
  moved();
}, { passive: false });

// Stop Safari from scrolling, zooming, selecting or opening menus while drawing.
for (const t of ['touchstart', 'touchmove', 'touchend']) topCanvas.addEventListener(t, e => e.preventDefault(), { passive: false });
for (const t of ['gesturestart', 'gesturechange', 'contextmenu', 'dblclick', 'selectstart']) document.addEventListener(t, e => { if (!e.target.closest?.('dialog')) e.preventDefault(); }, { passive: false });

addEventListener('keydown', e => {
  if (flipped || e.target.matches('dialog *')) return;
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (e.metaKey || e.ctrlKey || e.altKey) return;
  else if (k === ' ') { if (e.target === document.body) { space = true; e.preventDefault(); } }
  else if (k === 'p' || k === 'b') pick(PEN); else if (k === 'h') pick(MARKER); else if (k === 'e') pick(ERASER);
  else if (k === '[' || k === ']') { set.at[set.tool] = Math.min(100, Math.max(0, set.at[set.tool] + (k === ']' ? 6 : -6))); showTools(); }
});
addEventListener('keyup', e => { if (e.key === ' ') space = false; });

/* ---------- buttons, menu, invitation ---------- */

let toastT;
function toast(text, act, label = 'Undo') {
  const t = $('toast'), b = t.lastElementChild;
  t.firstElementChild.textContent = text; b.hidden = !act; b.textContent = label; b.onclick = () => { act(); t.hidden = true; };
  t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, act ? 6000 : 2200);
}
function closeMenu() { $('menu').hidden = true; $('more').setAttribute('aria-expanded', false); }
$('more').onclick = () => { const h = $('menu').hidden; $('menu').hidden = !h; $('more').setAttribute('aria-expanded', h); };
const showFinger = () => { $('finger').checked = fingerDraws(); };
showFinger();
$('finger').onchange = e => { finger = e.target.checked; store.set('finger', finger); };
$('dots').checked = store.get('dots', true);
$('paper').className = $('dots').checked ? 'dots' : '';
$('dots').onchange = e => { store.set('dots', e.target.checked); $('paper').className = e.target.checked ? 'dots' : ''; };
$('fit').onclick = () => { closeMenu(); fitAll(); };
$('fresh').onclick = () => { closeMenu(); saveNow(); const r = newRoom(); store.set('fresh', r); location.hash = r; };
// Puts everything back, whoever deleted it.
function restore(key) {
  const it = board.byKey.get(key);
  if (it && !it.hidden) { board.hide(key, it.hv + 1, true); sendHide(it); showUndo(); }
}
$('wipe').onclick = () => {
  closeMenu();
  if (!board.visible().length) return toast('The page is already empty');
  finish(newItem(me, ++count, ++board.clock, CLEAR, 0, 0));
  const k = undos[undos.length - 1];
  toast('Everything deleted', () => restore(k));
};
$('save').onclick = () => {
  closeMenu();
  const c = board.picture();
  if (!c) return toast('Nothing drawn yet');
  c.toBlob(async blob => {
    const file = new File([blob], 'same-page.png', { type: 'image/png' });
    if (navigator.maxTouchPoints > 1 && navigator.canShare?.({ files: [file] })) {
      try { return await navigator.share({ files: [file] }); } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }, 'image/png');
};

const pageLink = () => location.origin + location.pathname + '#' + room;
function openSheet() {
  $('link').value = pageLink(); $('name').value = myName();
  $('share').hidden = !navigator.share;
  $('copy').classList.toggle('solid', !navigator.share);
  if (!$('sheet').open) $('sheet').showModal();
  document.activeElement?.blur?.();
}
$('invite').onclick = openSheet;
$('mine').onclick = () => { closeMenu(); openSheet(); };
$('who').onclick = () => { if (flipped) return; const fr = [...friends.values()]; fr.length ? goTo(fr.find(x => x.on) || fr[0]) : openSheet(); };
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(pageLink()); } catch { $('link').select(); document.execCommand('copy'); }
  $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy link'; }, 1600);
};
$('share').onclick = () => navigator.share({ title: 'Same Page', text: 'Draw with me', url: pageLink() }).catch(() => {});
$('close').onclick = () => $('sheet').close();
$('sheet').onclick = e => { if (e.target === $('sheet')) $('sheet').close(); };
let nameT;
$('name').oninput = () => {
  store.set('name', $('name').value.trim());
  clearTimeout(nameT); nameT = setTimeout(() => link.setInfo({ name: myName() }), 400);
};
$('name').onkeydown = e => { if (e.key === 'Enter') $('name').blur(); };
$('link').onfocus = e => e.target.select();

/* ---------- the back of the page ---------- */

let flipped = false, turning = false, game = null, gameLoad = null, toolWas = PEN;
const loadGame = () => gameLoad ||= import('./game.js').then(m => {
  game = m.setup({
    link, nameOf, store, toast, invite: openSheet, seconds: api.seconds,
    colour: () => set.color[0], fingerDraws, flipped: () => flipped,
    sawPencil: () => { if (!pencil) { pencil = true; store.set('pencil', true); showFinger(); } },
    rival: () => { const ps = [...link.peers.values()]; return ps.find(p => p.back) || ps[0]; },
  });
  return game;
}).catch(e => { gameLoad = null; throw e; });
function tellSide(p) {
  const j = new TextEncoder().encode(JSON.stringify({ k: 'side', back: flipped })), m = new Uint8Array(2 + j.length);
  m[0] = GAME; m.set(j, 2); link.sure(m, p);
}
function onGame(p, m) {
  if (m[1] === 0) {
    const o = JSON.parse(new TextDecoder().decode(m.subarray(2)));
    if (o.k === 'side') {
      const came = o.back && !p.back;
      p.canPlay = true; p.back = !!o.back;
      if (came && !flipped) toast(`${nameOf(p)} turned the page over to play`, () => turn(true), 'Join');
      $('flip').classList.toggle('call', !flipped && [...link.peers.values()].some(q => q.back));
      return game?.refresh();
    }
  }
  game?.onMessage(p, m);
}
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const swing = (el, from, to, ease) => calm.matches ? null : Promise.race([
  el.animate([{ transform: `perspective(1600px) rotateY(${from}deg)` }, { transform: `perspective(1600px) rotateY(${to}deg)` }], { duration: 230, easing: ease, fill: 'both' }).finished,
  new Promise(r => setTimeout(r, 500)),
]);
async function turn(over) {
  if (turning || over === flipped) return;
  turning = true;
  try {
    if (over) { try { await loadGame(); } catch { return toast('The game could not load. Check your connection.'); } }
    if (stroke) end();
    closeMenu(); ring(null);
    const a = over ? $('front') : $('back'), b = over ? $('back') : $('front'), dir = over ? 1 : -1;
    if (over) {                                                // your drawing shows faintly through the paper
      const g = $('ghost'), i = $('ink');
      g.width = i.width / 4; g.height = i.height / 4;
      g.getContext('2d').drawImage(i, 0, 0, g.width, g.height);
      toolWas = set.tool; pick(PEN);
    } else game.close();
    flipped = over;
    for (const p of link.peers.values()) tellSide(p);
    document.body.classList.add('turning');
    await swing(a, 0, 90 * dir, 'ease-in');
    $('front').classList.toggle('away', over); $('back').hidden = !over; $('turn').hidden = !over;
    document.body.classList.toggle('flipped', over);
    if (!over) pick(toolWas);
    $('flip').classList.remove('call');
    await swing(b, -90 * dir, 0, 'ease-out');
    for (const el of [a, b]) for (const an of el.getAnimations()) an.cancel();
    document.body.classList.remove('turning');
    game.refresh();
  } finally { turning = false; }
}
$('flip').onclick = () => turn(true);
$('turn').onclick = () => turn(false);

/* ---------- coming and going ---------- */

let awake;
async function stayAwake() {
  if (!link.peers.size || document.hidden || (awake && !awake.released)) return;
  try { awake = await navigator.wakeLock?.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (stroke) end(); touches.clear(); pinch = tap = null; saveNow(); }
  else { link.wake(); stayAwake(); }
});
addEventListener('pagehide', () => { saveNow(); link.leave(); });
addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
addEventListener('online', () => link.wake());
addEventListener('offline', showStatus);

const api = {};                                                // looked at by test/two-ipads.html
if (NS) { window.samePage = Object.assign(api, { board, link, view, undos, set, showTools, turn }); Object.defineProperty(api, 'game', { get: () => game }); }

// Undo keeps working after a reload: remember which strokes on this page were drawn here.
const mine = store.get('mine:' + room, []);
store.set('mine:' + room, [...mine, me].slice(-60));
dbReady.then(() => {
  undos.unshift(...board.items.filter(it => !it.hidden && mine.includes(it.a)).map(it => it.key));
  showUndo();
 if (board.items.length && !link.peers.size) { const b = board.bounds(); if (b) fitAll(); } });
link.start();
showStatus(); showUndo();
if (firstTime) openSheet();
