'use strict';
// SIP transaction layer (RFC 3261 §17): retransmission, matching, automatic ACK for failures.
const crypto = require('crypto'); const { SipMessage } = require('./message');
const T1 = 500, T2 = 4000, TIMEOUT = 32000;
const branch = () => `z9hG4bK${crypto.randomBytes(9).toString('hex')}`;

class Transactions {
  constructor(transport, { onRequest, onAck, userAgent }) {
    this.t = transport; this.onRequest = onRequest; this.onAck = onAck; this.userAgent = userAgent; this.clients = new Map(); this.servers = new Map(); this.timers = new Set();
  }
  #later(fn, ms) { const id = setTimeout(() => { this.timers.delete(id); fn(); }, ms); this.timers.add(id); return id; }
  #cancel(id) { clearTimeout(id); this.timers.delete(id); }
  viaFor(b) { const a = this.t.localAddress.includes(':') ? `[${this.t.localAddress}]` : this.t.localAddress; return `SIP/2.0/${this.t.proto} ${a}:${this.t.localPort};branch=${b};rport`; }

  /** Send a request. handlers: { response(res), timeout() } */
  request(msg, handlers = {}) {
    const b = branch(); msg.headers.unshift(['Via', this.viaFor(b)]);
    if (!msg.get('max-forwards')) msg.add('Max-Forwards', 70);
    if (!msg.get('user-agent')) msg.add('User-Agent', this.userAgent);
    const tx = { msg, branch: b, handlers, state: 'calling' }; const id = `${b}|${msg.method}`; this.clients.set(id, tx); this.t.send(msg);
    if (!this.t.reliable) {
      let wait = T1; const invite = msg.method === 'INVITE';
      const again = () => {
        if (tx.state === 'done' || (invite && tx.state === 'proceeding')) return;
        this.t.send(msg); wait = invite ? wait * 2 : Math.min(wait * 2, T2); tx.retry = this.#later(again, wait);
      };
      tx.retry = this.#later(again, wait);
    }
    tx.limit = this.#later(() => {
      if (tx.state === 'done' || (msg.method === 'INVITE' && tx.state === 'proceeding')) return;
      tx.state = 'done'; this.clients.delete(id); this.#cancel(tx.retry); handlers.timeout?.();
    }, TIMEOUT);
    return tx;
  }

  /** CANCEL shares the branch of the INVITE it cancels. */
  cancel(tx) {
    const i = tx.msg; const c = new SipMessage({ method: 'CANCEL', uri: i.uri });
    c.add('Via', i.get('via')).add('Max-Forwards', 70).add('From', i.get('from')).add('To', i.get('to')).add('Call-ID', i.callId).add('CSeq', `${i.cseq.num} CANCEL`);
    for (const r of i.getAll('route')) c.add('Route', r);
    this.t.send(c);
    if (!this.t.reliable) for (const ms of [500, 1500, 3500]) this.#later(() => { if (tx.state !== 'done') this.t.send(c); }, ms);
  }

  #ackFailure(tx, res) {
    const i = tx.msg; const a = new SipMessage({ method: 'ACK', uri: i.uri });
    a.add('Via', i.get('via')).add('Max-Forwards', 70).add('From', i.get('from')).add('To', res.get('to')).add('Call-ID', i.callId).add('CSeq', `${i.cseq.num} ACK`);
    for (const r of i.getAll('route')) a.add('Route', r);
    this.t.send(a);
  }

  receive(msg, source) {
    if (!msg.isRequest) {
      const id = `${msg.via.params.branch}|${msg.cseq.method}`; const tx = this.clients.get(id); if (!tx) return;
      const invite = tx.msg.method === 'INVITE';
      if (msg.status < 200) { if (tx.state !== 'done') { tx.state = 'proceeding'; tx.handlers.response?.(msg); } return; }
      if (invite && msg.status >= 300) this.#ackFailure(tx, msg);
      if (tx.state === 'done') { if (invite && msg.status < 300) tx.handlers.response?.(msg); return; } // repeated 2xx needs a new ACK
      tx.state = 'done'; this.#cancel(tx.retry); this.#cancel(tx.limit); this.#later(() => this.clients.delete(id), TIMEOUT);
      tx.handlers.response?.(msg); return;
    }
    const v = msg.via; const base = `${v.params.branch}|${v.host}:${v.port}|${msg.fromTag}`;
    if (msg.method === 'ACK') { const s = this.servers.get(`${base}|INVITE`); if (s) s.acked = true; this.onAck(msg); return; }
    const id = `${base}|${msg.method}`; const known = this.servers.get(id);
    if (known) { if (known.last) this.t.send(known.last, source); return; }
    const tx = { msg, source, last: null, final: 0, acked: false };
    tx.respond = (status, reason, { toTag, headers = [], body = '', type } = {}) => {
      if (tx.final) return; const r = new SipMessage({ status, reason, body });
      msg.getAll('via').forEach((x, i) => {
        if (i === 0 && 'rport' in v.params) x = x.replace(/;rport(=\d*)?/i, `;rport=${source.port};received=${source.address}`);
        r.add('Via', x);
      });
      for (const x of msg.getAll('record-route')) r.add('Record-Route', x);
      r.add('From', msg.get('from')); const to = msg.get('to'); r.add('To', toTag && !msg.toTag ? `${to};tag=${toTag}` : to);
      r.add('Call-ID', msg.callId).add('CSeq', msg.get('cseq')).add('User-Agent', this.userAgent);
      for (const [n, x] of headers) r.add(n, x); if (body) r.add('Content-Type', type || 'application/sdp');
      tx.last = r; this.t.send(r, source);
      if (status >= 200) {
        tx.final = status; this.#later(() => this.servers.delete(id), TIMEOUT);
        if (msg.method === 'INVITE' && (status < 300 || !this.t.reliable)) { // repeat until the ACK arrives
          let wait = T1; const start = Date.now();
          const again = () => {
            if (tx.acked) return; if (Date.now() - start > TIMEOUT) { tx.onNoAck?.(); return; }
            this.t.send(r, source); wait = Math.min(wait * 2, T2); this.#later(again, wait);
          };
          this.#later(again, wait);
        }
      }
    };
    this.servers.set(id, tx);
    if (msg.method === 'CANCEL') {
      const target = this.servers.get(`${base}|INVITE`);
      if (!target) { tx.respond(481, 'Call/Transaction Does Not Exist'); return; }
      tx.respond(200, 'OK'); if (!target.final) target.onCancel?.(); return;
    }
    this.onRequest(msg, tx);
  }
  close() { for (const t of this.timers) clearTimeout(t); this.timers.clear(); this.clients.clear(); this.servers.clear(); }
}
module.exports = { Transactions, branch };
