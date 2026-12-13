'use strict';
// SIP message parsing and serialisation (RFC 3261).

const COMPACT = { v: 'via', f: 'from', t: 'to', i: 'call-id', m: 'contact', c: 'content-type', l: 'content-length', k: 'supported', s: 'subject', e: 'content-encoding', r: 'refer-to', b: 'referred-by', o: 'event', u: 'allow-events', x: 'session-expires' };
const LISTS = new Set(['via', 'contact', 'route', 'record-route']);
const key = (name) => { const n = name.trim().toLowerCase(); return COMPACT[n] || n; };

/** Split on commas that are outside quotes and angle brackets. */
function splitList(value) {
  const out = []; let quoted = false, angle = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false; } else if (c === '"') quoted = true;
    else if (c === '<') angle++; else if (c === '>') angle = Math.max(0, angle - 1);
    else if (c === ',' && !angle) { out.push(value.slice(start, i).trim()); start = i + 1; }
  }
  out.push(value.slice(start).trim());
  return out.filter(Boolean);
}

class SipMessage {
  constructor(init = {}) { this.headers = []; this.body = ''; Object.assign(this, init); }
  get isRequest() { return !!this.method; }
  get(name) { const k = key(name); const h = this.headers.find((x) => key(x[0]) === k); return h ? h[1] : undefined; }
  getAll(name) { const k = key(name); return this.headers.filter((x) => key(x[0]) === k).map((x) => x[1]); }
  add(name, value) { this.headers.push([name, String(value)]); return this; }
  set(name, value) {
    const k = key(name); const i = this.headers.findIndex((x) => key(x[0]) === k);
    if (i < 0) return this.add(name, value);
    this.headers[i] = [name, String(value)]; return this;
  }
  remove(name) { const k = key(name); this.headers = this.headers.filter((x) => key(x[0]) !== k); return this; }
  get callId() { return this.get('call-id') || ''; }
  get cseq() { const m = /^(\d+)\s+(\S+)/.exec(this.get('cseq') || ''); return m ? { num: +m[1], method: m[2].toUpperCase() } : { num: 0, method: '' }; }
  get fromTag() { return parseAddress(this.get('from')).params.tag || ''; }
  get toTag() { return parseAddress(this.get('to')).params.tag || ''; }
  get via() { return parseVia(this.get('via') || ''); }
  toBuffer() {
    const body = Buffer.from(this.body || '', 'utf8');
    const first = this.method ? `${this.method} ${this.uri} SIP/2.0` : `SIP/2.0 ${this.status} ${this.reason}`;
    const lines = this.headers.filter((h) => key(h[0]) !== 'content-length').map(([n, v]) => `${n}: ${String(v).replace(/[\r\n]+/g, ' ')}`);
    return Buffer.concat([Buffer.from(`${first}\r\n${lines.join('\r\n')}\r\nContent-Length: ${body.length}\r\n\r\n`), body]);
  }
}

/** Parse one datagram or one framed stream message. Returns null when malformed. */
function parseMessage(buf) {
  let end = buf.indexOf('\r\n\r\n'); let sep = 4;
  if (end < 0) { end = buf.indexOf('\n\n'); sep = 2; }
  if (end < 0) return null;
  const lines = buf.toString('utf8', 0, end).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
  const first = lines.shift(); const msg = new SipMessage();
  let m;
  if ((m = /^SIP\/2\.0 (\d{3}) ?(.*)$/i.exec(first))) { msg.status = +m[1]; msg.reason = m[2]; }
  else if ((m = /^([A-Za-z]+) (\S+) SIP\/2\.0$/i.exec(first))) { msg.method = m[1].toUpperCase(); msg.uri = m[2]; }
  else return null;
  for (const line of lines) {
    const i = line.indexOf(':'); if (i < 1) continue;
    const name = line.slice(0, i).trim(); const value = line.slice(i + 1).trim();
    if (LISTS.has(key(name))) for (const v of splitList(value)) msg.add(name, v); else msg.add(name, value);
  }
  let body = buf.subarray(end + sep);
  const len = parseInt(msg.get('content-length'), 10);
  if (len >= 0 && len < body.length) body = body.subarray(0, len);
  msg.body = body.toString('utf8');
  if (!msg.get('via') || !msg.get('from') || !msg.get('to') || !msg.callId || !msg.cseq.method) return null;
  return msg;
}

function parseParams(str) {
  const params = {};
  for (const p of (str || '').split(';')) {
    if (!p.trim()) continue;
    const i = p.indexOf('=');
    if (i < 0) params[p.trim().toLowerCase()] = ''; else params[p.slice(0, i).trim().toLowerCase()] = p.slice(i + 1).trim();
  }
  return params;
}

/** Parse `"Name" <sip:user@host>;tag=x` */
function parseAddress(value) {
  const v = (value || '').trim();
  let m = /^(?:"((?:[^"\\]|\\.)*)"|([^<"]*))\s*<([^>]*)>(.*)$/s.exec(v);
  if (m) return { name: (m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]).trim(), uri: m[3].trim(), params: parseParams(m[4]) };
  const i = v.indexOf(';');
  return { name: '', uri: i < 0 ? v : v.slice(0, i), params: i < 0 ? {} : parseParams(v.slice(i)) };
}

function parseUri(uri) {
  const m = /^(sips?|tel):(?:([^@]*)@)?(\[[^\]]+\]|[^:;?]*)(?::(\d+))?(;[^?]*)?(\?.*)?$/i.exec((uri || '').trim());
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  if (scheme === 'tel') return { scheme, user: m[3], host: '', port: 0, params: parseParams(m[5]) };
  let user = (m[2] || '').replace(/:.*$/, '');
  try { user = decodeURIComponent(user); } catch { /* keep raw */ }
  return { scheme, user, host: m[3], port: +m[4] || 0, params: parseParams(m[5]) };
}

function parseVia(value) {
  const m = /^SIP\s*\/\s*2\.0\s*\/\s*(\w+)\s+(\[[^\]]+\]|[^:;\s]+)(?:\s*:\s*(\d+))?\s*(;.*)?$/i.exec(value);
  return m ? { proto: m[1].toUpperCase(), host: m[2], port: +m[3] || 0, params: parseParams(m[4]) } : { proto: '', host: '', port: 0, params: {} };
}

/** Pull complete messages from a TCP/TLS byte stream. */
class StreamParser {
  constructor(onMessage) { this.buf = Buffer.alloc(0); this.onMessage = onMessage; }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      let s = 0; while (s < this.buf.length && (this.buf[s] === 13 || this.buf[s] === 10)) s++;
      if (s) this.buf = this.buf.subarray(s);
      const end = this.buf.indexOf('\r\n\r\n');
      if (end < 0) { if (this.buf.length > 65536) throw new Error('SIP header too large'); return; }
      const m = /\r?\n(?:content-length|l)[ \t]*:[ \t]*(\d+)/i.exec(this.buf.toString('latin1', 0, end));
      const total = end + 4 + (m ? +m[1] : 0);
      if (total > 1 << 20) throw new Error('SIP message too large');
      if (this.buf.length < total) return;
      const msg = parseMessage(this.buf.subarray(0, total));
      this.buf = this.buf.subarray(total);
      if (msg) this.onMessage(msg);
    }
  }
}

const quote = (s) => `"${String(s).replace(/[\r\n]+/g, ' ').replace(/(["\\])/g, '\\$1')}"`;
const escapeUser = (u) => encodeURIComponent(u).replace(/%(2B|24|26|3D|2C|3B|3F|2F)/gi, (x) => decodeURIComponent(x));

module.exports = { SipMessage, StreamParser, parseMessage, parseAddress, parseUri, parseVia, splitList, quote, escapeUser };
