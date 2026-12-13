'use strict';
const test = require('node:test'); const assert = require('node:assert'); const { execFileSync } = require('child_process'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { createServer } = require('./server'); const { UserAgent } = require('../src/main/sip/ua');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 8000) { const t = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await wait(10); } }
const users = { alice: 'pw-a', bob: 'pw-b', carol: 'pw-c' };
async function agent(srv, username, extra = {}) {
  const ua = new UserAgent({ username, domain: `127.0.0.1:${srv.port}`, password: users[username], ...extra }); ua.warnings = []; ua.on('warn', (e) => ua.warnings.push(e)); ua.start();
  await until(() => ['registered', 'error'].includes(ua.status.state), `register ${username}`); return ua;
}
/** Feed a tone as the microphone and measure the level received on the other side. */
function feed(call, freq) { let n = 0; const t = setInterval(() => { call.sendMic(Int16Array.from({ length: 320 }, () => 8000 * Math.sin((2 * Math.PI * freq * n++) / 16000))); }, 20); call.on('end', () => clearInterval(t)); call.heard = []; call.on('pcm', (p) => call.heard.push(p)); }
function level(call, freq) { const x = call.heard.slice(-15).flatMap((p) => [...p]); let a = 0, b = 0; x.forEach((v, i) => { a += v * Math.sin((2 * Math.PI * freq * i) / 16000); b += v * Math.cos((2 * Math.PI * freq * i) / 16000); }); return x.length ? (2 * Math.hypot(a, b)) / x.length : 0; }
async function connect(a, b, to = 'bob') {
  let inc; b.once('newcall', (c) => { inc = c; }); const out = a.call(to); await until(() => inc, 'incoming'); await until(() => out.state === 'ringing', 'ringing'); await inc.answer();
  await until(() => out.state === 'connected', 'connected'); feed(out, 500); feed(inc, 900); return [out, inc];
}
async function audio(out, inc) { out.heard = []; inc.heard = []; await until(() => level(out, 900) > 5000 && level(inc, 500) > 5000, `two-way audio (${level(out, 900) | 0}, ${level(inc, 500) | 0})`); }
const pem = (() => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sip-')); execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${d}/k`, '-out', `${d}/c`, '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' }); const r = { key: fs.readFileSync(`${d}/k`), cert: fs.readFileSync(`${d}/c`) }; fs.rmSync(d, { recursive: true }); return r; })();

async function scenario(opts, uaOpts, body, uaB = uaOpts) { const srv = await createServer({ users, tlsOptions: pem, ...opts }); const x = typeof uaOpts === 'function' ? uaOpts(srv) : uaOpts; const y = typeof uaB === 'function' ? uaB(srv) : uaB; const a = await agent(srv, 'alice', x); const b = await agent(srv, 'bob', y); try { await body(a, b, srv); } finally { await Promise.all([a.stop(), b.stop()]); srv.close(); } }

for (const [name, o] of Object.entries({ UDP: {}, TCP: { transport: 'TCP' }, 'PCMA only': { codecs: ['PCMA'] }, 'PCMU only': { codecs: ['PCMU'] }, 'SRTP required': { srtp: 'required' }, 'SRTP optional': { srtp: 'optional' } })) {
  test(`call: ${name}`, () => scenario({}, o, async (a, b) => { const [x, y] = await connect(a, b); await audio(x, y); if (o.srtp) assert.ok(x.info().srtp && y.info().srtp); assert.equal(x.info().codec, o.codecs?.[0] || 'G722'); y.hangup(); await until(() => x.ended && x.reason === 'Remote hangup', 'bye'); assert.equal(x.rtp.stats.lost, 0); }));
}
test('call: TLS + SRTP, SHA-256 digest', () => scenario({ algorithm: 'SHA-256' }, (s) => ({ transport: 'TLS', proxy: `127.0.0.1:${s.tlsPort}`, verifyTls: false, srtp: 'required' }), async (a, b) => { const [x, y] = await connect(a, b); await audio(x, y); assert.ok(x.info().secure); }));
test('TLS: untrusted certificate is refused by default', () => scenario({}, {}, async (a, b, s) => { const c = await agent(s, 'carol', { transport: 'TLS', proxy: `127.0.0.1:${s.tlsPort}` }); assert.equal(c.status.state, 'error'); assert.match(c.status.code, /SELF_SIGNED/); await c.stop(); }));
test('wrong password', () => scenario({}, {}, async (a, b, s) => { const c = await agent(s, 'carol', { password: 'bad' }); assert.equal(c.status.code, 403); await c.stop(); }));
test('hold, resume, remote hold', () => scenario({}, { srtp: 'optional' }, async (a, b) => {
  const [x, y] = await connect(a, b); await audio(x, y); x.hold(true); await until(() => y.remoteHeld, 'remote sees hold'); await wait(150); const n = y.heard.length; await wait(200); assert.ok(y.heard.length - n <= 1, 'no audio on hold');
  x.hold(false); await until(() => !y.remoteHeld, 'resumed'); await audio(x, y); y.hold(true); await until(() => x.remoteHeld, 'x held'); y.hold(false); await until(() => !x.remoteHeld, 'x resumed'); await audio(x, y);
}));
test('mute', () => scenario({}, {}, async (a, b) => { const [x, y] = await connect(a, b); await audio(x, y); x.muted = true; await wait(500); assert.ok(level(y, 500) < 100); x.muted = false; await audio(x, y); }));
test('DTMF: rfc2833 and info', () => scenario({}, {}, async (a, b) => { const [x, y] = await connect(a, b); let got = ''; y.on('dtmf', (d) => { if (got.slice(-1) !== d) got += d; }); for (const d of '15*#A') x.dtmf(d); await until(() => got === '15*#A', 'rfc2833 digits'); got = ''; x.dtmf('7', 'info'); await until(() => got === '7', 'info digit'); await audio(x, y); }));
test('reject, cancel, unknown number, busy (DND)', () => scenario({}, {}, async (a, b) => {
  let inc; b.on('newcall', (c) => { inc = c; }); let o = a.call('bob'); await until(() => inc, 'in'); inc.reject(); await until(() => o.ended, 'rejected'); assert.equal(o.code, 486);
  inc = null; o = a.call('bob'); await until(() => inc && o.state === 'ringing', 'in2'); o.hangup(); await until(() => inc.ended && o.ended, 'cancelled'); assert.equal(inc.reason, 'Missed'); assert.equal(o.reason, 'Cancelled');
  o = a.call('nobody'); await until(() => o.ended, '404'); assert.equal(o.code, 404); b.dnd = true; o = a.call('bob'); await until(() => o.ended, 'dnd'); assert.equal(o.code, 486);
}));
test('messages', () => scenario({}, {}, async (a, b) => { let m; b.on('message', (x) => { m = x; }); const r = await a.message('bob', 'Zażółć gęślą jaźń'); assert.ok(r.ok); assert.equal(m.text, 'Zażółć gęślą jaźń'); assert.equal(m.number, 'alice'); assert.equal((await a.message('nobody', 'x')).code, 404); }));
test('blind transfer sends REFER', () => scenario({}, {}, async (a, b, s) => { const [x] = await connect(a, b); let res; x.on('transfer', (ok, why) => { res = [ok, why]; }); x.transfer(a.toUri('carol')); await until(() => res, 'transfer result'); assert.equal(res[0], false); assert.match(res[1], /405/); assert.match(s.seen.find((m) => m.method === 'REFER').get('refer-to'), /^<sip:carol@/); assert.equal(x.state, 'connected'); }));
test('no common security: refused with 488', () => scenario({}, { srtp: 'required' }, async (a, b) => { let i; b.on('newcall', (c) => { i = c; }); const o = a.call('bob'); await until(() => i, 'in'); await i.answer(); await until(() => o.ended, 'ended'); assert.equal(o.code, 488); }, { srtp: 'off' }));
test('signalling survives 25% packet loss', () => scenario({}, {}, async () => {}).then(async () => { const srv = await createServer({ users, loss: 0.25 }); const a = await agent(srv, 'alice'); const b = await agent(srv, 'bob'); try { let i; b.on('newcall', (c) => { i = c; }); const o = a.call('bob'); await until(() => i, 'in', 20000); await i.answer(); await until(() => o.state === 'connected', 'up', 20000); feed(o, 500); feed(i, 900); await audio(o, i); o.hangup(); await until(() => i.ended, 'bye', 20000); } finally { await Promise.all([a.stop(), b.stop()]); srv.close(); } }));
test('TCP reconnects after the server drops the connection', () => scenario({}, { transport: 'TCP' }, async (a, b, s) => { s.dropConnections(); await until(() => a.status.state === 'error', 'noticed'); await until(() => a.status.state === 'registered' && b.status.state === 'registered', 'back'); const [x, y] = await connect(a, b); await audio(x, y); }));
