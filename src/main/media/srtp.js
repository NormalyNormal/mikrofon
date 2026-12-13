'use strict';
// SRTP (RFC 3711): AES-128 counter mode with HMAC-SHA1 authentication.
const crypto = require('crypto');
const ctr = (key, iv, data) => crypto.createCipheriv('aes-128-ctr', key, iv).update(data);

function deriveKeys(master) {
  const key = master.subarray(0, 16); const salt = master.subarray(16, 30);
  const derive = (label, len) => { const iv = Buffer.alloc(16); salt.copy(iv); iv[7] ^= label; return ctr(key, iv, Buffer.alloc(len)); };
  return { cipher: derive(0, 16), auth: derive(1, 20), salt: derive(2, 14) };
}

/** Length of the RTP header including CSRCs and extension; -1 when invalid. */
function headerLength(p) {
  if (p.length < 12 || p[0] >> 6 !== 2) return -1;
  let n = 12 + (p[0] & 15) * 4;
  if (p[0] & 16) { if (p.length < n + 4) return -1; n += 4 + p.readUInt16BE(n + 2) * 4; }
  return n <= p.length ? n : -1;
}

class SrtpContext {
  constructor(master, tagLength = 10) { Object.assign(this, deriveKeys(master)); this.tagLength = tagLength; this.roc = 0; this.last = -1; this.ssrc = null; this.max = -1; this.window = 0n; }
  #crypt(ssrc, roc, seq, data) {
    const iv = Buffer.alloc(16); this.salt.copy(iv);
    for (let i = 0; i < 4; i++) { iv[4 + i] ^= (ssrc >>> (24 - 8 * i)) & 255; iv[8 + i] ^= (roc >>> (24 - 8 * i)) & 255; }
    iv[12] ^= seq >> 8; iv[13] ^= seq & 255;
    return ctr(this.cipher, iv, data);
  }
  #tag(packet, roc) {
    const r = Buffer.alloc(4); r.writeUInt32BE(roc);
    return crypto.createHmac('sha1', this.auth).update(packet).update(r).digest().subarray(0, this.tagLength);
  }
  protect(p) {
    const seq = p.readUInt16BE(2); if (this.last >= 0 && seq < this.last) this.roc = (this.roc + 1) >>> 0; this.last = seq;
    const h = headerLength(p); const enc = Buffer.concat([p.subarray(0, h), this.#crypt(p.readUInt32BE(8), this.roc, seq, p.subarray(h))]);
    return Buffer.concat([enc, this.#tag(enc, this.roc)]);
  }
  /** Returns the decrypted packet or null when authentication or replay checks fail. */
  unprotect(p) {
    const h = headerLength(p); const end = p.length - this.tagLength; if (h < 0 || end < h) return null;
    const seq = p.readUInt16BE(2); const ssrc = p.readUInt32BE(8); const fresh = this.ssrc !== ssrc;
    let roc = fresh ? 0 : this.roc;
    if (!fresh && this.last >= 0) { const d = seq - this.last; if (d < -32768) roc++; else if (d > 32768 && roc > 0) roc--; }
    const body = p.subarray(0, end);
    if (!crypto.timingSafeEqual(this.#tag(body, roc), p.subarray(end))) return null;
    const index = roc * 65536 + seq;
    if (fresh) { this.ssrc = ssrc; this.max = index; this.window = 1n; this.roc = roc; this.last = seq; } else if (index > this.max) {
      const s = index - this.max; this.window = s >= 64 ? 1n : ((this.window << BigInt(s)) | 1n) & 0xffffffffffffffffn; this.max = index; this.roc = roc; this.last = seq;
    } else {
      const bit = this.max - index; if (bit >= 64 || (this.window >> BigInt(bit)) & 1n) return null; this.window |= 1n << BigInt(bit);
    }
    return Buffer.concat([p.subarray(0, h), this.#crypt(ssrc, roc, seq, p.subarray(h, end))]);
  }
}
module.exports = { SrtpContext, deriveKeys, headerLength };
