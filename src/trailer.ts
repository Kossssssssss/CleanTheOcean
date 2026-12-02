// Відео-прев'ю для CrazyGames (лише dev). Гра йде покадрово з фіксованим кроком 1/60 с, кадри кодуються
// WebCodecs у H.264 і складаються в MP4 — від швидкості браузера результат не залежить.
// Вимоги порталу: 15–20 с, 1080p 16:9 і 2:3, без звуку й прискорення, перший кадр — обкладинка.
//
// Запуск у консолі (вікно браузера з тим самим співвідношенням сторін, що й відео):
//   trailer.record(1920, 1080)  → art/crazygames/video-1920x1080.mp4
//   trailer.record(1080, 1620)  → art/crazygames/video-1080x1620.mp4
//   trailer.peek(2, 1.5)        → .shots/peek.jpg: сцена 2 через 1.5 с
// Збереження гравця на час запису підміняється й потім повертається.
import * as THREE from 'three';
import { platform } from './platform';
import { loadSave, defaultSave, writeSave, regionSave, type SaveData, type RegionSave } from './save';
import type { RegionId } from './config';
import type { TrashItem } from './trash';

/** Те, що main.ts віддає в window.game у dev. */
interface Game {
  S: SaveData;
  RS: RegionSave;
  diver: { pos: THREE.Vector3; vel: THREE.Vector3 };
  trash: { items: TrashItem[] };
  helpers: { addTurtle(p: THREE.Vector3): void; addSeal(p: THREE.Vector3): void; addDolphin(p: THREE.Vector3): void };
  life: { wave(band: number, from: THREE.Vector3): void };
  renderer: THREE.WebGLRenderer;
  camera: THREE.PerspectiveCamera;
  step(dt: number): void;
  render(): void;
  stopLoop(): void;
  freezeSave(): void;
  rebuild(): void;
  teleport(x: number, z: number): void;
  snapCamera(): void;
  setGoTo(it: TrashItem | null): void;
  cleanBand(b: number, frac?: number): void;
  action(a: string): void;
  yaw: number;
  pitch: number;
  dist: number;
  readonly bands: number[];
  readonly modal: string | null;
}

const game = () => (window as unknown as { game: Game }).game;

export interface Shot {
  region: RegionId;
  dur: number;
  /** Скільки секунд прогнати до запису (щоб усе встигло ожити). */
  pre?: number;
  /** Стан моря у збереженні: рівні, урятовані тварини. */
  save?: (rs: RegionSave) => void;
  /** Після завантаження моря: де водолаз, що вже прибрано. */
  setup?: (g: Game) => void;
  /** Щокадру: t — секунди від початку запису сцени (під час pre — від'ємні). */
  tick?: (g: Game, t: number) => void;
}

const FPS = 60;
const DT = 1 / FPS;
const COVER = 0.7;
const FADE = 0.35;
const KEY = 'clean-ocean-save-v3';

const ALL_SPECIES = 'sardine cleaner clown crab tang parrot turtle ray dolphin tuna lantern sunfish whale seahorse moray shark manta urchin otter seal starfish octopus conger glowjelly squid angler'.split(' ');

/** Найближче до точки сміття, яке ще лежить. */
function nearest(g: Game, x: number, z: number, ok: (it: TrashItem) => boolean = () => true): TrashItem | null {
  let best: TrashItem | null = null;
  let bd = Infinity;
  for (const it of g.trash.items) {
    if (it.state !== 'idle' || !ok(it)) continue;
    const d = Math.hypot(it.pos.x - x, it.pos.z - z);
    if (d < bd) {
      bd = d;
      best = it;
    }
  }
  return best;
}

/** Водолаз сам пливе від сміття до сміття (як після кліків гравця). */
function collector(g: Game, ok?: (it: TrashItem) => boolean): void {
  const cur = (g as unknown as { goTo: TrashItem | null }).goTo;
  if (cur && cur.state === 'idle') return;
  g.setGoTo(nearest(g, g.diver.pos.x, g.diver.pos.z, ok));
}

/** Плавно від a до b за час [t0, t1]. */
const ramp = (t: number, t0: number, t1: number, a: number, b: number) => {
  const k = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  return a + (b - a) * k * k * (3 - 2 * k);
};

// Яскравий початок (CTR прев'ю): риф, черепаха виривається з сітки → Бухта: брудно, збираємо сміття →
// гавань: мішки піднімають контейнер → западина: ліхтар і кит → ламінарії й тунці → фінал: Бухта оживає.
// Разом з обкладинкою 0.7 + 19.2 = 19.9 с
export const SHOTS: Shot[] = [
  {
    // Риф: водолаз розрізає сітку — черепаха вільна
    region: 'reef',
    dur: 3.4,
    pre: 1.0,
    setup: (g) => {
      g.cleanBand(0, 1);
      g.cleanBand(1, 0.9);
      g.teleport(-9, 67.4);
    },
    tick: (g, t) => {
      g.yaw = ramp(t, -1, 3.4, -0.9, 0.2);
      g.pitch = 0.42;
      g.dist = 6.5;
    },
  },
  {
    // Бухта до прибирання: каламутна вода, водолаз з автосіткою збирає сміття
    region: 'bay',
    dur: 3.0,
    pre: 0.5,
    save: (rs) => (rs.levels.magnet = 3),
    setup: (g) => g.teleport(0, 9),
    tick: (g, t) => {
      collector(g);
      g.yaw = ramp(t, -0.5, 3.0, -0.5, 0.1);
      g.pitch = 0.55;
      g.dist = 6.5;
    },
  },
  {
    // Гавань: надувні мішки піднімають затонулий контейнер біля корабля
    region: 'harbor',
    dur: 3.2,
    pre: 1.6,
    setup: (g) => {
      g.cleanBand(0, 1);
      g.cleanBand(1, 1);
      g.cleanBand(2, 0.6);
      // Збоку від контейнера, за його краєм (не всередині), але в межах досяжності мішків
      const car = nearest(g, -9, 113, (it) => it.special === 'lift');
      if (car) {
        const r = car.radius + 1.3;
        g.teleport(car.pos.x - Math.cos(-0.9) * r, car.pos.z + Math.sin(-0.9) * r);
      }
    },
    tick: (g, t) => {
      g.yaw = ramp(t, -1.6, 3.2, -0.5, 0.3);
      g.pitch = ramp(t, -1.6, 3.2, 0.55, 0.25);
      g.dist = 9;
    },
  },
  {
    // Западина: темрява, ліхтар — і кит виривається з сітки
    region: 'trench',
    dur: 2.6,
    pre: 5.3,
    // Кит ще не знайдений — тож після сітки пропливає повз, а не просто зникає
    save: (rs) => (rs.species = rs.species.filter((s) => s !== 'whale')),
    setup: (g) => {
      g.cleanBand(0, 1);
      g.cleanBand(1, 1);
      g.cleanBand(2, 0.7);
      g.teleport(3, 160.5);
    },
    tick: (g, t) => {
      if (g.modal) g.action('win:ok');
      g.yaw = ramp(t, -5.3, 2.6, -0.6, 0.2);
      g.pitch = ramp(t, -1, 2.6, 0.5, 0.35);
      g.dist = ramp(t, -1, 2.6, 9, 10);
    },
  },
  {
    // Ламінарієвий ліс, косяк тунців, урятовані тюлень і черепаха пливуть поруч
    region: 'kelp',
    dur: 3.4,
    pre: 1.2,
    setup: (g) => {
      g.cleanBand(0, 1);
      g.cleanBand(1, 0.9);
      g.teleport(0, 58);
      const p = g.diver.pos.clone();
      g.helpers.addSeal(p.clone().add(new THREE.Vector3(1.5, 0.5, -1)));
      g.helpers.addTurtle(p.clone().add(new THREE.Vector3(-1.5, 0.8, -1.5)));
    },
    tick: (g) => {
      collector(g, (it) => it.pos.z > g.diver.pos.z + 4 && !it.special);
      g.yaw = 0.15;
      g.pitch = 0.22;
      g.dist = 8;
    },
  },
  {
    // Фінал: зону Бухти дочищено — каламутна вода стає блакитною, хвиля оживлення, риби повертаються
    region: 'bay',
    dur: 3.6,
    pre: 0.5,
    setup: (g) => {
      g.teleport(-5, 22);
      g.cleanBand(0, 0.7);
    },
    tick: (g, t) => {
      if (t >= 0.3 && t < 0.3 + DT) g.cleanBand(0, 1);
      g.yaw = ramp(t, -0.5, 3.6, 0.4, -0.4);
      g.pitch = ramp(t, -0.5, 3.6, 0.75, 0.45);
      g.dist = ramp(t, -0.5, 3.6, 8, 10);
    },
  },
];

class Trailer {
  status = 'idle';
  private backup: string | null | undefined;

  /** Зберегти справжнє збереження гравця (один раз за запис). */
  private hold(): void {
    if (this.backup !== undefined) return;
    game().freezeSave();
    this.backup = platform.getItem(KEY);
  }

  /** Повернути збереження гравця й перебудувати гру з ним. */
  private async release(): Promise<void> {
    if (this.backup === undefined) return;
    game().freezeSave();
    if (this.backup === null) platform.removeItem(KEY);
    else platform.setItem(KEY, this.backup);
    this.backup = undefined;
    await this.rebuild();
  }

  private async rebuild(): Promise<Game> {
    const before = game();
    before.freezeSave();
    before.rebuild();
    // start() уже підмінив window.game; чекаємо перший кадр (прогрів шейдерів, заставка ховається)
    const loading = document.getElementById('loading');
    for (let i = 0; i < 200 && !(game() !== before && loading?.classList.contains('off')); i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 300));
    return game();
  }

  /** Підставити збереження для сцени й зібрати її море. */
  private async load(shot: Shot): Promise<Game> {
    this.hold();
    const S = loadSave() ?? defaultSave();
    Object.assign(S, { region: shot.region, tutorial: 2, muted: true, mapNotified: ['reef', 'kelp', 'harbor', 'trench'] });
    S.regions = { ...S.regions, [shot.region]: undefined };
    const rs = regionSave(S, shot.region);
    rs.anchorsOwned = rs.anchorNotified = 3;
    rs.species = [...ALL_SPECIES] as RegionSave['species'];
    rs.zoneTime[0] = 100;
    Object.assign(rs.levels, { oxygen: 4, cargo: 4, speed: 3, magnet: 0, suit: 3, lift: 3, sprayer: 3, lamp: 4, deep: 3 });
    shot.save?.(rs);
    writeSave(S);
    const g = await this.rebuild();
    g.freezeSave();
    g.stopLoop();
    shot.setup?.(g);
    g.snapCamera();
    const pre = Math.round((shot.pre ?? 0) * FPS);
    for (let i = 0; i < pre; i++) {
      shot.tick?.(g, (i - pre) * DT);
      g.step(DT);
    }
    return g;
  }

  /** Знімок сцени через t секунд → .shots/<name>.jpg. */
  async peek(i: number, t = 0, name = 'peek'): Promise<string> {
    try {
      const shot = SHOTS[i];
      const g = await this.load(shot);
      for (let k = 0; k < Math.round(t * FPS); k++) {
        shot.tick?.(g, k * DT);
        g.step(DT);
      }
      g.render();
      await this.saveShot(g.renderer.domElement, name);
      return `peek ${i} @ ${t}s → .shots/${name}.jpg`;
    } finally {
      await this.release();
    }
  }

  /** Кілька знімків поспіль з однієї сцени (без перезавантаження між ними). */
  async peeks(i: number, times: number[], name = 'peek'): Promise<string> {
    try {
      const shot = SHOTS[i];
      const g = await this.load(shot);
      let k = 0;
      for (const [j, t] of times.entries()) {
        for (; k < Math.round(t * FPS); k++) {
          shot.tick?.(g, k * DT);
          g.step(DT);
        }
        g.render();
        await this.saveShot(g.renderer.domElement, `${name}_${j}`);
      }
      return `${times.length} знімків → .shots/${name}_N.jpg`;
    } finally {
      await this.release();
    }
  }

  private async saveShot(c: HTMLCanvasElement, name: string, q = 0.9): Promise<void> {
    const b = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', q));
    if (b) await fetch('/__save-shot?name=' + name, { method: 'POST', body: b });
  }

  async record(w: number, h: number, shots: Shot[] = SHOTS): Promise<string> {
    this.status = 'starting';
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    const prev = document.createElement('canvas');
    prev.width = w;
    prev.height = h;
    const pctx = prev.getContext('2d')!;
    const cover = await loadImage(`/art/crazygames/cover-${w > h ? '1920x1080' : '1080x1620'}.jpg`);

    const mux = new Mp4(w, h, FPS);
    let failed: Error | null = null;
    const enc = new VideoEncoder({
      output: (chunk, meta) => mux.add(chunk, meta),
      error: (e) => (failed = e),
    });
    const config: VideoEncoderConfig = { codec: 'avc1.64002A', width: w, height: h, bitrate: 12_000_000, framerate: FPS, avc: { format: 'avc' } };
    if (!(await VideoEncoder.isConfigSupported(config)).supported) throw new Error(`H.264 ${w}x${h} не підтримується`);
    enc.configure(config);
    let frame = 0;
    const emit = async () => {
      const vf = new VideoFrame(out, { timestamp: Math.round((frame * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
      enc.encode(vf, { keyFrame: frame % FPS === 0 });
      vf.close();
      frame++;
      if (frame % 20 === 0) await enc.flush();
      if (failed) throw failed;
    };
    const fit = (c: CanvasRenderingContext2D, img: CanvasImageSource, iw: number, ih: number) => {
      const k = Math.max(w / iw, h / ih);
      c.drawImage(img, (w - iw * k) / 2, (h - ih * k) / 2, iw * k, ih * k);
    };

    try {
      // Перший кадр — обкладинка, потім вона розчиняється в першу сцену
      fit(pctx, cover, cover.naturalWidth, cover.naturalHeight);
      ctx.drawImage(prev, 0, 0);
      for (let i = 0; i < COVER * FPS; i++) await emit();
      for (const [si, shot] of shots.entries()) {
        this.status = `shot ${si + 1}/${shots.length} ${shot.region}`;
        const g = await this.load(shot);
        const c = g.renderer.domElement;
        const n = Math.round(shot.dur * FPS);
        const fade = Math.round(FADE * FPS);
        for (let i = 0; i < n; i++) {
          shot.tick?.(g, i * DT);
          g.step(DT);
          g.render();
          fit(ctx, c, c.width, c.height);
          if (i < fade) {
            ctx.globalAlpha = 1 - i / fade;
            ctx.drawImage(prev, 0, 0);
            ctx.globalAlpha = 1;
          }
          await emit();
        }
        pctx.drawImage(out, 0, 0);
      }
      await enc.flush();
      enc.close();
      const name = `video-${w}x${h}`;
      const body = mux.finish();
      await fetch('/__save-video?name=' + name, { method: 'POST', body: new Blob([body as Uint8Array<ArrayBuffer>]) });
      this.status = `done ${name}.mp4: ${frame} кадрів, ${(frame / FPS).toFixed(2)} с, ${(body.byteLength / 1e6).toFixed(1)} МБ`;
      return this.status;
    } catch (e) {
      this.status = 'error ' + (e as Error).message;
      throw e;
    } finally {
      await this.release();
    }
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('не завантажилась ' + src));
    img.src = src;
  });
}

// Мінімальний MP4 (ISO BMFF) з однією відеодоріжкою H.264, moov на початку (fast start). Перенесено зі Sky Post.
class Mp4 {
  private samples: Uint8Array[] = [];
  private keys: number[] = [];
  private lastTs = -1;
  private avcC?: Uint8Array;

  constructor(
    private w: number,
    private h: number,
    private fps: number,
  ) {}

  add(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void {
    if (chunk.timestamp <= this.lastTs) throw new Error('кадри не по порядку (B-кадри) — потрібен ctts');
    this.lastTs = chunk.timestamp;
    const desc = meta?.decoderConfig?.description;
    if (desc && !this.avcC) {
      this.avcC = ArrayBuffer.isView(desc)
        ? new Uint8Array(desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength))
        : new Uint8Array(desc.slice(0));
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    if (chunk.type === 'key') this.keys.push(this.samples.length + 1);
    this.samples.push(data);
  }

  finish(): Uint8Array {
    if (!this.avcC) throw new Error('енкодер не віддав avcC');
    const ftyp = box('ftyp', str('isom'), u32(512), str('isom'), str('iso2'), str('avc1'), str('mp41'));
    const dataLen = this.samples.reduce((a, s) => a + s.length, 0);
    const probe = this.moov(0);
    const offset = ftyp.length + probe.length + 8;
    const moov = this.moov(offset);
    const mdatHead = cat(u32(dataLen + 8), str('mdat'));
    return cat(ftyp, moov, mdatHead, ...this.samples);
  }

  private moov(offset: number): Uint8Array {
    const n = this.samples.length;
    const delta = 1000;
    const mediaScale = this.fps * delta;
    const ms = Math.round((n * 1000) / this.fps);
    const matrix = cat(u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000));
    const mvhd = full('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(ms), u32(0x10000), u16(0x100), zeros(10), matrix, zeros(24), u32(2));
    const tkhd = full('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(ms), zeros(8), u16(0), u16(0), u16(0), u16(0), matrix, u32(this.w << 16), u32(this.h << 16));
    const mdhd = full('mdhd', 0, 0, u32(0), u32(0), u32(mediaScale), u32(n * delta), u16(0x55c4), u16(0));
    const hdlr = full('hdlr', 0, 0, u32(0), str('vide'), zeros(12), str('VideoHandler\0'));
    const vmhd = full('vmhd', 0, 1, zeros(8));
    const dinf = box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1)));
    const avc1 = box('avc1', zeros(6), u16(1), u16(0), u16(0), zeros(12), u16(this.w), u16(this.h),
      u32(0x480000), u32(0x480000), u32(0), u16(1), zeros(32), u16(0x18), u16(0xffff), box('avcC', this.avcC!));
    const stsd = full('stsd', 0, 0, u32(1), avc1);
    const stts = full('stts', 0, 0, u32(1), u32(n), u32(delta));
    const stss = full('stss', 0, 0, u32(this.keys.length), ...this.keys.map(u32));
    const stsc = full('stsc', 0, 0, u32(1), u32(1), u32(n), u32(1));
    const stsz = full('stsz', 0, 0, u32(0), u32(n), ...this.samples.map((s) => u32(s.length)));
    const stco = full('stco', 0, 0, u32(1), u32(offset));
    const stbl = box('stbl', stsd, stts, stss, stsc, stsz, stco);
    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    return box('moov', mvhd, box('trak', tkhd, mdia));
  }
}

const u32 = (v: number) => new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
const u16 = (v: number) => new Uint8Array([(v >>> 8) & 255, v & 255]);
const zeros = (n: number) => new Uint8Array(n);
const str = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = cat(...parts);
  return cat(u32(body.length + 8), str(type), body);
}

function full(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  return box(type, u32((version << 24) | flags), ...parts);
}

export function installTrailer(): void {
  (window as unknown as { trailer: Trailer }).trailer = new Trailer();
}
