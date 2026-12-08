import * as THREE from 'three';
import { WORLD, ANCHORS, REGION, REGIONS, TRASH_STATS, clamp, type RegionId } from './config';
import { glows, model } from './assets';
import { WATER, createBackdrop, createSurface, modelMaterial, patchMaterial, waterLowQuality } from './water';
import { inWreck, pilings, wreckLocal } from './wreck';
import { CulledMesh, warmups } from './cull';
import { addRock, footprint } from './rocks';

// ---------- випадковість і шум ----------

export function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export function valueNoise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}

/** Рельєф кожного регіону. Глибина зростає з відстанню від берега (z). */
const TERRAIN: Record<RegionId, (x: number, z: number) => number> = {
  bay(x, z) {
    let h = z < 0 ? -3.5 - z * 0.5 : -3.5 - z * 0.17;
    const amp = 0.5 + clamp(z / 40, 0, 1) * 2;
    h += valueNoise(x * 0.06, z * 0.06) * amp + valueNoise(x * 0.17 + 7, z * 0.17 + 3) * 0.6;
    return h;
  },
  // Мілка лагуна → кораловий сад → крута рифова стіна → синя прірва
  reef(x, z) {
    let h = z < 0 ? -3 - z * 0.45 : -3 - Math.min(z, 45) * 0.035;
    h -= clamp(z - 45, 0, 47) * 0.085;
    h -= smoothstep(92, 114, z) * 14;
    h -= Math.max(0, z - 114) * 0.16;
    // Коралові горби (бомі) у лагуні й саду, дрібні брижі піску
    const bump = Math.max(0, valueNoise(x * 0.09 + 13, z * 0.09 - 5));
    h += bump * (z < 45 ? 1 : z < 100 ? 1.8 : 0.7) + valueNoise(x * 0.2 + 3, z * 0.2 + 9) * 0.35;
    return h;
  },
  // Скелястий берег → ламінарієвий ліс → кам'яні гряди → холодна глибина
  kelp(x, z) {
    let h = z < 0 ? -3.5 - z * 0.6 : -3.5 - z * 0.14;
    const ridge = 1 - Math.abs(valueNoise(x * 0.05 + 21, z * 0.045 - 7));
    h += ridge * ridge * (1.2 + smoothstep(60, 110, z) * 3) - 1;
    h += valueNoise(x * 0.25 + 5, z * 0.25 - 2) * 0.45;
    return h;
  },
  // Причал → прокопаний фарватер → рівне плато, де лежить корабель → портова западина
  harbor(x, z) {
    const h = harborBase(x, z);
    // Під кораблем дно рівне: так дно трюму збігається з піском
    const w = REGIONS.harbor.wreck!;
    const [lx, lz] = wreckLocal(w, x, z);
    const m = (1 - smoothstep(5.5, 9, Math.abs(lx))) * (1 - smoothstep(16.5, 21, Math.abs(lz)));
    if (m <= 0) return h;
    harborFlat ??= harborBase(w.x, w.z) - 0.2;
    return h + (harborFlat - h) * m;
  },
  // Край шельфу → звивистий каньйон → сутінкова зона зі скелястими грядами → обрив у безодню
  trench(x, z) {
    let h = z < 0 ? -4 - z * 0.5 : -4 - Math.min(z, 40) * 0.2;
    h -= clamp(z - 40, 0, 90) * 0.24;
    h -= smoothstep(122, 140, z) * 16;
    h -= Math.max(0, z - 140) * 0.06;
    // Каньйон: русло глибше, береги вищі
    const ch = smoothstep(36, 52, z) * (1 - smoothstep(118, 132, z));
    const off = Math.abs(x - trenchMid(z));
    h -= ch * (1 - smoothstep(4, 11, off)) * 5;
    h += ch * smoothstep(14, 26, off) * 3;
    // Скелясті гряди в сутінковій зоні; у безодні — круті стіни з боків
    const ridge = 1 - Math.abs(valueNoise(x * 0.06 + 17, z * 0.05 - 9));
    h += ridge * ridge * smoothstep(80, 110, z) * (1 - smoothstep(125, 140, z)) * 3.5;
    h += smoothstep(140, 150, z) * smoothstep(16, 32, Math.abs(x)) * 10;
    h += valueNoise(x * 0.08 + 3, z * 0.08 - 11) * (0.5 + smoothstep(20, 80, z) * 0.8) + valueNoise(x * 0.25 + 9, z * 0.25) * 0.35;
    return h;
  },
};

/** Середина русла каньйону: звивається, але біля якорів (z = 45 і 92) проходить під човном. */
function trenchMid(z: number): number {
  return 9 * Math.sin(0.0668 * z - 3.007);
}

let harborFlat: number | undefined;

function harborBase(x: number, z: number): number {
  let h = z < 0 ? -4 - z * 0.5 : -4 - Math.min(z, 40) * 0.1;
  h -= smoothstep(38, 54, z) * 6;
  // Фарватер — глибший жолоб посередині
  h -= smoothstep(42, 52, z) * (1 - smoothstep(82, 92, z)) * 3 * (1 - smoothstep(4, 20, Math.abs(x - 4)));
  h -= Math.max(0, z - 54) * 0.045;
  h -= smoothstep(132, 152, z) * 9;
  h += valueNoise(x * 0.07 + 41, z * 0.07 - 3) * (0.6 + smoothstep(20, 60, z) * 0.9) + valueNoise(x * 0.22 + 7, z * 0.22 + 1) * 0.3;
  return h;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Найвище, куди підходить дно біля берега: під самою поверхнею, але з води не виходить. */
const SHORE_CAP = -0.35;

/** Плавний мінімум (k — ширина переходу). */
function smin(a: number, b: number, k: number): number {
  const t = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return b + (a - b) * t - k * t * (1 - t);
}

/**
 * Висота дна в поточному регіоні. Стін по краях немає: за межею, куди пускають водолаза, дно тягнеться далі
 * у відкритий океан, з пологими далекими пагорбами, що тонуть у тумані.
 */
export function heightAt(x: number, z: number): number {
  let h = TERRAIN[REGION.id](x, z);
  const out = Math.max(smoothstep(WORLD.halfWidth, WORLD.halfWidth + 30, Math.abs(x)), smoothstep(WORLD.maxZ + 5, WORLD.maxZ + 40, z));
  if (out > 0) h += out * (valueNoise(x * 0.025 + 51, z * 0.025 - 17) * 5 + valueNoise(x * 0.07 - 3, z * 0.07 + 29) * 1.5);
  return smin(h, SHORE_CAP, 1.5);
}

// ---------- рельєф, як його малює GPU ----------

let floorGrid: { h: Float32Array; x0: number; z0: number; dx: number; dz: number; nx: number; nz: number } | null = null;

/** Висота поверхні сітки дна (лінійно між вершинами, як на екрані), а не аналітичний heightAt. */
export function floorAt(x: number, z: number): number {
  const g = floorGrid;
  if (!g) return heightAt(x, z);
  const fx = clamp((x - g.x0) / g.dx, 0, g.nx - 1e-4);
  const fz = clamp((z - g.z0) / g.dz, 0, g.nz - 1e-4);
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const u = fx - i;
  const v = fz - j;
  const row = g.nx + 1;
  const a = g.h[i + row * j];
  const b = g.h[i + row * (j + 1)];
  const c = g.h[i + 1 + row * (j + 1)];
  const d = g.h[i + 1 + row * j];
  // PlaneGeometry ділить клітинку діагоналлю b–d
  return u + v <= 1 ? a + (d - a) * u + (b - a) * v : c + (b - c) * (1 - u) + (d - c) * (1 - v);
}

/** Кільце-позначка, що лягає на рельєф дна, а не врізається в схил. */
export class GroundRing {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshBasicMaterial;
  private readonly pos: THREE.BufferAttribute;

  constructor(private readonly seg: number, color: number, opacity: number) {
    const geo = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(new Float32Array((seg + 1) * 6), 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.pos);
    const idx: number[] = [];
    for (let k = 0; k < seg * 2; k += 2) idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    geo.setIndex(idx);
    this.material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
  }

  /** Покласти кільце з центром (cx, cz) і радіусами inner…outer на дно. */
  place(cx: number, cz: number, inner: number, outer: number, lift = 0.05): void {
    const p = this.pos.array as Float32Array;
    for (let k = 0; k <= this.seg; k++) {
      const ang = (k / this.seg) * Math.PI * 2;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      for (let e = 0; e < 2; e++) {
        const r = e ? outer : inner;
        const x = cx + c * r;
        const z = cz + s * r;
        const o = (k * 2 + e) * 3;
        p[o] = x;
        p[o + 1] = floorAt(x, z) + lift;
        p[o + 2] = z;
      }
    }
    this.pos.needsUpdate = true;
  }
}

// ---------- світ ----------

interface Palette {
  sand: number;
  deepSand: number;
  algae: number;
  /** Відтінок дна в брудній воді. */
  dirtyTint: number;
  fogDirty: number;
  fogClean: number;
  fogDeep: number;
  /** На якій глибині пісок повністю стає «глибоким». */
  deepAt: number;
}

const PALETTES: Record<RegionId, Palette> = {
  bay: {
    sand: 0xe0cb95,
    deepSand: 0x56717a,
    algae: 0x7d8452,
    dirtyTint: 0xb4b294,
    fogDirty: 0x3f7a70,
    fogClean: 0x2a8db8,
    fogDeep: 0x0a2236,
    deepAt: 34,
  },
  reef: {
    sand: 0xf4e7c8,
    deepSand: 0x2d6a86,
    algae: 0xb9b07a,
    dirtyTint: 0xbab8a0,
    fogDirty: 0x3f8a86,
    fogClean: 0x19b4d8,
    fogDeep: 0x05284a,
    deepAt: 32,
  },
  kelp: {
    sand: 0x9a9282,
    deepSand: 0x34444c,
    algae: 0x5e7a34,
    dirtyTint: 0xa8a88e,
    fogDirty: 0x3d6e5a,
    fogClean: 0x2f8a8c,
    fogDeep: 0x061c26,
    deepAt: 30,
  },
  trench: {
    sand: 0xb8ab8e,
    // Мул світлий: темряву робить освітлення, а в промені ліхтаря дно має бути видно
    deepSand: 0x77756a,
    algae: 0x6a6e4a,
    dirtyTint: 0x9a9c8c,
    fogDirty: 0x3a6468,
    fogClean: 0x1f78a8,
    fogDeep: 0x041624,
    deepAt: 50,
  },
  harbor: {
    sand: 0x8c8470,
    deepSand: 0x3a4448,
    algae: 0x56603a,
    dirtyTint: 0x9a957c,
    fogDirty: 0x52664e,
    fogClean: 0x3a8496,
    fogDeep: 0x08202a,
    deepAt: 28,
  },
};

const WHITE = new THREE.Color(0xffffff);
/** Точки прив'язки моделей (див. blender/build_models.py). */
const CRANE_TIP = new THREE.Vector3(-3.2, 2.45, -1.6);
const STATION_OUTLET = new THREE.Vector3(0.45, 2.0, -0.35);
const STATION_INTAKE = new THREE.Vector3(-0.45, 1.5, -0.2);
const STATION_VENT = new THREE.Vector3(-0.2, 2.0, 0.85);
const STATION_BEACON = new THREE.Vector3(1.0, 2.58, 0.55);
/** Радіус станції — крізь неї водолаз не пропливає. */
export const STATION_RADIUS = 1.6;

export interface World {
  /** `dark` — темрява 0…1 (див. dark.ts): гасить сонце, каустики й промені, туман стає чорним. */
  update(dt: number, camera: THREE.Camera, cleanliness: number, depth: number, dark: number): void;
  /** Переставити човен на якір із координатою z. Повертає точку над горловиною станції. */
  setBase(z: number): THREE.Vector3;
  /** Підводна частина корпусу човна (світові координати) — камера туди не заходить. */
  readonly hull: THREE.Box3;
  /** Горловина пилососа: сюди засмоктує сміття. */
  readonly intake: THREE.Vector3;
  /** Клапани балонів: звідси йдуть бульбашки під час заправки. */
  readonly vent: THREE.Vector3;
  /** Віха чистоти: на мить яскравіше сонце, промені й каустики, вода прозоріша. */
  flash(): void;
  /** Світло маяка станції (main.ts вимикає його, коли його куля дії поза кадром). */
  readonly beacon: THREE.PointLight;
  /** Човен між камерою й водолазом (або камера під самим днищем) — робимо його напівпрозорим. */
  fadeBoat(dt: number, eye: THREE.Vector3, focus: THREE.Vector3): void;
}

export function createWorld(scene: THREE.Scene, rand: () => number): World {
  const P = PALETTES[REGION.id];
  const SAND = new THREE.Color(P.sand);
  const DEEP_SAND = new THREE.Color(P.deepSand);
  const ALGAE = new THREE.Color(P.algae);
  const DIRTY_TINT = new THREE.Color(P.dirtyTint);
  const FOG_DIRTY = new THREE.Color(P.fogDirty);
  const FOG_CLEAN = new THREE.Color(P.fogClean);
  const FOG_DEEP = new THREE.Color(P.fogDeep);
  const fog = scene.fog as THREE.FogExp2;
  const bg = scene.background as THREE.Color;

  // Світло: без тіней, лише hemisphere + directional (каустики малюються в шейдерах)
  const hemi = new THREE.HemisphereLight(0xbfefff, 0x23343a, 1.4);
  const sun = new THREE.DirectionalLight(0xffffff, 1.2);
  sun.position.set(10, 30, -10);
  scene.add(hemi, sun);

  const backdrop = createBackdrop();
  scene.add(backdrop.mesh);

  // Дно: сітка з кольорами у вершинах (пісок → мул, плями водоростей і світлого піску, темні схили).
  // Посередині (де грають) — рівні дрібні клітинки, як і раніше; довкола — дедалі більші, до самого туману,
  // щоб з будь-якого місця дно тяглося до обрію, а не обривалось.
  const zMin = WORLD.minZ - 15;
  const zMax = WORLD.maxZ + 15;
  const halfW = WORLD.halfWidth + 12;
  const NX = 80;
  const NZ = 160;
  const ring = (from: number, dir: number, reach: number, n: number) =>
    Array.from({ length: n }, (_, k) => from + dir * reach * Math.pow((k + 1) / n, 1.7));
  const span = (a: number, b: number, n: number) => Array.from({ length: n + 1 }, (_, k) => a + ((b - a) * k) / n);
  const OUT_X = 16;
  const OUT_BACK = 8;
  const OUT_FWD = 16;
  const xs = [...ring(-halfW, -1, 120, OUT_X).reverse(), ...span(-halfW, halfW, NX), ...ring(halfW, 1, 120, OUT_X)];
  const zs = [...ring(zMin, -1, 50, OUT_BACK).reverse(), ...span(zMin, zMax, NZ), ...ring(zMax, 1, 140, OUT_FWD)];
  const cols = xs.length;
  const plane = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array(xs.length * zs.length * 3), 3);
  const index: number[] = [];
  for (let j = 0; j < zs.length; j++)
    for (let i = 0; i < cols; i++) {
      pos.setXYZ(i + cols * j, xs[i], heightAt(xs[i], zs[j]), zs[j]);
      if (i < cols - 1 && j < zs.length - 1) {
        // Діагональ b–d, як у PlaneGeometry: floorAt рахує висоту так само
        const a = i + cols * j;
        const b = a + cols;
        index.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
  plane.setAttribute('position', pos);
  plane.setIndex(index);
  plane.computeVertexNormals();
  const nrm = plane.attributes.normal;
  const colors = new Float32Array(pos.count * 3);
  const col = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    col.copy(SAND).lerp(DEEP_SAND, clamp(-y / P.deepAt, 0, 1));
    // Великі плями: де світліший чистий пісок, де темніший мул із галькою
    const patch = valueNoise(x * 0.035 + 11, z * 0.035 - 4);
    col.lerp(DEEP_SAND, clamp(-patch, 0, 1) * 0.35);
    col.offsetHSL(0, 0, clamp(patch, 0, 1) * 0.05);
    const algae = clamp(valueNoise(x * 0.09 + 31, z * 0.09) * 1.6 - 0.4, 0, 0.55);
    col.lerp(ALGAE, algae * 0.6);
    const n = valueNoise(x * 0.7, z * 0.7) * 0.05 + valueNoise(x * 2.3, z * 2.3) * 0.03;
    col.offsetHSL(0, 0, n);
    // Схили темніші: там не лежить світлий пісок, видно щільніший ґрунт
    col.multiplyScalar(0.7 + 0.3 * smoothstep(0.7, 0.96, nrm.getY(i)));
    col.toArray(colors, i * 3);
  }
  plane.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  // floorAt знає лише середню, рівномірну частину — там, де водолаз і все, що лежить на дні
  const i0 = OUT_X;
  const j0 = OUT_BACK;
  const inner = new Float32Array((NX + 1) * (NZ + 1));
  for (let j = 0; j <= NZ; j++) for (let i = 0; i <= NX; i++) inner[i + (NX + 1) * j] = pos.getY(i0 + i + cols * (j0 + j));
  floorGrid = { h: inner, x0: -halfW, z0: zMin, dx: (halfW * 2) / NX, dz: (zMax - zMin) / NZ, nx: NX, nz: NZ };
  const terrainMat = patchMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }), { caustics: true, sand: true });
  const terrain = new THREE.Mesh(plane, terrainMat);
  // Дно — після всього непрозорого: що вже закрило його (каміння, корали, риби), тест глибини відкине,
  // і дорогий шейдер дна з каустиками не рахується двічі для тих самих пікселів (біля каміння FPS падав)
  terrain.renderOrder = 1;
  scene.add(terrain);

  // Каміння — два варіанти з Blender. Кожен камінь — тверде тіло (rocks.ts).
  // Не лягає на сітки з тваринами (сітка 4.6 м завширшки, китова — у 3.2 раза більша, див. nets.ts) і важке сміття.
  const keep = [
    ...REGION.nets.map((n) => ({ x: n.x, z: n.z, r: n.animal === 'whale' ? 8 : 3 })),
    ...(REGION.salvage ?? []).map((s) => ({ x: s.x, z: s.z, r: (TRASH_STATS[s.model].radius ?? 1) + 0.5 })),
  ];
  const rockMat = modelMaterial();
  const d = new THREE.Object3D();
  for (const name of ['rock_a', 'rock_b']) {
    const count = REGION.rocks ?? 45;
    const geo = model(name);
    const r0 = footprint(geo);
    const rocks = new CulledMesh(geo, rockMat, count);
    for (let i = 0; i < count; i++) {
      const x = (rand() * 2 - 1) * (WORLD.halfWidth - 2);
      let z = WORLD.minZ + rand() * (WORLD.maxZ - WORLD.minZ);
      const s = 0.4 + rand() * rand() * 2.4;
      d.rotation.set((rand() - 0.5) * 0.4, rand() * 6.28, (rand() - 0.5) * 0.4);
      d.scale.set(s * (0.8 + rand() * 0.6), s * (0.6 + rand() * 0.5), s * (0.8 + rand() * 0.6));
      const rad = r0 * Math.max(d.scale.x, d.scale.z);
      for (let k = 0; k < 8; k++) {
        if (ANCHORS.some((a) => Math.hypot(x, z - a.z) < WORLD.baseRadius + Math.max(3, rad + 1))) z += 10; // не загороджувати якорі
        else if (inWreck(x, z, Math.max(3, rad + 0.5))) z += 8; // і корабель
        else if (keep.some((c) => Math.hypot(x - c.x, z - c.z) < c.r + rad)) z += 8;
        else break;
      }
      d.position.set(x, heightAt(x, z) + s * 0.1, z);
      d.updateMatrix();
      rocks.setMatrixAt(i, d.matrix);
      addRock(geo, d.matrix);
    }
    scene.add(rocks);
  }

  // Гавань: затонулий корабель і палі причалу (зіткнення — у wreck.ts)
  if (REGION.wreck) {
    const w = REGION.wreck;
    const wreck = new THREE.Mesh(model('wreck'), modelMaterial({ caustics: true }, { side: THREE.DoubleSide }));
    wreck.position.set(w.x, heightAt(w.x, w.z), w.z);
    wreck.rotation.y = w.yaw;
    scene.add(wreck);
  }
  const piles = pilings();
  if (piles.length) {
    const mesh = new THREE.InstancedMesh(model('piling'), modelMaterial(), piles.length);
    piles.forEach((p, i) => {
      // Паля 12 м: низ закопаний, верх на 1.5 м над водою
      d.position.set(p.x, 1.5 - 12, p.z);
      d.rotation.set(0, i * 1.7, 0);
      d.scale.setScalar(1);
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
    });
    scene.add(mesh);
  }

  // Западина: колонії світних морських пер уздовж каньйону ведуть у безодню до кита
  const beacons = REGION.dark ? createBeacons(scene, rand) : null;

  // Поверхня води (видно знизу)
  const surface = createSurface();
  surface.mesh.position.z = WORLD.maxZ / 2;
  scene.add(surface.mesh);

  // Човен-база з краном; з крана до станції на дні тягнеться гофрований шланг пилососа
  const boatMat = modelMaterial({});
  const boat = new THREE.Mesh(model('boat'), boatMat);
  const boatBox = new THREE.Box3();
  // Підводна частина корпусу (без крана над водою): камера сюди не заходить (див. placeCamera у main.ts)
  const hullLocal = new THREE.Box3();
  const bp = boat.geometry.attributes.position;
  for (let i = 0; i < bp.count; i++) {
    if (bp.getY(i) < -0.05) hullLocal.expandByPoint(new THREE.Vector3(bp.getX(i), bp.getY(i), bp.getZ(i)));
  }
  const hull = new THREE.Box3();
  const boatRay = new THREE.Ray();
  const boatHit = new THREE.Vector3();
  const nearHull = new THREE.Box3();
  const caster = new THREE.Raycaster();
  const casterHits: THREE.Intersection[] = [];
  const stationMat = modelMaterial();
  const station = new THREE.Mesh(model('station'), stationMat);
  // Човен і станція стають напівпрозорими, коли закривають водолаза від камери.
  // Прозорий варіант — окремий матеріал: перемикати transparent на льоту не можна (шейдер лишається «непрозорим»,
  // і корпус малюється без глибини — проступають внутрішні грані). Шейдери прогріваються заздалегідь (warmups).
  // Прозорий спершу пише лише глибину (depth): видно тільки зовнішню поверхню
  const depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false, transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const ghostOf = (o: Parameters<typeof modelMaterial>[0]) => modelMaterial(o, { transparent: true, depthWrite: false });
  const occluder = (mesh: THREE.Mesh, mat: THREE.Material, ghost: THREE.Material & { opacity: number }, pad: number) => {
    const depth = new THREE.Mesh(mesh.geometry, depthOnly);
    depth.renderOrder = -1;
    depth.visible = false;
    mesh.add(depth);
    warmups.push(new THREE.Mesh(mesh.geometry, ghost));
    return { mesh, mat, ghost, depth, fade: 1, pad };
  };
  const occluders = [occluder(boat, boatMat, ghostOf({}), 0.4), occluder(station, stationMat, ghostOf(undefined), 0.2)];
  // Шланг світлий і тонкий, а коли закриває водолаза — напівпрозорий (див. fadeBoat)
  const hoseMat = patchMaterial(new THREE.MeshLambertMaterial({ color: 0x8a9aa0 }), { caustics: true });
  const hoseGhost = patchMaterial(new THREE.MeshLambertMaterial({ color: 0x8a9aa0, transparent: true, depthWrite: false }), { caustics: true });
  const hose = new THREE.Mesh(new THREE.BufferGeometry(), hoseMat);
  warmups.push(new THREE.Mesh(new THREE.BoxGeometry(), hoseGhost));
  const hosePts: THREE.Vector3[] = [];
  let hoseFade = 1;
  const baseRing = new GroundRing(96, 0xffe066, 0.22);
  // Маяк станції: світить на дно і видно здалеку в каламуті
  const lamp = new THREE.PointLight(0xffd38a, 25, 18, 2);
  const glowMat = new THREE.SpriteMaterial({
    map: glowTexture(),
    color: 0xffb020,
    fog: false,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const glow = new THREE.Sprite(glowMat);
  glow.scale.setScalar(2.2);
  scene.add(boat, station, hose, baseRing.mesh, lamp, glow);
  const basePoint = new THREE.Vector3();
  const intake = new THREE.Vector3();
  const vent = new THREE.Vector3();

  function setBase(z: number): THREE.Vector3 {
    const floorY = heightAt(0, z);
    boat.position.set(-CRANE_TIP.x, 0.05, z - CRANE_TIP.z);
    hull.copy(hullLocal).translate(boat.position);
    station.position.set(0, floorY - 0.05, z);
    baseRing.place(0, z, WORLD.baseRadius - 0.2, WORLD.baseRadius);
    intake.copy(STATION_INTAKE).add(station.position);
    vent.copy(STATION_VENT).add(station.position);
    glow.position.copy(STATION_BEACON).add(station.position);
    lamp.position.copy(glow.position).y += 0.6;
    const top = new THREE.Vector3(0, CRANE_TIP.y + 0.05, z);
    const out = STATION_OUTLET.clone().add(station.position);
    const mid = top.clone().lerp(out, 0.5).add(new THREE.Vector3(0.9, 0, 0.7));
    const curve = new THREE.CatmullRomCurve3([top, top.clone().setY(top.y - 1.5), mid, out.clone().setY(out.y + 1.2), out]);
    hose.geometry.dispose();
    hose.geometry = corrugatedTube(curve);
    hosePts.length = 0;
    for (let i = 0; i <= 40; i++) hosePts.push(curve.getPointAt(i / 40));
    return basePoint.copy(intake).setY(intake.y + 0.7);
  }

  // Промені світла з поверхні, кожен мерехтить окремо. Це великі прозорі площини на весь зріст води —
  // на телефоні кожна з них, що перед камерою, перемальовує пів екрана, тому їх там менше
  const shaftTex = makeShaftTexture();
  const shaftGeo = new THREE.PlaneGeometry(3, 34).translate(0, -17, 0);
  const shafts: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; ph: number; base: number }[] = [];
  const fewShafts = waterLowQuality();
  for (let i = 0; i < 18; i++) {
    const mat = new THREE.MeshBasicMaterial({
      map: shaftTex,
      color: 0xbfeeff,
      transparent: true,
      opacity: 0.1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    const m = new THREE.Mesh(shaftGeo, mat);
    m.position.set((rand() * 2 - 1) * 30, 0, WORLD.minZ + rand() * (WORLD.maxZ - WORLD.minZ));
    m.rotation.z = (rand() - 0.5) * 0.35;
    m.scale.x = 0.5 + rand() * 1.4;
    const ph = rand() * 6.28;
    const base = 0.6 + rand() * 0.6;
    // rand() витрачаємо однаково на всіх пристроях — від послідовності залежать id сміття у збереженнях
    if (fewShafts && i % 2) continue;
    shafts.push({ mesh: m, mat, ph, base });
    scene.add(m);
  }

  // «Морський сніг» — частинки навколо камери
  const SNOW = 600;
  const R = 16;
  const snowPos = new Float32Array(SNOW * 3);
  for (let i = 0; i < SNOW * 3; i++) snowPos[i] = (rand() * 2 - 1) * R;
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
  // Кругла м'яка цятка замість квадрата; біля самої камери частинка розростається — її гасимо
  const snowMat = new THREE.PointsMaterial({
    color: 0xcfe8e0,
    size: 0.1,
    map: glowTexture(),
    transparent: true,
    opacity: 0.7,
    depthWrite: false,
  });
  snowMat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('void main() {', 'varying float vNear;\nvoid main() {')
      .replace('#include <project_vertex>', '#include <project_vertex>\n  vNear = smoothstep(0.8, 2.5, -mvPosition.z);');
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'varying float vNear;\nvoid main() {')
      .replace('#include <alphatest_fragment>', 'diffuseColor.a *= vNear;\n  #include <alphatest_fragment>');
  };
  const snow = new THREE.Points(snowGeo, snowMat);
  snow.frustumCulled = false;
  scene.add(snow);

  const fogTarget = new THREE.Color();
  const fogOut = new THREE.Color();
  const SKY = new THREE.Color(0xd8f6ff);
  // Над водою: серпанок на обрії — той самий колір, що й горизонт неба (SKY_HORIZON у water.ts)
  const HAZE = new THREE.Color(0xdbedfa);
  // Підводна атмосфера окремо від того, що бачить камера: виринув — туман стає серпанком, пірнув — одразу вода
  const fogUnder = fog.color.clone();
  let densUnder = fog.density;
  const ABYSS = new THREE.Color(0x010508);
  const SNOW_COL = new THREE.Color(0xcfe8e0);
  const PLANKTON = new THREE.Color(0x6fd8ff);
  let t = 0;
  let pulse = 0;

  return {
    setBase,
    hull,
    intake,
    vent,
    beacon: lamp,
    flash() {
      pulse = 1;
    },
    fadeBoat(dt, eye, focus) {
      for (const o of occluders) {
        if (!o.mesh.geometry.boundingBox) o.mesh.geometry.computeBoundingBox();
        o.mesh.updateMatrixWorld();
        boatBox.copy(o.mesh.geometry.boundingBox!).applyMatrix4(o.mesh.matrixWorld).expandByScalar(o.pad);
        // Камера впритул до моделі. Для човна — лише до підводного корпусу: у коробці всього човна й кран над станцією
        let hide = o.mesh === boat ? nearHull.copy(hull).expandByScalar(o.pad).containsPoint(eye) : boatBox.containsPoint(eye);
        // Промінь від камери до голови й до ніг водолаза: закрито хоч щось — модель прозора
        for (const dy of [0.5, -0.4]) {
          if (hide) break;
          boatHit.copy(focus).setY(focus.y + dy);
          const d = eye.distanceTo(boatHit);
          boatRay.set(eye, boatHit.sub(eye).divideScalar(d));
          const hit = boatRay.intersectBox(boatBox, boatHit);
          if (hit === null || eye.distanceTo(hit) >= d) continue;
          // Коробка — лише грубий фільтр (промінь під краном теж у неї влучає): закриває, якщо влучив у трикутники моделі
          caster.ray.copy(boatRay);
          caster.far = d;
          casterHits.length = 0;
          o.mesh.raycast(caster, casterHits);
          hide = casterHits.length > 0;
        }
        o.fade += ((hide ? 0.25 : 1) - o.fade) * (1 - Math.exp(-dt * 8));
        const see = o.fade < 0.99;
        o.mesh.material = see ? o.ghost : o.mat;
        o.ghost.opacity = o.fade;
        o.depth.visible = see;
      }

      // Шланг: якщо хоч одна його точка близько до відрізка камера→водолаз — робимо прозорим
      let hideHose = false;
      const seg = new THREE.Line3(eye, focus);
      for (const p of hosePts) {
        seg.closestPointToPoint(p, true, boatHit);
        if (boatHit.distanceToSquared(p) < 0.9 * 0.9 && eye.distanceTo(boatHit) < eye.distanceTo(focus) - 0.3) {
          hideHose = true;
          break;
        }
      }
      hoseFade += ((hideHose ? 0.2 : 1) - hoseFade) * (1 - Math.exp(-dt * 8));
      const seeHose = hoseFade < 0.99;
      hose.material = seeHose ? hoseGhost : hoseMat;
      hoseGhost.opacity = hoseFade;
    },
    update(dt, camera, c, depth, dark) {
      t += dt;
      const k = 1 - Math.exp(-dt * 2);
      pulse = Math.max(0, pulse - dt / 2);
      const glow = pulse * pulse;

      // Атмосфера: брудно-зелена → прозоро-бірюзова; глибше — темніше
      fogTarget.copy(FOG_DIRTY).lerp(FOG_CLEAN, c).lerp(FOG_DEEP, clamp(depth / 40, 0, 0.85)).lerp(ABYSS, dark);
      fogUnder.lerp(fogTarget, k);
      const densTarget = (0.04 + (0.018 - 0.04) * c + depth * 0.0005 + dark * 0.02) * (1 - 0.35 * glow);
      densUnder += (densTarget - densUnder) * k;
      // Камера над водою: замість каламуті — прозоре повітря з легким серпанком і небо з хмарами
      const above = clamp(camera.position.y / 0.2, 0, 1);
      fog.color.copy(fogUnder).lerp(HAZE, above);
      fog.density = densUnder + (0.004 - densUnder) * above;
      bg.copy(fog.color);
      fogOut.copy(fogUnder).convertLinearToSRGB();
      backdrop.color.copy(fogOut);
      backdrop.above.value = above;
      backdrop.mesh.position.copy(camera.position);
      surface.deep.copy(fogOut).multiplyScalar(1.35);
      surface.sky.copy(SKY).lerp(fogOut, 0.35 * (1 - c));

      // У темряві дно не тонуємо брудом: його й так ледь видно, а в промені ліхтаря воно має читатись
      terrainMat.color.copy(DIRTY_TINT).lerp(WHITE, c + (1 - c) * dark * 0.8);
      // У темряві денне світло майже зникає — лишаються ліхтар, маяк станції й світні істоти
      sun.intensity = (1.0 + 0.6 * c) * (1 - dark) * (1 + 0.7 * glow);
      hemi.intensity = 1.4 * (1 - 0.94 * dark) * (1 + 0.25 * glow);
      WATER.caustic.value = (0.45 + 0.65 * c) * (1 - dark) * (1 + 0.8 * glow);
      if (beacons) beacons.update(t, dark);

      const shaftK = (0.1 + 0.14 * c + 0.35 * glow) * clamp(1 - depth / 36, 0.2, 1) * (1 - dark) * (1 - above);
      for (const s of shafts) {
        s.mesh.rotation.y = Math.atan2(camera.position.x - s.mesh.position.x, camera.position.z - s.mesh.position.z);
        s.mat.opacity = shaftK * s.base * (0.55 + 0.45 * Math.sin(t * 0.6 + s.ph) * Math.sin(t * 0.37 + s.ph * 2));
        s.mesh.visible = s.mat.opacity > 0.004; // майже невидимий промінь не малюємо зовсім
      }

      // Човен погойдується на хвилях
      boat.position.y = 0.05 + Math.sin(t * 0.9) * 0.06;
      boat.rotation.z = Math.sin(t * 0.7) * 0.025;
      boat.rotation.x = Math.sin(t * 0.55 + 1) * 0.015;
      glowMat.opacity = 0.65 + 0.35 * Math.sin(t * 3);
      lamp.intensity = 22 + 6 * Math.sin(t * 3);

      // Сніг: повільно падає і «загортається» навколо камери
      const cp = camera.position;
      for (let i = 0; i < SNOW; i++) {
        const ix = i * 3;
        snowPos[ix + 1] -= dt * 0.25;
        snowPos[ix] += Math.sin(t * 0.5 + i) * dt * 0.05;
        for (let a = 0; a < 3; a++) {
          const rel = snowPos[ix + a] - (a === 0 ? cp.x : a === 1 ? cp.y : cp.z);
          if (rel > R) snowPos[ix + a] -= 2 * R;
          else if (rel < -R) snowPos[ix + a] += 2 * R;
        }
      }
      snowGeo.attributes.position.needsUpdate = true;
      // У темряві замість «снігу» — світний планктон
      snowMat.opacity = (0.75 - 0.45 * c) * (1 - 0.4 * dark) * (1 - above);
      snowMat.color.copy(SNOW_COL).lerp(PLANKTON, dark);
    },
  };
}

/**
 * Колонії морських пер уздовж русла каньйону й навколо сітки з китом. Над кожною — ореол без туману:
 * у темряві його видно здалеку, тож світні цятки ведуть униз, до безодні.
 */
function createBeacons(scene: THREE.Scene, rand: () => number): { update(t: number, dark: number): void } {
  const spots: { x: number; z: number }[] = [];
  for (let z = 30, side = 1; z < WORLD.maxZ - 4; z += 6 + rand() * 3, side = -side) {
    const mid = z < 132 ? trenchMid(z) : 0;
    spots.push({ x: mid + side * (5 + rand() * 4), z });
  }
  const whale = REGION.nets.find((n) => n.animal === 'whale');
  if (whale) for (let i = 0; i < 6; i++) spots.push({ x: whale.x + Math.cos(i * 1.05) * 10, z: whale.z + Math.sin(i * 1.05) * 8 });
  const perSpot = 4;
  const mesh = new CulledMesh(
    model('seapen'),
    modelMaterial({ caustics: true, glow: glows('seapen') ? 1 : 0, swim: 'sway', amp: 0.06, freq: 0.7, len: 1 }),
    spots.length * perSpot,
  );
  const d = new THREE.Object3D();
  const glowPos = new Float32Array(spots.length * 3);
  const glowCol = new Float32Array(spots.length * 3);
  const palette = [0x7fffc8, 0x6fd8ff, 0xa58cff];
  const col = new THREE.Color();
  spots.forEach((s, i) => {
    for (let k = 0; k < perSpot; k++) {
      const x = s.x + (rand() - 0.5) * 2.4;
      const z = s.z + (rand() - 0.5) * 2.4;
      d.position.set(x, heightAt(x, z) - 0.05, z);
      d.rotation.set((rand() - 0.5) * 0.3, rand() * 6.28, (rand() - 0.5) * 0.3);
      d.scale.setScalar(0.9 + rand() * 0.9);
      d.updateMatrix();
      mesh.setMatrixAt(i * perSpot + k, d.matrix);
    }
    glowPos.set([s.x, heightAt(s.x, s.z) + 1.3, s.z], i * 3);
    col.set(palette[i % palette.length]).toArray(glowCol, i * 3);
  });
  scene.add(mesh);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(glowPos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(glowCol, 3));
  const mat = new THREE.PointsMaterial({
    size: 3.4,
    map: glowTexture(),
    vertexColors: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const halos = new THREE.Points(geo, mat);
  halos.frustumCulled = false;
  scene.add(halos);
  return {
    update(t, dark) {
      mat.opacity = dark * (0.55 + 0.15 * Math.sin(t * 1.3));
      halos.visible = mat.opacity > 0.01;
    },
  };
}

/** Гофрований шланг: трубка, у якої кожне друге кільце ширше. */
function corrugatedTube(curve: THREE.Curve<THREE.Vector3>): THREE.BufferGeometry {
  const segs = Math.max(160, Math.round(curve.getLength() * 14));
  const radial = 12;
  const g = new THREE.TubeGeometry(curve, segs, 0.12, radial, false);
  const p = g.attributes.position;
  const c = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i <= segs; i++) {
    curve.getPointAt(i / segs, c);
    // М'які хвилі гофри (через кільце — «пилка» на силуеті)
    const k = 1 + 0.12 * Math.cos((i * Math.PI) / 2);
    for (let j = 0; j <= radial; j++) {
      const idx = i * (radial + 1) + j;
      v.fromBufferAttribute(p, idx).sub(c).multiplyScalar(k).add(c);
      p.setXYZ(idx, v.x, v.y, v.z);
    }
  }
  g.computeVertexNormals();
  return g;
}

export function glowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.25, 'rgba(255,255,255,0.6)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeShaftTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const g = c.getContext('2d')!;
  const v = g.createLinearGradient(0, 0, 0, 256);
  v.addColorStop(0, 'rgba(255,255,255,1)');
  v.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = v;
  g.fillRect(0, 0, 64, 256);
  g.globalCompositeOperation = 'destination-in';
  const h = g.createLinearGradient(0, 0, 64, 0);
  h.addColorStop(0, 'rgba(0,0,0,0)');
  h.addColorStop(0.5, 'rgba(0,0,0,1)');
  h.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = h;
  g.fillRect(0, 0, 64, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
