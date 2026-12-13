'use strict';
// SDP offer/answer for a single audio stream (RFC 3264), with SDES-SRTP (RFC 4568).
const crypto = require('crypto');

const CODECS = {
  G722: { pt: 9, name: 'G722', rate: 8000 },
  PCMA: { pt: 8, name: 'PCMA', rate: 8000 },
  PCMU: { pt: 0, name: 'PCMU', rate: 8000 },
};
const STATIC = { 0: 'PCMU/8000', 8: 'PCMA/8000', 9: 'G722/8000' };
const SUITES = { AES_CM_128_HMAC_SHA1_80: 10, AES_CM_128_HMAC_SHA1_32: 4 };
const FLIP = { sendrecv: 'sendrecv', sendonly: 'recvonly', recvonly: 'sendonly', inactive: 'inactive' };

const newCrypto = (tag = '1', suite = 'AES_CM_128_HMAC_SHA1_80') => ({ tag, suite, key: crypto.randomBytes(30) });

function parseSdp(text) {
  const session = { conn: null, dir: null, media: [] }; let cur = null;
  for (const line of (text || '').split(/\r?\n/)) {
    const t = line[0]; const v = line.slice(2); let m;
    if (line[1] !== '=') continue;
    if (t === 'm') {
      const [type, port, proto, ...fmts] = v.trim().split(/\s+/);
      cur = { type, port: parseInt(port, 10) || 0, proto: proto || '', fmts, rtpmap: {}, crypto: [], conn: null, dir: null, line: v.trim() };
      session.media.push(cur);
    } else if (t === 'c') { m = /^IN IP[46] ([^\s/]+)/.exec(v); if (m) (cur || session).conn = m[1]; } else if (t === 'a') {
      if (/^(sendrecv|sendonly|recvonly|inactive)\s*$/.test(v)) (cur || session).dir = v.trim();
      else if (cur && (m = /^rtpmap:(\d+)\s+([^/\s]+)\/(\d+)/.exec(v))) cur.rtpmap[m[1]] = `${m[2].toUpperCase()}/${m[3]}`;
      else if (cur && (m = /^crypto:(\d+)\s+(\S+)\s+inline:([A-Za-z0-9+/=]+)/.exec(v))) {
        const key = Buffer.from(m[3], 'base64');
        if (SUITES[m[2]] && key.length === 30) cur.crypto.push({ tag: m[1], suite: m[2], key });
      }
    }
  }
  for (const md of session.media) { md.conn = md.conn || session.conn; md.dir = md.dir || session.dir || 'sendrecv'; }
  return session;
}

/** Find usable audio in a remote description. `srtp`: off | optional | required */
function selectAudio(remote, enabled, srtp) {
  for (let index = 0; index < remote.media.length; index++) {
    const m = remote.media[index];
    if (m.type !== 'audio' || !m.port || !/^(UDP\/TLS\/)?RTP\/S?AVPF?$/.test(m.proto) || /^UDP/.test(m.proto)) continue;
    const secure = /SAVP/.test(m.proto);
    if (secure && (srtp === 'off' || !m.crypto.length)) continue;
    if (srtp === 'required' && !m.crypto.length) continue;
    const codecs = []; let dtmf = null;
    for (const f of m.fmts) {
      const map = m.rtpmap[f] || STATIC[f]; if (!map) continue;
      if (map === 'TELEPHONE-EVENT/8000') dtmf = +f;
      const [name, rate] = map.split('/');
      if (enabled.includes(name) && CODECS[name] && +rate === CODECS[name].rate) codecs.push({ name, pt: +f });
    }
    if (!codecs.length) continue;
    return { index, codecs, dtmf, address: m.conn, port: m.port, dir: m.dir, proto: m.proto, crypto: srtp === 'off' ? null : m.crypto[0] || null };
  }
  return null;
}

function build({ id, version, address, port, codecs, dtmf, dir, proto, crypto: keys, mirror, index = 0 }) {
  const fam = address.includes(':') ? 'IP6' : 'IP4';
  const audio = [`m=audio ${port} ${proto} ${[...codecs.map((c) => c.pt), ...(dtmf == null ? [] : [dtmf])].join(' ')}`];
  for (const c of codecs) audio.push(`a=rtpmap:${c.pt} ${c.name}/8000`);
  if (dtmf != null) audio.push(`a=rtpmap:${dtmf} telephone-event/8000`, `a=fmtp:${dtmf} 0-16`);
  for (const k of keys || []) audio.push(`a=crypto:${k.tag} ${k.suite} inline:${k.key.toString('base64')}`);
  audio.push('a=ptime:20', `a=${dir}`);
  // An answer must carry the same number of m-lines as the offer; unused ones are refused with port 0.
  const media = mirror ? mirror.media.flatMap((m, i) => (i === index ? audio : [`m=${m.line.replace(/^(\S+) \S+/, '$1 0')}`])) : audio;
  return ['v=0', `o=- ${id} ${version} IN ${fam} ${address}`, 's=-', `c=IN ${fam} ${address}`, 't=0 0', ...media, ''].join('\r\n');
}

module.exports = { CODECS, SUITES, FLIP, parseSdp, selectAudio, build, newCrypto };
