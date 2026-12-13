'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path');
test('every ringtone parses, has a sensible length and a name in both languages', async () => {
  const { RINGTONES, GROUPS, score } = await import('../src/renderer/ringtones.js'); const i18n = fs.readFileSync(path.join(__dirname, '../src/renderer/i18n.js'), 'utf8');
  for (const [id, r] of Object.entries(RINGTONES)) { const s = score(id); assert.ok(s.notes.length > 1 && s.length >= 18 && s.length < 38, `${id}: ${s.length}`); assert.ok(s.notes.every((n) => n.freqs.every((f) => f > 60 && f < 5000) && n.len > 0.015), id); assert.ok(GROUPS.includes(r.group)); assert.ok(i18n.includes(`rt_${id}: [`), id); }
  assert.ok(Object.keys(RINGTONES).length >= 40);
});
test('every text used by the interface is translated', async () => {
  const { keys } = await import('../src/renderer/i18n.js'); const have = new Set(keys()); const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8'); const old = [...app.matchAll(/\bt\('([\w]+)'\)/g), ...app.matchAll(/\b(?:toggle|field|choose|check)\('(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(old)].filter((k) => !have.has(k)), []);
});
