// The connection between people on the same page.
//
// Fast path:   a direct WebRTC link between the devices. Pen movement goes over an
//              unordered, no-retransmit channel, so one lost packet never holds up the next.
// Backup path: if a network blocks direct links, the same messages travel through two
//              public MQTT brokers at once and the first copy to arrive wins.
// The brokers are also what lets two devices find each other. Everything sent through them
// is AES-GCM encrypted with a key made from the part of the link after '#', which browsers
// never send to any server.

const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];

const HELLO = 1, SIGNAL = 2, DATA = 3, BYE = 4;      // through the brokers
const PING = 250, PONG = 251, LEAVE = 252;           // first byte of link-level messages

const te = new TextEncoder(), td = new TextDecoder();
export const rnd32 = () => crypto.getRandomValues(new Uint32Array(1))[0] || 1;

/* ---------- a very small MQTT 3.1.1 client (QoS 0) ---------- */

const mstr = s => { const b = te.encode(s); return [b.length >> 8, b.length & 255, ...b]; };

function packet(head, ...parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const size = [];
  let n = len;
  do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; size.push(d); } while (n);
  const out = new Uint8Array(1 + size.length + len);
  out[0] = head; out.set(size, 1);
  let o = 1 + size.length;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

class Broker {
  constructor(url, topic, onData, onState) {
    Object.assign(this, { url, topic, onData, onState, up: false, tries: 0, ws: null });
    this.name = mstr(topic);
    this.open();
  }
  open() {
    clearTimeout(this.retry); clearTimeout(this.wait);
    let ws;
    try { ws = new WebSocket(this.url, 'mqtt'); } catch { return this.drop(); }
    this.ws = ws; this.buf = null; this.heard = Date.now();
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(packet(0x10, mstr('MQTT'), [4, 2, 0, 60], mstr('sp' + rnd32().toString(36) + rnd32().toString(36))));
    ws.onmessage = e => { if (ws === this.ws) this.feed(new Uint8Array(e.data)); };
    ws.onclose = () => { if (ws === this.ws) this.drop(); };
    this.wait = setTimeout(() => { if (ws === this.ws && !this.up) this.drop(); }, 9000);
  }
  drop() {
    const ws = this.ws;
    this.ws = null;
    clearInterval(this.beat); clearTimeout(this.wait); clearTimeout(this.retry);
    if (ws) try { ws.close(); } catch {}
    if (this.up) { this.up = false; this.onState(this); }
    this.retry = setTimeout(() => this.open(), Math.min(500 * 2 ** this.tries++, 15000));
  }
  feed(b) {
    this.heard = Date.now();
    if (this.buf) { const j = new Uint8Array(this.buf.length + b.length); j.set(this.buf); j.set(b, this.buf.length); b = j; }
    let o = 0;
    while (b.length - o >= 2) {
      let len = 0, mul = 1, k = o + 1, d;
      do { if (k >= b.length) { this.buf = b.slice(o); return; } d = b[k++]; len += (d & 127) * mul; mul *= 128; } while (d & 128);
      if (k + len > b.length) break;
      this.handle(b[o] >> 4, b.subarray(k, k + len));
      o = k + len;
    }
    this.buf = o < b.length ? b.slice(o) : null;
  }
  handle(type, body) {
    if (type === 2) {                                       // connected: subscribe
      if (body[1]) return this.drop();
      this.ws.send(packet(0x82, [0, 1], this.name, [0]));
    } else if (type === 9) {                                // subscribed: ready
      this.up = true; this.tries = 0;
      clearTimeout(this.wait);
      this.beat = setInterval(() => this.check(12000), 25000);
      this.onState(this);
    } else if (type === 3) {
      const t = (body[0] << 8) | body[1];
      this.onData(body.slice(2 + t));
    }
  }
  check(ms) {
    if (!this.up) return;
    const ws = this.ws, asked = Date.now();
    try { ws.send(packet(0xC0)); } catch { return this.drop(); }
    setTimeout(() => { if (ws === this.ws && this.heard < asked) { this.tries = 0; this.drop(); } }, ms);
  }
  wake() {
    this.tries = 0;
    if (this.up) return this.check(2500);
    if (this.ws && Date.now() - this.heard < 4000) return;  // already on its way
    this.drop(); this.open();
  }
  send(payload) {
    if (this.up && this.ws.readyState === 1) this.ws.send(packet(0x30, this.name, payload));
  }
}

/* ---------- the link ---------- */

export class Link {
  // onPeer(peer, what)   what: 'new' | 'direct' | 'relay' | 'info' | 'gone' | 'rtt'
  // onMessage(peer, Uint8Array)
  constructor({ secret, info, onPeer, onMessage, onState, relayOnly }) {
    Object.assign(this, { secret, info, onPeer, onMessage, onState, relayOnly });
    this.me = rnd32();
    this.seq = 0;
    this.peers = new Map();
    this.seen = new Map();
    this.brokers = [];
    this.lastHello = 0;
    this.since = Date.now();
  }

  async start() {
    const hash = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(s)));
    const topic = 'samepage/1/' + [...(await hash('topic:' + this.secret)).subarray(0, 16)].map(x => x.toString(16).padStart(2, '0')).join('');
    this.key = await crypto.subtle.importKey('raw', await hash('key:' + this.secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
    const state = b => { this.onState?.(); if (b.up) this.hello(); };
    this.brokers = BROKERS.map(u => new Broker(u, topic, d => this.receive(d), state));
    setInterval(() => this.tick(), 1000);
  }

  get online() { return this.brokers.some(b => b.up) || [...this.peers.values()].some(p => p.direct); }

  // Coming back from the background: iPadOS will have frozen or killed the sockets.
  wake() {
    this.since = Date.now();
    for (const p of this.peers.values()) p.heard = Date.now();
    for (const b of this.brokers) b.wake();
    this.hello();
    this.pings();
  }

  leave() {
    const m = new Uint8Array([LEAVE]);
    for (const p of this.peers.values()) if (p.direct) try { p.sync.send(m); } catch {}
    this.post(BYE, 0);
  }

  setInfo(info) { this.info = info; this.hello(); }
  hello(to = 0) { if (!to) this.lastHello = Date.now(); this.post(HELLO, to, te.encode(JSON.stringify(this.info))); }

  /* --- broker side --- */

  async post(kind, to, body = new Uint8Array(0)) {
    if (!this.key) return;
    const m = new Uint8Array(13 + body.length), v = new DataView(m.buffer);
    v.setUint32(0, this.me); v.setUint32(4, to); v.setUint32(8, ++this.seq); m[12] = kind; m.set(body, 13);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, m));
    const out = new Uint8Array(12 + c.length);
    out.set(iv); out.set(c, 12);
    for (const b of this.brokers) b.send(out);
  }

  async receive(d) {
    if (d.length < 41) return;
    let m;
    try { m = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: d.subarray(0, 12) }, this.key, d.subarray(12))); } catch { return; }
    const v = new DataView(m.buffer), from = v.getUint32(0), to = v.getUint32(4), seq = v.getUint32(8), kind = m[12];
    if (from === this.me || (to && to !== this.me)) return;
    let s = this.seen.get(from);                            // both brokers deliver: keep the first
    if (!s) this.seen.set(from, s = new Set());
    if (s.has(seq)) return;
    s.add(seq);
    if (s.size > 4000) for (const q of s) { s.delete(q); if (s.size <= 2000) break; }

    if (kind === BYE) return this.remove(this.peers.get(from));
    const known = this.peers.has(from), p = this.ensure(from);
    p.heard = Date.now();
    const body = m.subarray(13);
    try {
      if (kind === HELLO) {
        const was = JSON.stringify(p.info);
        p.info = JSON.parse(td.decode(body));
        if (known && was !== JSON.stringify(p.info)) this.onPeer(p, 'info');
      } else if (kind === SIGNAL) {
        await this.signal(p, JSON.parse(td.decode(body)));
      } else if (kind === DATA) {
        for (let o = 0; o + 4 <= body.length;) {
          const n = new DataView(body.buffer, body.byteOffset + o).getUint32(0);
          this.deliver(p, body.slice(o + 4, o + 4 + n), false);
          o += 4 + n;
        }
      }
    } catch (e) { console.warn('same-page: bad message', e); }
    if (!known) { this.hello(from); this.onPeer(p, 'new'); this.connect(p); }
  }

  ensure(id) {
    let p = this.peers.get(id);
    if (!p) this.peers.set(id, p = { id, info: {}, direct: false, gen: 0, early: [], relayQ: [], sendQ: [], rtt: 0, heard: Date.now(), tries: 0 });
    return p;
  }
  remove(p) {
    if (!p || this.peers.get(p.id) !== p) return;
    this.peers.delete(p.id);
    clearTimeout(p.retry);
    this.close(p);
    this.onPeer(p, 'gone');
  }

  /* --- WebRTC side. The lower id always makes the offer. --- */

  connect(p) {
    if (this.relayOnly || !self.RTCPeerConnection || p.direct) return;
    this.me < p.id ? this.offer(p) : this.post(SIGNAL, p.id, te.encode('{"again":1}'));
  }
  close(p) {
    p.direct = false;
    const pc = p.pc;
    p.pc = p.live = p.sync = null;
    if (pc) { pc.onconnectionstatechange = pc.onicecandidate = null; pc.close(); }
  }
  build(p, gen) {
    this.close(p);
    p.gen = gen;
    const pc = p.pc = new RTCPeerConnection({ iceServers: ICE });
    const live = p.live = pc.createDataChannel('live', { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 });
    const sync = p.sync = pc.createDataChannel('sync', { negotiated: true, id: 1 });
    sync.bufferedAmountLowThreshold = 1 << 18;
    sync.onbufferedamountlow = () => this.pump(p);
    for (const ch of [live, sync]) {
      ch.binaryType = 'arraybuffer';
      ch.onmessage = e => { if (p.pc === pc) this.deliver(p, new Uint8Array(e.data), true); };
      ch.onopen = () => {
        if (p.pc !== pc || live.readyState !== 'open' || sync.readyState !== 'open') return;
        p.direct = true; p.tries = 0; p.rtt = 0; p.heardDirect = p.heard = Date.now();
        clearTimeout(p.retry);
        p.sendQ.push(...p.relayQ.splice(0));
        this.pump(p); this.ping(p);
        this.onPeer(p, 'direct');
      };
      ch.onclose = () => { if (p.pc === pc && p.direct) this.lost(p); };
    }
    pc.onicecandidate = e => { if (e.candidate) this.post(SIGNAL, p.id, te.encode(JSON.stringify({ g: gen, c: e.candidate }))); };
    pc.onconnectionstatechange = () => { if (p.pc === pc && pc.connectionState === 'failed') this.lost(p); };
    return pc;
  }
  async offer(p) {
    clearTimeout(p.retry);
    p.retry = setTimeout(() => { if (!p.direct && this.peers.get(p.id) === p) this.offer(p); }, Math.min(7000 * 1.6 ** p.tries++, 45000));
    const gen = Math.max(Date.now(), p.gen + 1), pc = this.build(p, gen);
    await pc.setLocalDescription(await pc.createOffer());
    if (p.pc === pc) this.post(SIGNAL, p.id, te.encode(JSON.stringify({ g: gen, d: pc.localDescription })));
  }
  async signal(p, m) {
    if (this.relayOnly || !self.RTCPeerConnection) return;
    if (m.again) { if (this.me < p.id && !p.direct && Date.now() - p.gen > 2000) this.offer(p); return; }
    if (m.d?.type === 'offer') {
      if (m.g <= p.gen) return;
      const pc = this.build(p, m.g);
      await pc.setRemoteDescription(m.d);
      await pc.setLocalDescription(await pc.createAnswer());
      if (p.pc === pc) this.post(SIGNAL, p.id, te.encode(JSON.stringify({ g: m.g, d: pc.localDescription })));
    } else if (m.d) {
      if (m.g !== p.gen || p.pc?.signalingState !== 'have-local-offer') return;
      await p.pc.setRemoteDescription(m.d);
    } else if (m.c) {
      if (m.g !== p.gen || !p.pc?.remoteDescription) { p.early.push(m); if (p.early.length > 60) p.early.shift(); return; }
      return p.pc.addIceCandidate(m.c).catch(() => {});
    }
    const early = p.early; p.early = [];
    for (const e of early) if (e.g === p.gen) p.pc?.addIceCandidate(e.c).catch(() => {});
  }
  lost(p) {
    this.close(p);
    p.rtt = 0;
    p.relayQ.push(...p.sendQ.splice(0));
    this.flushSoon();
    this.onPeer(p, 'relay');
    this.connect(p);
  }

  /* --- sending --- */

  // Pen movement: newest matters, a lost one is covered by the next.
  live(m) {
    for (const p of this.peers.values()) {
      if (p.direct) { if (p.live.bufferedAmount < 32768) try { p.live.send(m); } catch {} }
      else { p.relayQ.push(m); this.flushSoon(); }
    }
  }
  // Finished strokes, undo, sync: must arrive.
  sure(m, only) {
    for (const p of only ? [only] : this.peers.values()) {
      if (p.direct) { p.sendQ.push(m); this.pump(p); }
      else { p.relayQ.push(m); this.flushSoon(); }
    }
  }
  pump(p) {
    while (p.direct && p.sendQ.length && p.sync.bufferedAmount < 1 << 20) {
      try { p.sync.send(p.sendQ[0]); } catch { return; }
      p.sendQ.shift();
    }
  }
  flushSoon() { this.flushT ||= setTimeout(() => { this.flushT = 0; this.flush(); }, 35); }
  flush() {
    for (const p of this.peers.values()) {
      while (p.relayQ.length && !p.direct) {
        let n = 0, k = 0;
        while (k < p.relayQ.length && (!k || n + p.relayQ[k].length < 60000)) n += 4 + p.relayQ[k++].length;
        const f = new Uint8Array(n), v = new DataView(f.buffer);
        let o = 0;
        for (const m of p.relayQ.splice(0, k)) { v.setUint32(o, m.length); f.set(m, o + 4); o += 4 + m.length; }
        this.post(DATA, p.id, f);
      }
    }
  }

  /* --- receiving, and noticing when a link has gone quiet --- */

  deliver(p, m, direct) {
    p.heard = Date.now();
    if (direct) p.heardDirect = p.heard;
    if (m[0] === PING) {
      const r = m.slice(); r[0] = PONG;
      if (direct && p.direct) try { p.live.send(r); } catch {}
      if (!direct) { p.relayQ.push(r); this.flushSoon(); }
    } else if (m[0] === PONG) {
      const ms = performance.now() - new DataView(m.buffer, m.byteOffset).getFloat64(1);
      if (direct === p.direct) { p.rtt = p.rtt ? p.rtt * .7 + ms * .3 : ms; this.onPeer(p, 'rtt'); }
    } else if (m[0] === LEAVE) this.remove(p);
    else this.onMessage(p, m);
  }
  ping(p) {
    const m = new Uint8Array(9);
    m[0] = PING; new DataView(m.buffer).setFloat64(1, performance.now());
    if (p.direct) try { p.live.send(m); } catch {}
    else { p.relayQ.push(m); this.flushSoon(); }
  }
  pings() { for (const p of this.peers.values()) this.ping(p); }
  tick() {
    const now = Date.now();
    this.n = (this.n || 0) + 1;
    let relayed = false;
    for (const p of [...this.peers.values()]) {
      if (p.direct && now - p.heardDirect > 5000) this.lost(p);
      if (now - p.heard > 25000) { this.remove(p); continue; }
      if (p.direct || this.n % 4 === 0) this.ping(p);
      if (!p.direct) relayed = true;
    }
    const gap = !this.peers.size ? (now - this.since < 60000 ? 2000 : 6000) : relayed ? 8000 : 20000;
    if (now - this.lastHello >= gap) this.hello();
  }
}
