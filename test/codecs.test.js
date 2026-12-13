'use strict';
const test = require('node:test'); const assert = require('node:assert');
const c = require('../src/main/media/codecs'); const { SrtpContext, deriveKeys } = require('../src/main/media/srtp');
const { authorize } = require('../src/main/sip/digest');

function snr(name, freq, amp = 8000) {
  const k = c.create(name); const n = 16000; const x = Int16Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / 16000)); const y = new Int16Array(n);
  for (let i = 0; i < n; i += 320) y.set(k.decode(k.encode(x.subarray(i, i + 320))), i);
  let best = -99;
  for (let d = 0; d < 80; d++) { let s = 0, e = 0; for (let i = 4000; i < 12000; i++) { s += x[i] ** 2; e += (x[i] - y[i + d]) ** 2; } best = Math.max(best, 10 * Math.log10(s / e)); }
  return best;
}
test('G.711 known values', () => {
  assert.equal(c.ulawEncode(0), 0xff); assert.equal(c.ulawDecode(0x00), -32124); assert.equal(c.ulawDecode(0x80), 32124);
  assert.equal(c.alawEncode(0), 0xd5); assert.equal(c.alawDecode(0xd5), 8); assert.equal(c.alawDecode(0xaa), 32256);
  for (let i = 0; i < 256; i++) { assert.equal(c.alawEncode(c.alawDecode(i)), i); if (i !== 0x7f) assert.equal(c.ulawEncode(c.ulawDecode(i)), i); }
});
for (const [n, f, min] of [['PCMA', 1000, 30], ['PCMU', 1000, 30], ['G722', 1000, 30], ['G722', 6000, 12]]) test(`${n} ${f} Hz quality`, () => { const v = snr(n, f); assert.ok(v > min, `SNR ${v.toFixed(1)} dB`); });
test('SRTP key derivation (RFC 3711 B.3)', () => {
  const k = deriveKeys(Buffer.from('E1F97A0D3E018BE0D64FA32C06DE41390EC675AD498AFEEBB6960B3AABE6', 'hex'));
  assert.equal(k.cipher.toString('hex').toUpperCase(), 'C61E7A93744F39EE10734AFE3FF7A087');
  assert.equal(k.salt.toString('hex').toUpperCase(), '30CBBC08863D8C85D49DB34A9AE1');
  assert.equal(k.auth.toString('hex').toUpperCase(), 'CEBE321F6FF7716B6FD4AB49AF256A156D38BAA4');
});
test('SRTP roundtrip, tamper, replay, sequence rollover', () => {
  const key = Buffer.alloc(30, 7); const a = new SrtpContext(key); const b = new SrtpContext(key);
  for (let i = 65500; i < 65600; i++) {
    const p = Buffer.alloc(172, i & 255); p[0] = 0x80; p.writeUInt16BE(i & 0xffff, 2); p.writeUInt32BE(5, 8);
    const e = a.protect(p); const bad = Buffer.from(e); bad[20] ^= 1;
    assert.equal(b.unprotect(bad), null); assert.deepEqual(b.unprotect(e), p); assert.equal(b.unprotect(e), null);
  }
});
test('Digest (RFC 2617 example, RFC 7616 SHA-256)', () => {
  const v = authorize({ realm: 'testrealm@host.com', nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093', qop: 'auth,auth-int' }, { method: 'GET', uri: '/dir/index.html', username: 'Mufasa', password: 'Circle Of Life', cnonce: '0a4f113b' });
  assert.match(v, /response="6629fae49393a05397450978507c4ef1"/);
  const s = authorize({ realm: 'http-auth@example.org', nonce: '7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v', qop: 'auth', algorithm: 'SHA-256' }, { method: 'GET', uri: '/dir/index.html', username: 'Mufasa', password: 'Circle of Life', cnonce: 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ' });
  assert.match(s, /response="753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"/);
});
test('G.722 tables are self-consistent', () => {
  const { QMF, Q6, ILB, QM4, QM2, QM6 } = c.tables; assert.equal(QMF.length, 12);
  ILB.forEach((v, i) => assert.ok(Math.abs(v - 2048 * 2 ** (i / 32)) <= 1.5, `ILB ${i}`));
  for (let i = 1; i < 7; i++) assert.equal(QM4[i + 1], -QM4[i + 8]); assert.equal(QM2[0], -QM2[2]); assert.equal(QM2[1], -QM2[3]);
  for (let i = 4; i < 32; i++) assert.equal(QM6[i], -QM6[i + 28]);
  // each decision level lies between the two reconstruction values it separates
  const pos = QM6.slice(32, 62).reverse(); for (let i = 1; i < 30; i++) { const lo = pos[i - 1], hi = pos[i]; assert.ok(Q6[i] * 8 > lo && Q6[i] * 8 < hi, `Q6 ${i}: ${lo} < ${Q6[i] * 8} < ${hi}`); }
});
test('G.711 matches Python audioop for all 65536 samples', { skip: process.platform !== 'darwin' }, () => {
  const { execFileSync } = require('child_process'); const pcm = Buffer.alloc(131072); for (let i = 0; i < 65536; i++) pcm.writeInt16LE(i - 32768, i * 2);
  for (const [n, enc] of [['lin2ulaw', c.ulawEncode], ['lin2alaw', c.alawEncode]]) { const o = execFileSync('/usr/bin/python3', ['-W', 'ignore', '-c', `import sys,audioop;sys.stdout.buffer.write(audioop.${n}(sys.stdin.buffer.read(),2))`], { input: pcm }); let diff = 0, far = 0; for (let i = 0; i < 65536; i++) { if (o[i] !== enc(i - 32768)) { diff++; const d = n === 'lin2ulaw' ? c.ulawDecode : c.alawDecode; if (Math.abs(d(o[i]) - (i - 32768)) + 8 < Math.abs(d(enc(i - 32768)) - (i - 32768))) far++; } } assert.equal(far, 0, `${n}: ${diff} differ, ${far} worse`); }
});
