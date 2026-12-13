'use strict';
// Records a call to a 16 kHz stereo WAV: microphone on the left, remote party on the right.
const fs = require('fs'); const path = require('path');
class Recorder {
  constructor(call, dir) {
    fs.mkdirSync(dir, { recursive: true }); const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    this.file = path.join(dir, `${stamp} ${call.number.replace(/[^\w+.-]/g, '_').slice(0, 60)}.wav`); this.fd = fs.openSync(this.file, 'w'); this.bytes = 0; this.remote = []; fs.writeSync(this.fd, this.#header());
    this.onPcm = (p) => { this.remote.push(p); if (this.remote.length > 25) this.remote.shift(); };
    this.onSent = (mic) => { const r = this.remote.shift(); const b = Buffer.alloc(mic.length * 4); for (let i = 0; i < mic.length; i++) { b.writeInt16LE(mic[i], i * 4); b.writeInt16LE(r ? r[i] || 0 : 0, i * 4 + 2); } fs.writeSync(this.fd, b); this.bytes += b.length; };
    this.call = call; call.on('pcm', this.onPcm); call.on('sent', this.onSent);
  }
  #header() { const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + this.bytes, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(64000, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(this.bytes, 40); return h; }
  stop() { if (this.fd == null) return; this.call.off('pcm', this.onPcm); this.call.off('sent', this.onSent); fs.writeSync(this.fd, this.#header(), 0, 44, 0); fs.closeSync(this.fd); this.fd = null; if (!this.bytes) fs.unlinkSync(this.file); }
}
module.exports = { Recorder };
