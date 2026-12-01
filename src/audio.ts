// Процедурні звуки на WebAudio — без файлів.

export type Sfx = 'pickup' | 'deliver' | 'coin' | 'buy' | 'deny' | 'click' | 'sting' | 'rescue' | 'discover' | 'faint' | 'suck' | 'bloom' | 'step';

interface ToneOpts {
  type?: OscillatorType;
  vol?: number;
  to?: number;
  delay?: number;
}

class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private muted = false;
  private adPaused = false;
  private lastPick = 0;
  private combo = 0;

  /** Викликати з обробника жесту користувача. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended' && !this.adPaused) void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.8;
    this.master.connect(this.ctx.destination);
    this.ambient();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.05);
  }

  setAdPause(p: boolean): void {
    this.adPaused = p;
    if (!this.ctx) return;
    if (p) void this.ctx.suspend();
    else void this.ctx.resume();
  }

  play(name: Sfx): void {
    if (!this.ctx || this.muted) return;
    switch (name) {
      case 'pickup': {
        const now = performance.now();
        if (now - this.lastPick < 45) return;
        this.combo = now - this.lastPick < 700 ? Math.min(this.combo + 1, 10) : 0;
        this.lastPick = now;
        const f = 520 * Math.pow(2, this.combo / 12);
        this.tone(f, 0.09, { type: 'triangle', vol: 0.1, to: f * 1.5 });
        break;
      }
      case 'deliver':
        [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.2, { type: 'triangle', vol: 0.1, delay: i * 0.07 }));
        break;
      case 'coin':
        this.tone(1320, 0.08, { type: 'sine', vol: 0.05, to: 1760 });
        break;
      case 'buy':
        this.tone(660, 0.1, { type: 'square', vol: 0.04 });
        this.tone(990, 0.18, { type: 'square', vol: 0.04, delay: 0.08 });
        break;
      case 'deny':
        this.tone(220, 0.15, { type: 'sawtooth', vol: 0.04, to: 150 });
        break;
      case 'click':
        this.tone(880, 0.05, { vol: 0.05 });
        break;
      case 'sting':
        this.noise(0.25, 0.2, 1800);
        this.tone(200, 0.3, { type: 'sawtooth', vol: 0.06, to: 90 });
        break;
      case 'rescue':
        [392, 523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.35, { type: 'triangle', vol: 0.11, delay: i * 0.09 }));
        break;
      case 'discover':
        [1047, 1319, 1568, 2093].forEach((f, i) => this.tone(f, 0.3, { vol: 0.07, delay: i * 0.06 }));
        break;
      case 'suck':
        this.sweep(0.7, 0.14, 250, 2400);
        break;
      case 'bloom':
        // Віха чистоти: м'який висхідний перебір і шелест хвилі
        [392, 523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, 0.9, { vol: 0.05, delay: 0.15 + i * 0.08 }));
        this.sweep(1.4, 0.05, 300, 1400);
        break;
      case 'step':
        // Крок туторіалу виконано: тихий двонотний дзвіночок
        [880, 1319].forEach((f, i) => this.tone(f, 0.18, { vol: 0.05, delay: i * 0.08 }));
        break;
      case 'faint':
        this.tone(440, 1.1, { vol: 0.1, to: 110 });
        break;
    }
  }

  private tone(freq: number, dur: number, o: ToneOpts = {}): void {
    const c = this.ctx!;
    const t0 = c.currentTime + (o.delay ?? 0);
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t0 + dur);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(o.vol ?? 0.1, t0 + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.master!);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  private noise(dur: number, vol: number, freq: number): void {
    const c = this.ctx!;
    const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq;
    const g = c.createGain();
    g.gain.setValueAtTime(vol, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
    src.connect(f).connect(g).connect(this.master!);
    src.start();
  }

  /** Шум, що «засмоктується»: смуговий фільтр із частотою, що росте. */
  private sweep(dur: number, vol: number, f0: number, f1: number): void {
    const c = this.ctx!;
    const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 2.5;
    f.frequency.setValueAtTime(f0, c.currentTime);
    f.frequency.exponentialRampToValueAtTime(f1, c.currentTime + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, c.currentTime);
    g.gain.exponentialRampToValueAtTime(vol, c.currentTime + dur * 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
    src.connect(f).connect(g).connect(this.master!);
    src.start();
  }

  /** Глухий підводний гул — коричневий шум через низькочастотний фільтр. */
  private ambient(): void {
    const c = this.ctx!;
    const len = c.sampleRate * 3;
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      d[i] = last * 3.5;
    }
    const src = c.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 420;
    const g = c.createGain();
    g.gain.value = 0.22;
    src.connect(f).connect(g).connect(this.master!);
    src.start();
  }
}

export const audio = new Audio();
