'use strict';
// Over-the-air updates. The release manifest is signed with Ed25519 and lists SHA-512 sums,
// so a compromised download server cannot push code to users.
const crypto = require('crypto'); const fs = require('fs'); const path = require('path'); const { spawn, execFile } = require('child_process'); const { EventEmitter } = require('events');
const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, (e, out) => (e ? rej(e) : res(out))));

function newer(a, b) { const p = (v) => v.split('.').map(Number); const x = p(a), y = p(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; }
function openManifest(text, publicKey) {
  const { manifest, signature } = JSON.parse(text); const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  if (typeof manifest !== 'string' || !crypto.verify(null, Buffer.from(manifest), key, Buffer.from(String(signature), 'base64'))) throw new Error('BAD_SIGNATURE');
  const m = JSON.parse(manifest); if (!/^\d+\.\d+\.\d+$/.test(m.version)) throw new Error('BAD_MANIFEST'); return m;
}
const allowed = (u) => u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1');

class Updater extends EventEmitter {
  constructor({ url, publicKey, version, dir, fetch = globalThis.fetch, platform = process.platform, arch = process.arch, execPath = process.execPath, appImage = process.env.APPIMAGE }) { super(); Object.assign(this, { url, publicKey, version, dir, fetch, platform, arch, execPath, appImage }); this.state = { status: url ? 'idle' : 'disabled' }; }
  #set(status, extra = {}) { this.state = { status, ...extra }; this.emit('state', this.state); }
  get target() { return `${this.platform}-${this.arch}${this.platform === 'linux' && !this.appImage ? '-deb' : ''}`; }

  async check() {
    if (!this.url || ['checking', 'downloading', 'ready', 'installing'].includes(this.state.status)) return this.state;
    this.#set('checking');
    try {
      const url = new URL(this.url); if (!allowed(url)) throw new Error('INSECURE_URL');
      const r = await this.fetch(url.href, { cache: 'no-store' }); if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const m = openManifest(await r.text(), this.publicKey); if (!newer(m.version, this.version)) { this.#set('current'); return this.state; }
      const f = m.files[this.target]; if (!f) { this.#set('current'); return this.state; }
      await this.#download(m, f, new URL(f.url, url));
    } catch (e) { this.#set('error', { message: e.message }); }
    return this.state;
  }
  async #download(m, f, url) {
    if (!allowed(url)) throw new Error('INSECURE_URL'); fs.rmSync(this.dir, { recursive: true, force: true }); fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = path.join(this.dir, path.basename(url.pathname).replace(/[^\w.-]/g, '_')); this.#set('downloading', { version: m.version, percent: 0 });
    const r = await this.fetch(url.href); if (!r.ok) throw new Error(`HTTP ${r.status}`); const hash = crypto.createHash('sha512'); const fd = fs.openSync(file, 'wx', 0o700); let n = 0, shown = 0;
    try { for await (const chunk of r.body) { n += chunk.length; if (n > f.size) throw new Error('BAD_SIZE'); hash.update(chunk); fs.writeSync(fd, chunk); const p = Math.floor((n / f.size) * 100); if (p > shown) { shown = p; this.#set('downloading', { version: m.version, percent: p }); } } } finally { fs.closeSync(fd); }
    if (n !== f.size || hash.digest('base64') !== f.sha512) { fs.rmSync(file, { force: true }); throw new Error('BAD_CHECKSUM'); }
    this.file = file; this.sum = f.sha512; this.#set('ready', { version: m.version, notes: m.notes || '' });
  }

  /** Start the installation; the caller must quit the app right after this resolves. */
  async install({ relaunch = true } = {}) {
    if (this.state.status !== 'ready') return false; const { version } = this.state; const before = this.state;
    if (crypto.createHash('sha512').update(fs.readFileSync(this.file)).digest('base64') !== this.sum) { this.#set('error', { message: 'BAD_CHECKSUM' }); return false; }
    this.#set('installing', { version });
    try { if (this.platform === 'darwin') await this.#mac(relaunch); else if (this.platform === 'win32') this.#detach(this.file, ['--updated', '/S', ...(relaunch ? ['--force-run'] : [])]); else await this.#linux(relaunch); return true; } catch (e) { this.#set('ready', { ...before, problem: e.message }); return false; }
  }
  #detach(cmd, args) { spawn(cmd, args, { detached: true, stdio: 'ignore', cwd: path.dirname(this.dir) }).unref(); }
  async #mac(relaunch) {
    const bundle = path.resolve(this.execPath, '../../..'); if (!bundle.endsWith('.app')) throw new Error('NOT_PACKAGED');
    if (/\/AppTranslocation\/|^\/Volumes\//.test(bundle)) throw new Error('MOVE_TO_APPLICATIONS'); const parent = path.dirname(bundle);
    try { fs.accessSync(parent, fs.constants.W_OK); fs.accessSync(bundle, fs.constants.W_OK); } catch { throw new Error('NO_PERMISSION'); }
    const stage = fs.mkdtempSync(path.join(parent, '.mikrofon-update-'));
    try {
      await run('/usr/bin/ditto', ['-xk', this.file, stage]); const app = fs.readdirSync(stage).find((x) => x.endsWith('.app')); if (!app) throw new Error('BAD_PACKAGE');
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', path.join(stage, app)]);
      // Swap after this process has gone; put the old version back if the swap fails.
      const script = 'i=0; while kill -0 "$1" 2>/dev/null && [ $i -lt 150 ]; do sleep 0.2; i=$((i+1)); done; kill -0 "$1" 2>/dev/null && { rm -rf "$4"; exit 1; }; mv "$2" "$4/old" && { mv "$3" "$2" || mv "$4/old" "$2"; }; rm -rf "$4"; [ "$5" = 1 ] && open "$2"';
      this.#detach('/bin/sh', ['-c', script, 'update', String(process.pid), bundle, path.join(stage, app), stage, relaunch ? '1' : '0']);
    } catch (e) { fs.rmSync(stage, { recursive: true, force: true }); throw e; }
  }
  async #linux(relaunch) {
    const start = 'i=0; while kill -0 "$1" 2>/dev/null && [ $i -lt 150 ]; do sleep 0.2; i=$((i+1)); done; exec "$2"';
    if (this.appImage) { const tmp = `${this.appImage}.new`; fs.copyFileSync(this.file, tmp); fs.chmodSync(tmp, 0o755); fs.renameSync(tmp, this.appImage); if (relaunch) this.#detach('/bin/sh', ['-c', start, 'update', String(process.pid), this.appImage]); return; }
    if (!relaunch) throw new Error('NEEDS_PASSWORD'); await run('pkexec', ['dpkg', '-i', this.file]); this.#detach('/bin/sh', ['-c', start, 'update', String(process.pid), this.execPath]);
  }
}
module.exports = { Updater, openManifest, newer };
