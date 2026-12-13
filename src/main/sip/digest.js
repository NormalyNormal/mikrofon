'use strict';
// HTTP digest for SIP (RFC 2617 / RFC 8760): MD5, SHA-256 and their -sess variants.
const crypto = require('crypto');

function parseChallenge(value) {
  const m = /^\s*Digest\s+(.*)$/is.exec(value || ''); if (!m) return null;
  const out = {}; const re = /([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g; let p;
  while ((p = re.exec(m[1]))) out[p[1].toLowerCase()] = p[2] !== undefined ? p[2] : p[3];
  return out;
}

const HASHES = { md5: 'md5', 'sha-256': 'sha256' };
const base = (alg) => (alg || 'MD5').toLowerCase().replace(/-sess$/, '');

function pickChallenge(values) {
  const usable = values.map(parseChallenge).filter((c) => c && c.nonce && HASHES[base(c.algorithm)]
    && (!c.qop || c.qop.toLowerCase().split(/\s*,\s*/).includes('auth')));
  return usable.find((c) => base(c.algorithm) === 'sha-256') || usable[0] || null;
}

function authorize(c, { method, uri, username, password, nc = 1, cnonce = crypto.randomBytes(8).toString('hex') }) {
  const h = (s) => crypto.createHash(HASHES[base(c.algorithm)]).update(s, 'utf8').digest('hex');
  const ncs = nc.toString(16).padStart(8, '0');
  let ha1 = h(`${username}:${c.realm || ''}:${password}`);
  if (/-sess$/i.test(c.algorithm || '')) ha1 = h(`${ha1}:${c.nonce}:${cnonce}`);
  const ha2 = h(`${method}:${uri}`);
  const response = c.qop ? h(`${ha1}:${c.nonce}:${ncs}:${cnonce}:auth:${ha2}`) : h(`${ha1}:${c.nonce}:${ha2}`);
  const q = (s) => String(s).replace(/(["\\])/g, '\\$1');
  let v = `Digest username="${q(username)}", realm="${c.realm || ''}", nonce="${c.nonce}", uri="${uri}", response="${response}"`;
  if (c.algorithm) v += `, algorithm=${c.algorithm}`;
  if (c.opaque !== undefined) v += `, opaque="${c.opaque}"`;
  if (c.qop) v += `, qop=auth, nc=${ncs}, cnonce="${cnonce}"`;
  else if (/-sess$/i.test(c.algorithm || '')) v += `, cnonce="${cnonce}"`;
  return v;
}

module.exports = { parseChallenge, pickChallenge, authorize };
