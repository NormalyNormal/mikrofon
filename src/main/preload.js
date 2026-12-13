'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const CALLS = ['state', 'set', 'saveAccount', 'deleteAccount', 'activate', 'dial', 'call', 'saveContact', 'deleteContact', 'clearHistory', 'deleteHistory', 'seen', 'message', 'readThread', 'deleteThread', 'reconnect', 'updateCheck', 'updateInstall', 'openRecordings', 'micAccess', 'pickRingtone'];
contextBridge.exposeInMainWorld('api', {
  ...Object.fromEntries(CALLS.map((n) => [n, (...a) => ipcRenderer.invoke(n, ...a)])),
  mic: (buffer) => ipcRenderer.send('mic', buffer),
  on: (fn) => { ipcRenderer.on('event', (_e, type, data) => fn(type, data)); },
});
