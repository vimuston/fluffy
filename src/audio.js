// All sound is synthesized with Web Audio: no files to load.
// Music: slow dreamy pad chords + sparse pentatonic bells, darker in storms.
// Ambience/effects: wind, rain, blow (pitch by tool size), grow shimmer, burners, thunder.

const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);

// chord voicings (MIDI); calm = D major colours, storm = minor
const CALM = [
  [50, 57, 62, 66, 69, 76], // Dmaj9-ish
  [47, 54, 62, 66, 69, 73], // Bm9
  [43, 55, 59, 62, 66, 69], // Gmaj7#11
  [45, 52, 57, 61, 64, 71], // A6/9
];
const STORM = [
  [47, 54, 59, 62, 66, 69], // Bm
  [43, 50, 55, 59, 62, 66], // Gmaj7
  [40, 52, 55, 59, 62, 66], // Em9
  [42, 49, 54, 57, 61, 64], // F#m
];
const BELLS = [74, 76, 78, 81, 83, 86, 88, 90, 93];
// the little tune the cloud critters sing while they dance in a ring (D major, fits the pad; 0 = rest)
const TUNE = [74, 76, 78, 81, 78, 76, 74, 0, 76, 78, 81, 83, 81, 78, 76, 0, 78, 81, 83, 86, 83, 81, 78, 81, 76, 78, 74, 0, 74, 0, 0, 0];

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.musicVol = 0.6;
    this.sfxVol = 0.8;
    this.storm = 0;
    this.chordIdx = 0;
    this.nextChord = 0;
    this.nextBell = 0;
  }

  // must be called from a user gesture
  start() {
    if (this.ctx) { if (this.ctx.state !== 'running') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = this.enabled ? 0.9 : 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 3;
    this.master.connect(comp).connect(ctx.destination);

    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this.impulse(4.5);
    const revGain = ctx.createGain();
    revGain.gain.value = 0.55;
    this.reverb.connect(revGain).connect(this.master);

    this.music = ctx.createGain();
    this.music.gain.value = this.musicVol * 0.5;
    this.musicFilter = ctx.createBiquadFilter();
    this.musicFilter.type = 'lowpass';
    this.musicFilter.frequency.value = 1800;
    this.music.connect(this.musicFilter);
    this.musicFilter.connect(this.master);
    this.musicFilter.connect(this.reverb);

    this.sfx = ctx.createGain();
    this.sfx.gain.value = this.sfxVol;
    this.sfx.connect(this.master);
    this.sfxRev = ctx.createGain();
    this.sfxRev.gain.value = 0.25;
    this.sfx.connect(this.sfxRev).connect(this.reverb);

    this.noise = this.noiseBuffer(3);
    this.brown = this.brownBuffer(4);
    // wind: deep brown noise through two stacked low-passes, so it whooshes instead of hissing
    this.wind = this.noiseLoop('lowpass', 220, 0.5, this.brown, 320);
    this.windHi = this.noiseLoop('bandpass', 420, 0.8, this.brown, 650);
    this.rain = this.noiseLoop('bandpass', 1100, 0.6, this.noise, 2600);
    // blow: brown noise, low-passed twice — a breathy whoosh rather than a hiss
    this.blow = this.noiseLoop('lowpass', 500, 0.8, this.brown, 900);
    this.grow = this.noiseLoop('bandpass', 3200, 6);
    this.burner = this.noiseLoop('bandpass', 260, 0.8);
    this.nextChord = ctx.currentTime + 0.2;
    this.nextBell = ctx.currentTime + 2;
  }

  impulse(sec) {
    const ctx = this.ctx, len = Math.floor(ctx.sampleRate * sec);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    }
    return buf;
  }

  noiseBuffer(sec) {
    const ctx = this.ctx, len = Math.floor(ctx.sampleRate * sec);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b = 0;
    for (let i = 0; i < len; i++) { b = 0.97 * b + 0.03 * (Math.random() * 2 - 1); d[i] = (Math.random() * 2 - 1) * 0.5 + b * 3; }
    return buf;
  }

  brownBuffer(sec) {
    const ctx = this.ctx, len = Math.floor(ctx.sampleRate * sec);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b = 0;
    for (let i = 0; i < len; i++) { b = (b + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = b * 3.5; }
    return buf;
  }

  noiseLoop(type, freq, q, buffer = this.noise, post = 0) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buffer; src.loop = true;
    src.playbackRate.value = 0.9 + Math.random() * 0.2;
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = 0;
    let out = f;
    if (post) {
      const f2 = ctx.createBiquadFilter();
      f2.type = 'lowpass'; f2.frequency.value = post; f2.Q.value = 0.5;
      f.connect(f2); out = f2;
    }
    src.connect(f); out.connect(g).connect(this.sfx);
    src.start(ctx.currentTime + Math.random() * 0.5);
    return { f, g };
  }

  set(node, param, v, tc = 0.15) {
    node[param].setTargetAtTime(v, this.ctx.currentTime, tc);
  }

  setEnabled(on) {
    this.enabled = on;
    if (this.ctx) this.set(this.master, 'gain', on ? 0.9 : 0, 0.1);
  }
  setMusic(v) { this.musicVol = v; if (this.ctx) this.set(this.music, 'gain', v * 0.5, 0.2); }
  setSfx(v) { this.sfxVol = v; if (this.ctx) this.set(this.sfx, 'gain', v, 0.2); }

  // called every frame
  update(s) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    this.storm = s.storm;
    const gust = 0.6 + 0.4 * Math.sin(t * 0.7) * Math.sin(t * 0.23 + 1);
    this.set(this.wind.g, 'gain', (0.08 + s.wind * 0.09) * gust, 0.4);
    this.set(this.wind.f, 'frequency', 150 + s.wind * 35 * gust, 0.4);
    this.set(this.windHi.g, 'gain', s.storm * 0.05 * gust, 0.4);
    this.set(this.rain.g, 'gain', Math.min(0.32, s.rain * 0.32));
    // blow: small tools hiss high, big ones roar low
    const blowF = [760, 520, 340, 190][s.blowSize];
    this.set(this.blow.f, 'frequency', blowF, 0.05);
    this.set(this.blow.f, 'Q', [1.6, 1.1, 0.8, 0.6][s.blowSize], 0.05);
    this.set(this.blow.g, 'gain', s.blowing ? [0.3, 0.4, 0.52, 0.75][s.blowSize] : 0, s.blowing ? 0.06 : 0.22);
    this.set(this.grow.g, 'gain', s.growing ? 0.07 : 0, 0.12);
    if (s.growing && Math.random() < 0.12) this.sparkle();
    this.set(this.burner.g, 'gain', Math.min(0.5, s.burner * 0.6), 0.08);
    this.set(this.musicFilter, 'frequency', 1900 - s.storm * 1200 + s.flash * 2000, 0.4);

    // music scheduling
    while (this.nextChord < t + 0.5) {
      const prog = s.storm > 0.5 ? STORM : CALM;
      this.chord(prog[this.chordIdx % prog.length], this.nextChord, 9);
      this.chordIdx++;
      this.nextChord += 8;
    }
    while (this.nextBell < t + 0.5) {
      if (Math.random() < 1 - s.storm * 0.6) this.bell(BELLS[(Math.random() * BELLS.length) | 0] - (s.storm > 0.5 ? 2 : 0), this.nextBell);
      this.nextBell += 1.2 + Math.random() * 3.5;
    }
    // the critters singing along while they dance
    if (this.singing) {
      if (!this.nextSing || this.nextSing < t) { this.nextSing = t + 0.1; this.singIdx = 0; }
      while (this.nextSing < t + 0.4) {
        const n = TUNE[this.singIdx % TUNE.length];
        if (n) this.voice(n, this.nextSing, 0.27);
        this.singIdx++;
        this.nextSing += 0.31;
      }
    }
  }

  setSinging(on) { this.singing = on; if (!on) this.nextSing = 0; }

  // a small 'la' from a little choir: two slightly detuned voices, vibrato, through a vowel-ish formant
  voice(n, at, dur) {
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.setValueAtTime(0, at);
    out.gain.linearRampToValueAtTime(0.05, at + 0.04);
    out.gain.setValueAtTime(0.05, at + dur * 0.7);
    out.gain.exponentialRampToValueAtTime(0.0004, at + dur + 0.25);
    const f1 = ctx.createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = 950; f1.Q.value = 1.6;
    const f2 = ctx.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = 2600; f2.Q.value = 3;
    const g2 = ctx.createGain(); g2.gain.value = 0.5;
    f1.connect(out); f2.connect(g2).connect(out);
    out.connect(this.music);
    if (this.reverb) out.connect(this.reverb);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 5.6;
    const lfoG = ctx.createGain(); lfoG.gain.value = midi(n) * 0.007;
    lfo.connect(lfoG);
    for (const det of [-7, 6]) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.setValueAtTime(midi(n) * 0.985, at);
      o.frequency.exponentialRampToValueAtTime(midi(n), at + 0.05); // a tiny scoop into the note
      o.detune.value = det;
      lfoG.connect(o.frequency);
      o.connect(f1); o.connect(f2);
      o.start(at); o.stop(at + dur + 0.35);
    }
    lfo.start(at); lfo.stop(at + dur + 0.35);
  }

  chord(notes, at, dur) {
    const ctx = this.ctx;
    notes.forEach((n, k) => {
      const g = ctx.createGain();
      const peak = (k === 0 ? 0.09 : 0.045) / Math.sqrt(notes.length / 4);
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(peak, at + 2.5 + k * 0.15);
      g.gain.setTargetAtTime(0, at + dur - 2.5, 1.2);
      g.connect(this.music);
      for (const [type, det] of [['sine', -6], ['triangle', 7]]) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = midi(n);
        o.detune.value = det + (Math.random() - 0.5) * 4;
        const og = ctx.createGain();
        og.gain.value = type === 'sine' ? 1 : 0.45;
        o.connect(og).connect(g);
        o.start(at);
        o.stop(at + dur + 4);
      }
    });
  }

  bell(n, at) {
    const ctx = this.ctx;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(0.05, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0005, at + 3.5);
    g.connect(this.music);
    for (const [mult, amp] of [[1, 1], [2.01, 0.25], [3.02, 0.08]]) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = midi(n) * mult;
      const og = ctx.createGain();
      og.gain.value = amp;
      o.connect(og).connect(g);
      o.start(at); o.stop(at + 3.6);
    }
  }

  // soft glassy tap for buttons; pitch varies by control
  ui(kind = 'tap') {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const ctx = this.ctx, at = ctx.currentTime;
    const base = { tap: 81, size: 86, weather: 74, toggle: 79, menu: 77 }[kind] ?? 81;
    const notes = kind === 'weather' ? [base, base + 7] : [base];
    notes.forEach((n, k) => {
      const t0 = at + k * 0.06;
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(midi(n) * 1.03, t0);
      o.frequency.exponentialRampToValueAtTime(midi(n), t0 + 0.05);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.06, t0 + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0004, t0 + 0.22);
      o.connect(g).connect(this.sfx);
      o.start(t0); o.stop(t0 + 0.25);
    });
  }

  sparkle() {
    if (!this.ctx || this.ctx.state !== "running") return;
    const ctx = this.ctx, at = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(midi(BELLS[(Math.random() * BELLS.length) | 0] + 12), at);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.02, at);
    g.gain.exponentialRampToValueAtTime(0.0003, at + 0.8);
    o.connect(g).connect(this.sfx);
    o.start(at); o.stop(at + 0.9);
  }

  burst(at, { type, freq, q = 0.7, peak, attack, decay, rate = 1 }) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = rate;
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(peak, at + attack);
    g.gain.exponentialRampToValueAtTime(0.0005, at + attack + decay);
    src.connect(f).connect(g).connect(this.sfx);
    src.start(at, Math.random() * 1.5);
    src.stop(at + attack + decay + 0.1);
  }

  // critter: a soft rising "boing" on take-off, a fluffy "poof" on landing (vol already distance-scaled)
  hop(vol = 1) {
    if (!this.ctx || this.ctx.state !== 'running' || vol < 0.02) return;
    const ctx = this.ctx, at = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    const f0 = 330 + Math.random() * 70;
    o.frequency.setValueAtTime(f0, at);
    o.frequency.exponentialRampToValueAtTime(f0 * 1.9, at + 0.14);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(0.045 * vol, at + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0003, at + 0.2);
    o.connect(g).connect(this.sfx);
    o.start(at); o.stop(at + 0.25);
  }
  poof(vol = 1) {
    if (!this.ctx || this.ctx.state !== 'running' || vol < 0.02) return;
    this.burst(this.ctx.currentTime, { type: 'lowpass', freq: 480, peak: 0.14 * vol, attack: 0.01, decay: 0.3, rate: 0.7 });
  }

  // ice cracking: a few sharp crystalline snaps
  crack() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const at = this.ctx.currentTime;
    for (let k = 0; k < 4; k++) {
      this.burst(at + k * 0.05 + Math.random() * 0.03, { type: 'highpass', freq: 2500 + Math.random() * 2000, q: 2, peak: 0.12, attack: 0.002, decay: 0.08 + Math.random() * 0.06 });
    }
    this.sparkle();
  }

  // bubbles: a soft rising 'bloop' when one forms, a bright little 'plip' when it pops
  bloop() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const ctx = this.ctx, at = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(260, at);
    o.frequency.exponentialRampToValueAtTime(560, at + 0.28);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(0.05, at + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0003, at + 0.4);
    o.connect(g).connect(this.sfx);
    o.start(at); o.stop(at + 0.45);
  }
  pop() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const ctx = this.ctx, at = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(1300, at);
    o.frequency.exponentialRampToValueAtTime(700, at + 0.07);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.07, at);
    g.gain.exponentialRampToValueAtTime(0.0003, at + 0.1);
    o.connect(g).connect(this.sfx);
    o.start(at); o.stop(at + 0.12);
    this.burst(at, { type: 'highpass', freq: 3000, peak: 0.05, attack: 0.002, decay: 0.05 });
  }

  // dist in world units; near strikes crack, far ones only rumble
  thunder(dist, sheet = false) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const at = this.ctx.currentTime + Math.min(2.2, dist / 45);
    const near = Math.max(0, 1 - dist / 70);
    const loud = (sheet ? 0.35 : 0.6) + near * 0.25;
    this.burst(at + 0.05, { type: 'lowpass', freq: 160, peak: loud, attack: 0.25, decay: 3.5 + Math.random() * 2, rate: 0.6 });
    for (let k = 0; k < 3; k++) {
      this.burst(at + 0.4 + Math.random() * 1.6, { type: 'lowpass', freq: 220, peak: loud * 0.5, attack: 0.15, decay: 1.5 + Math.random(), rate: 0.5 });
    }
  }
}
