import * as THREE from 'three';
import { WORLD, BAND_LEN, REGION, SPECIES, bandOf, clamp, type SpeciesDef, type SpeciesId } from './config';
import { heightAt } from './world';
import { glows, model } from './assets';
import { modelMaterial, type PatchOpts } from './water';
import { inWreck } from './wreck';
import { CulledMesh } from './cull';

const CORAL_COLORS = [0xff6f91, 0xff9f43, 0xb084f5, 0xffd166, 0x3dd6c4, 0xff5e5e];
const DEAD = new THREE.Color(0x8d8a80);
const PLANT_DEAD = new THREE.Color(0x8a7d5a);
const PLANT_LIVE = new THREE.Color(0xffffff);

/** Як рухається кожна модель (вершинний шейдер). */
const SWIM: Record<string, PatchOpts> = {
  fish_sardine: { swim: 'fish', amp: 0.1, freq: 12, len: 0.6 },
  fish_clown: { swim: 'fish', amp: 0.08, freq: 9, len: 0.5 },
  fish_tang: { swim: 'fish', amp: 0.07, freq: 8, len: 0.5 },
  fish_parrot: { swim: 'fish', amp: 0.08, freq: 7, len: 0.6 },
  fish_tuna: { swim: 'fish', amp: 0.09, freq: 11, len: 0.65 },
  fish_lantern: { swim: 'fish', amp: 0.1, freq: 12, len: 0.55 },
  sunfish: { swim: 'fish', amp: 0.04, freq: 3, len: 0.6 },
  ray: { swim: 'flap', amp: 0.35, freq: 2.2, len: 1.2, x0: 0.2 },
  whale: { swim: 'body', amp: 0.6, freq: 1.1, len: 5 },
  crab: {},
  moray: { swim: 'fish', amp: 0.12, freq: 4, len: 0.9 },
  seahorse: { swim: 'jelly', amp: 0.06 },
  shark: { swim: 'fish', amp: 0.1, freq: 3.2, len: 1.1 },
  manta: { swim: 'flap', amp: 0.35, freq: 1.3, len: 1.6, x0: 0.35 },
  otter: { swim: 'body', amp: 0.04, freq: 1.6, len: 0.6 },
  seal: { swim: 'fish', amp: 0.1, freq: 3, len: 0.8 },
  urchin: {},
  octopus: { swim: 'flap', amp: 0.06, freq: 2.5, len: 0.6, x0: 0.2 },
  starfish: {},
  conger: { swim: 'fish', amp: 0.12, freq: 3.5, len: 1 },
  jelly_glow: { swim: 'jelly', amp: 0.1 },
  squid: { swim: 'fish', amp: 0.06, freq: 4, len: 0.6 },
  angler: { swim: 'fish', amp: 0.05, freq: 3, len: 0.5 },
};

interface Plant {
  mesh: THREE.InstancedMesh;
  bands: number[];
}

interface Coral {
  mesh: number;
  index: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  size: number;
  band: number;
  threshold: number;
  color: THREE.Color;
  grow: number;
}

/** Траєкторія-ліссажу навколо центру — групи плавають петлями. */
interface Path {
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  w: number;
  ph: number;
  ph2: number;
  h: number;
  hy: number;
}

interface Agent {
  path: Path;
  lag: number;
  ox: number;
  oy: number;
  oz: number;
  ph: number;
  yaw: number;
  prev: THREE.Vector3;
  pos: THREE.Vector3;
  first: boolean;
}

interface Fauna {
  def: SpeciesDef;
  mesh: THREE.InstancedMesh;
  agents: Agent[];
  vis: number;
  hidden: boolean;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Корали й тварини, що повертаються з чистотою поясу. */
export class Life {
  private readonly corals: Coral[] = [];
  private readonly coralMeshes: THREE.InstancedMesh[] = [];
  private readonly clusters: { x: number; z: number; band: number }[] = [];
  private readonly fauna: Fauna[] = [];
  private readonly plants: Plant[] = [];
  private plantKey = -1;
  private readonly d = new THREE.Object3D();
  private readonly tmp = new THREE.Color();
  private readonly v = new THREE.Vector3();
  private t = 0;

  constructor(scene: THREE.Scene, rand: () => number) {
    this.d.rotation.order = 'YXZ';
    this.buildCorals(scene, rand);
    for (const def of SPECIES) if (def.look) this.buildFauna(scene, def, rand);
    this.buildPlants(scene, rand);
  }

  private buildCorals(scene: THREE.Scene, rand: () => number): void {
    const geos = [model('coral_branch'), model('coral_brain'), model('coral_fan')];
    const perMesh = geos.map(() => 0);
    const e = new THREE.Euler();
    for (let c = 0; c < REGION.flora.corals; c++) {
      const cx = (rand() * 2 - 1) * (WORLD.halfWidth - 10);
      let cz = 4 + rand() * (WORLD.maxZ - 10);
      for (let k = 0; k < 6 && inWreck(cx, cz, 3); k++) cz += 8; // не в трюмі корабля
      this.clusters.push({ x: cx, z: cz, band: bandOf(cz) });
      const n = 2 + Math.floor(rand() * 4);
      const color = new THREE.Color(CORAL_COLORS[Math.floor(rand() * CORAL_COLORS.length)]);
      for (let i = 0; i < n; i++) {
        const x = cx + (rand() - 0.5) * 3;
        const z = cz + (rand() - 0.5) * 3;
        const mesh = Math.floor(rand() * geos.length);
        e.set((rand() - 0.5) * 0.5, rand() * Math.PI * 2, (rand() - 0.5) * 0.5);
        this.corals.push({
          mesh,
          index: perMesh[mesh]++,
          pos: new THREE.Vector3(x, heightAt(x, z) - 0.05, z),
          quat: new THREE.Quaternion().setFromEuler(e),
          size: 0.7 + rand() * 0.9,
          band: bandOf(z),
          threshold: 0.08 + rand() * 0.85,
          color: color.clone().offsetHSL((rand() - 0.5) * 0.05, 0, 0),
          grow: -1, // змусить записати матрицю в першому кадрі
        });
      }
    }
    const mat = modelMaterial({ caustics: true }, { side: THREE.DoubleSide });
    geos.forEach((g, i) => {
      const m = new CulledMesh(g, mat, perMesh[i]);
      m.setColorAt(0, DEAD); // створює instanceColor
      this.coralMeshes.push(m);
      scene.add(m);
    });
  }

  private buildFauna(scene: THREE.Scene, def: SpeciesDef, rand: () => number): void {
    const L = def.look!;
    const mat = modelMaterial(
      { caustics: true, ...SWIM[L.model], ...(glows(L.model) ? { glow: 1.2 } : {}) },
      { emissive: L.glow ?? 0x000000, emissiveIntensity: L.glow ? 0.6 : 0 },
    );
    const mesh = new CulledMesh(model(L.model), mat, L.count);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < L.count; i++) mesh.setMatrixAt(i, zero);
    scene.add(mesh);

    const z0 = def.band * BAND_LEN;
    const perGroup = Math.ceil(L.count / L.groups);
    const agents: Agent[] = [];
    const reefs = this.clusters.filter((c) => c.band === def.band);
    for (let gi = 0; gi < L.groups; gi++) {
      let rx: number, rz: number, w: number, hy: number;
      switch (L.behavior) {
        case 'school':
          rx = 5 + rand() * 4;
          rz = 6 + rand() * 4;
          w = 0.15 + rand() * 0.07;
          hy = 0.8;
          break;
        case 'wander':
          rx = 2 + rand() * 2;
          rz = 2 + rand() * 2;
          w = 0.3 + rand() * 0.15;
          hy = 0.3;
          break;
        case 'still':
          rx = 0.05;
          rz = 0;
          w = 0.1;
          hy = 0;
          break;
        case 'floor':
          rx = 1.5 + rand();
          rz = 0;
          w = 0.35;
          hy = 0;
          break;
        case 'glide':
          rx = 6 + rand() * 4;
          rz = 6 + rand() * 4;
          w = 0.08 + rand() * 0.04;
          hy = 0.2;
          break;
        default:
          rx = 16;
          rz = 17;
          w = 0.035;
          hy = 1;
      }
      const xMax = WORLD.halfWidth - 8 - rx;
      let cx = (rand() * 2 - 1) * xMax;
      let cz = z0 + rz + 3 + rand() * Math.max(0, BAND_LEN - 2 * rz - 6);
      // Риби-клоуни й краби тримаються коралів
      if ((L.behavior === 'wander' || L.behavior === 'floor') && reefs.length && def.band === 0) {
        const r = reefs[Math.floor(rand() * reefs.length)];
        cx = clamp(r.x, -xMax, xMax);
        cz = r.z;
      }
      const path: Path = { cx, cz, rx, rz, w, ph: rand() * 6.28, ph2: rand() * 6.28, h: L.height, hy };
      const spread = L.behavior === 'school' ? 1 + perGroup * 0.07 : L.behavior === 'wander' ? 0.6 : 0;
      for (let k = 0; k < perGroup && agents.length < L.count; k++) {
        agents.push({
          path,
          lag: L.behavior === 'school' ? rand() * 0.8 : rand() * 3,
          ox: (rand() * 2 - 1) * spread,
          oy: (rand() * 2 - 1) * spread * 0.5,
          oz: (rand() * 2 - 1) * spread,
          ph: rand() * 6.28,
          yaw: rand() * 6.28,
          prev: new THREE.Vector3(),
          pos: new THREE.Vector3(),
          first: true,
        });
      }
    }
    this.fauna.push({ def, mesh, agents, vis: 0, hidden: true });
  }

  /** Ламінарія на схилах і морська трава на мілині: брунатніють у брудній воді. */
  private buildPlants(scene: THREE.Scene, rand: () => number): void {
    const d = this.d;
    d.rotation.set(0, 0, 0);
    const kinds = [
      { name: 'kelp', count: REGION.flora.kelp, sway: { swim: 'sway', amp: 0.08, freq: 0.9, len: 1 }, zMin: REGION.flora.kelpFrom ?? BAND_LEN * 0.8, zMax: WORLD.maxZ, cluster: 5 },
      { name: 'seagrass', count: REGION.flora.seagrass, sway: { swim: 'sway', amp: 0.12, freq: 1.4, len: 0.6 }, zMin: 3, zMax: BAND_LEN * 1.4, cluster: 12 },
    ] as const;
    for (const k of kinds) {
      if (!k.count) continue;
      const mat = modelMaterial({ caustics: true, ...k.sway }, { side: THREE.DoubleSide });
      const mesh = new CulledMesh(model(k.name), mat, k.count);
      const bands: number[] = [];
      let cx = 0;
      let cz = 0;
      for (let i = 0; i < k.count; i++) {
        if (i % k.cluster === 0) {
          cx = (rand() * 2 - 1) * (WORLD.halfWidth - 8);
          cz = k.zMin + rand() * (k.zMax - k.zMin);
          for (let tries = 0; tries < 5 && Math.abs(cx) < 9; tries++) cx = (rand() * 2 - 1) * (WORLD.halfWidth - 8);
        }
        const x = cx + (rand() - 0.5) * (k.name === 'kelp' ? 6 : 4);
        const z = cz + (rand() - 0.5) * (k.name === 'kelp' ? 6 : 4);
        const floor = heightAt(x, z);
        let s: number;
        if (k.name === 'kelp') s = Math.min(3 + rand() * ((REGION.flora.kelpMax ?? 7) - 3), -floor - 1.5);
        else s = 1 + rand() * 0.8;
        d.position.set(x, floor - 0.05, z);
        d.rotation.set(0, rand() * 6.28, 0);
        d.scale.set(k.name === 'kelp' ? 4 : s, s, k.name === 'kelp' ? 4 : s);
        if (inWreck(x, z, 0.6)) d.scale.setScalar(0); // крізь корпус корабля не проростає
        d.updateMatrix();
        mesh.setMatrixAt(i, d.matrix);
        mesh.setColorAt(i, PLANT_DEAD);
        bands.push(bandOf(z));
      }
      scene.add(mesh);
      this.plants.push({ mesh, bands });
    }
  }

  private updatePlants(bands: number[]): void {
    const key = bands.reduce((s, b) => s + b, 0);
    if (Math.abs(key - this.plantKey) < 0.005) return;
    this.plantKey = key;
    for (const p of this.plants) {
      p.bands.forEach((b, i) => p.mesh.setColorAt(i, this.tmp.copy(PLANT_DEAD).lerp(PLANT_LIVE, smoothstep(0, 0.8, bands[b]))));
      p.mesh.instanceColor!.needsUpdate = true;
    }
  }

  update(dt: number, bands: number[], present: (id: SpeciesId) => boolean): void {
    this.t += dt;
    this.updateCorals(dt, bands);
    this.updatePlants(bands);
    for (const f of this.fauna) this.updateFauna(f, dt, present(f.def.id));
  }

  private updateCorals(dt: number, bands: number[]): void {
    const d = this.d;
    d.rotation.set(0, 0, 0);
    const dirty = new Set<number>();
    for (const c of this.corals) {
      const target = smoothstep(c.threshold - 0.06, c.threshold + 0.06, bands[c.band]);
      const g = c.grow < 0 ? target : c.grow + (target - c.grow) * Math.min(1, dt * 1.5);
      if (Math.abs(g - c.grow) < 1e-4) continue;
      c.grow = g;
      d.position.copy(c.pos);
      d.quaternion.copy(c.quat);
      d.scale.setScalar(c.size * (0.3 + 0.7 * g));
      d.updateMatrix();
      const m = this.coralMeshes[c.mesh];
      m.setMatrixAt(c.index, d.matrix);
      m.setColorAt(c.index, this.tmp.copy(DEAD).lerp(c.color, g));
      dirty.add(c.mesh);
    }
    for (const i of dirty) {
      this.coralMeshes[i].instanceMatrix.needsUpdate = true;
      this.coralMeshes[i].instanceColor!.needsUpdate = true;
    }
  }

  private updateFauna(f: Fauna, dt: number, on: boolean): void {
    f.vis = on ? Math.min(1, f.vis + dt * 0.6) : Math.max(0, f.vis - dt * 0.6);
    if (f.vis === 0) {
      if (!f.hidden) {
        const zero = new THREE.Matrix4().makeScale(0, 0, 0);
        for (let i = 0; i < f.agents.length; i++) f.mesh.setMatrixAt(i, zero);
        f.mesh.instanceMatrix.needsUpdate = true;
        f.hidden = true;
      }
      return;
    }
    f.hidden = false;
    const L = f.def.look!;
    const d = this.d;
    const t = this.t;
    const ease = f.vis * f.vis * (3 - 2 * f.vis);
    f.agents.forEach((a, i) => {
      const p = a.path;
      const tt = t - a.lag;
      const pos = a.pos;
      let roll = 0;
      let pitch = 0;
      if (L.behavior === 'floor' || L.behavior === 'still') {
        // Краб бігає боком уздовж своєї осі, не розвертаючись
        const s = Math.sin(tt * p.w * 2.2 + p.ph) * p.rx;
        pos.set(p.cx + Math.cos(a.ph) * (s + a.ox), 0, p.cz - Math.sin(a.ph) * (s + a.ox) + a.oz);
        pos.y = heightAt(pos.x, pos.z) + 0.02;
        a.yaw = a.ph;
        roll = L.behavior === 'floor' ? Math.sin(t * 14 + a.ph) * 0.06 : 0;
      } else {
        const ang = tt * p.w + p.ph;
        pos.x = p.cx + Math.sin(ang) * p.rx + a.ox + Math.sin(t * 0.9 + a.ph) * 0.25;
        pos.z = p.cz + Math.sin(ang * 0.73 + p.ph2) * p.rz + a.oz + Math.cos(t * 0.8 + a.ph) * 0.25;
        const floor = heightAt(pos.x, pos.z);
        pos.y = floor + p.h + a.oy + Math.sin(t * 0.37 + p.ph) * p.hy;
        pos.y = clamp(pos.y, floor + 0.4, WORLD.surfaceY - 0.4);
        if (a.first) {
          a.prev.copy(pos);
          a.first = false;
        }
        const v = this.v.subVectors(pos, a.prev);
        const h = Math.hypot(v.x, v.z);
        if (h > 1e-5) a.yaw += wrapAngle(Math.atan2(v.x, v.z) - a.yaw) * Math.min(1, dt * 5);
        pitch = clamp(-Math.atan2(v.y, Math.max(h, 1e-5)), -0.5, 0.5);
        if (L.behavior === 'glide') roll = Math.sin(t * 1.6 + a.ph) * 0.25;
        else if (L.behavior === 'giant') roll = Math.sin(t * 0.4) * 0.08;
        else roll = Math.sin(t * 9 + a.ph) * 0.05;
      }
      a.prev.copy(pos);
      const wiggle = L.model.startsWith('fish') ? Math.sin(t * 10 + a.ph) * 0.04 : 0;
      d.position.copy(pos);
      d.rotation.set(pitch, a.yaw + wiggle, roll);
      d.scale.setScalar(L.scale * ease);
      d.updateMatrix();
      f.mesh.setMatrixAt(i, d.matrix);
    });
    f.mesh.instanceMatrix.needsUpdate = true;
  }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
