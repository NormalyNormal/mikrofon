'use strict';
// UDP / TCP / TLS client transport towards one SIP server.
const dgram = require('dgram'); const net = require('net'); const tls = require('tls'); const dns = require('dns').promises;
const { EventEmitter } = require('events');
const { StreamParser, parseMessage } = require('./message');

/** Address this machine uses to reach `host` (no packet is sent). */
function localAddressFor(host, port = 5060) {
  return new Promise((resolve) => {
    const s = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    const done = (a) => { try { s.close(); } catch { /* closed */ } resolve(a); };
    s.once('error', () => done('127.0.0.1'));
    s.connect(port, host, () => done(s.address().address));
  });
}

/** RFC 3263 subset: explicit port or IP → A record, otherwise SRV first. */
async function resolveServer(host, port, proto) {
  const h = host.replace(/^\[|\]$/g, ''); const def = proto === 'TLS' ? 5061 : 5060;
  if (net.isIP(h)) return { address: h, port: port || def, name: h };
  if (!port) {
    const svc = proto === 'TLS' ? '_sips._tcp' : `_sip._${proto.toLowerCase()}`;
    try {
      const recs = (await dns.resolveSrv(`${svc}.${h}`)).sort((a, b) => a.priority - b.priority || b.weight - a.weight);
      for (const r of recs) { try { return { address: (await dns.lookup(r.name, { family: 4 })).address, port: r.port, name: h }; } catch { /* next record */ } }
    } catch { /* no SRV */ }
  }
  return { address: (await dns.lookup(h, { verbatim: false })).address, port: port || def, name: h };
}

class Transport extends EventEmitter {
  constructor({ proto = 'UDP', host, port = 0, localPort = 0, verifyTls = true }) {
    super(); Object.assign(this, { proto, host, port, wantPort: localPort, verifyTls });
    this.closed = false; this.sock = null; this.connecting = null;
  }
  get reliable() { return this.proto !== 'UDP'; }

  async open() {
    this.server = await resolveServer(this.host, this.port, this.proto);
    this.localAddress = await localAddressFor(this.server.address, this.server.port);
    if (this.closed) throw new Error('closed');
    if (this.proto === 'UDP') await this.#openUdp(); else await this.#connect();
    this.keepalive = setInterval(() => this.#ping(), 20000);
  }

  async #openUdp() {
    const bind = (port) => new Promise((resolve, reject) => {
      const s = dgram.createSocket(net.isIPv6(this.server.address) ? 'udp6' : 'udp4');
      s.once('error', reject);
      s.bind(port, () => { s.removeListener('error', reject); resolve(s); });
    });
    try { this.sock = await bind(this.wantPort); } catch (e) { if (!this.wantPort) throw e; this.sock = await bind(0); }
    this.localPort = this.sock.address().port;
    this.sock.on('error', (e) => this.emit('warn', e));
    this.sock.on('message', (buf, r) => {
      if (buf.length < 12) return;
      let msg; try { msg = parseMessage(buf); } catch { return; }
      if (msg) this.emit('message', msg, { address: r.address, port: r.port });
    });
  }

  #connect() {
    if (this.connecting) return this.connecting;
    this.connecting = new Promise((resolve, reject) => {
      const { address, port, name } = this.server;
      const s = this.proto === 'TLS'
        ? tls.connect({ host: address, port, servername: net.isIP(name) ? undefined : name, rejectUnauthorized: this.verifyTls, minVersion: 'TLSv1.2',
          checkServerIdentity: (_h, cert) => tls.checkServerIdentity(name, cert) })
        : net.connect({ host: address, port });
      const timer = setTimeout(() => s.destroy(new Error('Connection timed out')), 10000);
      let up = false;
      const parser = new StreamParser((m) => this.emit('message', m, { address, port }));
      s.once(this.proto === 'TLS' ? 'secureConnect' : 'connect', () => {
        clearTimeout(timer); up = true; s.setNoDelay(true); s.setKeepAlive(true, 30000);
        this.sock = s; this.localPort = s.localPort; this.localAddress = s.localAddress.replace(/^::ffff:/, ''); resolve();
      });
      s.on('data', (d) => { try { parser.push(d); } catch (e) { s.destroy(e); } });
      s.on('error', (e) => { clearTimeout(timer); if (!up) reject(e); else this.emit('warn', e); });
      s.on('close', () => {
        clearTimeout(timer); if (this.sock === s) this.sock = null;
        if (up && !this.closed) this.emit('disconnect'); else if (!up) reject(new Error('Connection closed'));
      });
    }).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  /** Make sure a stream connection is up. */
  async ensure() { if (this.reliable && !this.sock) await this.#connect(); }

  #ping() {
    if (this.proto === 'UDP') this.sock?.send('\r\n\r\n', this.server.port, this.server.address, () => {});
    else this.sock?.write('\r\n\r\n');
  }

  /** Send a message; requests go to the configured server, responses back to their source. */
  send(msg, to) {
    const buf = msg.toBuffer(); this.emit('trace', 'out', msg);
    if (this.closed && !this.sock) return;
    if (this.proto === 'UDP') this.sock.send(buf, to?.port || this.server.port, to?.address || this.server.address, (e) => e && this.emit('warn', e));
    else if (this.sock) this.sock.write(buf);
    else this.#connect().then(() => this.sock?.write(buf)).catch((e) => this.emit('warn', e));
  }

  close() {
    this.closed = true; clearInterval(this.keepalive);
    const s = this.sock; this.sock = null;
    if (!s) return;
    if (this.proto === 'UDP') { try { s.close(); } catch { /* closed */ } } else { s.end(); setTimeout(() => s.destroy(), 1000).unref(); }
  }
}

module.exports = { Transport, localAddressFor, resolveServer };
