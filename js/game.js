// The game on the back of the page: "Are we on the same page?"
// Both get the same word, draw it in secret, then the two drawings land on top of each other.
import { Board, PEN, newItem, addPoint, packItem, readItem } from './board.js';
import { score } from './score.js';

export const GAME = 20;                                        // message type; older copies of the app ignore it
const $ = id => document.getElementById(id);
const SIDE = 1000;

const THINGS = ['a cat', 'a house', 'a fish', 'the sun', 'a tree', 'a bicycle', 'a cup of coffee', 'a snail', 'a boat', 'an umbrella', 'a cactus', 'a slice of pizza', 'a rocket', 'a mushroom', 'a pair of glasses', 'a birthday cake', 'an elephant', 'a guitar', 'a snowman', 'a banana', 'a whale', 'a key', 'a lighthouse', 'a dinosaur', 'an ice cream', 'a bird', 'a shoe', 'a robot', 'a flower', 'a clock', 'a ghost', 'a teapot', 'a volcano', 'an octopus', 'a crown', 'a sandwich', 'a hot air balloon', 'a spider', 'a castle', 'a carrot'];
const TWISTS = ['a cat that owns a boat', 'a very tired cloud', 'a tree on holiday', 'a fish in love', 'the moon having breakfast', 'a shy monster', 'a house for one ant', 'a dog who is the boss', 'an egg with big plans', 'a haunted sandwich', 'a snail in a hurry', 'a cactus that needs a hug', 'a bird that is afraid of heights', 'the last cookie', 'a potato at a party', 'a sock looking for its twin', 'a dragon with a cold', 'a very small king', 'a whale in a bathtub', 'a robot on a first date', 'an invisible dog', 'a ghost doing laundry', 'a banana in disguise', 'a penguin in the desert', 'a teapot full of stars'];
const FEELINGS = ['Monday', 'love', 'a good night’s sleep', 'being late', 'home', 'your best friend', 'summer', 'a secret', 'the future', 'luck', 'silence', 'music', 'being hungry', 'a dream you had', 'winning', 'the internet', 'growing up', 'rain on a window', 'your mood right now', 'the end'];
const VERDICT = [[85, 'You share a brain.'], [70, 'Suspiciously close.'], [55, 'Same idea, different hands.'], [35, 'Same planet, at least.'], [0, 'Two very different pages.']];
const verdict = n => VERDICT.find(([m]) => n >= m)[1];

export function setup(env) {                                   // env: link, nameOf, store, colour(), fingerDraws(), sawPencil(), rival(), seconds
  const { link } = env, back = $('back'), pad = $('pad'), padTop = $('padTop');
  let step = 'cover', G = null, card = null, cur = null, n = 0, locked = true, clock = 0, ends = 0, nag = 0;
  const seconds = env.seconds || 25;

  function show(s) { step = s; back.dataset.step = document.body.dataset.step = s; refresh(); }
  const say = (p, o) => { const j = new TextEncoder().encode(JSON.stringify(o)), m = new Uint8Array(2 + j.length); m[0] = GAME; m.set(j, 2); link.sure(m, p); };
  const other = () => G && link.peers.get(G.rival);
  const name = () => { const p = other() || env.rival(); return p ? env.nameOf(p) : 'your friend'; };

  function refresh() {
    const p = env.rival(), ready = !!p?.back;
    $('start').disabled = !ready;
    $('start').hidden = !p; $('callFriend').hidden = !!p;
    $('ready').textContent = !p ? 'You need a friend on this page to play.' : ready ? `${env.nameOf(p)} is ready.`
      : p.canPlay ? `Waiting for ${env.nameOf(p)} to turn the page over.` : `${env.nameOf(p)} needs to refresh their page once to get the game.`;
    if (step === 'draw' && G) {
      const R = G.rounds[G.r];
      $('mood').textContent = locked ? (R.n === null ? `${name()} is still drawing.` : 'Here it comes.') : R.n !== null ? `${name()} is finished.` : `${name()} is drawing too. No peeking.`;
    }
    if (G && step !== 'cover' && (!other() || other().back === false)) stop(other() ? `${name()} turned the page back.` : 'Your friend left the page.');
  }
  function stop(why) {
    clearInterval(clock); clearTimeout(nag); cur = null; locked = true; G = null;
    show('cover');
    if (why) env.toast(why);
  }

  /* --- rounds --- */

  function deal() {
    const p = env.rival();
    if (!p?.back) return;
    const seen = env.store.get('words', []);
    const take = (list, k) => { const l = list.filter(w => !seen.includes(w)), from = l.length >= k ? l : list.slice(), out = []; while (out.length < k) out.push(from.splice(Math.floor(Math.random() * from.length), 1)[0]); return out; };
    const words = [...take(THINGS, 2), ...take(TWISTS, 2), ...take(FEELINGS, 1)];
    const g = crypto.getRandomValues(new Uint32Array(1))[0];
    say(p, { k: 'start', g, words });
    begin(g, words, p.id);
  }
  function begin(g, words, rival) {
    env.store.set('words', [...env.store.get('words', []), ...words].slice(-60));
    G = { g, words, rival, r: 0, rounds: words.map(() => ({ mine: null, theirs: new Map(), n: null, result: null })) };
    round(0);
  }
  function round(r) {
    G.r = r; cur = null; locked = false;
    clearInterval(clock); clearTimeout(nag);
    $('word').textContent = G.words[r];
    $('count').textContent = `Word ${r + 1} of ${G.words.length}`;
    $('padUndo').disabled = true; $('padDone').disabled = false; pad.parentElement.classList.remove('locked');
    show('draw');
    if (card?.raf) cancelAnimationFrame(card.raf);
    card = new Board(pad, padTop); fit();
    ends = Date.now() + seconds * 1000;
    const tick = () => {
      const left = Math.max(0, ends - Date.now());
      $('left').textContent = Math.ceil(left / 1000);
      $('bar').style.transform = `scaleX(${left / (seconds * 1000)})`;
      $('timer').classList.toggle('soon', left < 6000);
      if (!left) { clearInterval(clock); if (!locked) hand(); }
    };
    tick(); clock = setInterval(tick, 100);
  }
  function fit() {
    if (!card || step !== 'draw') return;
    const w = pad.parentElement.clientWidth;
    if (!w) return;
    card.resize(w, w); card.view.s = w / SIDE; card.flush();
  }
  function hand() {                                            // my drawing is finished: send it
    if (locked || !G) return;
    if (cur) lift();
    locked = true;
    G.rounds[G.r].mine = card.visible();
    $('padUndo').disabled = $('padDone').disabled = true; pad.parentElement.classList.add('locked');
    send(G.r); refresh(); check();
  }
  function send(r) {
    const mine = G.rounds[r].mine, p = other();
    if (!mine || !p) return;
    for (const it of mine) {
      const b = packItem(it), m = new Uint8Array(7 + b.length), v = new DataView(m.buffer);
      m[0] = GAME; m[1] = 1; v.setUint32(2, G.g); m[6] = r; m.set(b, 7);
      link.sure(m, p);
    }
    say(p, { k: 'done', g: G.g, r, n: mine.length });
  }
  function check() {
    const R = G?.rounds[G.r];
    if (!R || step !== 'draw' || !R.mine || R.n === null) return;
    if (R.theirs.size < R.n) { clearTimeout(nag); nag = setTimeout(() => { const p = other(); if (p && G) { say(p, { k: 'again', g: G.g, r: G.r }); check(); } }, 2500); return; }
    clearInterval(clock); clearTimeout(nag);
    reveal(R);
  }

  function picture(canvas, items, px) {
    const b = new Board(canvas, document.createElement('canvas'));
    b.resize(px, px); b.view.s = px / SIDE;
    for (const it of items) b.add(it);
    b.flush();
  }
  function reveal(R) {
    const mine = R.mine, theirs = [...R.theirs.values()].sort((a, b) => a.t - b.t);
    R.result = link.me < G.rival ? score(mine, theirs) : score(theirs, mine);
    $('wordAgain').textContent = G.words[G.r];
    $('nameThem').textContent = name();
    for (const id of ['total', 'verdict']) $(id).textContent = '';
    for (const k of ['place', 'size', 'colour', 'shape']) { const li = $('why').querySelector(`[data-k=${k}]`); li.querySelector('i').style.transform = 'scaleX(0)'; li.querySelector('b').textContent = ''; }
    $('next').textContent = G.r + 1 < G.words.length ? 'Next word' : 'See how we did';
    const s = $('stack'), mark = G.g + '.' + G.r, here = () => G && step === 'show' && mark === G.g + '.' + G.r;
    s.className = 'apart';
    show('show');
    const px = s.clientWidth;
    picture($('mineArt'), mine, px); picture($('theirArt'), theirs, px);
    setTimeout(() => { if (here()) s.className = ''; }, 1500);
    setTimeout(() => {
      if (!here()) return;
      for (const k of ['place', 'size', 'colour', 'shape']) { const li = $('why').querySelector(`[data-k=${k}]`); li.querySelector('i').style.transform = `scaleX(${R.result[k] / 100})`; li.querySelector('b').textContent = R.result[k]; }
      const t0 = performance.now(), up = () => {
        if (!here()) return;
        const k = Math.min(1, (performance.now() - t0) / 900);
        $('total').textContent = Math.round(R.result.total * (1 - (1 - k) ** 3)) + '%';
        k < 1 ? setTimeout(up, 30) : ($('verdict').textContent = mine.length || theirs.length ? verdict(R.result.total) : 'Two blank cards. Technically a perfect match.');
      };
      up();
    }, 2300);
  }
  function next() {
    if (!G || step !== 'show') return;
    const r = G.r + 1, p = other();
    if (p) say(p, { k: 'next', g: G.g, r });
    go(r);
  }
  function go(r) { r < G.words.length ? round(r) : finale(); }
  function finale() {
    const all = G.rounds.map(R => R.result?.total ?? 0), sum = Math.round(all.reduce((a, b) => a + b, 0) / all.length);
    const was = env.store.get('best', 0);
    env.store.set('best', Math.max(sum, was));
    $('final').textContent = sum + '%';
    $('finalWord').textContent = verdict(sum) + (was && sum > was ? ' A new record.' : was ? ` Your record is ${Math.max(sum, was)}%.` : '');
    show('end');
    $('album').replaceChildren(...G.rounds.map((R, i) => {
      const f = document.createElement('figure'), d = document.createElement('div'), c = document.createElement('figcaption'), b = document.createElement('b');
      const x = document.createElement('canvas'), y = document.createElement('canvas');
      d.append(x, y); b.textContent = all[i] + '%'; c.append(b, ' ' + G.words[i]); f.append(d, c);
      picture(x, R.mine || [], 200); picture(y, R.theirs.values(), 200);
      return f;
    }));
  }

  /* --- messages from the other side --- */

  function onMessage(p, m) {
    if (m[1] === 1) {                                          // one stroke of their drawing
      const v = new DataView(m.buffer, m.byteOffset), R = G && v.getUint32(2) === G.g && p.id === G.rival && G.rounds[m[6]];
      if (!R || R.theirs.size > 1500) return;
      const it = readItem(m.slice(7));
      it.tool = PEN; it.hidden = false;
      R.theirs.set(it.key, it);
      return check();
    }
    const o = JSON.parse(new TextDecoder().decode(m.subarray(2)));
    if (o.k === 'start') {
      if (!env.flipped() || !Array.isArray(o.words) || !o.words.length || o.words.length > 9) return;
      // Both pressed Start at once: the higher number wins on both sides.
      if (G && step === 'draw' && G.r === 0 && !G.rounds[0].mine && G.g > o.g) return;
      return begin(o.g, o.words.map(w => String(w).slice(0, 60)), p.id);
    }
    if (!G || o.g !== G.g || p.id !== G.rival) return;
    if (o.k === 'done' && G.rounds[o.r]) { G.rounds[o.r].n = Math.min(1500, o.n | 0); refresh(); check(); }
    else if (o.k === 'again' && G.rounds[o.r]) send(o.r);
    else if (o.k === 'next' && o.r === G.r + 1 && step !== 'end') go(o.r);
  }

  /* --- drawing on the card --- */

  function add(events) {
    const box = padTop.getBoundingClientRect(), k = SIDE / box.width, { it } = cur;
    for (const e of events) {
      const x = Math.min(SIDE, Math.max(0, (e.clientX - box.left) * k)), y = Math.min(SIDE, Math.max(0, (e.clientY - box.top) * k)), i = it.x.length;
      if (i && Math.hypot(x - it.x[i - 1], y - it.y[i - 1]) < .8) continue;
      const raw = cur.type === 'pen' ? e.pressure : .5;
      cur.force = cur.force === null ? raw : cur.force * .62 + raw * .38;
      addPoint(it, x, y, Math.min(255, Math.round(cur.force * 255)));
    }
    card.flush();
  }
  function lift() {
    const { it } = cur;
    cur = null; card.add(it); card.flush();
    $('padUndo').disabled = false;
  }
  padTop.addEventListener('pointerdown', e => {
    e.preventDefault();
    if (locked || step !== 'draw') return;
    if (e.pointerType === 'pen') { env.sawPencil(); if (cur && cur.type !== 'pen') { card.cancel(cur.it.key); cur = null; } }
    else if (e.pointerType === 'touch' && !env.fingerDraws()) return;
    if (cur || e.button > 0) return;
    try { padTop.setPointerCapture(e.pointerId); } catch {}
    const it = newItem(link.me, ++n, n, PEN, parseInt(env.colour().slice(1), 16), 13);
    cur = { id: e.pointerId, type: e.pointerType, it, force: null };
    card.live.set(it.key, it);
    add([e]);
  });
  padTop.addEventListener('pointermove', e => { if (cur?.id === e.pointerId) { const c = e.getCoalescedEvents?.(); add(c?.length ? c : [e]); } });
  for (const t of ['pointerup', 'pointercancel']) padTop.addEventListener(t, e => { if (cur?.id === e.pointerId) lift(); });
  for (const t of ['touchstart', 'touchmove', 'touchend']) padTop.addEventListener(t, e => e.preventDefault(), { passive: false });

  $('padUndo').onclick = () => {
    const last = card?.visible().pop();
    if (!last || locked) return;
    card.hide(last.key, last.hv + 1, true); card.flush();
    $('padUndo').disabled = !card.visible().length;
  };
  $('padDone').onclick = hand;
  $('start').onclick = $('replay').onclick = deal;
  $('next').onclick = next;
  $('stack').onclick = () => $('stack').classList.toggle('apart');
  $('callFriend').onclick = env.invite;

  show('cover');
  return { onMessage, refresh, fit, close: () => stop(), get step() { return step; }, get G() { return G; } };
}
