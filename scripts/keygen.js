'use strict';
// Creates the key pair that signs OTA updates. The private key must never be published.
const crypto = require('crypto'); const fs = require('fs'); const path = require('path'); const root = path.join(__dirname, '..'); const file = path.join(root, 'keys/update-private.pem');
if (fs.existsSync(file)) { console.error('keys/update-private.pem already exists; installed apps trust only that key.'); process.exit(1); }
const k = crypto.generateKeyPairSync('ed25519'); fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, k.privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
const p = path.join(root, 'package.json'); const pkg = JSON.parse(fs.readFileSync(p)); pkg.update.publicKey = k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'); fs.writeFileSync(p, `${JSON.stringify(pkg, null, 2)}\n`); console.log('Key pair created. Back up keys/update-private.pem.');
