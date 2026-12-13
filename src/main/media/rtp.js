'use strict';
// One RTP audio stream: packetisation, reordering, DTMF, symmetric NAT latching, optional SRTP.
const dgram = require('dgram'); const net = require('net'); const crypto = require('crypto'); const dns = require('dns').promises;
const { EventEmitter } = require('events');
const codecs = require('./codecs'); const { SrtpContext, headerLength } = require('./srtp'); const { SUITES } = require('../sip/sdp');

const FRAME = 320; // samples at 16 kHz
const TICKS = 160; // RTP clock units per 20 ms (8 kHz clock for all supported codecs)
const DIGITS = '0123456789*#ABCD';
const TONES = { 1: [697, 1209], 2: [697, 1336], 3: [697, 1477], A: [697, 1633], 4: [770, 1209], 5: [770, 1336], 6: [770, 1477], B: [770, 1633], 7: [852, 1209], 8: [852, 1336], 9: [852, 1477], C: [852, 1633], '*': [941, 1209], 0: [941, 1336], '#': [941, 1477], D: [941, 1633] };

class RtpSession extends EventEmitter {
  constructor() {
    super();
    this.seq = crypto.randomInt(0, 32768); this.ts = crypto.randomInt(0, 2 ** 31); this.ssrc = crypto.randomInt(1, 2 ** 32 - 1);
    this.remote = null; this.codec = null; this.canSend = false; this.canReceive = false; this.mark = true;
    this.lastFrame = 0; this.dtmfQueue = []; this.tone = null; this.gap = 0; this.pending = new Map(); this.expected = -1;
    this.stats = { sent: 0, received: 0, lost: 0, rejected: 0, jitter: 0 };
  }

  async open(family = 4) {
    for (let i = 0; i < 40; i++) {
      const port = 16384 + crypto.randomInt(0, 8000) * 2;
      try {
        this.sock = await new Promise((resolve, reject) => {
          const s = dgram.createSocket(family === 6 ? 'udp6' : 'udp4'); s.once('error', reject);
          s.bind(port, () => { s.removeListener('error', reject); resolve(s); });
        });
        this.port = port; break;
      } catch (e) { if (i === 39) throw e; }
    }
    this.sock.on('error', () => {}); this.sock.on('message', (b, r) => this.#receive(b, r));
    // Keeps media flowing (and NAT open) whenever the microphone delivers nothing.
    this.timer = setInterval(() => { if (this.canSend && Date.now() - this.lastFrame > 120) this.#silence(); }, 20);
  }

  /** Ask a STUN server for the public address of this socket. Resolves null on failure. */
  async discover(server) {
    const [host, port] = server.replace(/^stun:/, '').split(':'); const id = crypto.randomBytes(12);
    const req = Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), id]);
    try {
      const { address } = await dns.lookup(host, { family: 4 });
      return await new Promise((resolve) => {
        let n = 0;
        const finish = (v) => { clearInterval(t); this.sock?.off('message', on); resolve(v); };
        const on = (b) => {
          if (b.length < 20 || b.readUInt16BE(0) !== 0x0101 || !b.subarray(8, 20).equals(id)) return;
          for (let o = 20; o + 4 <= b.length;) {
            const type = b.readUInt16BE(o); const len = b.readUInt16BE(o + 2);
            if (type === 0x0020 && len >= 8 && o + 12 <= b.length && b[o + 5] === 1) {
              const ip = [0, 1, 2, 3].map((i) => b[o + 8 + i] ^ req[4 + i]).join('.');
              return finish({ address: ip, port: b.readUInt16BE(o + 6) ^ 0x2112 });
            }
            o += 4 + len + ((4 - (len % 4)) % 4);
          }
        };
        const ask = () => { if (n++ >= 3 || !this.sock) finish(null); else this.sock.send(req, +port || 3478, address, () => {}); };
        const t = setInterval(ask, 400); this.sock.on('message', on); ask();
      });
    } catch { return null; }
  }

  configure({ address, port, codec, pts, dtmf, tx, rx, canSend, canReceive }) {
    if (!this.remote || this.remote.address !== address || this.remote.port !== port) { this.remote = { address, port }; this.latched = false; }
    if (!this.codec || this.codec.name !== codec.name) this.codec = { name: codec.name, impl: codecs.create(codec.name) };
    this.codec.pt = codec.pt; this.pts = new Map(pts.map((c) => [c.pt, c.name])); this.decoders = this.decoders || {}; this.dtmfPt = dtmf;
    const same = (a, b) => !!a === !!b && (!a || (a.suite === b.suite && a.key.equals(b.key)));
    if (!same(this.txKey, tx)) { this.txKey = tx; this.tx = tx ? new SrtpContext(tx.key, SUITES[tx.suite]) : null; }
    if (!same(this.rxKey, rx)) { this.rxKey = rx; this.rx = rx ? new SrtpContext(rx.key, SUITES[rx.suite]) : null; }
    if (canSend && !this.canSend) this.mark = true;
    this.canSend = canSend; this.canReceive = canReceive;
  }

  #silence() { this.#frame(new Int16Array(FRAME)); }

  /** Send 20 ms of microphone audio. */
  sendFrame(pcm) { this.lastFrame = Date.now(); if (this.canSend && pcm.length === FRAME) this.#frame(pcm); }

  #frame(pcm) {
    this.ts = (this.ts + TICKS) >>> 0;
    if (!this.tone && this.gap > 0) this.gap--;
    else if (!this.tone && this.dtmfQueue.length) this.tone = { ...this.dtmfQueue.shift(), n: 0, ts: this.ts };
    if (this.tone) return this.#toneFrame();
    this.#packet(this.codec.pt, this.ts, this.codec.impl.encode(pcm), this.mark); this.mark = false;
    this.emit('sent', pcm);
  }

  #toneFrame() {
    const t = this.tone; const frames = 8; t.n++;
    if (t.inband) {
      const [a, b] = TONES[t.digit]; const pcm = new Int16Array(FRAME); const o = (t.n - 1) * FRAME;
      for (let i = 0; i < FRAME; i++) pcm[i] = 7000 * (Math.sin((2 * Math.PI * a * (o + i)) / 16000) + Math.sin((2 * Math.PI * b * (o + i)) / 16000));
      this.#packet(this.codec.pt, this.ts, this.codec.impl.encode(pcm), false);
      if (t.n >= frames) { this.tone = null; this.gap = 4; }
      return;
    }
    const p = Buffer.alloc(4); const end = t.n >= frames;
    p[0] = DIGITS.indexOf(t.digit); p[1] = (end ? 0x80 : 0) | 10; p.writeUInt16BE(t.n * TICKS, 2);
    for (let i = 0; i < (end ? 3 : 1); i++) this.#packet(this.dtmfPt, t.ts, p, t.n === 1); // the end packet is sent three times
    if (end) { this.tone = null; this.gap = 4; this.mark = true; }
  }

  dtmf(digit, inband) {
    const d = digit.toUpperCase(); if (!TONES[d]) return false;
    if (!inband && this.dtmfPt == null) return false;
    this.dtmfQueue.push({ digit: d, inband }); return true;
  }

  #packet(pt, ts, payload, marker) {
    const h = Buffer.alloc(12); h[0] = 0x80; h[1] = (marker ? 0x80 : 0) | pt; h.writeUInt16BE(this.seq, 2); h.writeUInt32BE(ts, 4); h.writeUInt32BE(this.ssrc, 8);
    this.seq = (this.seq + 1) & 0xffff; let p = Buffer.concat([h, payload]); if (this.tx) p = this.tx.protect(p);
    if (!this.sock || !this.remote || !net.isIP(this.remote.address) || this.remote.address === '0.0.0.0') return;
    this.stats.sent++; this.sock.send(p, this.remote.port, this.remote.address, () => {});
  }

  #receive(buf, from) {
    if (buf.length < 12 || buf[0] >> 6 !== 2 || !this.pts) return;
    const pt = buf[1] & 127; if (!this.pts.has(pt) && pt !== this.dtmfPt) return;
    // Once media is established only its source may feed this call.
    if (this.latched && (from.address !== this.remote.address || from.port !== this.remote.port) && !this.rx) { this.stats.rejected++; return; }
    if (this.rx) { buf = this.rx.unprotect(buf); if (!buf) { this.stats.rejected++; return; } }
    const h = headerLength(buf); if (h < 0) return;
    if (!this.latched || this.rx) { this.remote = { address: from.address, port: from.port }; this.latched = true; }
    let end = buf.length; if (buf[0] & 32) end -= buf[end - 1]; if (end <= h) return;
    this.stats.received++; const ssrc = buf.readUInt32BE(8); const seq = buf.readUInt16BE(2);
    const transit = (Date.now() * 8 - buf.readUInt32BE(4)) | 0; if (this.transit !== undefined && this.rxSsrc === ssrc) { const d = Math.abs((transit - this.transit) | 0); if (d < 8000) this.stats.jitter += (d / 8 - this.stats.jitter) / 16; } this.transit = transit;
    if (this.rxSsrc !== ssrc) { this.rxSsrc = ssrc; this.expected = seq; this.pending.clear(); clearTimeout(this.gapTimer); this.gapTimer = null; }
    const ahead = (seq - this.expected) & 0xffff;
    if (ahead >= 0x8000) { if (0x10000 - ahead < 500) return; this.expected = seq; this.pending.clear(); } else if (ahead > 500) { this.expected = seq; this.pending.clear(); }
    this.pending.set(seq, { pt, data: buf.subarray(h, end) });
    this.#drain();
    if (this.pending.size > 3) this.#skip(); else if (this.pending.size && !this.gapTimer) this.gapTimer = setTimeout(() => this.#skip(), 60);
  }

  #drain() {
    let p;
    while ((p = this.pending.get(this.expected))) { this.pending.delete(this.expected); this.expected = (this.expected + 1) & 0xffff; this.#play(p); }
    if (!this.pending.size) { clearTimeout(this.gapTimer); this.gapTimer = null; }
  }

  /** Give up on a missing packet: conceal it briefly and carry on. */
  #skip() {
    clearTimeout(this.gapTimer); this.gapTimer = null; if (!this.pending.size) return;
    let n = 0; while (!this.pending.has(this.expected)) { this.expected = (this.expected + 1) & 0xffff; this.stats.lost++; if (n++ < 3 && this.lastPcm) this.#out(this.lastPcm.map((v) => v * 0.5)); }
    this.#drain();
  }

  #play({ pt, data }) {
    if (pt === this.dtmfPt && !this.pts.has(pt)) { const k = data.length >= 4 && data[1] & 0x80 ? `${data[0]}` : null; if (k) this.emit('dtmf', DIGITS[data[0]]); return; }
    const name = this.pts.get(pt); const dec = (this.decoders[name] = this.decoders[name] || codecs.create(name));
    this.#out(dec.decode(data));
  }
  #out(pcm) { this.lastPcm = pcm; if (this.canReceive) this.emit('pcm', pcm); }

  close() { clearInterval(this.timer); clearTimeout(this.gapTimer); const s = this.sock; this.sock = null; this.canSend = false; try { s?.close(); } catch { /* closed */ } }
}
module.exports = { RtpSession, FRAME, TONES };
