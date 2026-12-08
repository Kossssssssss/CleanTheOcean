import * as THREE from 'three';
import { WORLD, BAND_COUNT, BAND_LEN, PILES, REGION, SPAWN_Z, TRASH_EXTRA, TRASH_STATS, bandOf, trashValue, trashWeight, type TrashSpawn, type TrashStats } from './config';
import { heightAt, mulberry32 } from './world';
import { glows, model } from './assets';
import { modelMaterial } from './water';
import { clearOf } from './wreck';
import { clearOfRocks } from './rocks';
import { CulledMesh } from './cull';

type TrashKind = TrashSpawn & TrashStats;

/**
 * idle — лежить на дні; flying — летить у сітку водолаза; claimed — за ним пливе помічник;
 * towed — його несе помічник; carried — у мішку; lifting — важке сміття спливає на мішках; gone — здано.
 */
export type TrashState = 'idle' | 'flying' | 'claimed' | 'towed' | 'carried' | 'lifting' | 'gone';

export interface TrashItem {
  id: number;
  kind: number;
  index: number;
  home: THREE.Vector3;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  band: number;
  value: number;
  slots: number;
  /** Велике сміття: риби-прибиральники його не носять. */
  big: boolean;
  state: TrashState;
  /** Чи зайняв цей предмет місце в мішку водолаза заздалегідь. */
  reserved: boolean;
  /** Зрушений з дна (летить, у мішку, у помічника, спливає чи зданий) — уже рахується в чистоті поясу. */
  taken: boolean;
  /** Дрейфує в товщі води: амплітуди x/z, швидкість, фаза. */
  drift: [number, number, number, number] | null;
  base: THREE.Quaternion;
  /** Важке сміття чи нафта (див. salvage.ts); null — звичайне. */
  special: 'lift' | 'oil' | null;
  /** Скільки надувних мішків треба, щоб підняти. */
  bags: number;
  /** Внесок у чистоту поясу. */
  clean: number;
  size: number;
  radius: number;
  height: number;
  /** Поточний масштаб (нафтова пляма зменшується, поки її розчиняють). */
  scale: number;
}

const GLINT_VERT = /* glsl */ `
attribute float aPhase;
attribute float aAlive;
uniform float uTime;
uniform float uScale;
uniform vec3 uDiver;
uniform float uSight;
varying float vA;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float dist = max(-mv.z, 0.1);
  float tw = 0.5 + 0.5 * sin(uTime * 2.2 + aPhase);
  tw = tw * tw * tw;
  // У темряві відблиски видно лише там, куди дістає світло (див. setSight)
  float sight = 1.0 - smoothstep(uSight * 0.75, uSight, distance(position.xz, uDiver.xz));
  vA = aAlive * (0.35 + 0.65 * tw) * (1.0 - smoothstep(24.0, 42.0, dist)) * sight;
  gl_PointSize = uScale * (0.55 + 0.6 * tw) * aAlive / dist;
  gl_Position = projectionMatrix * mv;
}`;

const GLINT_FRAG = /* glsl */ `
varying float vA;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float r = length(p);
  float core = smoothstep(0.5, 0.0, r);
  float rays = max(smoothstep(0.07, 0.0, abs(p.x)), smoothstep(0.07, 0.0, abs(p.y))) * smoothstep(0.5, 0.05, r);
  float a = (core * core * core + rays * 0.8) * vA;
  if (a < 0.01) discard;
  gl_FragColor = vec4(vec3(1.0, 0.96, 0.78) * a, a);
}`;

/** Усе сміття — по одному InstancedMesh на тип + один шар відблисків. */
export class TrashField {
  readonly items: TrashItem[] = [];
  /** Предмет зрушив зі свого місця (підібрали, підхопив помічник, почав спливати). */
  onLeave: (it: TrashItem) => void = () => {};
  /** Змінилась чистота якогось поясу (предмет зрушили з дна або повернули на дно). */
  onClean: () => void = () => {};
  /** Місця мішка, зайняті предметами, що вже летять/пливуть до водолаза. */
  reserved = 0;
  /** Скільки предметів за весь час підхопила автосітка (для аналітики: як гравець підбирає). */
  netPicked = 0;
  private readonly meshes: THREE.InstancedMesh[] = [];
  private readonly bandTotal = new Array<number>(BAND_COUNT).fill(0);
  private readonly bandTaken = new Array<number>(BAND_COUNT).fill(0);
  private readonly dummy = new THREE.Object3D();
  private readonly alive: Float32Array;
  private readonly glintPos: Float32Array;
  private readonly tq = new THREE.Quaternion();
  private readonly sucking: { it: TrashItem; t: number; from: THREE.Vector3; to: THREE.Vector3 }[] = [];
  private readonly te = new THREE.Euler();
  private t = 0;
  private readonly glintGeo: THREE.BufferGeometry;
  private readonly glintMat: THREE.ShaderMaterial;

  private readonly kinds: TrashKind[];

  constructor(scene: THREE.Scene, rand: () => number, count = REGION.trashCount) {
    const salvage = REGION.salvage ?? [];
    // Важке сміття й нафта ніколи не випадають випадково (minZ = ∞) — лише на місцях із REGION.salvage
    const extra = [...new Set(salvage.map((s) => s.model))].map((model) => ({ model, weight: 0, minZ: Infinity }));
    this.kinds = [...REGION.trash, ...extra].map((t) => ({ ...t, ...TRASH_STATS[t.model] }));
    const perKind = this.kinds.map(() => 0);
    const e = new THREE.Euler();
    for (let i = 0; i < count; i++) this.scatter(rand, e, perKind);
    for (const s of salvage) {
      const kind = this.kinds.findIndex((k) => k.model === s.model);
      const k = this.kinds[kind];
      const floor = heightAt(s.x, s.z);
      const home = new THREE.Vector3(s.x, k.float ? Math.min(floor + 1.7, WORLD.surfaceY - 1) : floor - 0.05, s.z);
      const drift: TrashItem['drift'] = k.float ? [0.5 + rand() * 0.6, 0.5 + rand() * 0.6, 0.05 + rand() * 0.04, rand() * 6.28] : null;
      e.set((rand() - 0.5) * 0.1, rand() * Math.PI * 2, (rand() - 0.5) * 0.1);
      this.add(kind, home, s.z, e, drift, perKind);
    }
    this.spawnPiles(perKind);
    // Додаткове розкидане сміття — після решти й зі своїм генератором: id наявного сміття в збереженнях не зсуваються
    const r2 = mulberry32(REGION.seed ^ 0x2f6a1c3b);
    for (let i = 0, n = Math.round(count * TRASH_EXTRA); i < n; i++) this.scatter(r2, e, perKind);
    // Світлові палички з ярусного лову світяться самі — їх видно й у темряві
    const glow = this.kinds.some((k) => glows(k.model));
    const mat = modelMaterial({ caustics: true, rim: 0.9, ...(glow ? { glow: 1.4 } : {}) }, { emissive: 0x2a2a2a });
    const oilMat = modelMaterial({ caustics: false }, { transparent: true, opacity: 0.9 });
    this.kinds.forEach((k, i) => {
      const m = new CulledMesh(model(k.model), k.special === 'oil' ? oilMat : mat, perKind[i]);
      if (k.tints) for (let j = 0; j < perKind[i]; j++) m.setColorAt(j, new THREE.Color(k.tints[j % k.tints.length]));
      this.meshes.push(m);
      scene.add(m);
    });
    for (const it of this.items) this.write(it, 1);
    count = this.items.length;

    // Відблиски: допомагають помітити сміття в каламутній воді
    const pos = (this.glintPos = new Float32Array(count * 3));
    const phase = new Float32Array(count);
    this.alive = new Float32Array(count).fill(1);
    this.items.forEach((it, i) => {
      pos[i * 3] = it.home.x;
      pos[i * 3 + 1] = it.home.y + 0.4;
      pos[i * 3 + 2] = it.home.z;
      phase[i] = rand() * 30;
      if (it.special) this.alive[i] = 0; // великі предмети й так видно
    });
    this.glintGeo = new THREE.BufferGeometry();
    this.glintGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.glintGeo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    this.glintGeo.setAttribute('aAlive', new THREE.BufferAttribute(this.alive, 1));
    this.glintMat = new THREE.ShaderMaterial({
      vertexShader: GLINT_VERT,
      fragmentShader: GLINT_FRAG,
      uniforms: { uTime: { value: 0 }, uScale: { value: 400 }, uDiver: { value: new THREE.Vector3() }, uSight: { value: 1e4 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const glints = new THREE.Points(this.glintGeo, this.glintMat);
    glints.frustumCulled = false;
    scene.add(glints);
  }

  /** Одне розкидане сміття: випадкове місце (густіше біля берега), вид за відстанню, легке — дрейфує. */
  private scatter(rand: () => number, e: THREE.Euler, perKind: number[]): void {
    // Густіше біля берега — перші покращення мають прийти швидко
    let z = 5 + Math.pow(rand(), 1.1) * (WORLD.maxZ - 8);
    let x = (rand() * 2 - 1) * (WORLD.halfWidth - 7);
    [x, z] = clearOfSpawn(x, z);
    [x, z] = clearOf(x, z, 0.8); // не в стінці корабля чи палі
    const kind = pickKind(this.kinds, z, rand);
    const k = this.kinds[kind];
    const floats = rand() < k.float;
    // Легке сміття дрейфує низько над дном, на висоті водолаза — не здається, що треба спливати
    const lift = floats ? 1.1 + rand() * 1.3 : 0.15;
    const drift: TrashItem['drift'] = floats ? [0.8 + rand() * 1.6, 0.8 + rand() * 1.6, 0.08 + rand() * 0.1, rand() * 6.28] : null;
    const at = (x: number, z: number) => (floats ? Math.min(heightAt(x, z) + lift, WORLD.surfaceY - 0.6) : heightAt(x, z) + lift);
    // Не всередині каміння: те, що лежить, — обабіч каменя; те, що дрейфує, — на своїй висоті, з запасом на розмах дрейфу
    for (let n = 0; n < 2; n++) {
      if (drift) {
        const y = at(x, z);
        [x, z] = clearOfRocks(x, z, Math.hypot(drift[0], drift[1]) + 0.3, y - 0.5, y + 0.5);
      } else [x, z] = clearOfRocks(x, z, 0.5);
      [x, z] = clearOf(x, z, 0.8);
    }
    const home = new THREE.Vector3(x, at(x, z), z);
    e.set((rand() - 0.5) * 0.6, rand() * Math.PI * 2, (rand() - 0.5) * 0.6);
    this.add(kind, home, z, e, drift, perKind);
  }

  /**
   * Купи сміття (PILES): одразу видно, що прибирати, і з купи швидко набирається мішок.
   * Додаються після решти й мають власний генератор: id наявного сміття в збереженнях і решта світу не зсуваються.
   */
  private spawnPiles(perKind: number[]): void {
    const r = mulberry32(REGION.seed ^ 0x5bd1e995);
    const e = new THREE.Euler();
    const piles: { x: number; z: number; size: readonly [number, number] }[] = REGION.anchors.map((a) => ({
      x: -4 - r() * 2, // на екрані правіше від шланга станції — щоб його не закривав
      z: a.z + 17 + r() * 2, // за кілька секунд пливу від водолаза — не впритул
      size: PILES.anchorSize,
    }));
    for (let b = 0; b < BAND_COUNT; b++)
      for (let j = 0; j < PILES.perBand; j++)
        piles.push({ x: (r() * 2 - 1) * (WORLD.halfWidth - 10), z: (b + 0.15 + r() * 0.7) * BAND_LEN, size: PILES.size });
    for (const p of piles) {
      const cz = Math.min(p.z, WORLD.maxZ - 4);
      const n = p.size[0] + Math.floor(r() * (p.size[1] - p.size[0] + 1));
      for (let i = 0; i < n; i++) {
        const a = r() * Math.PI * 2;
        const d = Math.sqrt(r()) * PILES.radius;
        let x = p.x + Math.cos(a) * d;
        let z = cz + Math.sin(a) * d;
        [x, z] = clearOfSpawn(x, z);
        [x, z] = clearOfRocks(x, z, 0.5);
        [x, z] = clearOf(x, z, 0.8);
        const kind = pickKind(this.kinds, z, r);
        // Ближче до середини — вище: купа, а не рівний шар
        const home = new THREE.Vector3(x, heightAt(x, z) + 0.15 + (1 - d / PILES.radius) * 0.4 * r(), z);
        e.set((r() - 0.5) * 1.2, r() * Math.PI * 2, (r() - 0.5) * 1.2);
        this.add(kind, home, z, e, null, perKind);
      }
    }
  }

  private add(kind: number, home: THREE.Vector3, z: number, e: THREE.Euler, drift: TrashItem['drift'], perKind: number[]): void {
    const k = this.kinds[kind];
    const band = bandOf(z);
    const clean = k.clean ?? 1;
    this.bandTotal[band] += clean;
    const quat = new THREE.Quaternion().setFromEuler(e);
    this.items.push({
      id: this.items.length,
      kind,
      index: perKind[kind]++,
      home,
      pos: home.clone(),
      quat,
      base: quat.clone(),
      band,
      value: trashValue(k.value),
      slots: k.slots,
      big: !!k.big,
      state: 'idle',
      reserved: false,
      taken: false,
      drift,
      special: k.special ?? null,
      bags: k.bags ?? 0,
      clean,
      size: k.size ?? 1.6,
      radius: k.radius ?? 0.6,
      height: k.height ?? 0,
      scale: 1,
    });
  }

  /** Розмір відблиску в пікселях на відстані 1 м. */
  setViewport(heightPx: number, fovDeg: number): void {
    this.glintMat.uniforms.uScale.value = (0.55 * heightPx) / (2 * Math.tan((fovDeg * Math.PI) / 360));
  }

  /** Як далеко від водолаза видно сміття (у темряві — куди світить ліхтар). */
  setSight(diver: THREE.Vector3, sight: number): void {
    this.glintMat.uniforms.uDiver.value.copy(diver);
    this.glintMat.uniforms.uSight.value = Math.min(sight, 1e4);
  }

  /**
   * Підтягує сміття в радіусі сітки; повертає те, що потрапило в мішок цього кадру. `diverVel` — швидкість водолаза,
   * `bag` — куди летить підібране (сумка на поясі водолаза).
   */
  update(dt: number, diver: THREE.Vector3, diverVel: THREE.Vector3, radius: number, freeSlots: number, bag: THREE.Vector3 = diver): TrashItem[] {
    this.glintMat.uniforms.uTime.value += dt;
    this.t += dt;
    this.driftAll();
    this.animateSuction(dt);
    const got: TrashItem[] = [];
    let free = freeSlots - this.reserved;
    const k = 1 - Math.exp(-dt * 7);
    const r2 = radius * radius;
    for (const it of this.items) {
      if (it.state === 'idle') {
        if (it.special || free < it.slots) continue;
        const dx = it.pos.x - diver.x;
        const dz = it.pos.z - diver.z;
        if (dx * dx + dz * dz < r2 && Math.abs(diver.y - it.pos.y) < 4) {
          it.state = 'flying';
          this.reserve(it);
          this.take(it);
          this.setGlint(it, false);
          free -= it.slots;
          this.netPicked++;
          this.onLeave(it);
        }
      } else if (it.state === 'flying') {
        // Летить разом із водолазом і ще наближається. Без цього на повній швидкості відставало б на v/7 м і не долітало,
        // доки не загальмуєш: місця в мішку зайняті тим, що летить, нове не береться, а потім усе падає в мішок разом
        it.pos.addScaledVector(diverVel, dt).lerp(bag, k);
        const d = it.pos.distanceTo(bag);
        if (d < 0.3) {
          this.handToDiver(it);
          got.push(it);
        } else {
          this.write(it, Math.min(1, Math.max(0.3, d / 1.5)));
        }
      }
    }
    return got;
  }

  /** Найближчий предмет на дні; `around/aroundR` — додатково обмежує зону пошуку. */
  nearestIdle(
    from: THREE.Vector3,
    maxDist: number,
    maxSlots: number,
    around?: THREE.Vector3,
    aroundR = Infinity,
    band = -1,
    withSpecial = false,
    smallOnly = false,
  ): TrashItem | null {
    let best: TrashItem | null = null;
    let bestD = maxDist * maxDist;
    const a2 = aroundR * aroundR;
    for (const it of this.items) {
      if (it.state !== 'idle' || it.slots > maxSlots || (it.special && !withSpecial) || (smallOnly && it.big)) continue;
      if (band >= 0 && it.band !== band) continue;
      if (around) {
        const ax = it.pos.x - around.x;
        const az = it.pos.z - around.z;
        if (ax * ax + az * az > a2) continue;
      }
      const d = it.pos.distanceToSquared(from);
      if (d < bestD) {
        bestD = d;
        best = it;
      }
    }
    return best;
  }

  /** Здати з анімацією: предмети по спіралі летять у горловину пилососа і зникають. */
  suck(items: TrashItem[], to: THREE.Vector3, from?: THREE.Vector3): void {
    items.forEach((it, i) => {
      const start = (from ?? it.pos).clone();
      start.x += (Math.random() - 0.5) * 0.6;
      start.y += (Math.random() - 0.5) * 0.4;
      start.z += (Math.random() - 0.5) * 0.6;
      this.deliverOne(it);
      this.sucking.push({ it, t: -i * 0.07, from: start, to: to.clone() });
    });
  }

  private animateSuction(dt: number): void {
    for (let i = this.sucking.length - 1; i >= 0; i--) {
      const s = this.sucking[i];
      s.t += dt * 1.8;
      if (s.t < 0) continue;
      const k = Math.min(1, s.t);
      const p = s.it.pos.lerpVectors(s.from, s.to, k * k);
      const a = k * 10 + s.it.id;
      const rad = (1 - k) * 0.35;
      p.x += Math.cos(a) * rad;
      p.z += Math.sin(a) * rad;
      p.y += Math.sin(k * Math.PI) * 0.6;
      this.write(s.it, 1 - 0.8 * k);
      if (k >= 1) {
        this.write(s.it, 0);
        this.sucking.splice(i, 1);
      }
    }
  }

  /** Водолаз підібрав предмет рукою — летить у мішок. */
  grab(it: TrashItem): boolean {
    if (it.state !== 'idle') return false;
    it.state = 'flying';
    this.reserve(it);
    this.take(it);
    this.setGlint(it, false);
    this.onLeave(it);
    return true;
  }

  /** Плавуче сміття повільно кружляє і перевертається течією. */
  private driftAll(): void {
    const t = this.t;
    let moved = false;
    for (const it of this.items) {
      if (!it.drift || it.state !== 'idle') continue;
      const [ax, az, w, ph] = it.drift;
      it.pos.set(
        it.home.x + Math.sin(t * w + ph) * ax,
        it.home.y + Math.sin(t * 0.6 + ph) * 0.25,
        it.home.z + Math.sin(t * w * 0.7 + ph * 1.3) * az,
      );
      const tilt = it.special ? 0.15 : 1; // нафтова пляма лише ледь гойдається
      this.te.set(Math.sin(t * 0.4 + ph) * 0.6 * tilt, t * 0.15 + ph, Math.cos(t * 0.3 + ph) * 0.5 * tilt);
      it.quat.copy(it.base).multiply(this.tq.setFromEuler(this.te));
      this.write(it, it.scale);
      const g = this.glintPos;
      g[it.id * 3] = it.pos.x;
      g[it.id * 3 + 1] = it.pos.y + 0.4;
      g[it.id * 3 + 2] = it.pos.z;
      moved = true;
    }
    if (moved) this.glintGeo.attributes.position.needsUpdate = true;
  }

  /** Важке сміття почало спливати (рухає його salvage.ts через pose()). */
  startLift(it: TrashItem): void {
    it.state = 'lifting';
    this.take(it);
    this.setGlint(it, false);
    this.onLeave(it);
  }

  /** Записати поточні pos/quat предмета на екран. */
  pose(it: TrashItem, scale = 1): void {
    this.write(it, scale);
  }

  claim(it: TrashItem, forDiver: boolean): void {
    it.state = 'claimed';
    if (forDiver) this.reserve(it);
    this.setGlint(it, false);
  }

  /** Помічник підхопив предмет і несе його. */
  tow(it: TrashItem, p: THREE.Vector3): void {
    this.onLeave(it);
    it.state = 'towed';
    this.take(it);
    this.moveTowed(it, p);
  }

  moveTowed(it: TrashItem, p: THREE.Vector3): void {
    it.pos.copy(p);
    this.write(it, 0.85);
  }

  /** Повернути предмет на дно (втрачений улов, скасоване завдання помічника). */
  release(it: TrashItem): void {
    this.unreserve(it);
    this.untake(it);
    it.state = 'idle';
    it.pos.copy(it.home);
    this.write(it, 1);
    this.setGlint(it, true);
  }

  /** Скасувати все, що летить у сітку (водолаз знепритомнів). */
  cancelFlying(): void {
    for (const it of this.items) if (it.state === 'flying') this.release(it);
  }

  restore(items: TrashItem[]): void {
    for (const it of items) this.release(it);
  }

  handToDiver(it: TrashItem): void {
    this.unreserve(it);
    it.state = 'carried';
    this.write(it, 0);
  }

  deliver(items: TrashItem[]): void {
    for (const it of items) this.deliverOne(it);
  }

  deliverOne(it: TrashItem): void {
    if (it.state === 'gone') return;
    this.unreserve(it);
    it.state = 'gone';
    this.take(it);
    this.write(it, 0);
    this.setGlint(it, false);
  }

  /** Відновити збережений прогрес. */
  markGone(ids: number[]): void {
    for (const id of ids) {
      const it = this.items[id];
      if (it && it.state === 'idle') this.deliverOne(it);
    }
  }

  goneIds(): number[] {
    const out: number[] = [];
    for (const it of this.items) if (it.state === 'gone') out.push(it.id);
    return out;
  }

  /** Чистота кожного поясу 0..1: рахується все, що вже зрушили з дна, а не лише здане. */
  cleanliness(): number[] {
    return this.bandTotal.map((t, i) => (t ? this.bandTaken[i] / t : 1));
  }

  remaining(band: number): number {
    return this.bandTotal[band] - this.bandTaken[band];
  }

  private take(it: TrashItem): void {
    if (it.taken) return;
    it.taken = true;
    this.bandTaken[it.band] += it.clean;
    this.onClean();
  }

  private untake(it: TrashItem): void {
    if (!it.taken) return;
    it.taken = false;
    this.bandTaken[it.band] -= it.clean;
    this.onClean();
  }

  private reserve(it: TrashItem): void {
    if (it.reserved) return;
    it.reserved = true;
    this.reserved += it.slots;
  }

  private unreserve(it: TrashItem): void {
    if (!it.reserved) return;
    it.reserved = false;
    this.reserved -= it.slots;
  }

  private setGlint(it: TrashItem, on: boolean): void {
    this.alive[it.id] = on ? 1 : 0;
    this.glintGeo.attributes.aAlive.needsUpdate = true;
  }

  private write(it: TrashItem, scale: number): void {
    const d = this.dummy;
    d.position.copy(it.pos);
    d.quaternion.copy(it.quat);
    d.scale.setScalar(scale * it.size);
    d.updateMatrix();
    const m = this.meshes[it.kind];
    m.setMatrixAt(it.index, d.matrix);
    m.instanceMatrix.needsUpdate = true;
  }
}

function pickKind(kinds: TrashKind[], z: number, rand: () => number): number {
  let total = 0;
  const w = kinds.map((k) => (k.minZ <= z ? trashWeight(k.weight, k.value, z, WORLD.maxZ) : 0));
  for (const x of w) total += x;
  let r = rand() * total;
  for (let i = 0; i < kinds.length; i++) {
    if (!w[i]) continue;
    r -= w[i];
    if (r <= 0) return i;
  }
  return 0;
}

/** Біля місця появи водолаза (перед кожною станцією) сміття немає: до першого треба трохи пропливти. */
const SPAWN_CLEAR = 11;
function clearOfSpawn(x: number, z: number): [number, number] {
  for (const a of REGION.anchors) {
    const sz = a.z + SPAWN_Z;
    const dx = x;
    const dz = z - sz;
    const d = Math.hypot(dx, dz);
    if (d >= SPAWN_CLEAR) continue;
    // Відсуваємо назовні, зберігаючи розкид: 0…R → R…1.6R; прямо на точці появи — уперед
    const k = d > 1e-3 ? (SPAWN_CLEAR + d * 0.6) / d : 0;
    return d > 1e-3 ? [dx * k, sz + dz * k] : [0, sz + SPAWN_CLEAR];
  }
  return [x, z];
}
