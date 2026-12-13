// Microphone, speaker and signalling tones.
import { playRingtone } from './ringtones.js';
const CADENCE = { ringback: [[425], 1, 4], busy: [[425], 0.5, 0.5] };
const KEYS = { 1: [697, 1209], 2: [697, 1336], 3: [697, 1477], 4: [770, 1209], 5: [770, 1336], 6: [770, 1477], 7: [852, 1209], 8: [852, 1336], 9: [852, 1477], '*': [941, 1209], 0: [941, 1336], '#': [941, 1477] };
const sink = async (ctx, id) => { try { await ctx.setSinkId(!id || id === 'default' ? '' : id); } catch { /* device gone: stay on default */ } };

export class Audio {
  constructor(onMic, onError) { this.onMic = onMic; this.onError = onError; this.cfg = {}; this.level = 0; }
  async configure(cfg) {
    const old = this.cfg; this.cfg = cfg; if (this.out) this.out.gain.value = cfg.volume; if (this.in) this.in.gain.value = cfg.micGain;
    if (!this.ctx) return; if (old.speaker !== cfg.speaker) await sink(this.ctx, cfg.speaker); if (['mic', 'echo', 'noise', 'agc'].some((k) => old[k] !== cfg[k])) await this.#mic();
  }
  async start() { if (this.ctx) return this.starting; this.ctx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' }); const ctx = this.ctx; this.starting = this.#start().catch((e) => { if (this.ctx === ctx) { this.stop(); this.onError(e.name); } }); return this.starting; }
  async #start() {
    const ctx = this.ctx; await ctx.audioWorklet.addModule('worklet.js'); if (this.ctx !== ctx) return; await sink(ctx, this.cfg.speaker);
    this.player = new AudioWorkletNode(ctx, 'playback', { numberOfInputs: 0, outputChannelCount: [2] }); this.out = ctx.createGain(); this.out.gain.value = this.cfg.volume; this.player.connect(this.out).connect(ctx.destination); await ctx.resume(); await this.#mic();
  }
  async #mic() {
    const ctx = this.ctx; this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null; this.in?.disconnect(); this.cap?.disconnect(); if (!ctx) return;
    const c = this.cfg; const want = (id) => ({ audio: { ...(id && id !== 'default' ? { deviceId: { exact: id } } : {}), echoCancellation: c.echo, noiseSuppression: c.noise, autoGainControl: c.agc, channelCount: 1 } });
    let s; try { await window.api.micAccess(); try { s = await navigator.mediaDevices.getUserMedia(want(c.mic)); } catch (e) { if (e.name !== 'OverconstrainedError') throw e; s = await navigator.mediaDevices.getUserMedia(want()); } } catch (e) { this.onError(e.name); return; }
    if (this.ctx !== ctx) { s.getTracks().forEach((t) => t.stop()); return; }
    this.stream = s; this.in = ctx.createGain(); this.in.gain.value = c.micGain; this.cap = new AudioWorkletNode(ctx, 'capture', { numberOfOutputs: 0 });
    this.cap.port.onmessage = ({ data }) => { const x = new Int16Array(data); let m = 0; for (const v of x) m = Math.max(m, Math.abs(v)); this.level = Math.max(m / 32768, this.level * 0.8); this.onMic(data); }; ctx.createMediaStreamSource(s).connect(this.in).connect(this.cap);
  }
  play(pcm) { if (this.player) { const c = new Int16Array(pcm); this.player.port.postMessage(c.buffer, [c.buffer]); } }
  stop() { this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null; const c = this.ctx; this.ctx = this.player = this.in = this.out = this.cap = null; this.level = 0; c?.close(); }

  #tone(ctx, freqs, at, len, vol) { const g = ctx.createGain(); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(vol, at + 0.01); g.gain.setValueAtTime(vol, at + len - 0.02); g.gain.linearRampToValueAtTime(0, at + len); g.connect(ctx.destination); for (const f of freqs) { const o = ctx.createOscillator(); o.frequency.value = f; o.connect(g); o.start(at); o.stop(at + len); } }
  /** kind: ring | ringback | busy | null */
  async signal(kind) {
    if (this.kind === kind) return; if (kind) this.preview(null); this.kind = kind; clearInterval(this.sigTimer); const old = this.sig; this.sig = null; old?.close(); if (!kind) return;
    const ctx = new AudioContext(); this.sig = ctx; await sink(ctx, kind === 'ring' ? this.cfg.ringer : this.cfg.speaker); if (this.sig !== ctx) return;
    if (kind === 'ring') { this.#ring(ctx, this.cfg.ringtone, () => this.sig === ctx); return; }
    const [f, on, off] = CADENCE[kind]; const beat = () => this.#tone(ctx, f, ctx.currentTime + 0.02, on, 0.08); beat(); this.sigTimer = setInterval(beat, (on + off) * 1000); if (kind === 'busy') setTimeout(() => { if (this.sig === ctx) this.signal(null); }, 2500);
  }
  /** Play a ringtone once on the ringer device; null stops it. Never sounds over a call. */
  async preview(id) {
    clearTimeout(this.demoTimer); const old = this.demo; this.demo = null; old?.close(); if (!id || this.kind || this.ctx) { if (old) this.onPreview?.(); return; }
    const ctx = new AudioContext(); this.demo = ctx; this.onPreview?.(); await sink(ctx, this.cfg.ringer); if (this.demo !== ctx) return;
    const s = await this.#ring(ctx, id, () => this.demo === ctx, false); this.demoTimer = setTimeout(() => { if (this.demo === ctx) this.preview(null); }, Math.min(s, 40) * 1000 + 300);
  }
  /** Ring until `alive` turns false. A custom file that cannot be played falls back to the classic tone. */
  async #ring(ctx, id, alive, repeat = true) {
    if (id === 'custom') {
      try {
        const r = await fetch('custom-ringtone', { cache: 'no-store' }); if (!r.ok) throw new Error('missing'); const buffer = await ctx.decodeAudioData(await r.arrayBuffer()); if (!alive()) return 0;
        const s = ctx.createBufferSource(); s.buffer = buffer; s.loop = repeat; const g = ctx.createGain(); g.gain.value = 0.6; s.connect(g).connect(ctx.destination); s.start(); return buffer.duration;
      } catch { if (!alive()) return 0; if (!repeat) { this.onError('BadRingtone'); return 0; } id = 'classic'; }
    }
    const { length, period } = playRingtone(ctx, id); if (repeat) this.sigTimer = setInterval(() => playRingtone(ctx, id), period * 1000); return length;
  }
  async key(d) { if (!KEYS[d]) return; this.keys ||= new AudioContext(); if (this.keySink !== this.cfg.speaker) { this.keySink = this.cfg.speaker; await sink(this.keys, this.cfg.speaker); } this.#tone(this.keys, KEYS[d], this.keys.currentTime, 0.12, 0.05); }
}
