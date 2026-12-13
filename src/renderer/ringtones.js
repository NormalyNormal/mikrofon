// Built-in ringtones: original tunes plus a few public-domain classics, synthesised so no sound files are needed.
// Score: notes separated by spaces, `+` joins a chord, `_` is a rest, `*n` sets the length in steps.
// `score` is the main phrase and B[id] the contrasting one; arrange() develops them into 20-30 seconds.

// volume, note ring-out (steps added), partials [ratio, gain], decay shape
const SOUND = {
  marimba: { v: 0.2, ring: 2, fade: true, p: [[1, 1], [4, 0.25]] }, bells: { v: 0.15, ring: 6, fade: true, p: [[1, 1], [2.76, 0.35], [5.4, 0.12]] }, glass: { v: 0.16, ring: 4, fade: true, p: [[1, 1], [3, 0.2]] },
  piano: { v: 0.18, ring: 3, fade: true, p: [[1, 1], [2, 0.45], [3, 0.2], [4, 0.1]] }, pluck: { v: 0.27, ring: 1, fade: true, wave: 'triangle', p: [[1, 1], [2, 0.3]] }, soft: { v: 0.17, ring: 2, fade: true, p: [[1, 1], [2, 0.12]] },
  synth: { v: 0.11, ring: 0, wave: 'sawtooth', p: [[1, 1], [1.006, 0.8]] }, retro: { v: 0.12, ring: 0, wave: 'square', p: [[1, 1]] }, tone: { v: 0.13, ring: 0, p: [[1, 1], [2, 0.35]] }, whistle: { v: 0.18, ring: 0, p: [[1, 1]] },
};
const T = (group, sound, step, score, gap = 1) => ({ group, sound, step, score, gap }); const times = (s, n) => Array(n).fill(s).join(' ');
export const RINGTONES = {
  classic: T('phones', 'tone', 0.18, 'E5 G5 B5 _*2 E5 G5 B5', 1.5), bell: T('phones', 'tone', 0.045, `${times('E6 C6', 11)} _*8 ${times('E6 C6', 11)}`, 1.8), digital: T('phones', 'retro', 0.1, 'C6 _ C6 _ C6 _*3 C6 _ C6 _ C6', 1.4), office: T('phones', 'tone', 0.05, `${times('A5 F5', 10)} _*6 ${times('A5 F5', 10)}`, 1.8), american: T('phones', 'tone', 0.06, times('A4+B4 A4+C5', 16), 2.5), beeper: T('phones', 'retro', 0.07, `${times('A6 _', 4)} _*5 ${times('A6 _', 4)}`, 1.4), trill: T('phones', 'whistle', 0.05, `${times('G6 E6', 6)} _*4 ${times('A6 F6', 6)} _*4 ${times('B6 G6', 6)}`, 1.5),
  marimba: T('modern', 'marimba', 0.17, 'C5 E5 G5 C6 G5 E5 A5 C6'), aurora: T('modern', 'glass', 0.15, 'D5 A5 F#5 D6*2 C#6 A5*2 B5 F#5 A5 E6*3'), pulse: T('modern', 'synth', 0.12, 'A4 _ A4 C5 _ E5 _ D5 A4 _ A4 C5 _ G5 _ E5'), orbit: T('modern', 'marimba', 0.13, 'G4 D5 B4 G5 D5 B5 G5 D6 E4 B4 G4 E5 B4 G5 E5 B5'), skyline: T('modern', 'piano', 0.16, 'F4+C5 A5 G5 C5 D5+F5 C6 A5 G5 A#4+F5 D6 C6 F5 C5+E5*3'), neon: T('modern', 'synth', 0.1, 'E5 B4 E5 G5 _ F#5 _ D5 E5 B4 E5 A5 _ G5 _ F#5'), spark: T('modern', 'pluck', 0.1, 'C6 G5 E6 C6 G6 _*2 B5 F5 D6 B5 F6 _*2 C6 E6 G6 C7*2'), metro: T('modern', 'pluck', 0.14, 'D5 D5 _ F5 _ G5 A5 _ C6 A5 _ G5 _ F5 D5 _'), wave: T('modern', 'glass', 0.14, 'E5 G#5 B5 E6 B5 G#5 F#5 A5 C#6 F#6 C#6 A5'), bounce: T('modern', 'marimba', 0.12, 'C5 _ C6 _ G5 G5 _ E5 F5 _ F6 _ C6 C6 _ A5'),
  sunrise: T('calm', 'soft', 0.3, 'G4 B4 D5*2 E5 D5 B4*2 A4 D5 F#5*3'), calm: T('calm', 'soft', 0.4, 'G4 B4 D5*3'), chime: T('calm', 'bells', 0.5, 'G5 D#5*2', 1.5), lake: T('calm', 'glass', 0.28, 'A4+E5*2 C5 B4 F4+C5*2 A4 G4 C4+G4*4'), feather: T('calm', 'bells', 0.22, 'B5 G5 D6*2 A5 E5 C6*3'), night: T('calm', 'soft', 0.32, 'E4 B4 F#5 G5*2 D4 A4 E5 F#5*3'), zen: T('calm', 'bells', 0.6, 'C4 G4 D5*2', 2), garden: T('calm', 'marimba', 0.2, 'D5 F#5 A5 _ B5 A5 _ F#5 E5 _ G5 _ D5*3'),
  arcade: T('fun', 'retro', 0.08, 'C5 E5 G5 C6 _ G5 C6*3 _ D5 F#5 A5 D6 _ A5 D6*3'), robot: T('fun', 'retro', 0.07, 'C4 C6 D4 A5 _ F4 F6 _*2 G4 D6 C4 C6 _ E6 E6'), coin: T('fun', 'retro', 0.09, 'B5 E6*4 _*2 B5 E6*4 _*2 D6 G6*5'), birds: T('fun', 'whistle', 0.05, 'E7 G7 A7 _*4 E7 G7 A7 G7 _*6 C7 F7 _ C7 F7 _ D7 G7 A7'), disco: T('fun', 'synth', 0.12, 'A4 A5 A4 A5 F4 F5 F4 F5 G4 G5 G4 G5 E4 E5 G#4 B4'), circus: T('fun', 'pluck', 0.1, 'G5 F#5 G5 _ E5 D#5 E5 _ C5 E5 G5 C6 _ B5 C6*2'), salsa: T('fun', 'piano', 0.12, 'C5+E5 _ G4 C5+E5 _ G4 C5+E5 _ D5+F5 _ G4 D5+F5 _ B4 D5+G5*2'), ladder: T('fun', 'pluck', 0.08, 'C5 D5 E5 F5 G5 A5 B5 C6 _*2 C6 B5 A5 G5 F5 E5 D5 C5'),
  elise: T('classical', 'piano', 0.17, 'E5 D#5 E5 D#5 E5 B4 D5 C5 A4*3 C4 E4 A4 B4*3 E4 C5 B4 A4*4'), joy: T('classical', 'bells', 0.26, 'E5 E5 F5 G5 G5 F5 E5 D5 C5 C5 D5 E5 E5*1.5 D5*0.5 D5*2'), serenade: T('classical', 'pluck', 0.15, 'G5*2 _ D5 G5*2 _ D5 G5 D5 G5 B5 D6*3 _ C6*2 _ A5 C6*2 _ A5 C6 A5 F#5 A5 D5*3'), turkish: T('classical', 'piano', 0.1, 'B4 A4 G#4 A4 C5*2 _*2 D5 C5 B4 C5 E5*2 _*2 F5 E5 D#5 E5 B5 A5 G#5 A5 B5 A5 G#5 A5 C6*4'), spring: T('classical', 'glass', 0.17, 'E5*2 G#5*2 G#5*2 G#5*2 F#5 E5 B5*5 B5 A5 G#5*2 G#5*2 G#5*2 F#5 E5 B5*5'), morning: T('classical', 'soft', 0.22, 'B5 G#5 F#5 E5 F#5 G#5 B5 G#5 F#5 E5 F#5*0.5 G#5*0.5 F#5*0.5 G#5*0.5 B5*2'), canon: T('classical', 'bells', 0.32, 'F#5 E5 D5 C#5 B4 A4 B4 C#5*2'),
};
export const GROUPS = ['phones', 'modern', 'calm', 'fun', 'classical'];
const B = {
  marimba: 'F5 A5 C6 A5 G5 B5 D6 B5',
  aurora: 'G5 B5 D6 B5*2 A5 F#5*2 E5 G5 B5 A5*3 C#5*2',
  pulse: 'F4 _ F4 A4 _ C5 _ A4 G4 _ G4 B4 _ D5 _ B4',
  orbit: 'C5 G5 E5 C6 G5 E6 C6 G5 D5 A5 F#5 D6 A5 F#6 D6 A5',
  skyline: 'D5+F5 D6 C6 A5 C5+E5 C6 G5 E5 A#4+D5 F5 A#5 D6 C5+E5 G5 C6*2',
  neon: 'C5 G4 C5 E5 _ D5 _ B4 D5 A4 D5 F#5 _ E5 _ D5',
  spark: 'A5 E5 C6 A5 E6 _*2 G5 D5 B5 G5 D6 _*2 F5 A5 C6 F6*2',
  metro: 'F5 F5 _ A5 _ A#5 C6 _ D6 C6 _ A5 _ G5 A5 _',
  wave: 'C#5 E5 A5 C#6 A5 E5 B4 D#5 F#5 B5 F#5 D#5',
  bounce: 'A5 _ E6 _ C6 C6 _ A5 G5 _ D6 _ B5 B5 _ G5',
  sunrise: 'E5 G5 B5*2 A5 G5 E5*2 C5 E5 D5*4',
  calm: 'E5 C5 A4*3 C5 D5 B4*3',
  chime: 'C5 G5*2 F5 D5*2',
  lake: 'D5*2 F5 A5 G5*2 E5 C5 D5+F5*2 B4+D5*2 C5+E5*4',
  feather: 'E5 C5 G5*2 F#5 A5 D5*4',
  night: 'C4 G4 D5 E5*2 B3 F#4 D5 A4*3',
  zen: 'F4 A4 E5*2 D4 A4 C5*2',
  garden: 'G5 B5 D6 _ B5 G5 _ E5 A5 _ C#6 _ A5*3 _',
  arcade: 'A4 C5 E5 A5 _ E5 A5*3 _ G4 B4 D5 G5 _ B5 G5*3',
  robot: 'E4 E6 F4 C6 _ A4 A6 _*2 G4 G5 B4 D6 _ G6 G6',
  coin: 'G5 C6*4 _*2 A5 D6*4 _*2 B5 D6 G6*4',
  birds: 'A6 C7 E7 _*6 D7 B6 _ D7 B6 _*6 G7 E7 C7 E7 G7 _*8',
  disco: 'D4 D5 D4 F5 E4 E5 E4 G5 F4 F5 F4 A5 E4 E5 G#4 E5',
  circus: 'A5 G#5 A5 _ F5 E5 F5 _ D5 F5 A5 D6 _ B5 G5*2',
  salsa: 'A4+C5 _ E5 A4+C5 _ E5 F4+A4 _ C5+F5 _ A4 G4+B4 _ D5 F5+G5*2',
  ladder: 'E5 F5 G5 A5 B5 C6 D6 E6 _*2 D6 B5 G5 F5 D5 B4 G4 C5',
  elise: 'B4 C5 D5 E5*3 G4 F5 E5 D5*3 F4 E5 D5 C5*3 E4 D5 C5 B4*6',
  joy: 'D5 D5 E5 C5 D5 E5*0.5 F5*0.5 E5 C5 D5 E5*0.5 F5*0.5 E5 D5 C5 D5 G4*2',
  serenade: 'G5*2 G5*3 B5 A5 G5 G5*2 F#5*4 A5 C6 F#5 A5 G5*4 G5*3 B5 A5 G5 G5*2 F#5*4',
  turkish: 'E5*2 F5*2 G5*2 G5*2 A5 G5 F5 E5 D5*4 E5*2 F5*2 G5*2 G5*2 A5 G5 F5 E5 D5*4 C5*2 D5*2 E5*2 E5*2 F5 E5 D5 C5 B4*4',
  spring: 'E5*2 B5*2 A5 G#5 A5*2 B5 C#6 B5*4 E5*2 B5*2 A5 G#5 F#5*2 G#5 F#5 E5*4',
  morning: 'B5 G#5 B5 C#6 G#5 C#6 B5 G#5 F#5 E5*3 B5 G#5 B5 C#6 G#5 C#6 D#6 B5 G#5 F#5*3',
  canon: 'D5*0.5 F#5*0.5 A5 F#5*0.5 E5*0.5 C#5 D5*0.5 F#5*0.5 B5 A5*0.5 F#5*0.5 A5 B5 G5 A5 F#5 G5 D5 B4 C#5',
};
// Bass lines for tunes where the melody does not suggest one; null leaves the tune unaccompanied.
const BASS = { canon: 'D3 A3 B3 F#3 G3 D3 G3 A3', joy: 'C3*4 G3*4 C3*4 G3*4', morning: 'E3*6 B3*6', spring: 'E3*2', elise: null, turkish: null, serenade: null, birds: null, coin: null, robot: null };
const LOW = { v: 0.1, fade: true, p: [[1, 1], [2, 0.5], [3, 0.2]] };
const SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const midi = (n) => { const m = /^([A-G])(#?)(\d)$/.exec(n); if (!m) throw new Error(`bad note ${n}`); return SEMI[m[1]] + (m[2] ? 1 : 0) + (+m[3] + 1) * 12; };
const hz = (n) => 440 * 2 ** ((n - 69) / 12);
/** Text score → [{ at, len, notes (MIDI) }] in steps, with the total number of steps. */
function parse(text) { let at = 0; const out = []; for (const tok of text.split(' ')) { const [n, k] = tok.split('*'); const len = k ? +k : 1; if (n !== '_') out.push({ at, len, notes: n.split('+').map(midi) }); at += len; } return { out, steps: at }; }
function bassFor(id, phrase) {
  if (id in BASS) { if (!BASS[id]) return []; const b = parse(BASS[id]); const r = []; for (let o = 0; o < phrase.steps; o += b.steps) for (const n of b.out) if (o + n.at < phrase.steps) r.push({ ...n, at: o + n.at }); return r; }
  const r = []; for (let at = 0; at < phrase.steps; at += 4) { const n = phrase.out.filter((x) => x.at <= at).pop(); if (n) r.push({ at, len: 3.5, notes: [48 + (Math.min(...n.notes) % 12)] }); } return r; // root of each bar, one octave below the tune
}

/** Develop a ringtone: theme, theme with bass, second part, high variation, then the same a tone higher, closing on the theme. */
const FORM = [['A', 0, 0], ['A', 0, 1], ['B', 0, 1], ['A', 12, 1], ['B', 0, 1], ['A', 0, 1], ['A', 2, 1], ['B', 2, 1], ['A', 14, 1], ['B', 2, 1]];
export function score(id) {
  const r = RINGTONES[id] || RINGTONES.classic; if (!RINGTONES[id]) id = 'classic'; const s = SOUND[r.sound]; const A = parse(r.score); const phone = r.group === 'phones'; const Bp = phone ? A : parse(B[id]);
  const notes = []; let at = 0, end = 0; const top = Math.max(...A.out.flatMap((n) => n.notes));
  const put = (list, sound, shift, quiet = 1) => { for (const n of list) { const start = at + n.at * r.step; const len = n.len * r.step + sound.ring * Math.min(r.step, 0.25); notes.push({ freqs: n.notes.map((m) => hz(m + shift)), start, len, sound, quiet }); end = Math.max(end, start + len); } };
  const play = ([part, shift, bass]) => { const ph = part === 'A' ? A : Bp; if (shift >= 12 && top + shift > 98) shift -= 12; put(ph.out, s, phone ? 0 : shift, shift >= 12 ? 0.75 : 1); if (bass && !phone) put(bassFor(id, ph), { ...LOW, ring: 1 }, shift % 12); at += ph.steps * r.step + (phone ? r.gap : 0); };
  const last = A.steps * r.step; for (let i = 0; at + last < 22 || (!phone && i < 3); i++) play(FORM[i % FORM.length]); if (!phone) play(['A', 0, 1]);
  return { notes, length: end, period: phone ? at : end + r.gap };
}

/** Schedule one pass of a ringtone; returns { length, period } in seconds. */
export function playRingtone(ctx, id, at = ctx.currentTime + 0.05) {
  const { notes, length, period } = score(id); const bus = ctx.createDynamicsCompressor(); bus.threshold.value = -12; bus.connect(ctx.destination);
  for (const { freqs, start, len, sound, quiet } of notes) {
    const t = at + start; const g = ctx.createGain(); const v = (sound.v * quiet) / Math.sqrt(freqs.length); g.connect(bus); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(v, t + 0.005);
    if (sound.fade) g.gain.exponentialRampToValueAtTime(0.0005, t + len); else { g.gain.setValueAtTime(v, t + len - 0.012); g.gain.linearRampToValueAtTime(0, t + len); }
    for (const f of freqs) for (const [ratio, gain] of sound.p) { const o = ctx.createOscillator(); const w = ctx.createGain(); o.type = sound.wave || 'sine'; o.frequency.value = f * ratio; w.gain.value = gain; o.connect(w).connect(g); o.start(t); o.stop(t + len); }
  }
  return { length, period };
}
