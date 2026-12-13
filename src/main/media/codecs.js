'use strict';
// G.711 and G.722 codecs. PCM on the API side is always 16 kHz, 320 samples per 20 ms frame.

const clip = (v) => (v > 32767 ? 32767 : v < -32768 ? -32768 : v);

// --- G.711 ---
function ulawDecode(u) { u = ~u & 0xff; const t = (((u & 15) << 3) + 132) << ((u >> 4) & 7); return u & 128 ? 132 - t : t - 132; }
function ulawEncode(s) {
  const sign = s < 0 ? 128 : 0; s = Math.min(Math.abs(s), 32635) + 132;
  let e = 7; for (let m = 0x4000; e > 0 && !(s & m); m >>= 1) e--;
  return ~(sign | (e << 4) | ((s >> (e + 3)) & 15)) & 0xff;
}
function alawDecode(a) {
  a ^= 0x55; const e = (a >> 4) & 7; let t = (a & 15) << 4;
  t = e === 0 ? t + 8 : (t + 264) << (e - 1);
  return a & 128 ? t : -t;
}
function alawEncode(s) {
  let sign = 0x80; s >>= 3; if (s < 0) { sign = 0; s = -s - 1; }
  let e = 0; for (let v = s >> 5; v && e < 7; v >>= 1) e++;
  const m = e < 2 ? (s >> 1) & 15 : (s >> e) & 15;
  return (sign | (e << 4) | m) ^ 0x55;
}

// --- 16 kHz <-> 8 kHz ---
const TAPS = (() => {
  const n = 47, fc = 0.225, h = []; let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = i - (n - 1) / 2;
    h[i] = (x ? Math.sin(2 * Math.PI * fc * x) / (Math.PI * x) : 2 * fc) * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1))); sum += h[i];
  }
  return Float64Array.from(h, (v) => v / sum);
})();
class Fir {
  constructor() { this.hist = new Float64Array(TAPS.length - 1); }
  run(input) {
    const k = TAPS.length - 1; const buf = new Float64Array(k + input.length); buf.set(this.hist); buf.set(input, k);
    const out = new Float64Array(input.length);
    for (let i = 0; i < input.length; i++) { let a = 0; for (let j = 0; j <= k; j++) a += TAPS[j] * buf[i + k - j]; out[i] = a; }
    this.hist = buf.slice(input.length); return out;
  }
}

class G711 {
  constructor(enc, dec) { this.enc = enc; this.dec = dec; this.down = new Fir(); this.up = new Fir(); }
  encode(pcm) {
    const f = this.down.run(pcm); const out = Buffer.alloc(pcm.length >> 1);
    for (let i = 0; i < out.length; i++) out[i] = this.enc(clip(Math.round(f[i * 2])));
    return out;
  }
  decode(data) {
    const x = new Float64Array(data.length * 2); for (let i = 0; i < data.length; i++) x[i * 2] = this.dec(data[i]) * 2;
    return Int16Array.from(this.up.run(x), (v) => clip(Math.round(v)));
  }
}

// --- G.722 (64 kbit/s), ITU-T sub-band ADPCM ---
const QMF = [3, -11, 12, 32, -210, 951, 3876, -805, 362, -156, 53, -11];
const Q6 = [0, 35, 72, 110, 150, 190, 233, 276, 323, 370, 422, 473, 530, 587, 650, 714, 786, 858, 940, 1023, 1121, 1219, 1339, 1458, 1612, 1765, 1980, 2195, 2557, 2919, 0, 0];
const ILN = [0, 63, 62, 31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 0];
const ILP = [0, 61, 60, 59, 58, 57, 56, 55, 54, 53, 52, 51, 50, 49, 48, 47, 46, 45, 44, 43, 42, 41, 40, 39, 38, 37, 36, 35, 34, 33, 32, 0];
const WL = [-60, -30, 58, 172, 334, 538, 1198, 3042];
const RL42 = [0, 7, 6, 5, 4, 3, 2, 1, 7, 6, 5, 4, 3, 2, 1, 0];
const ILB = [2048, 2093, 2139, 2186, 2233, 2282, 2332, 2383, 2435, 2489, 2543, 2599, 2656, 2714, 2774, 2834, 2896, 2960, 3025, 3091, 3158, 3228, 3298, 3371, 3444, 3520, 3597, 3676, 3756, 3838, 3922, 4008];
const QM4 = [0, -20456, -12896, -8968, -6288, -4240, -2584, -1200, 20456, 12896, 8968, 6288, 4240, 2584, 1200, 0];
const QM2 = [-7408, -1616, 7408, 1616];
const QM6 = [-136, -136, -136, -136, -24808, -21904, -19008, -16704, -14984, -13512, -12280, -11192, -10232, -9360, -8576, -7856, -7192, -6576, -6000, -5456, -4944, -4464, -4008, -3576, -3168, -2776, -2400, -2032, -1688, -1360, -1040, -728, 24808, 21904, 19008, 16704, 14984, 13512, 12280, 11192, 10232, 9360, 8576, 7856, 7192, 6576, 6000, 5456, 4944, 4464, 4008, 3576, 3168, 2776, 2400, 2032, 1688, 1360, 1040, 728, 432, 136, -432, -136];
const IHN = [0, 1, 0]; const IHP = [0, 3, 2]; const WH = [0, -214, 798]; const RH2 = [2, 1, 2, 1];

class Band {
  constructor(det) { this.s = 0; this.sp = 0; this.sz = 0; this.nb = 0; this.det = det; this.r = [0, 0, 0]; this.p = [0, 0, 0]; this.a = [0, 0, 0]; this.b = new Array(7).fill(0); this.d = new Array(7).fill(0); }
  scale(w, max, base) {
    this.nb = Math.min(max, Math.max(0, ((this.nb * 127) >> 7) + w));
    const i = (this.nb >> 6) & 31; const sh = base - (this.nb >> 11);
    this.det = (sh < 0 ? ILB[i] << -sh : ILB[i] >> sh) << 2;
  }
  update(d) {
    const { r, p, a, b, d: D } = this;
    D[0] = d; r[0] = clip(this.s + d); p[0] = clip(this.sz + d);
    const s0 = p[0] >> 15, s1 = p[1] >> 15, s2 = p[2] >> 15;
    const w1 = clip(a[1] << 2); let w2 = s0 === s1 ? -w1 : w1; if (w2 > 32767) w2 = 32767;
    let a2 = (w2 >> 7) + (s0 === s2 ? 128 : -128) + ((a[2] * 32512) >> 15); a2 = Math.max(-12288, Math.min(12288, a2));
    let a1 = clip((s0 === s1 ? 192 : -192) + ((a[1] * 32640) >> 15)); const lim = clip(15360 - a2); a1 = Math.max(-lim, Math.min(lim, a1));
    const step = d === 0 ? 0 : 128; const sd = d >> 15;
    for (let i = 1; i < 7; i++) b[i] = clip(((D[i] >> 15) === sd ? step : -step) + ((b[i] * 32640) >> 15));
    for (let i = 6; i > 0; i--) D[i] = D[i - 1];
    r[2] = r[1]; r[1] = r[0]; p[2] = p[1]; p[1] = p[0]; a[1] = a1; a[2] = a2;
    this.sp = clip(((a1 * clip(r[1] * 2)) >> 15) + ((a2 * clip(r[2] * 2)) >> 15));
    let sz = 0; for (let i = 6; i > 0; i--) sz += (b[i] * clip(D[i] * 2)) >> 15;
    this.sz = clip(sz); this.s = clip(this.sp + this.sz);
  }
  low(ril) { const d = (this.det * QM4[ril]) >> 15; this.scale(WL[RL42[ril]], 18432, 8); this.update(d); }
  high(ih) { const d = (this.det * QM2[ih]) >> 15; this.scale(WH[RH2[ih]], 22528, 10); this.update(d); return d; }
}

class G722 {
  constructor() { this.el = new Band(32); this.eh = new Band(8); this.dl = new Band(32); this.dh = new Band(8); this.ex = new Array(24).fill(0); this.dx = new Array(24).fill(0); }
  encode(pcm) {
    const { el, eh, ex: x } = this; const out = Buffer.alloc(pcm.length >> 1);
    for (let n = 0; n < out.length; n++) {
      x.copyWithin(0, 2); x[22] = pcm[2 * n]; x[23] = pcm[2 * n + 1];
      let odd = 0, even = 0; for (let i = 0; i < 12; i++) { odd += x[2 * i] * QMF[i]; even += x[2 * i + 1] * QMF[11 - i]; }
      const xl = (even + odd) >> 14, xh = (even - odd) >> 14;
      const e = clip(xl - el.s); const w = e >= 0 ? e : -(e + 1);
      let i = 1; while (i < 30 && w >= (Q6[i] * el.det) >> 12) i++;
      const il = e < 0 ? ILN[i] : ILP[i]; el.low(il >> 2);
      const g = clip(xh - eh.s); const m = (g >= 0 ? g : -(g + 1)) >= (564 * eh.det) >> 12 ? 2 : 1;
      const ih = g < 0 ? IHN[m] : IHP[m]; eh.high(ih);
      out[n] = (ih << 6) | il;
    }
    return out;
  }
  decode(data) {
    const { dl, dh, dx: x } = this; const out = new Int16Array(data.length * 2); const lim = (v) => Math.max(-16384, Math.min(16383, v));
    for (let n = 0; n < data.length; n++) {
      const il = data[n] & 63; const rl = lim(dl.s + ((dl.det * QM6[il]) >> 15)); dl.low(il >> 2);
      const sh = dh.s; const rh = lim(dh.high(data[n] >> 6) + sh);
      x.copyWithin(0, 2); x[22] = rl + rh; x[23] = rl - rh;
      let a = 0, b = 0; for (let i = 0; i < 12; i++) { b += x[2 * i] * QMF[i]; a += x[2 * i + 1] * QMF[11 - i]; }
      out[2 * n] = clip(a >> 11); out[2 * n + 1] = clip(b >> 11);
    }
    return out;
  }
}

const create = (name) => {
  if (name === 'G722') return new G722();
  if (name === 'PCMA') return new G711(alawEncode, alawDecode);
  if (name === 'PCMU') return new G711(ulawEncode, ulawDecode);
  throw new Error(`Unknown codec ${name}`);
};
module.exports = { create, tables: { QMF, Q6, ILB, QM4, QM2, QM6 }, ulawEncode, ulawDecode, alawEncode, alawDecode, clip };
