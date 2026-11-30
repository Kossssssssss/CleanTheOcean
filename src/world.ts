import * as THREE from 'three';
import { WORLD, ANCHORS, REGION, REGIONS, clamp, type RegionId } from './config';
import { model } from './assets';
import { WATER, createBackdrop, createSurface, modelMaterial, patchMaterial } from './water';
import { inWreck, pilings, wreckLocal } from './wreck';
import { CulledMesh } from './cull';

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
};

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

/** Висота дна в поточному регіоні; біля бічних меж дно круто здіймається. */
export function heightAt(x: number, z: number): number {
  let h = TERRAIN[REGION.id](x, z);
  const edge = Math.abs(x) - (WORLD.halfWidth - 6);
  if (edge > 0) h += edge * edge * 0.15;
  return h;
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
    dirtyTint: 0x8f927a,
    fogDirty: 0x41604a,
    fogClean: 0x2a8db8,
    fogDeep: 0x0a2236,
    deepAt: 34,
  },
  reef: {
    sand: 0xf4e7c8,
    deepSand: 0x2d6a86,
    algae: 0xb9b07a,
    dirtyTint: 0x9a9a86,
    fogDirty: 0x4d6b5c,
    fogClean: 0x19b4d8,
    fogDeep: 0x05284a,
    deepAt: 32,
  },
  kelp: {
    sand: 0x9a9282,
    deepSand: 0x34444c,
    algae: 0x5e7a34,
    dirtyTint: 0x8a8c78,
    fogDirty: 0x3c5446,
    fogClean: 0x2f8a8c,
    fogDeep: 0x061c26,
    deepAt: 30,
  },
  harbor: {
    sand: 0x8c8470,
    deepSand: 0x3a4448,
    algae: 0x56603a,
    dirtyTint: 0x7e7a66,
    fogDirty: 0x4a5040,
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
  update(dt: number, camera: THREE.Camera, cleanliness: number, depth: number): void;
  /** Переставити човен на якір із координатою z. Повертає точку над горловиною станції. */
  setBase(z: number): THREE.Vector3;
  /** Горловина пилососа: сюди засмоктує сміття. */
  readonly intake: THREE.Vector3;
  /** Клапани балонів: звідси йдуть бульбашки під час заправки. */
  readonly vent: THREE.Vector3;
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

  // Дно: гладка сітка з кольорами у вершинах (пісок → мул, плями водоростей)
  const zMin = WORLD.minZ - 15;
  const zMax = WORLD.maxZ + 15;
  const plane = new THREE.PlaneGeometry(WORLD.halfWidth * 2 + 24, zMax - zMin, 80, 160);
  plane.rotateX(-Math.PI / 2);
  plane.translate(0, 0, (zMin + zMax) / 2);
  const pos = plane.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const col = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = heightAt(x, z);
    pos.setY(i, y);
    col.copy(SAND).lerp(DEEP_SAND, clamp(-y / P.deepAt, 0, 1));
    const algae = clamp(valueNoise(x * 0.09 + 31, z * 0.09) * 1.6 - 0.4, 0, 0.55);
    col.lerp(ALGAE, algae * 0.6);
    const n = valueNoise(x * 0.7, z * 0.7) * 0.05 + valueNoise(x * 2.3, z * 2.3) * 0.03;
    col.offsetHSL(0, 0, n);
    col.toArray(colors, i * 3);
  }
  plane.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  plane.computeVertexNormals();
  const gp = plane.parameters;
  floorGrid = {
    h: Float32Array.from({ length: pos.count }, (_, i) => pos.getY(i)),
    x0: -gp.width / 2,
    z0: zMin,
    dx: gp.width / gp.widthSegments,
    dz: gp.height / gp.heightSegments,
    nx: gp.widthSegments,
    nz: gp.heightSegments,
  };
  const terrainMat = patchMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }), { caustics: true });
  scene.add(new THREE.Mesh(plane, terrainMat));

  // Каміння — два варіанти з Blender
  const rockMat = modelMaterial();
  const d = new THREE.Object3D();
  for (const name of ['rock_a', 'rock_b']) {
    const count = REGION.rocks ?? 45;
    const rocks = new CulledMesh(model(name), rockMat, count);
    for (let i = 0; i < count; i++) {
      const x = (rand() * 2 - 1) * (WORLD.halfWidth - 2);
      let z = WORLD.minZ + rand() * (WORLD.maxZ - WORLD.minZ);
      for (const a of ANCHORS) if (Math.hypot(x, z - a.z) < WORLD.baseRadius + 3) z += 10; // не загороджувати якорі
      for (let k = 0; k < 6 && inWreck(x, z, 3); k++) z += 8; // і корабель
      const s = 0.4 + rand() * rand() * 2.4;
      d.position.set(x, heightAt(x, z) + s * 0.1, z);
      d.rotation.set((rand() - 0.5) * 0.4, rand() * 6.28, (rand() - 0.5) * 0.4);
      d.scale.set(s * (0.8 + rand() * 0.6), s * (0.6 + rand() * 0.5), s * (0.8 + rand() * 0.6));
      d.updateMatrix();
      rocks.setMatrixAt(i, d.matrix);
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

  // Поверхня води (видно знизу)
  const surface = createSurface();
  surface.mesh.position.z = WORLD.maxZ / 2;
  scene.add(surface.mesh);

  // Човен-база з краном; з крана до станції на дні тягнеться гофрований шланг пилососа
  const boat = new THREE.Mesh(model('boat'), modelMaterial({}));
  const station = new THREE.Mesh(model('station'), modelMaterial());
  const hose = new THREE.Mesh(
    new THREE.BufferGeometry(),
    patchMaterial(new THREE.MeshLambertMaterial({ color: 0x2b343a }), { caustics: true }),
  );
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
    return basePoint.copy(intake).setY(intake.y + 0.7);
  }

  // Промені світла з поверхні, кожен мерехтить окремо
  const shaftTex = makeShaftTexture();
  const shaftGeo = new THREE.PlaneGeometry(3, 34).translate(0, -17, 0);
  const shafts: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; ph: number; base: number }[] = [];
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
    shafts.push({ mesh: m, mat, ph: rand() * 6.28, base: 0.6 + rand() * 0.6 });
    scene.add(m);
  }

  // «Морський сніг» — частинки навколо камери
  const SNOW = 600;
  const R = 16;
  const snowPos = new Float32Array(SNOW * 3);
  for (let i = 0; i < SNOW * 3; i++) snowPos[i] = (rand() * 2 - 1) * R;
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
  const snowMat = new THREE.PointsMaterial({
    color: 0xcfe8e0,
    size: 0.07,
    transparent: true,
    opacity: 0.7,
    depthWrite: false,
  });
  const snow = new THREE.Points(snowGeo, snowMat);
  snow.frustumCulled = false;
  scene.add(snow);

  const fogTarget = new THREE.Color();
  const fogOut = new THREE.Color();
  const SKY = new THREE.Color(0xd8f6ff);
  let t = 0;

  return {
    setBase,
    intake,
    vent,
    update(dt, camera, c, depth) {
      t += dt;
      const k = 1 - Math.exp(-dt * 2);

      // Атмосфера: брудно-зелена → прозоро-бірюзова; глибше — темніше
      fogTarget.copy(FOG_DIRTY).lerp(FOG_CLEAN, c).lerp(FOG_DEEP, clamp(depth / 40, 0, 0.85));
      fog.color.lerp(fogTarget, k);
      bg.copy(fog.color);
      const densTarget = 0.05 + (0.018 - 0.05) * c + depth * 0.0005;
      fog.density += (densTarget - fog.density) * k;
      fogOut.copy(fog.color).convertLinearToSRGB();
      backdrop.color.copy(fogOut);
      backdrop.mesh.position.copy(camera.position);
      surface.deep.copy(fogOut).multiplyScalar(1.35);
      surface.sky.copy(SKY).lerp(fogOut, 0.35 * (1 - c));

      terrainMat.color.copy(DIRTY_TINT).lerp(WHITE, c);
      sun.intensity = 0.8 + 0.8 * c;
      WATER.caustic.value = 0.25 + 0.85 * c;

      const shaftK = (0.04 + 0.2 * c) * clamp(1 - depth / 36, 0.2, 1);
      for (const s of shafts) {
        s.mesh.rotation.y = Math.atan2(camera.position.x - s.mesh.position.x, camera.position.z - s.mesh.position.z);
        s.mat.opacity = shaftK * s.base * (0.55 + 0.45 * Math.sin(t * 0.6 + s.ph) * Math.sin(t * 0.37 + s.ph * 2));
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
      snowMat.opacity = 0.75 - 0.45 * c;
    },
  };
}

/** Гофрований шланг: трубка, у якої кожне друге кільце ширше. */
function corrugatedTube(curve: THREE.Curve<THREE.Vector3>): THREE.BufferGeometry {
  const segs = 160;
  const radial = 10;
  const g = new THREE.TubeGeometry(curve, segs, 0.17, radial, false);
  const p = g.attributes.position;
  const c = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i <= segs; i++) {
    curve.getPointAt(i / segs, c);
    const k = i % 2 ? 1.18 : 0.95;
    for (let j = 0; j <= radial; j++) {
      const idx = i * (radial + 1) + j;
      v.fromBufferAttribute(p, idx).sub(c).multiplyScalar(k).add(c);
      p.setXYZ(idx, v.x, v.y, v.z);
    }
  }
  g.computeVertexNormals();
  return g;
}

function glowTexture(): THREE.CanvasTexture {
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
