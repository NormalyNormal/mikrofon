// Built-in ringtones, synthesised so no sound files are needed.
// Each note: [frequencies, start (s), length (s)]. `fade` notes die away like a struck bar or bell.
const bell = (at) => Array.from({ length: 20 }, (_, i) => [[i % 2 ? 1060 : 1330], at + i * 0.045, 0.045]);
export const RINGTONES = {
  classic: { period: 3, volume: 0.12, notes: [[[659, 1318], 0, 0.17], [[784, 1568], 0.18, 0.17], [[988, 1976], 0.36, 0.17], [[659, 1318], 0.9, 0.17], [[784, 1568], 1.08, 0.17], [[988, 1976], 1.26, 0.17]] },
  bell: { period: 4, volume: 0.16, notes: [...bell(0), ...bell(1.3)] },
  digital: { period: 2.5, volume: 0.11, wave: 'square', notes: [0, 0.12, 0.24, 0.7, 0.82, 0.94].map((t) => [[1046], t, 0.08]) },
  marimba: { period: 3.2, volume: 0.22, fade: true, notes: [523, 659, 784, 1046, 784, 659, 880, 1046].map((f, i) => [[f, f * 4], i * 0.17, 0.4]) },
  chime: { period: 3.5, volume: 0.2, fade: true, notes: [[[784, 1568], 0, 1], [[622, 1244], 0.55, 1.5]] },
  calm: { period: 4, volume: 0.14, fade: true, notes: [[[392], 0, 1.4], [[494], 0.45, 1.4], [[587], 0.9, 1.8]] },
};
export const ringtone = (id) => RINGTONES[id] || RINGTONES.classic;

/** Schedule one pass of a ringtone; returns its length in seconds. */
export function playRingtone(ctx, id, at = ctx.currentTime + 0.05) {
  const r = ringtone(id); let end = 0;
  for (const [freqs, start, len] of r.notes) {
    const t = at + start; const g = ctx.createGain(); g.connect(ctx.destination); end = Math.max(end, start + len);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(r.volume, t + 0.006);
    if (r.fade) g.gain.exponentialRampToValueAtTime(0.0005, t + len); else { g.gain.setValueAtTime(r.volume, t + len - 0.012); g.gain.linearRampToValueAtTime(0, t + len); }
    freqs.forEach((f, i) => { const o = ctx.createOscillator(); const v = ctx.createGain(); o.type = r.wave || 'sine'; o.frequency.value = f; v.gain.value = i ? 0.35 : 1; o.connect(v).connect(g); o.start(t); o.stop(t + len); });
  }
  return end;
}
