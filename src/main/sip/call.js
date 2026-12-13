'use strict';
// One call: INVITE dialog, offer/answer, hold, transfer and its RTP stream.
const crypto = require('crypto'); const { EventEmitter } = require('events');
const { SipMessage, parseAddress, parseUri } = require('./message'); 
const sdp = require('./sdp'); const { RtpSession } = require('../media/rtp');
const tag = () => crypto.randomBytes(6).toString('hex');
let counter = 0;

class Call extends EventEmitter {
  constructor(ua, { direction, uri, name }) {
    super(); this.ua = ua; this.id = `c${++counter}-${tag()}`; this.direction = direction; this.uri = uri; this.name = name || '';
    this.state = direction === 'in' ? 'incoming' : 'calling'; this.created = Date.now(); this.answered = 0; this.localTag = tag(); this.remoteTag = ''; this.routes = [];
    this.cseq = crypto.randomInt(1, 10000); this.remoteCseq = -1; this.held = false; this.remoteHeld = false; this.muted = false;
    this.sdpId = Math.floor(Date.now() / 1000) + 2208988800; this.sdpVersion = this.sdpId; this.rtp = new RtpSession(); this.authTries = 0; this.forks = new Set();
    this.rtp.on('pcm', (p) => this.emit('pcm', p)); this.rtp.on('sent', (p) => this.emit('sent', p)); this.rtp.on('dtmf', (d) => this.emit('dtmf', d));
    this.srtp = ua.cfg.srtp || 'off'; this.dtmfOffer = 101; this.localKeys = this.srtp === 'off' ? [] : [sdp.newCrypto('1'), sdp.newCrypto('2', 'AES_CM_128_HMAC_SHA1_32')];
  }
  get number() { return parseUri(this.uri)?.user || this.uri; }
  get ended() { return this.state === 'ended'; }
  info() {
    return { id: this.id, direction: this.direction, uri: this.uri, number: this.number, name: this.name, state: this.state, held: this.held, remoteHeld: this.remoteHeld, muted: this.muted,
      created: this.created, answered: this.answered, codec: this.rtp.codec?.name || '', secure: !!this.rtp.tx && this.ua.cfg.transport === 'TLS', srtp: !!this.rtp.tx, reason: this.reason || '', code: this.code || 0, stats: { ...this.rtp.stats } };
  }
  #set(state) { if (this.ended) return; this.state = state; this.emit('change'); }
  #end(reason, code = 0) {
    if (this.ended) return; this.reason = reason; this.code = code; this.state = 'ended'; this.endedAt = Date.now();
    clearTimeout(this.ringTimer); clearTimeout(this.retryTimer); clearTimeout(this.transferTimer); this.rtp.close(); this.emit('change'); this.emit('end');
  }

  // ---- media ----
  async #openMedia() {
    const local = this.ua.transport.localAddress; await this.rtp.open(local.includes(':') ? 6 : 4);
    this.media = { address: local, port: this.rtp.port };
    if (this.ua.cfg.stun) this.media = (await this.rtp.discover(this.ua.cfg.stun)) || this.media;
  }
  #offer(dir = this.held ? 'sendonly' : 'sendrecv') {
    this.sdpVersion++; this.offeredKeys = this.localKeys; this.localDir = dir;
    return sdp.build({ id: this.sdpId, version: this.sdpVersion, ...this.media, codecs: this.ua.cfg.codecs.map((c) => sdp.CODECS[c]), dtmf: this.dtmfOffer, dir, proto: this.srtp === 'required' ? 'RTP/SAVP' : 'RTP/AVP', crypto: this.localKeys });
  }
  #apply(sel, txKey, dir) {
    this.remoteHeld = sel.dir === 'sendonly' || sel.dir === 'inactive' || sel.address === '0.0.0.0';
    this.rtp.configure({ address: sel.address, port: sel.port, codec: sel.codecs[0], pts: sel.codecs, dtmf: sel.dtmf, tx: sel.crypto ? txKey : null, rx: sel.crypto,
      canSend: !this.held && !this.remoteHeld && dir !== 'recvonly' && dir !== 'inactive', canReceive: !this.held });
  }
  /** Handle the answer to our offer. */
  #gotAnswer(body) {
    const sel = sdp.selectAudio(sdp.parseSdp(body), this.ua.cfg.codecs, this.srtp); if (!sel) return false;
    let key = null; if (sel.crypto) { key = this.offeredKeys.find((k) => k.tag === sel.crypto.tag && k.suite === sel.crypto.suite); if (!key) return false; }
    this.#apply(sel, key, this.localDir); return true;
  }
  /** Build an answer to a remote offer; null when nothing is acceptable. */
  #answerTo(body) {
    const remote = sdp.parseSdp(body); const sel = sdp.selectAudio(remote, this.ua.cfg.codecs, this.srtp); if (!sel) return null;
    let dir = sdp.FLIP[sel.dir]; if (this.held) dir = dir === 'sendrecv' || dir === 'sendonly' ? 'sendonly' : 'inactive';
    let key = null;
    if (sel.crypto) { if (!this.answerKey || this.answerKey.suite !== sel.crypto.suite || this.answerKey.tag !== sel.crypto.tag) this.answerKey = sdp.newCrypto(sel.crypto.tag, sel.crypto.suite); key = this.answerKey; }
    sel.codecs = [sel.codecs[0], ...sel.codecs.slice(1)]; this.#apply(sel, key, dir); this.sdpVersion++; if (key) this.localKeys = [key];
    return sdp.build({ id: this.sdpId, version: this.sdpVersion, ...this.media, codecs: [{ ...sdp.CODECS[sel.codecs[0].name], pt: sel.codecs[0].pt }], dtmf: sel.dtmf, dir, proto: sel.proto, crypto: key ? [key] : [], mirror: remote, index: sel.index });
  }

  // ---- requests ----
  #build(method, body = '', type = 'application/sdp') {
    const inDialog = !!this.remoteTag; const m = new SipMessage({ method, uri: inDialog ? this.remoteTarget : this.uri, body });
    for (const r of this.routes) m.add('Route', r);
    m.add('From', `${this.ua.identity};tag=${this.localTag}`); m.add('To', inDialog ? `<${this.uri}>;tag=${this.remoteTag}` : `<${this.uri}>`);
    m.add('Call-ID', this.callId).add('CSeq', `${++this.cseq} ${method}`);
    if (method !== 'BYE') m.add('Contact', this.ua.contact);
    if (method === 'INVITE') m.add('Allow', this.ua.allow).add('Supported', 'replaces');
    if (body) m.add('Content-Type', type);
    return m;
  }
  /** In-dialog request with one authentication retry. */
  #send(method, { body, type, headers = [], auth, tries = 0 } = {}, done = () => {}) {
    const m = this.#build(method, body, type); for (const h of headers) m.add(...h); if (auth) m.add(...auth);
    return this.ua.tx.request(m, {
      response: (r) => {
        if (r.status === 401 || r.status === 407) { const a = tries < 2 && this.ua.authFor(r, method, m.uri); if (a) { this.#send(method, { body, type, headers, auth: a, tries: tries + 1 }, done); return; } }
        done(r, m);
      },
      timeout: () => done(null, m),
    });
  }
  #learnDialog(r) {
    this.remoteTag = r.toTag; this.remoteTarget = parseAddress(r.get('contact')).uri || this.remoteTarget || this.uri; this.routes = r.getAll('record-route').reverse();
  }
  #ack(r, inviteCseq) {
    const a = new SipMessage({ method: 'ACK', uri: parseAddress(r.get('contact')).uri || this.remoteTarget || this.uri });
    a.add('Via', this.ua.tx.viaFor(`z9hG4bK${tag()}${tag()}`)).add('Max-Forwards', 70); for (const x of r.getAll('record-route').reverse()) a.add('Route', x);
    a.add('From', r.get('from')).add('To', r.get('to')).add('Call-ID', this.callId).add('CSeq', `${inviteCseq} ACK`); if (this.inviteAuth) a.add(...this.inviteAuth);
    this.ua.transport.send(a); return a;
  }

  // ---- outgoing ----
  async start() {
    this.callId = `${crypto.randomUUID()}`;
    try { await this.#openMedia(); } catch (e) { this.#end(e.message); return; }
    if (this.ended) return; if (this.cancelled) { this.#end('Cancelled'); return; }
    this.#invite();
  }
  #invite(auth) {
    this.inviteAuth = auth; const m = this.#build('INVITE', this.#offer('sendrecv')); if (auth) m.add(...auth); const num = this.cseq;
    this.inviteTx = this.ua.tx.request(m, { response: (r) => this.#onInviteResponse(r, m, num), timeout: () => this.#end('Request Timeout', 408) });
  }
  #onInviteResponse(r, m, num) {
    const s = r.status;
    if (s < 200) {
      this.provisional = true; if (this.cancelled) { this.#sendCancel(); return; }
      if (r.body && /sdp/i.test(r.get('content-type') || '') && this.#gotAnswer(r.body)) { this.early = true; this.#set('early'); } else if (s >= 180 && !this.early) this.#set('ringing');
      return;
    }
    if (s < 300) {
      if (this.remoteTag && (this.forks.has(r.toTag) || r.toTag !== this.remoteTag)) { // another branch answered too: accept and release it
        this.#ack(r, num); if (!this.forks.has(r.toTag)) { this.forks.add(r.toTag); this.#byeFork(r); } return;
      }
      if (this.remoteTag) { this.#ack(r, num); return; }
      this.#learnDialog(r); this.#ack(r, num);
      if (this.cancelled || this.ended) { this.#send('BYE'); this.#end('Cancelled'); return; }
      if (!this.#gotAnswer(r.body) && !this.early) { this.#send('BYE'); this.#end('No common codec or encryption', 488); return; }
      this.answered = Date.now(); this.#set('connected'); this.emit('answered'); return;
    }
    if ((s === 401 || s === 407) && this.authTries++ < 2 && !this.cancelled) { const a = this.ua.authFor(r, 'INVITE', m.uri); if (a) { this.provisional = false; this.#invite(a); return; } }
    this.#end(this.cancelled ? 'Cancelled' : r.reason || 'Failed', s);
  }
  #byeFork(r) {
    const b = new SipMessage({ method: 'BYE', uri: parseAddress(r.get('contact')).uri || this.uri }); for (const x of r.getAll('record-route').reverse()) b.add('Route', x);
    b.add('From', r.get('from')).add('To', r.get('to')).add('Call-ID', this.callId).add('CSeq', `${this.cseq + 1} BYE`); this.ua.tx.request(b);
  }
  #sendCancel() { if (this.cancelSent) return; this.cancelSent = true; this.ua.tx.cancel(this.inviteTx); this.retryTimer = setTimeout(() => this.#end('Cancelled'), 5000); }

  // ---- incoming ----
  receiveInvite(m, tx) {
    this.callId = m.callId; this.remoteTag = m.fromTag; this.inviteServerTx = tx; this.remoteCseq = m.cseq.num; this.offer = m.body;
    this.remoteTarget = parseAddress(m.get('contact')).uri || parseAddress(m.get('from')).uri; this.routes = m.getAll('record-route');
    tx.onCancel = () => { tx.respond(487, 'Request Terminated', { toTag: this.localTag }); this.#end('Missed'); };
    tx.respond(180, 'Ringing', { toTag: this.localTag, headers: [['Contact', this.ua.contact]] });
    this.ringTimer = setTimeout(() => this.reject(480, 'Temporarily Unavailable'), 120000);
  }
  async answer() {
    if (this.state !== 'incoming' || this.answering) return; this.answering = true;
    try { await this.#openMedia(); } catch (e) { this.inviteServerTx.respond(500, 'Media Error', { toTag: this.localTag }); this.#end(e.message); return; }
    if (this.ended) return; clearTimeout(this.ringTimer);
    const body = this.offer ? this.#answerTo(this.offer) : this.#offer();
    if (!body) { this.inviteServerTx.respond(488, 'Not Acceptable Here', { toTag: this.localTag }); this.#end('No common codec or encryption', 488); return; }
    this.awaitingAnswer = !this.offer; this.inviteServerTx.onNoAck = () => { this.#send('BYE'); this.#end('No ACK received'); };
    this.inviteServerTx.respond(200, 'OK', { toTag: this.localTag, body, headers: [['Contact', this.ua.contact], ['Allow', this.ua.allow], ['Supported', 'replaces']] });
    this.answered = Date.now(); this.#set('connected'); this.emit('answered');
  }
  reject(code = 486, reason = 'Busy Here') { if (this.state !== 'incoming') return; this.inviteServerTx.respond(code, reason, { toTag: this.localTag }); this.#end(code === 480 ? 'Missed' : 'Rejected', code); }

  // ---- in dialog ----
  onAck(m) { const t = this.reinviteServerTx || this.inviteServerTx; if (t) t.acked = true; if (this.awaitingAnswer && m.body) { this.awaitingAnswer = false; if (!this.#gotAnswer(m.body)) { this.#send('BYE'); this.#end('No common codec or encryption'); } else this.emit('change'); } }
  onRequest(m, tx) {
    if (m.cseq.num <= this.remoteCseq && m.method !== 'CANCEL') { tx.respond(500, 'CSeq out of order'); return; } this.remoteCseq = m.cseq.num;
    if (m.method === 'BYE') { tx.respond(200, 'OK'); if (this.state === 'incoming') this.inviteServerTx.respond(487, 'Request Terminated', { toTag: this.localTag }); this.#end('Remote hangup'); return; }
    if (m.method === 'INVITE' || m.method === 'UPDATE') {
      if (this.reinviting || this.state === 'incoming') { tx.respond(491, 'Request Pending'); return; }
      const c = m.get('contact'); if (c) this.remoteTarget = parseAddress(c).uri; const headers = [['Contact', this.ua.contact], ['Allow', this.ua.allow]];
      if (m.method === 'INVITE') this.reinviteServerTx = tx;
      if (!m.body) { if (m.method === 'INVITE') { this.awaitingAnswer = true; tx.respond(200, 'OK', { body: this.#offer(), headers }); } else tx.respond(200, 'OK', { headers }); return; }
      const body = this.#answerTo(m.body); if (!body) { tx.respond(488, 'Not Acceptable Here'); return; }
      tx.respond(200, 'OK', { body, headers }); this.emit('change'); return;
    }
    if (m.method === 'INFO') { tx.respond(200, 'OK'); const d = /Signal\s*=\s*([0-9*#A-D])/i.exec(m.body); if (d) this.emit('dtmf', d[1]); return; }
    if (m.method === 'NOTIFY') {
      tx.respond(200, 'OK'); const s = /^SIP\/2\.0 (\d{3})\s*(.*)/.exec(m.body || ''); if (!s || !this.transferring) return; const code = +s[1];
      if (code >= 200) { this.transferring = false; clearTimeout(this.transferTimer); this.emit('transfer', code < 300, s[2].trim()); if (code < 300) this.hangup('Transferred'); }
      return;
    }
    if (m.method === 'OPTIONS') { tx.respond(200, 'OK'); return; }
    tx.respond(405, 'Method Not Allowed', { headers: [['Allow', this.ua.allow]] });
  }
  hold(on) {
    if (this.state !== 'connected' || this.held === on) return; this.held = on; this.rtp.canSend = false; this.rtp.canReceive = !on; this.emit('change'); this.#reinvite();
  }
  #reinvite(tries = 0) {
    if (this.ended) return; if (this.reinviting) { this.again = true; return; } this.reinviting = true;
    const dirty = this.held;
    this.#send('INVITE', { body: this.#offer() }, (r, m) => {
      if (r && r.status < 200) return;
      if (r && r.status < 300) this.#ack(r, m.cseq.num); // also answers repeated 2xx
      if (!this.reinviting || this.ended) return; this.reinviting = false;
      if (r && r.status < 300) { const c = parseAddress(r.get('contact')).uri; if (c) this.remoteTarget = c; this.#gotAnswer(r.body); } else if (r && r.status === 491 && tries < 4) { this.retryTimer = setTimeout(() => this.#reinvite(tries + 1), 300 + Math.random() * 1800); return; } else if (!r || r.status === 481 || r.status === 408) { this.#send('BYE'); this.#end('Connection lost', r?.status || 408); return; } else { this.held = !dirty; this.rtp.canSend = !this.held && !this.remoteHeld; this.rtp.canReceive = !this.held; this.emit('notice', `${r.status} ${r.reason}`); }
      this.emit('change'); if (this.again) { this.again = false; if (this.held !== dirty) this.#reinvite(); }
    });
  }
  #refer(to) {
    if (this.state !== 'connected') return; this.transferring = true; const fail = (why) => { if (this.transferring) { this.transferring = false; this.emit('transfer', false, why); } };
    this.transferTimer = setTimeout(() => fail('Timeout'), 60000);
    this.#send('REFER', { headers: [['Refer-To', to], ['Referred-By', `<${this.ua.aor}>`]] }, (r) => { if (r && r.status < 200) return; if (!r || r.status >= 300) { clearTimeout(this.transferTimer); fail(r ? `${r.status} ${r.reason}` : 'Timeout'); } });
  }
  transfer(uri) { this.#refer(`<${uri}>`); }
  /** Attended transfer: connect this party with the party of another answered call. */
  transferTo(other) { const e = encodeURIComponent; this.#refer(`<${other.remoteTarget.replace(/\?.*$/, '')}?Replaces=${e(`${other.callId};to-tag=${other.remoteTag};from-tag=${other.localTag}`)}>`); }
  dtmf(digit, mode = 'auto') {
    if (!/^[0-9*#A-D]$/i.test(digit) || !(this.state === 'connected' || this.state === 'early')) return;
    if (mode === 'info') this.#send('INFO', { body: `Signal=${digit}\r\nDuration=160\r\n`, type: 'application/dtmf-relay' });
    else if (mode === 'inband' || !this.rtp.dtmf(digit, false)) this.rtp.dtmf(digit, true);
  }
  sendMic(pcm) { this.rtp.sendFrame(this.muted ? new Int16Array(pcm.length) : pcm); }
  hangup(reason = 'Ended') {
    if (this.ended) return; if (this.state === 'incoming') { this.reject(); return; }
    if (this.state === 'connected') { this.#send('BYE'); this.#end(reason); return; }
    this.cancelled = true; if (this.provisional) this.#sendCancel(); else if (this.inviteTx) this.retryTimer = setTimeout(() => this.#end('Cancelled'), 3000);
    this.rtp.canReceive = false; this.#set('ending');
  }
}
module.exports = { Call, tag };
