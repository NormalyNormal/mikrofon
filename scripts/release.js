'use strict';
// Writes dist/update.json: the signed list of packages that installed apps check for updates.
const crypto = require('crypto'); const fs = require('fs'); const path = require('path'); const root = path.join(__dirname, '..'); const pkg = require('../package.json'); const { openManifest } = require('../src/main/updater'); const v = pkg.version; const out = path.resolve(process.argv[2] || path.join(root, 'dist'));
const names = { 'darwin-arm64': `mac-arm64.zip`, 'darwin-x64': `mac-x64.zip`, 'win32-x64': `win-x64.exe`, 'linux-x64': `linux-x86_64.AppImage`, 'linux-x64-deb': `linux-amd64.deb` }; const files = {};
for (const [k, n] of Object.entries(names)) { const name = `MikroFon-${v}-${n}`; const f = path.join(out, name); if (!fs.existsSync(f)) { console.warn(`missing: ${name}`); continue; } const b = fs.readFileSync(f); files[k] = { url: name, size: b.length, sha512: crypto.createHash('sha512').update(b).digest('base64') }; }
const manifest = JSON.stringify({ version: v, files }); const key = fs.readFileSync(path.join(root, 'keys/update-private.pem')); const text = JSON.stringify({ manifest, signature: crypto.sign(null, Buffer.from(manifest), key).toString('base64') }); openManifest(text, pkg.update.publicKey);
fs.writeFileSync(path.join(out, 'update.json'), text); console.log(`update.json: ${v}, ${Object.keys(files).join(', ')}`);
