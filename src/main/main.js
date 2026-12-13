'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, nativeTheme, Notification, protocol, net, safeStorage, systemPreferences, powerMonitor, shell, session, dialog } = require('electron');
const path = require('path'); const fs = require('fs'); const crypto = require('crypto'); const { pathToFileURL } = require('url');
const { Store, DEFAULTS } = require('./store'); const { UserAgent } = require('./sip/ua'); const { Recorder } = require('./recorder'); const { Updater } = require('./updater'); const pkg = require('../../package.json');

if (process.env.MIKROFON_DATA) app.setPath('userData', path.resolve(process.env.MIKROFON_DATA)); // separate profile
if (!app.requestSingleInstanceLock()) app.quit();
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.setAppUserModelId('pl.mikrofon.sip'); app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win, tray, store, ua, updater, quitting = false, pendingDial = null; const recorders = new Map(); const RENDERER = path.join(__dirname, '../renderer'); const ASSETS = path.join(__dirname, '../assets');
const pl = () => (store.config.language === 'auto' ? app.getLocale().startsWith('pl') : store.config.language === 'pl'); const T = (p, e) => (pl() ? p : e);
const send = (type, data) => { if (win && !win.isDestroyed()) win.webContents.send('event', type, data); };

function publicConfig() { return { ...store.config, accounts: store.config.accounts.map(({ password, ...a }) => ({ ...a, hasPassword: !!password })) }; }
const callList = () => (ua ? [...ua.calls.values()].map((c) => ({ ...c.info(), recording: recorders.has(c.id) })) : []);
function snapshot() { return { config: publicConfig(), status: ua?.status || { state: 'offline' }, calls: callList(), contacts: store.contacts, history: store.history, messages: store.messages, voicemail: ua?.voicemailCount || 0, update: updater.state, version: app.getVersion(), platform: process.platform, locale: app.getLocale(), dial: pendingDial }; }
const contactName = (number) => { const n = digits(number); return store.contacts.find((c) => digits(c.number) === n)?.name || ''; };
const digits = (s) => String(s || '').replace(/^sips?:/i, '').replace(/[\s().\-/]/g, '').toLowerCase();

// ---- telephony ----
async function startAgent() {
  const old = ua; ua = null; if (old) { old.removeAllListeners('status'); await old.stop(); }
  const a = store.config.accounts.find((x) => x.id === store.config.active); if (!a) { send('status', { state: 'offline' }); tray && updateTray(); return; }
  const me = new UserAgent({ ...a, password: store.unseal(a.password), codecs: store.config.codecs }, `MikroFon/${app.getVersion()}`); ua = me; me.dnd = store.config.dnd;
  me.on('status', (s) => { if (ua === me) { send('status', s); updateTray(); } }); me.on('call', () => send('calls', callList()));
  me.on('voicemail', (n) => { me.voicemailCount = n; send('voicemail', n); });
  me.on('warn', (e) => console.warn('SIP:', e.message));
  me.on('blocked', (c) => log({ number: c.number, uri: c.uri, name: contactName(c.number) || c.name, direction: 'in', answered: 0, created: Date.now(), endedAt: Date.now(), reason: 'DND' }));
  me.on('message', (m) => {
    const name = contactName(m.number) || m.name; addMessage({ peer: m.number, name, text: m.text, out: false, read: false });
    if (!win.isFocused()) notify(name || m.number, m.text.slice(0, 200), () => { show(); send('open-thread', m.number); });
  });
  me.on('newcall', (c) => {
    c.name = contactName(c.number) || c.name; c.on('pcm', (p) => send('pcm', p));
    c.on('answered', () => { focusCall(c); if (store.config.recordAll) record(c, true); }); c.on('transfer', (ok, why) => send('notice', { key: ok ? 'transferOk' : 'transferFail', detail: ok ? '' : why })); c.on('notice', (t) => send('notice', { key: 'raw', detail: t }));
    if (c.direction !== 'in') return;
    if (store.config.autoAnswer && ![...me.calls.values()].some((o) => o !== c && o.state === 'connected')) setTimeout(() => c.answer(), 800);
    else { show(true); c.note = notify(T('Połączenie przychodzące', 'Incoming call'), c.name || c.number, () => show()); if (process.platform === 'win32') win.flashFrame(true); else if (process.platform === 'darwin') app.dock?.bounce('critical'); }
  });
  me.on('ended', (c) => { record(c, false); c.note?.close(); log({ number: c.number, uri: c.uri, name: c.name, direction: c.direction, answered: c.answered, created: c.created, endedAt: c.endedAt, reason: c.reason, code: c.code }); send('ended', c.info()); send('calls', callList()); });
  me.start();
}
function log(e) { store.history.unshift({ id: crypto.randomUUID(), seen: e.direction === 'out' || !!e.answered || e.reason === 'Rejected', ...e }); store.history.length = Math.min(store.history.length, 500); store.save('history'); send('history', store.history); badge(); }
function badge() { const n = store.history.filter((h) => !h.seen).length; if (process.platform !== 'win32') app.setBadgeCount(n); }
function addMessage(m) { const x = { id: crypto.randomUUID(), at: Date.now(), read: true, ...m }; store.messages.push(x); if (store.messages.length > 2000) store.messages.shift(); store.save('messages'); send('messages', store.messages); return x; }
/** Only one call talks at a time; the rest go on hold. */
function focusCall(c) { for (const o of ua.calls.values()) if (o !== c) o.hold(true); c.hold(false); }
function record(c, on) { const r = recorders.get(c.id); if (on && !r && c.state === 'connected') { try { recorders.set(c.id, new Recorder(c, recordings())); } catch (e) { send('notice', { key: 'raw', detail: e.message }); } } else if (!on && r) { r.stop(); recorders.delete(c.id); } send('calls', callList()); }
const recordings = () => (process.env.MIKROFON_DATA ? path.join(app.getPath('userData'), 'recordings') : path.join(app.getPath('music'), 'MikroFon'));
function dial(target) {
  if (!ua) return { error: 'noAccount' }; if (!ua.ready) return { error: 'offline' }; if (!ua.toUri(target)) return { error: 'badNumber' }; if (ua.calls.size >= 6) return { error: 'tooMany' };
  for (const o of ua.calls.values()) o.hold(true); return { id: ua.call(target).id };
}

// ---- window, tray, links ----
function notify(title, body, click) { if (!Notification.isSupported()) return null; const n = new Notification({ title, body, silent: true }); n.on('click', click); n.show(); return n; }
function show(top) { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); if (top) { win.moveTop(); if (process.platform === 'darwin') app.focus({ steal: true }); } win.focus(); }
function updateTray() {
  const s = ua?.status.state || 'offline'; const text = { registered: T('Połączono', 'Online'), ready: T('Gotowy', 'Ready'), connecting: T('Łączenie…', 'Connecting…'), error: T('Brak połączenia', 'Not connected'), offline: 'Offline' }[s]; tray.setToolTip(`MikroFon – ${text}`);
  tray.setContextMenu(Menu.buildFromTemplate([{ label: T('Pokaż MikroFon', 'Show MikroFon'), click: () => show() }, { label: T('Nie przeszkadzać', 'Do not disturb'), type: 'checkbox', checked: store.config.dnd, click: (i) => setConfig({ dnd: i.checked }) }, { type: 'separator' }, { label: T('Zakończ', 'Quit'), click: () => app.quit() }]));
}
function menu() {
  const mac = process.platform === 'darwin'; const edit = { label: T('Edycja', 'Edit'), submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] };
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([{ label: 'MikroFon', submenu: [{ role: 'about' }, { label: T('Sprawdź aktualizacje…', 'Check for Updates…'), click: () => { show(); send('open-settings', 'app'); updater.check(); } }, { type: 'separator' }, { label: T('Ustawienia…', 'Settings…'), accelerator: 'Cmd+,', click: () => { show(); send('open-settings'); } }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { type: 'separator' }, { role: 'quit' }] }, edit, { role: 'windowMenu' }]) : null);
}
/** Links only prefill the number: a web page must never be able to place a call by itself. */
function openLink(u) { if (!/^(sips?|tel|callto):/i.test(u || '') || u.length > 300) return; pendingDial = u.replace(/^(tel|callto):(\/\/)?/i, '').replace(/^sips?:/i, '').replace(/[?;].*$/, ''); try { pendingDial = decodeURIComponent(pendingDial); } catch { /* keep raw */ } if (win) { show(); send('prefill', pendingDial); } }
app.on('open-url', (e, u) => { e.preventDefault(); openLink(u); }); app.on('second-instance', (_e, argv) => { show(); openLink(argv.find((a) => /^(sips?|tel|callto):/i.test(a))); });

function createWindow() {
  const b = store.config.bounds || { width: 360, height: 640 };
  win = new BrowserWindow({ ...b, minWidth: 320, minHeight: 540, show: false, title: 'MikroFon', icon: path.join(ASSETS, 'icon.png'), alwaysOnTop: store.config.alwaysOnTop, backgroundColor: nativeTheme.shouldUseDarkColors ? '#171a19' : '#f2f3f0', fullscreenable: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); win.webContents.on('will-navigate', (e) => e.preventDefault()); win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); });
  win.on('close', (e) => { store.config.bounds = win.getNormalBounds(); store.save('config'); if (!quitting) { e.preventDefault(); win.hide(); } }); win.on('focus', () => { if (process.platform === 'win32') win.flashFrame(false); });
  win.loadURL('app://ui/index.html');
}
function applySystem() { nativeTheme.themeSource = store.config.theme; win?.setAlwaysOnTop(store.config.alwaysOnTop); if (app.isPackaged && process.platform !== 'linux') app.setLoginItemSettings({ openAtLogin: store.config.openAtLogin, args: ['--hidden'] }); }
async function setConfig(patch) {
  const before = JSON.stringify(store.config.codecs); for (const [k, v] of Object.entries(patch)) if (k in DEFAULTS && !['accounts', 'active', 'bounds', 'ringtoneFile', 'ringtoneName'].includes(k)) store.config[k] = v;
  store.config.codecs = store.config.codecs.filter((c) => DEFAULTS.codecs.includes(c)); if (!store.config.codecs.length) store.config.codecs = [...DEFAULTS.codecs];
  store.save('config'); if (ua) { ua.dnd = store.config.dnd; if (JSON.stringify(store.config.codecs) !== before) ua.cfg.codecs = store.config.codecs; } applySystem(); updateTray(); if ('language' in patch) menu(); send('config', publicConfig());
}

const handlers = {
  state: () => { const s = snapshot(); pendingDial = null; return s; }, set: setConfig,
  saveAccount: async (a) => {
    const old = store.config.accounts.find((x) => x.id === a.id); const s = (v, n = 200) => String(v ?? '').trim().slice(0, n);
    const acc = { id: old?.id || crypto.randomUUID(), label: s(a.label), domain: s(a.domain), proxy: s(a.proxy), username: s(a.username), authId: s(a.authId), displayName: s(a.displayName), transport: ['UDP', 'TCP', 'TLS'].includes(a.transport) ? a.transport : 'UDP', srtp: ['off', 'optional', 'required'].includes(a.srtp) ? a.srtp : 'off', stun: s(a.stun), localPort: Math.min(65535, Math.max(0, parseInt(a.localPort, 10) || 0)), verifyTls: a.verifyTls !== false, register: a.register !== false, voicemail: s(a.voicemail), password: a.password ? store.seal(String(a.password)) : old?.password || '' };
    if (!acc.domain || !acc.username || /[\s<>@;]/.test(acc.domain + acc.username)) return { error: 'badAccount' };
    if (old) Object.assign(old, acc); else store.config.accounts.push(acc); store.config.active = acc.id; store.save('config'); send('config', publicConfig()); await startAgent(); return { id: acc.id };
  },
  deleteAccount: async (id) => { store.config.accounts = store.config.accounts.filter((a) => a.id !== id); if (store.config.active === id) { store.config.active = store.config.accounts[0]?.id || null; await startAgent(); } store.save('config'); send('config', publicConfig()); },
  activate: async (id) => { store.config.active = store.config.accounts.some((a) => a.id === id) ? id : null; store.save('config'); send('config', publicConfig()); await startAgent(); },
  dial, reconnect: () => { if (ua) ua.stopped ? startAgent() : ua.reconnect(); },
  call: (id, action, arg) => {
    const c = ua?.calls.get(id); if (!c) return;
    if (action === 'answer') c.answer(); else if (action === 'hangup') c.hangup(); else if (action === 'reject') c.reject(); else if (action === 'hold') { if (arg) c.hold(true); else focusCall(c); } else if (action === 'mute') { c.muted = !!arg; send('calls', callList()); } else if (action === 'dtmf') c.dtmf(String(arg), store.config.dtmf); else if (action === 'record') record(c, !!arg);
    else if (action === 'transfer') { const u = ua.toUri(arg); if (u) c.transfer(u); else return { error: 'badNumber' }; } else if (action === 'join') { const o = ua.calls.get(arg); if (o?.state === 'connected') c.transferTo(o); }
  },
  saveContact: (c) => { const x = { id: c.id || crypto.randomUUID(), name: String(c.name || '').trim().slice(0, 100), number: String(c.number || '').trim().slice(0, 200) }; if (!x.number) return { error: 'badNumber' }; if (!x.name) x.name = x.number; const i = store.contacts.findIndex((o) => o.id === x.id); if (i < 0) store.contacts.push(x); else store.contacts[i] = x; store.contacts.sort((a, b) => a.name.localeCompare(b.name)); store.save('contacts'); send('contacts', store.contacts); return {}; },
  deleteContact: (id) => { store.contacts = store.contacts.filter((c) => c.id !== id); store.save('contacts'); send('contacts', store.contacts); },
  clearHistory: () => { store.history = []; store.save('history'); send('history', []); badge(); }, deleteHistory: (id) => { store.history = store.history.filter((h) => h.id !== id); store.save('history'); send('history', store.history); badge(); },
  seen: () => { if (store.history.every((h) => h.seen)) return; store.history.forEach((h) => { h.seen = true; }); store.save('history'); send('history', store.history); badge(); },
  message: async (to, text) => { text = String(text).slice(0, 4000); const peer = String(to).trim().replace(/^sips?:/i, ''); if (!ua?.ready) return { error: 'offline' }; if (!ua.toUri(peer)) return { error: 'badNumber' }; const m = addMessage({ peer, name: contactName(peer), text, out: true, state: 'sending' }); const r = await ua.message(peer, text); m.state = r.ok ? 'sent' : 'failed'; m.detail = r.ok ? '' : `${r.code || ''} ${r.reason || ''}`.trim(); store.save('messages'); send('messages', store.messages); return {}; },
  readThread: (peer) => { let n = 0; for (const m of store.messages) if (m.peer === peer && !m.read) { m.read = true; n++; } if (n) { store.save('messages'); send('messages', store.messages); } },
  deleteThread: (peer) => { store.messages = store.messages.filter((m) => m.peer !== peer); store.save('messages'); send('messages', store.messages); },
  pickRingtone: async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: T('Dźwięk', 'Audio'), extensions: ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'flac'] }] }); if (r.canceled || !r.filePaths[0]) return {};
    try { const src = r.filePaths[0]; if (fs.statSync(src).size > 20 * 1024 * 1024) return { error: 'fileTooBig' }; const name = `ringtone-${Date.now()}${path.extname(src).toLowerCase()}`; fs.copyFileSync(src, path.join(app.getPath('userData'), name)); const old = store.config.ringtoneFile; if (old) fs.rmSync(path.join(app.getPath('userData'), path.basename(old)), { force: true }); Object.assign(store.config, { ringtoneFile: name, ringtoneName: path.basename(src, path.extname(src)).slice(0, 80), ringtone: 'custom' }); store.save('config'); send('config', publicConfig()); return { ok: true }; } catch { return { error: 'badRingtone' }; }
  },
  updateCheck: () => updater.check(), updateInstall: async () => { if (ua?.calls.size) return { error: 'inCall' }; if (await updater.install()) app.quit(); return {}; },
  openRecordings: () => { fs.mkdirSync(recordings(), { recursive: true }); return shell.openPath(recordings()); }, micAccess: async () => (process.platform === 'darwin' && !app.commandLine.hasSwitch('use-fake-device-for-media-stream') ? systemPreferences.askForMediaAccess('microphone') : true),
};
const trusted = (e) => e.senderFrame?.url.startsWith('app://ui/');
for (const [n, fn] of Object.entries(handlers)) ipcMain.handle(n, (e, ...a) => { if (!trusted(e)) throw new Error('Forbidden'); return fn(...a); });
ipcMain.on('mic', (e, b) => { if (!trusted(e) || !ua || !(b instanceof ArrayBuffer || ArrayBuffer.isView(b))) return; const pcm = b instanceof Int16Array ? b : new Int16Array(b); if (pcm.length !== 320) return; for (const c of ua.calls.values()) if (!c.held && (c.state === 'connected' || c.state === 'early')) c.sendMic(pcm); });

app.whenReady().then(async () => {
  store = new Store(app.getPath('userData'), safeStorage); nativeTheme.themeSource = store.config.theme;
  protocol.handle('app', (r) => { const u = new URL(r.url); if (u.host === 'ui' && u.pathname === '/custom-ringtone') { const own = store.config.ringtoneFile && path.join(app.getPath('userData'), path.basename(store.config.ringtoneFile)); return own && fs.existsSync(own) ? net.fetch(pathToFileURL(own).href) : new Response('', { status: 404 }); } const f = path.normalize(path.join(RENDERER, decodeURIComponent(u.pathname))); if (u.host !== 'ui' || !f.startsWith(RENDERER + path.sep)) return new Response('', { status: 404 }); return net.fetch(pathToFileURL(f).href); });
  const ok = (p) => ['media', 'speaker-selection'].includes(p); session.defaultSession.setPermissionRequestHandler((_w, p, cb) => cb(ok(p))); session.defaultSession.setPermissionCheckHandler((_w, p) => ok(p));
  updater = new Updater({ ...pkg.update, url: app.isPackaged || process.env.MIKROFON_DATA ? pkg.update?.url : '', version: app.getVersion(), dir: path.join(app.getPath('userData'), 'updates'), fetch: (u, o) => net.fetch(u, o) }); updater.on('state', (s) => send('update', s));
  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png'))); if (process.platform !== 'darwin') tray.on('click', () => show());
  if (app.isPackaged) for (const p of ['sip', 'sips']) if (process.platform !== 'darwin') app.setAsDefaultProtocolClient(p);
  menu(); createWindow(); updateTray(); applySystem(); badge(); openLink(process.argv.find((a) => /^(sips?|tel|callto):/i.test(a))); startAgent();
  powerMonitor.on('resume', () => setTimeout(() => ua?.reconnect(), 2000));
  const auto = () => { if (store.config.autoUpdate) updater.check(); }; setTimeout(auto, 8000); setInterval(auto, 4 * 3600e3);
});
app.on('activate', () => show()); app.on('window-all-closed', () => {});
let cleaned = false;
app.on('before-quit', (e) => {
  quitting = true; if (cleaned) return; e.preventDefault(); cleaned = true;
  (async () => { for (const r of recorders.values()) r.stop(); recorders.clear(); if (updater?.state.status === 'ready' && store.config.autoUpdate) await updater.install({ relaunch: false }); if (ua) await Promise.race([ua.stop(), new Promise((r) => setTimeout(r, 2500))]); })().catch((err) => console.error(err)).finally(() => app.quit());
});
