'use strict';
// Minimal SIP registrar + record-routing proxy for tests and local demos. Not for production.
const dgram = require('dgram'); const net = require('net'); const tls = require('tls'); const crypto = require('crypto');
const { SipMessage, StreamParser, parseMessage, parseAddress, parseUri, parseVia } = require('../src/main/sip/message'); const { parseChallenge, authorize } = require('../src/main/sip/digest');

async function createServer({ port = 0, users, tlsOptions, loss = 0, algorithm = 'MD5', log }) {
  const contacts = new Map(); const nonce = crypto.randomBytes(8).toString('hex'); const seen = []; const conns = new Map(); let cid = 0;
  const udp = dgram.createSocket('udp4'); await new Promise((r) => udp.bind(port, '127.0.0.1', r)); port = udp.address().port;
  const send = (msg, flow) => { if (log) log('>', msg); if (loss && flow.udp && Math.random() < loss) return; if (flow.udp) udp.send(msg.toBuffer(), flow.port, flow.address); else conns.get(flow.conn)?.write(msg.toBuffer()); };
  const reply = (m, flow, status, reason, extra = []) => { if (m.method === 'ACK') return; const r = new SipMessage({ status, reason }); m.getAll('via').forEach((v, i) => r.add('Via', i ? v : v.replace(/;rport\b/, `;rport=${flow.port};received=${flow.address}`))); r.add('From', m.get('from')).add('To', m.toTag ? m.get('to') : `${m.get('to')};tag=srv`).add('Call-ID', m.callId).add('CSeq', m.get('cseq')); for (const h of extra) r.add(...h); send(r, flow); };
  const authorized = (m, flow, proxy) => {
    const c = parseChallenge(m.get(proxy ? 'proxy-authorization' : 'authorization') || ''); const user = c?.username;
    if (c && c.nonce === nonce && users[user] && authorize({ realm: 'test', nonce, qop: 'auth', algorithm }, { method: m.method, uri: c.uri, username: user, password: users[user], nc: parseInt(c.nc, 16), cnonce: c.cnonce }).includes(`response="${c.response}"`)) return true;
    reply(m, flow, proxy ? 407 : c ? 403 : 401, 'Auth', [[proxy ? 'Proxy-Authenticate' : 'WWW-Authenticate', `Digest realm="test", nonce="${nonce}", qop="auth", algorithm=${algorithm}`]]); return false;
  };
  const handle = (m, flow) => {
    if (log) log('<', m); seen.push(m);
    if (!m.isRequest) { m.headers.splice(m.headers.findIndex((h) => h[0].toLowerCase() === 'via'), 1); const v = parseVia(m.get('via')); send(m, JSON.parse(Buffer.from(v.params.flow, 'hex'))); return; }
    if (m.method === 'REGISTER') {
      if (!authorized(m, flow)) return; const a = parseAddress(m.get('contact')); const exp = +(a.params.expires ?? m.get('expires') ?? 300); const u = parseUri(a.uri).user;
      if (exp) contacts.set(u, { uri: a.uri, flow }); else contacts.delete(u); reply(m, flow, 200, 'OK', exp ? [['Contact', `<${a.uri}>;expires=${exp}`]] : []); return;
    }
    if (!m.toTag && m.method !== 'CANCEL' && m.method !== 'ACK' && !authorized(m, flow, true)) return;
    const user = parseUri(m.uri)?.user; const dst = contacts.get(user); if (m.method === 'ACK' && m.toTag === 'srv') return; if (!dst) { reply(m, flow, 404, 'Not Found'); return; }
    const i = m.headers.findIndex((h) => h[0].toLowerCase() === 'via'); const orig = m.via.params.branch; m.headers[i][1] = m.headers[i][1].replace(/;rport\b/, `;rport=${flow.port};received=${flow.address}`);
    m.headers[i][1] += `;flow=${Buffer.from(JSON.stringify(flow)).toString('hex')}`;
    const r = m.headers.findIndex((h) => h[0].toLowerCase() === 'route'); if (r >= 0) m.headers.splice(r, 1);
    m.headers.unshift(['Via', `SIP/2.0/UDP 127.0.0.1:${port};branch=z9hG4bK${crypto.createHash('md5').update(orig).digest('hex')}`]);
    if (m.method === 'INVITE') m.headers.unshift(['Record-Route', `<sip:127.0.0.1:${port};lr>`]);
    m.uri = dst.uri; m.remove('proxy-authorization'); send(m, dst.flow);
  };
  udp.on('message', (b, r) => { if (b.length < 12 || (loss && Math.random() < loss)) return; const m = parseMessage(b); if (m) handle(m, { udp: true, address: r.address, port: r.port }); });
  const onConn = (s) => { const id = ++cid; conns.set(id, s); const p = new StreamParser((m) => handle(m, { conn: id, address: s.remoteAddress, port: s.remotePort })); s.on('data', (d) => p.push(d)); s.on('error', () => {}); s.on('close', () => conns.delete(id)); };
  const tcp = net.createServer(onConn); await new Promise((r) => tcp.listen(port, '127.0.0.1', r)); let sec;
  if (tlsOptions) { sec = tls.createServer(tlsOptions, onConn); await new Promise((r) => sec.listen(0, '127.0.0.1', r)); }
  return { port, tlsPort: sec?.address().port, contacts, seen, dropConnections: () => conns.forEach((c) => c.destroy()), close: () => { udp.close(); tcp.close(); sec?.close(); conns.forEach((c) => c.destroy()); } };
}
module.exports = { createServer };
