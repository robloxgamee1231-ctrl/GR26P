// Procedural Web Audio horror soundscape & SFX synthesizer (zero external audio files).

export class HorrorAudio {
  constructor() {
    this.ctx = null;
    this.droneGain = null;
    this.heartTimer = 0;
    this.muted = false;
  }

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this._startAmbient();
  }

  _startAmbient() {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.value = 41.2;
    const osc2 = ctx.createOscillator();
    osc2.type = "triangle";
    osc2.frequency.value = 43.7;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 110;
    const gain = ctx.createGain();
    gain.gain.value = 0.05;
    osc.connect(lp);
    osc2.connect(lp);
    lp.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc2.start();
    this.droneGain = gain;
  }

  _noiseBurst(dur = 0.12, freq = 600, q = 1.2, vol = 0.16) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    const now = ctx.currentTime;
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(f);
    f.connect(g);
    g.connect(ctx.destination);
    src.start(now);
  }

  _tone(f0, f1, dur, type = "sine", vol = 0.14) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = type;
    const now = ctx.currentTime;
    o.frequency.setValueAtTime(f0, now);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(now);
    o.stop(now + dur + 0.02);
  }

  playEvent(ev) {
    if (!this.ctx || this.muted) return;
    switch (ev.type) {
      case "step":
        this._noiseBurst(0.075, 220, 1.5, 0.12);
        this._tone(95, 42, 0.06, "triangle", 0.08);
        break;
      case "creak":
        this._tone(340, 210, 0.42, "sawtooth", 0.09);
        this._tone(510, 285, 0.35, "triangle", 0.05);
        break;
      case "door":
        this._tone(ev.open ? 190 : 260, ev.open ? 290 : 120, 0.38, "sawtooth", 0.08);
        this._noiseBurst(0.18, 420, 2.0, 0.09);
        break;
      case "pickup":
        this._tone(420, 640, 0.09, "sine", 0.11);
        break;
      case "drop":
        this._noiseBurst(0.14, 1400, 1.4, 0.24);
        this._tone(240, 80, 0.16, "square", 0.09);
        break;
      case "hammer":
        this._noiseBurst(0.22, 950, 0.8, 0.32);
        this._tone(160, 48, 0.22, "sawtooth", 0.18);
        break;
      case "snip":
        this._noiseBurst(0.09, 2800, 3.0, 0.24);
        this._tone(900, 240, 0.08, "triangle", 0.1);
        break;
      case "unlock":
        this._tone(520, 740, 0.1, "triangle", 0.16);
        setTimeout(() => this._tone(740, 980, 0.14, "triangle", 0.14), 85);
        break;
      case "disarm":
        this._noiseBurst(0.09, 1900, 2.6, 0.16);
        this._tone(440, 310, 0.11, "triangle", 0.12);
        break;
      case "trap_snap":
        this._noiseBurst(0.18, 1800, 1.0, 0.42);
        this._tone(260, 55, 0.28, "sawtooth", 0.28);
        break;
      case "lantern":
        this._noiseBurst(0.05, 3200, 4.0, 0.09);
        break;
      case "hide":
        this._noiseBurst(0.16, 300, 0.9, 0.1);
        break;
      case "chase_start":
        this._tone(140, 560, 0.45, "sawtooth", 0.22);
        this._tone(148, 595, 0.45, "square", 0.12);
        break;
      case "caught":
        this._noiseBurst(0.55, 900, 0.5, 0.42);
        this._tone(190, 38, 0.72, "sawtooth", 0.3);
        this._tone(205, 41, 0.72, "square", 0.22);
        break;
      case "escaped":
        this._tone(262, 392, 0.6, "triangle", 0.18);
        setTimeout(() => this._tone(330, 523, 0.9, "triangle", 0.18), 220);
        break;
      default:
        break;
    }
  }

  updateHeartbeat(dt, dist, isChasing) {
    if (!this.ctx || this.muted || dist > 12.0) return;
    const prox = Math.max(0, 1 - dist / 12.0);
    const interval = isChasing ? 0.38 : 0.95 - prox * 0.52;
    this.heartTimer -= dt;
    if (this.heartTimer <= 0) {
      this.heartTimer = interval;
      const vol = 0.06 + prox * 0.2;
      this._tone(68, 38, 0.11, "sine", vol);
      setTimeout(() => this._tone(58, 32, 0.09, "sine", vol * 0.68), 120);
    }
  }
}
