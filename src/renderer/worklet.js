// Capture: 20 ms frames of 16-bit mono at 16 kHz. Playback: adaptive jitter buffer.
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(320); this.n = 0; }
  process([input]) {
    const x = input[0]; if (!x) return true;
    for (let i = 0; i < x.length; i++) { const v = Math.max(-1, Math.min(1, x[i])); this.buf[this.n++] = v * 32767; if (this.n === 320) { this.port.postMessage(this.buf.buffer, [this.buf.buffer]); this.buf = new Int16Array(320); this.n = 0; } }
    return true;
  }
}
class Playback extends AudioWorkletProcessor {
  constructor() {
    super(); this.q = []; this.off = 0; this.size = 0; this.target = 960; this.playing = false; this.last = 0; this.calm = 0;
    this.port.onmessage = ({ data }) => { if (!data) { this.q = []; this.size = 0; this.off = 0; this.playing = false; return; } const p = new Int16Array(data); this.q.push(p); this.size += p.length; while (this.size > this.target + 2400 && this.q.length > 1) { this.size -= this.q[0].length - this.off; this.q.shift(); this.off = 0; } };
  }
  process(_i, [output]) {
    const out = output[0]; if (!this.playing && this.size >= this.target) this.playing = true;
    for (let i = 0; i < out.length; i++) {
      if (this.playing && this.size > 0) { this.last = this.q[0][this.off++] / 32768; this.size--; if (this.off === this.q[0].length) { this.q.shift(); this.off = 0; } } else { if (this.playing) { this.playing = false; this.target = Math.min(3200, this.target + 320); this.calm = 0; } this.last *= 0.97; }
      out[i] = this.last;
    }
    if (++this.calm > 3750 && this.target > 960) { this.target -= 320; this.calm = 0; } // shrink again after 30 s without gaps
    for (let c = 1; c < output.length; c++) output[c].set(out); return true;
  }
}
registerProcessor('capture', Capture); registerProcessor('playback', Playback);
