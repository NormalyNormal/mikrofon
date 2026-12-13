'use strict';
// JSON persistence with atomic writes. Passwords are encrypted with the OS key store when available.
const fs = require('fs'); const path = require('path');
const DEFAULTS = {
  accounts: [], active: null, dnd: false, autoAnswer: false, dtmf: 'auto', recordAll: false, codecs: ['G722', 'PCMA', 'PCMU'],
  mic: 'default', speaker: 'default', ringer: 'default', ringtone: 'classic', ringtoneFile: null, ringtoneName: '', volume: 1, micGain: 1, echo: true, noise: true, agc: true,
  language: 'auto', theme: 'system', openAtLogin: false, alwaysOnTop: false, autoUpdate: true, bounds: null,
};
class Store {
  constructor(dir, safe) { this.dir = dir; this.safe = safe; fs.mkdirSync(dir, { recursive: true }); this.config = { ...DEFAULTS, ...this.read('config', {}) }; this.contacts = this.read('contacts', []); this.history = this.read('history', []); this.messages = this.read('messages', []); }
  read(name, fallback) {
    const f = path.join(this.dir, `${name}.json`);
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') { try { fs.copyFileSync(f, `${f}.broken`); } catch { /* unreadable */ } } return fallback; }
  }
  save(name) { const f = path.join(this.dir, `${name}.json`); fs.writeFileSync(`${f}.tmp`, JSON.stringify(this[name], null, 1), { mode: 0o600 }); fs.renameSync(`${f}.tmp`, f); }
  seal(text) { if (!text) return ''; try { if (this.safe.isEncryptionAvailable()) return `enc:${this.safe.encryptString(text).toString('base64')}`; } catch { /* fall through */ } return `raw:${text}`; }
  unseal(v) { if (!v) return ''; if (v.startsWith('raw:')) return v.slice(4); try { return this.safe.decryptString(Buffer.from(v.slice(4), 'base64')); } catch { return ''; } }
}
module.exports = { Store, DEFAULTS };
