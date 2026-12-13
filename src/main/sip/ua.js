'use strict';
// User agent: registration, incoming request routing, instant messages, voicemail indication.
const crypto = require('crypto'); const { EventEmitter } = require('events');
const { SipMessage, parseAddress, parseUri, quote, escapeUser } = require('./message'); const { Transport } = require('./transport');
const { Transactions } = require('./transactions'); const { pickChallenge, authorize } = require('./digest'); const { Call, tag } = require('./call');

/** Plain-language reason for common network failures is chosen by the UI from `code`. */
class UserAgent extends EventEmitter {
  /** cfg: { username, domain, proxy, authId, password, displayName, transport, localPort, verifyTls, expires, srtp, stun, codecs, register } */
  constructor(cfg, userAgent = 'MikroFon') {
    super(); this.cfg = { transport: 'UDP', expires: 300, srtp: 'off', codecs: ['G722', 'PCMA', 'PCMU'], register: true, verifyTls: true, ...cfg }; this.userAgent = userAgent;
    this.calls = new Map(); this.status = { state: 'offline' }; this.allow = 'INVITE, ACK, CANCEL, BYE, OPTIONS, INFO, UPDATE, NOTIFY, MESSAGE'; this.nonces = new Map();
    this.regCallId = crypto.randomUUID(); this.regCseq = crypto.randomInt(1, 10000); this.regTag = tag(); this.dnd = false;
  }
  get aor() { return `sip:${escapeUser(this.cfg.username)}@${this.cfg.domain}`; }
  get identity() { return `${this.cfg.displayName ? `${quote(this.cfg.displayName)} ` : ''}<${this.aor}>`; }
  get contact() { const p = this.public || { address: this.transport.localAddress, port: this.transport.localPort }; const a = p.address.includes(':') ? `[${p.address}]` : p.address; return `<sip:${escapeUser(this.cfg.username)}@${a}:${p.port}${this.cfg.transport === 'UDP' ? '' : `;transport=${this.cfg.transport.toLowerCase()}`}>`; }
  #status(state, detail = {}) { this.status = { state, ...detail }; this.emit('status', this.status); }

  async start() {
    this.stopped = false; this.#status('connecting');
    const target = parseUri(`sip:${(this.cfg.proxy || this.cfg.domain).replace(/^sips?:/i, '').replace(/;.*$/, '')}`);
    if (!target?.host) { this.#status('error', { code: 'BAD_SERVER' }); return; }
    const t = new Transport({ proto: this.cfg.transport, host: target.host, port: target.port, localPort: this.cfg.localPort, verifyTls: this.cfg.verifyTls });
    this.transport = t; t.on('trace', (d, m) => this.emit('trace', d, m)); t.on('warn', (e) => this.emit('warn', e));
    t.on('disconnect', () => { if (this.stopped) return; this.public = null; this.#status('error', { code: 'DISCONNECTED' }); this.#retry(2000); });
    this.tx = new Transactions(t, { userAgent: this.userAgent, onRequest: (m, x) => this.#onRequest(m, x), onAck: (m) => this.#find(m)?.onAck(m) });
    t.on('message', (m, src) => { this.emit('trace', 'in', m); try { this.tx.receive(m, src); } catch (e) { this.emit('warn', e); } });
    try { await t.open(); } catch (e) { if (this.stopped) return; t.close(); this.ready = false; this.#status('error', { code: e.code || 'NETWORK', message: e.message }); this.#retry(); return; }
    if (this.stopped) { t.close(); return; } this.ready = true; if (this.cfg.register) this.register(); else this.#status('ready');
  }
  #retry(ms) {
    clearTimeout(this.regTimer); this.fails = (this.fails || 0) + 1; const wait = ms || Math.min(60000, 5000 * 2 ** Math.min(this.fails - 1, 4));
    this.regTimer = setTimeout(() => { if (!this.stopped) this.reconnect(); }, wait);
  }
  /** Re-register, rebuilding the transport when no call depends on it (network or address may have changed). */
  async reconnect() {
    if (this.stopped) return; clearTimeout(this.regTimer);
    if (this.ready && this.calls.size) { if (this.cfg.register) { try { await this.transport.ensure(); } catch { this.#retry(); return; } this.register(); } return; }
    this.ready = false; this.public = null; this.tx?.close(); this.transport?.close(); await this.start();
  }

  register(expires = this.cfg.expires, auth, tries = 0, done) {
    clearTimeout(this.regTimer); const uri = `sip:${this.cfg.domain}`; const m = new SipMessage({ method: 'REGISTER', uri });
    m.add('From', `${this.identity};tag=${this.regTag}`).add('To', this.identity).add('Call-ID', this.regCallId).add('CSeq', `${++this.regCseq} REGISTER`).add('Contact', `${this.contact};expires=${expires}`).add('Expires', expires).add('Allow', this.allow);
    if (auth) m.add(...auth); const sent = this.contact;
    this.tx.request(m, {
      response: (r) => {
        if (r.status < 200) return;
        if ((r.status === 401 || r.status === 407) && tries < 2) { const a = this.authFor(r, "REGISTER", uri); if (a) { this.register(expires, a, tries + 1, done); return; } }
        if (done) { done(); return; } if (this.stopped) return;
        if (r.status === 423) { const min = parseInt(r.get('min-expires'), 10); if (min > expires && min < 86400) { this.cfg.expires = min; this.register(min); return; } }
        if (r.status >= 300) { this.#status('error', { code: r.status, message: r.reason }); if (![401, 403, 404, 407].includes(r.status)) this.#retry(); return; }
        // Behind NAT the server reports our public address; re-register with it once.
        const v = r.via.params; const seen = v.received || v.rport ? { address: v.received || this.transport.localAddress, port: +v.rport || this.transport.localPort } : null;
        const cur = this.public || { address: this.transport.localAddress, port: this.transport.localPort };
        if (this.cfg.transport === 'UDP' && seen && (seen.address !== cur.address || seen.port !== cur.port)) { this.public = seen; this.register(); return; }
        this.fails = 0; let granted = expires; const mine = parseAddress(sent).uri;
        for (const c of r.getAll('contact')) { const a = parseAddress(c); if (a.uri === mine && a.params.expires) granted = +a.params.expires; } if (granted === expires && r.get('expires')) granted = Math.min(granted, +r.get('expires') || granted);
        this.#status('registered'); this.regTimer = setTimeout(() => this.register(), Math.max(15, granted > 120 ? granted - 60 : granted / 2) * 1000);
      },
      timeout: () => { if (done) done(); else if (!this.stopped) { this.#status('error', { code: 408 }); this.#retry(); } },
    });
  }

  /** Build the authorization header answering a 401/407 response. */
  authFor(res, method, uri) {
    const proxy = res.status === 407; const c = pickChallenge(res.getAll(proxy ? 'proxy-authenticate' : 'www-authenticate')); if (!c || !this.cfg.password) return null;
    const nc = (this.nonces.get(c.nonce) || 0) + 1; if (this.nonces.size > 50) this.nonces.clear(); this.nonces.set(c.nonce, nc);
    return [proxy ? 'Proxy-Authorization' : 'Authorization', authorize(c, { method, uri, username: this.cfg.authId || this.cfg.username, password: this.cfg.password, nc })];
  }

  /** Turn what the user typed into a SIP URI. */
  toUri(input) {
    let s = String(input).trim(); if (!s || /[\r\n<>]/.test(s)) return null;
    if (/^(tel|callto):/i.test(s)) s = decodeURIComponent(s.replace(/^\w+:(\/\/)?/, '').replace(/;.*$/, ''));
    if (/^sips?:/i.test(s)) { const u = parseUri(s); return !u ? null : u.host && u.user ? s : `sip:${u.user || u.host}@${this.cfg.domain}`; }
    if (s.includes('@')) return parseUri(`sip:${s}`)?.user ? `sip:${s.replace(/\s/g, '')}` : null;
    if (/^[+\d\s().\-/*#]+$/.test(s)) s = s.replace(/[\s().\-/]/g, ''); return s ? `sip:${escapeUser(s)}@${this.cfg.domain}` : null;
  }
  call(input, name) {
    if (!this.ready) return null; const uri = this.toUri(input); if (!uri) return null;
    const c = new Call(this, { direction: 'out', uri, name }); this.#track(c); c.start(); return c;
  }
  #track(c) { this.calls.set(c.id, c); c.on('change', () => this.emit('call', c)); c.on('end', () => { this.calls.delete(c.id); this.emit('ended', c); }); this.emit('call', c); this.emit('newcall', c); }
  #find(m) { for (const c of this.calls.values()) if (c.callId === m.callId && (m.isRequest ? c.remoteTag === m.fromTag && (!m.toTag || m.toTag === c.localTag) : true)) return c; return null; }

  #onRequest(m, tx) {
    const call = this.#find(m);
    if (call && m.toTag) { call.onRequest(m, tx); return; }
    switch (m.method) {
      case 'INVITE': {
        if (m.toTag) { tx.respond(481, 'Call/Transaction Does Not Exist'); return; } if (call) { tx.respond(482, 'Loop Detected'); return; }
        if (m.get('require')) { tx.respond(420, 'Bad Extension', { toTag: tag(), headers: [['Unsupported', m.get('require')]] }); return; }
        const from = parseAddress(m.get('from')); const id = parseAddress(m.get('p-asserted-identity') || '');
        if (this.dnd || this.calls.size >= 6) { tx.respond(486, 'Busy Here', { toTag: tag() }); this.emit('blocked', { uri: from.uri, name: from.name, number: parseUri(from.uri)?.user || from.uri }); return; }
        const c = new Call(this, { direction: 'in', uri: from.uri, name: from.name || id.name }); c.receiveInvite(m, tx); this.#track(c); return;
      }
      case 'OPTIONS': tx.respond(200, 'OK', { toTag: tag(), headers: [['Allow', this.allow], ['Accept', 'application/sdp, text/plain']] }); return;
      case 'MESSAGE': {
        const type = (m.get('content-type') || 'text/plain').toLowerCase(); if (!type.startsWith('text/plain')) { tx.respond(415, 'Unsupported Media Type', { toTag: tag(), headers: [['Accept', 'text/plain']] }); return; }
        tx.respond(200, 'OK', { toTag: tag() }); const from = parseAddress(m.get('from')); this.emit('message', { uri: from.uri, number: parseUri(from.uri)?.user || from.uri, name: from.name, text: m.body.slice(0, 8000) }); return;
      }
      case 'NOTIFY': tx.respond(200, 'OK', { toTag: tag() }); if (/message-summary/i.test(m.get('event') || '')) { const n = /Voice-Message:\s*(\d+)/i.exec(m.body); this.emit('voicemail', n ? +n[1] : /Messages-Waiting:\s*yes/i.test(m.body) ? 1 : 0); } return;
      case 'BYE': case 'UPDATE': case 'INFO': tx.respond(481, 'Call/Transaction Does Not Exist', { toTag: tag() }); return;
      default: tx.respond(405, 'Method Not Allowed', { toTag: tag(), headers: [['Allow', this.allow]] });
    }
  }

  /** Send a text message. Resolves { ok, code, reason }. */
  message(input, text) {
    const uri = this.ready && this.toUri(input); if (!uri) return Promise.resolve({ ok: false, code: 0, reason: 'offline' });
    const callId = crypto.randomUUID(); const from = `${this.identity};tag=${tag()}`; let cseq = 1;
    return new Promise((resolve) => {
      const go = (auth, tries) => {
        const m = new SipMessage({ method: 'MESSAGE', uri, body: text }); m.add('From', from).add('To', `<${uri}>`).add('Call-ID', callId).add('CSeq', `${cseq++} MESSAGE`).add('Content-Type', 'text/plain;charset=UTF-8'); if (auth) m.add(...auth);
        this.tx.request(m, { response: (r) => { if (r.status < 200) return; if ((r.status === 401 || r.status === 407) && tries < 2) { const a = this.authFor(r, 'MESSAGE', uri); if (a) { go(a, tries + 1); return; } } resolve({ ok: r.status < 300, code: r.status, reason: r.reason }); }, timeout: () => resolve({ ok: false, code: 408, reason: 'Timeout' }) });
      };
      go(null, 0);
    });
  }

  async stop() {
    if (this.stopped) return; this.stopped = true; clearTimeout(this.regTimer); for (const c of [...this.calls.values()]) c.hangup();
    if (this.ready && this.cfg.register && this.status.state === 'registered') await Promise.race([new Promise((r) => this.register(0, null, 0, r)), new Promise((r) => setTimeout(r, 1500))]);
    else if (this.ready) await new Promise((r) => setTimeout(r, 100));
    this.ready = false; this.tx?.close(); this.transport?.close(); this.#status('offline');
  }
}
module.exports = { UserAgent };
