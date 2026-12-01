import * as THREE from 'three';
import { WORLD, BAND_COUNT, REGION, bandOf, type TrashSpawn } from './config';
import { heightAt } from './world';
import { glows, model } from './assets';
import { modelMaterial } from './water';
import { clearOf } from './wreck';
import { CulledMesh } from './cull';

interface TrashStats {
  slots: number;
  value: number;
  /** Імовірність, що предмет дрейфує в товщі води, а не лежить на дні. */
  float: number;
  /** Скільки «важить» предмет у чистоті поясу (звичайне сміття — 1). */
  clean?: number;
  /** lift — піднімається надувними мішками (bags — скільки треба), oil — розчиняється розпилювачем. */
  special?: 'lift' | 'oil';
  bags?: number;
  /** Масштаб моделі: дрібне сміття збільшене в 1.6 раза, щоб його було видно; важке — у реальному розмірі. */
  size?: number;
  /** Приблизний радіус (м) і висота (м) — для вибору кліком і взаємодії. */
  radius?: number;
  height?: number;
  /** Кольори екземплярів (авто й контейнери різнобарвні). */
  tints?: number[];
}

/** Властивості кожного типу сміття; де і як часто він трапляється — у REGION.trash. */
const STATS: Record<string, TrashStats> = {
  trash_bottle: { slots: 1, value: 1, float: 0.35 },
  trash_can: { slots: 1, value: 1, float: 0.1 },
  trash_bag: { slots: 1, value: 2, float: 0.7 },
  trash_rings: { slots: 1, value: 2, float: 0.8 },
  trash_tire: { slots: 2, value: 4, float: 0 },
  trash_barrel: { slots: 3, value: 7, float: 0 },
  trash_flipflop: { slots: 1, value: 1, float: 0.6 },
  trash_sunscreen: { slots: 1, value: 1, float: 0.3 },
  trash_line: { slots: 1, value: 2, float: 0.5 },
  trash_buoy: { slots: 1, value: 2, float: 0.9 },
  trash_crate: { slots: 2, value: 4, float: 0 },
  trash_trap: { slots: 2, value: 5, float: 0 },
  trash_lightstick: { slots: 1, value: 2, float: 0.3 },
  heavy_car: { slots: 0, value: 10, float: 0, clean: 4, special: 'lift', bags: 1, size: 1, radius: 2.1, height: 1.45, tints: [0xb8402e, 0x2e62aa, 0xe0dcd0, 0x3a7a4a, 0xd8a030] },
  heavy_container: { slots: 0, value: 14, float: 0, clean: 6, special: 'lift', bags: 2, size: 1, radius: 3, height: 2.6, tints: [0xc0392b, 0x1f6fb2, 0x2e8b57, 0xe67e22, 0x8a949a] },
  oil_slick: { slots: 0, value: 8, float: 1, clean: 3, special: 'oil', size: 1, radius: 1.5, height: 0 },
};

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
  state: TrashState;
  /** Чи зайняв цей предмет місце в мішку водолаза заздалегідь. */
  reserved: boolean;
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
  /** Місця мішка, зайняті предметами, що вже летять/пливуть до водолаза. */
  reserved = 0;
  private readonly meshes: THREE.InstancedMesh[] = [];
  private readonly bandTotal = new Array<number>(BAND_COUNT).fill(0);
  private readonly bandGone = new Array<number>(BAND_COUNT).fill(0);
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
    this.kinds = [...REGION.trash, ...extra].map((t) => ({ ...t, ...STATS[t.model] }));
    const perKind = this.kinds.map(() => 0);
    const e = new THREE.Euler();
    for (let i = 0; i < count; i++) {
      // Густіше біля берега — перші покращення мають прийти швидко
      let z = 5 + Math.pow(rand(), 1.1) * (WORLD.maxZ - 8);
      let x = (rand() * 2 - 1) * (WORLD.halfWidth - 7);
      [x, z] = clearOf(x, z, 0.8); // не в стінці корабля чи палі
      const kind = pickKind(this.kinds, z, rand);
      const k = this.kinds[kind];
      const floor = heightAt(x, z);
      const floats = rand() < k.float;
      const home = new THREE.Vector3(x, floor + 0.15, z);
      let drift: TrashItem['drift'] = null;
      if (floats) {
        // Легке сміття дрейфує низько над дном, на висоті водолаза — не здається, що треба спливати
        home.y = Math.min(floor + 1.1 + rand() * 1.3, WORLD.surfaceY - 0.6);
        drift = [0.8 + rand() * 1.6, 0.8 + rand() * 1.6, 0.08 + rand() * 0.1, rand() * 6.28];
      }
      e.set((rand() - 0.5) * 0.6, rand() * Math.PI * 2, (rand() - 0.5) * 0.6);
      this.add(kind, home, z, e, drift, perKind);
    }
    for (const s of salvage) {
      const kind = this.kinds.findIndex((k) => k.model === s.model);
      const k = this.kinds[kind];
      const floor = heightAt(s.x, s.z);
      const home = new THREE.Vector3(s.x, k.float ? Math.min(floor + 1.7, WORLD.surfaceY - 1) : floor - 0.05, s.z);
      const drift: TrashItem['drift'] = k.float ? [0.5 + rand() * 0.6, 0.5 + rand() * 0.6, 0.05 + rand() * 0.04, rand() * 6.28] : null;
      e.set((rand() - 0.5) * 0.1, rand() * Math.PI * 2, (rand() - 0.5) * 0.1);
      this.add(kind, home, s.z, e, drift, perKind);
    }
    // Світлові палички з ярусного лову світяться самі — їх видно й у темряві
    const glow = this.kinds.some((k) => glows(k.model));
    const mat = modelMaterial({ caustics: true, ...(glow ? { glow: 1.4 } : {}) }, { emissive: 0x2a2a2a });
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
      value: Math.max(1, Math.round(k.value * (1 + z / 45) * REGION.valueMul)),
      slots: k.slots,
      state: 'idle',
      reserved: false,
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

  /** Підтягує сміття в радіусі сітки; повертає те, що потрапило в мішок цього кадру. */
  update(dt: number, diver: THREE.Vector3, radius: number, freeSlots: number): TrashItem[] {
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
          this.setGlint(it, false);
          free -= it.slots;
        }
      } else if (it.state === 'flying') {
        it.pos.lerp(diver, k);
        const d = it.pos.distanceTo(diver);
        if (d < 0.45) {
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
  ): TrashItem | null {
    let best: TrashItem | null = null;
    let bestD = maxDist * maxDist;
    const a2 = aroundR * aroundR;
    for (const it of this.items) {
      if (it.state !== 'idle' || it.slots > maxSlots || (it.special && !withSpecial)) continue;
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
    this.setGlint(it, false);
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
    this.setGlint(it, false);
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
    it.state = 'towed';
    this.moveTowed(it, p);
  }

  moveTowed(it: TrashItem, p: THREE.Vector3): void {
    it.pos.copy(p);
    this.write(it, 0.85);
  }

  /** Повернути предмет на дно (втрачений улов, скасоване завдання помічника). */
  release(it: TrashItem): void {
    this.unreserve(it);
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
    this.bandGone[it.band] += it.clean;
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

  /** Чистота кожного поясу 0..1. */
  cleanliness(): number[] {
    return this.bandTotal.map((t, i) => (t ? this.bandGone[i] / t : 1));
  }

  remaining(band: number): number {
    return this.bandTotal[band] - this.bandGone[band];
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
  for (const k of kinds) if (k.minZ <= z) total += k.weight;
  let r = rand() * total;
  for (let i = 0; i < kinds.length; i++) {
    if (kinds[i].minZ > z) continue;
    r -= kinds[i].weight;
    if (r <= 0) return i;
  }
  return 0;
}
