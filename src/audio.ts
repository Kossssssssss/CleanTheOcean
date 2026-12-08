// Звуки дій (файли CC0, а де їх немає — синтез на WebAudio) + фонова музика моря (src/assets/audio, згенеровано на Runware).
import { REGION } from './config';

/** Петлі зі scripts/loop_music.py: кросфейд уже запечено, тож loop = true без шва. Вантажиться лише трек поточного моря. */
const MUSIC = import.meta.glob<string>('./assets/audio/music_*.mp3', { query: '?url', import: 'default', eager: true });
const MUSIC_VOL = 0.35;
/** Петля буксира — сирий рівень файлу; гучність і зріз підібрано на art/raw/sfx/pick4.html. */
const TOW_VOL = 0.58;
const TOW_CUTOFF = 900;
const SWIM_VOL = 0.07;

export type Sfx = 'pickup' | 'deliver' | 'coin' | 'buy' | 'deny' | 'click' | 'sting' | 'rescue' | 'discover' | 'faint' | 'suck' | 'bloom' | 'step' | 'heart';

/** Записані звуки (CC0: Kenney, OpenGameArt; підготовлено scripts/prep_sfx.py). Поки файл не декодовано — грає синтез. */
const SFX_URL = import.meta.glob<string>('./assets/sfx/*.mp3', { query: '?url', import: 'default', eager: true });
/** Дія → [файл, гучність]. */
const SFX_FILE: Partial<Record<Sfx, [string, number]>> = {
  pickup: ['pickup', 0.22],
  coin: ['coin', 0.12],
  suck: ['suck', 0.3],
  deliver: ['deliver', 0.25],
  buy: ['buy', 0.35],
  rescue: ['rescue', 0.3],
  bloom: ['bloom', 0.3],
  faint: ['faint', 0.3],
  deny: ['deny', 0.2],
  click: ['click', 0.15],
  sting: ['sting', 0.3],
  discover: ['discover', 0.25],
  step: ['deliver', 0.15],
};

/** Довжина спільного буфера білого шуму, с (найдовший звук із шумом — 1.4 с). */
const NOISE_LEN = 2;

interface ToneOpts {
  type?: OscillatorType;
  vol?: number;
  to?: number;
  delay?: number;
  /** Наростання гучності, с (за замовчуванням 6 мс — чіткий удар). */
  attack?: number;
}

class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  /** Окремі гучності музики й звуків (налаштування) — під спільним master. */
  private musicBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private musicVol = 1;
  private sfxVol = 1;
  /** Підсумок: вимкнено гравцем у грі або на порталі CrazyGames. */
  private muted = false;
  private userMuted = false;
  private portalMuted = false;
  private adPaused = false;
  private lastPick = 0;
  private combo = 0;
  private white: AudioBuffer | null = null;
  private musicOn = false;
  private musicSrc: { src: AudioBufferSourceNode; g: GainNode } | null = null;
  /** Росте з кожною зміною моря: трек, що довантажився для старого моря, не вмикаємо. */
  private musicGen = 0;
  private bufs = new Map<string, AudioBuffer>();
  private towSrc: { src: AudioBufferSourceNode; g: GainNode } | null = null;
  private swimT = 0.5;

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
    this.musicBus = this.ctx.createGain();
    this.musicBus.gain.value = this.musicVol ** 2;
    this.musicBus.connect(this.master);
    this.sfxBus = this.ctx.createGain();
    this.sfxBus.gain.value = this.sfxVol ** 2;
    this.sfxBus.connect(this.master);
    this.loadSfx();
    if (!this.muted && this.musicVol > 0) void this.music();
  }

  /** Усі записані звуки разом ~60 КБ — вантажимо одразу після першого жесту. */
  private loadSfx(): void {
    const c = this.ctx!;
    for (const [path, url] of Object.entries(SFX_URL)) {
      const name = path.slice(path.lastIndexOf('/') + 1, -4);
      void fetch(url)
        .then((r) => r.arrayBuffer())
        .then((b) => c.decodeAudioData(b))
        .then((buf) => this.bufs.set(name, buf))
        .catch(() => undefined);
    }
  }

  /** Зіграти записаний звук; false — файл ще не готовий, тоді грає синтез. */
  private sample(name: Sfx, rate = 1): boolean {
    const f = SFX_FILE[name];
    return !!f && this.playBuf(f[0], f[1], rate);
  }

  /** Зіграти декодований файл раз; `cutoff` > 0 — приглушити високі, як під водою. false — файл ще не готовий. */
  private playBuf(file: string, vol: number, rate = 1, cutoff = 0): boolean {
    const buf = this.bufs.get(file);
    if (!buf) return false;
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = c.createGain();
    g.gain.value = vol;
    let out: AudioNode = src;
    if (cutoff) {
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = cutoff;
      out = out.connect(f);
    }
    out.connect(g).connect(this.sfxBus!);
    src.start();
    return true;
  }

  /** Перемикач звуку в грі. */
  setMuted(m: boolean): void {
    this.userMuted = m;
    this.applyMute();
  }

  /** Звук вимкнено на самому CrazyGames (SDK muteAudio): має пріоритет над перемикачем у грі. */
  setPortalMuted(m: boolean): void {
    this.portalMuted = m;
    this.applyMute();
  }

  private applyMute(): void {
    const m = this.userMuted || this.portalMuted;
    this.muted = m;
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.05);
    // Без звуку трек не вантажимо: зекономить ~1.3 МБ тим, хто грає з вимкненим звуком
    if (!m && this.ctx && this.musicVol > 0) void this.music();
  }

  /** Гучність музики й звуків 0…1 (повзунки в налаштуваннях; квадрат — щоб на слух рівномірно). */
  setVolumes(music: number, sfx: number): void {
    this.musicVol = music;
    this.sfxVol = sfx;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.musicBus!.gain.setTargetAtTime(music ** 2, t, 0.05);
    this.sfxBus!.gain.setTargetAtTime(sfx ** 2, t, 0.05);
    if (!this.muted && music > 0) void this.music();
  }

  /** Фоновий трек моря: завантажити раз і крутити по колу, з'являється за кілька секунд. */
  private async music(): Promise<void> {
    if (this.musicOn) return;
    const url = MUSIC[`./assets/audio/music_${REGION.id}.mp3`];
    if (!url) return;
    this.musicOn = true;
    const gen = this.musicGen;
    try {
      const c = this.ctx!;
      const buf = await c.decodeAudioData(await (await fetch(url)).arrayBuffer());
      if (gen !== this.musicGen) return; // поки вантажився, гравець уже переплив в інше море
      const src = c.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const g = c.createGain();
      g.gain.setValueAtTime(0, c.currentTime);
      g.gain.linearRampToValueAtTime(MUSIC_VOL, c.currentTime + 4);
      src.connect(g).connect(this.musicBus!);
      src.start();
      this.musicSrc = { src, g };
    } catch {
      if (gen === this.musicGen) this.musicOn = false;
    }
  }

  /** Інше море — інший трек: старий стихає, новий (уже для поточного REGION) з'являється. */
  switchMusic(): void {
    this.musicGen++;
    this.musicOn = false;
    const m = this.musicSrc;
    this.musicSrc = null;
    if (m && this.ctx) {
      const t = this.ctx.currentTime;
      m.g.gain.cancelScheduledValues(t);
      m.g.gain.setValueAtTime(m.g.gain.value, t);
      m.g.gain.linearRampToValueAtTime(0, t + 1);
      m.src.stop(t + 1.05);
    }
    if (this.ctx && !this.muted && this.musicVol > 0) void this.music();
  }

  /**
   * Тихі гребки, поки водолаз пливе сам: не щокроку, а раз на 2–3 с, з трохи різною висотою.
   * Викликати щокадру; `moving` — гравець зараз керує рухом.
   */
  swimming(dt: number, moving: boolean): void {
    if (!moving) {
      // Перший гребок — невдовзі після того, як рушив
      this.swimT = Math.min(this.swimT, 0.5);
      return;
    }
    this.swimT -= dt;
    if (this.swimT > 0) return;
    this.swimT = 2.2 + Math.random();
    if (this.ctx && !this.muted) this.playBuf('swim', SWIM_VOL, 0.9 + Math.random() * 0.2, 1800);
  }

  /**
   * Дельфін тягне водолаза: петля свисту вітру (CC0), приглушена фільтром, щоб звучала як швидкий рух під водою.
   * Викликати щокадру — сама вмикається й плавно стихає, коли буксир закінчився.
   */
  setTow(on: boolean): void {
    if (!this.ctx || on === !!this.towSrc) return;
    const c = this.ctx;
    if (on) {
      const buf = this.bufs.get('tow');
      if (!buf || this.muted) return;
      const src = c.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = TOW_CUTOFF;
      f.Q.value = 0.7;
      const g = c.createGain();
      g.gain.setValueAtTime(0, c.currentTime);
      g.gain.linearRampToValueAtTime(TOW_VOL, c.currentTime + 0.4);
      src.connect(f).connect(g).connect(this.sfxBus!);
      src.start();
      this.towSrc = { src, g };
    } else {
      const { src, g } = this.towSrc!;
      g.gain.cancelScheduledValues(c.currentTime);
      g.gain.setValueAtTime(g.gain.value, c.currentTime);
      g.gain.linearRampToValueAtTime(0, c.currentTime + 0.8);
      src.stop(c.currentTime + 0.85);
      this.towSrc = null;
    }
  }

  setAdPause(p: boolean): void {
    this.adPaused = p;
    if (!this.ctx) return;
    if (p) void this.ctx.suspend();
    else void this.ctx.resume();
  }

  play(name: Sfx): void {
    if (!this.ctx || this.muted) return;
    if (name !== 'pickup' && this.sample(name)) return;
    switch (name) {
      case 'pickup': {
        const now = performance.now();
        if (now - this.lastPick < 45) return;
        this.combo = now - this.lastPick < 700 ? Math.min(this.combo + 1, 10) : 0;
        this.lastPick = now;
        // Комбо піднімає тон на півтон за кожен підбір поспіль
        if (this.sample('pickup', Math.pow(2, this.combo / 12))) break;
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
      case 'heart':
        // Серцебиття «тук-тук», коли кисню лишилось лише на дорогу: м'які тихі удари з плавним наростанням, без шуму;
        // тиха октава вище — щоб було чутно й у динаміку телефона
        this.tone(95, 0.3, { vol: 0.13, to: 62, attack: 0.045 });
        this.tone(190, 0.24, { vol: 0.035, to: 124, attack: 0.045 });
        this.tone(85, 0.28, { vol: 0.09, to: 56, attack: 0.05, delay: 0.24 });
        this.tone(170, 0.22, { vol: 0.025, to: 112, attack: 0.05, delay: 0.24 });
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
    g.gain.linearRampToValueAtTime(o.vol ?? 0.1, t0 + (o.attack ?? 0.006));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.sfxBus!);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  /**
   * Білий шум для noise() і sweep(): один буфер на 2 с, створений раз, і кожен звук бере з нього випадковий шматок.
   * Раніше на кожен звук генерувались десятки тисяч семплів — помітно на телефоні в момент продажу сміття.
   */
  private noiseSrc(dur: number): AudioBufferSourceNode {
    const c = this.ctx!;
    if (!this.white) {
      this.white = c.createBuffer(1, c.sampleRate * NOISE_LEN, c.sampleRate);
      const d = this.white.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const src = c.createBufferSource();
    src.buffer = this.white;
    src.start(c.currentTime, Math.random() * Math.max(0, NOISE_LEN - dur), dur);
    return src;
  }

  private noise(dur: number, vol: number, freq: number): void {
    const c = this.ctx!;
    const src = this.noiseSrc(dur);
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq;
    const g = c.createGain();
    g.gain.setValueAtTime(vol, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
    src.connect(f).connect(g).connect(this.sfxBus!);
  }

  /** Шум, що «засмоктується»: смуговий фільтр із частотою, що росте. */
  private sweep(dur: number, vol: number, f0: number, f1: number): void {
    const c = this.ctx!;
    const src = this.noiseSrc(dur);
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 2.5;
    f.frequency.setValueAtTime(f0, c.currentTime);
    f.frequency.exponentialRampToValueAtTime(f1, c.currentTime + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, c.currentTime);
    g.gain.exponentialRampToValueAtTime(vol, c.currentTime + dur * 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
    src.connect(f).connect(g).connect(this.sfxBus!);
  }
}

export const audio = new Audio();
