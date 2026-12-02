import * as THREE from 'three';
import { WORLD, BAND_LEN, REGION, SPECIES, bandOf, clamp, type SpeciesDef, type SpeciesId } from './config';
import { heightAt } from './world';
import { glows, model } from './assets';
import { bendScale, modelMaterial, type PatchOpts } from './water';
import { inWreck } from './wreck';
import { CulledMesh } from './cull';
import { clearOfRocks, footprint, rockTop } from './rocks';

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

/** Швидкість хвилі «життя повертається», м/с: корали й трава оживають, коли вона до них дійде. */
const WAVE_SPEED = 16;
/**
 * Новий вид один раз пропливає повз водолаза по прямій — у бік свого маршруту — і пливе далі туди.
 * Пряма фіксується в момент появи: риби не стежать за водолазом. v — швидкість, м/с; back/ahead — звідки
 * з'являються і докуди пливуть прямо, м; side — наскільки збоку від водолаза; h — вище за нього; gap — відстань між рибами.
 */
const FLYBY: Record<string, { v: number; back: number; ahead: number; side: number; h: number; gap: number }> = {
  school: { v: 5, back: 8, ahead: 8, side: 3.2, h: 0.5, gap: 0 },
  wander: { v: 3.2, back: 5, ahead: 5, side: 1.8, h: 0.2, gap: 0.8 },
  glide: { v: 4, back: 10, ahead: 10, side: 3.5, h: 1, gap: 3 },
  giant: { v: 3.5, back: 18, ahead: 18, side: 6, h: 3.5, gap: 8 },
};
/** Скільки секунд пряма плавно переходить у звичний маршрут. */
const FLY_OUT = 3;
/** Донні тварини (краби, зірки, їжаки) не пропливають, а кілька секунд видно латкою поруч; потім зариваються й виринають у себе. */
const FLOOR_STAY = 6;

interface Plant {
  mesh: THREE.InstancedMesh;
  band: number[];
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  rot: Float32Array;
  sx: Float32Array;
  sy: Float32Array;
  /** Наскільки рослина ожила, 0…1 (−1 — ще не записано). */
  cur: Float32Array;
  /** Коли до неї дійде хвиля. */
  at: Float32Array;
}

interface Coral {
  mesh: number;
  index: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  size: number;
  band: number;
  /** Корали оживають партіями на віхах 25/50/75/100% чистоти поясу. */
  threshold: number;
  color: THREE.Color;
  grow: number;
  /** Коли до корала дійде хвиля (секунди життя сцени). */
  at: number;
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
  /** Вигин тіла на повороті, −1…1 (див. bendScale у water.ts). */
  bend: number;
}

interface Fauna {
  def: SpeciesDef;
  mesh: THREE.InstancedMesh;
  agents: Agent[];
  vis: number;
  hidden: boolean;
  /** Секунди від початку проплиття повз водолаза; −1 — пливуть своїм маршрутом. */
  intro: number;
  /** Де був водолаз, коли вид з'явився: повз цю точку й пропливають. */
  origin: THREE.Vector3;
  /** За скільки секунд риби, що вже плавали, переходять на пряму (щойно з'явлені — одразу на ній). */
  flyIn: number;
  /** Коли остання риба пропливла пряму й можна вертатись на маршрут. */
  flyEnd: number;
  /** Пряма, задана наперед (звільнений із сітки пливе від неї), або null — до центру маршруту. */
  dir: { x: number; z: number; side: number } | null;
  /** Для каміння: найбільший радіус тіла і на скільки центр має бути вище за верх каменя. */
  r: number;
  below: number;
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
  private readonly d = new THREE.Object3D();
  private readonly tmp = new THREE.Color();
  private readonly v = new THREE.Vector3();
  private readonly e = new THREE.Vector3();
  private t = 0;
  /** Корал ожив — тут спалахують іскри його кольору. */
  onBloom: (pos: THREE.Vector3, color: THREE.Color) => void = () => {};

  constructor(scene: THREE.Scene, rand: () => number) {
    this.d.rotation.order = 'YXZ';
    this.buildCorals(scene, rand);
    for (const def of SPECIES) if (def.look) this.buildFauna(scene, def, rand);
    this.buildPlants(scene, rand);
  }

  private buildCorals(scene: THREE.Scene, rand: () => number): void {
    const geos = [model('coral_branch'), model('coral_brain'), model('coral_fan')];
    const coralR = geos.map(footprint);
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
        let x = cx + (rand() - 0.5) * 3;
        let z = cz + (rand() - 0.5) * 3;
        const mesh = Math.floor(rand() * geos.length);
        e.set((rand() - 0.5) * 0.5, rand() * Math.PI * 2, (rand() - 0.5) * 0.5);
        const size = 0.7 + rand() * 0.9;
        // Не всередині каміння: росте поруч (притулитись краєм — можна)
        [x, z] = clearOfRocks(x, z, coralR[mesh] * size * 0.7);
        this.corals.push({
          mesh,
          index: perMesh[mesh]++,
          pos: new THREE.Vector3(x, heightAt(x, z) - 0.05, z),
          quat: new THREE.Quaternion().setFromEuler(e),
          size,
          band: bandOf(z),
          threshold: (1 + Math.floor(rand() * 4)) / 4,
          color: color.clone().offsetHSL((rand() - 0.5) * 0.05, 0, 0),
          grow: -1, // змусить записати матрицю в першому кадрі
          at: 0,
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
    const geo = model(L.model);
    if (!geo.boundingBox) geo.computeBoundingBox();
    const r = footprint(geo) * L.scale;
    const below = -geo.boundingBox!.min.y * L.scale + 0.1;
    const mesh = new CulledMesh(geo, mat, L.count);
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
          bend: 0,
        });
      }
    }
    this.fauna.push({ def, mesh, agents, vis: 0, hidden: true, intro: -1, origin: new THREE.Vector3(), flyIn: 0, flyEnd: 0, dir: null, r, below });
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
      const plantR = footprint(model(k.name));
      const n = k.count;
      const p: Plant = {
        mesh,
        band: [],
        x: new Float32Array(n),
        y: new Float32Array(n),
        z: new Float32Array(n),
        rot: new Float32Array(n),
        sx: new Float32Array(n),
        sy: new Float32Array(n),
        cur: new Float32Array(n).fill(-1),
        at: new Float32Array(n),
      };
      let cx = 0;
      let cz = 0;
      for (let i = 0; i < k.count; i++) {
        if (i % k.cluster === 0) {
          cx = (rand() * 2 - 1) * (WORLD.halfWidth - 8);
          cz = k.zMin + rand() * (k.zMax - k.zMin);
          for (let tries = 0; tries < 5 && Math.abs(cx) < 9; tries++) cx = (rand() * 2 - 1) * (WORLD.halfWidth - 8);
        }
        let x = cx + (rand() - 0.5) * (k.name === 'kelp' ? 6 : 4);
        let z = cz + (rand() - 0.5) * (k.name === 'kelp' ? 6 : 4);
        const u = rand();
        // Не проростає крізь каміння: стебло — обабіч каменя, листя може трохи торкатись
        [x, z] = clearOfRocks(x, z, plantR * (k.name === 'kelp' ? 4 : 1 + u * 0.8) * 0.6);
        const floor = heightAt(x, z);
        let s: number;
        if (k.name === 'kelp') s = Math.min(3 + u * ((REGION.flora.kelpMax ?? 7) - 3), -floor - 1.5);
        else s = 1 + u * 0.8;
        p.x[i] = x;
        p.y[i] = floor - 0.05;
        p.z[i] = z;
        p.rot[i] = rand() * 6.28;
        p.sx[i] = k.name === 'kelp' ? 4 : s;
        p.sy[i] = s;
        if (inWreck(x, z, 0.6)) p.sx[i] = p.sy[i] = 0; // крізь корпус корабля не проростає
        p.band.push(bandOf(z));
      }
      scene.add(mesh);
      this.plants.push(p);
    }
  }

  /** Трава й ламінарія оживають сходинками на віхах чистоти: брунатні й прибиті → зелені й випрямлені. */
  private updatePlants(dt: number, bands: number[]): void {
    const d = this.d;
    for (const p of this.plants) {
      for (let i = 0; i < p.band.length; i++) {
        const target = plantLevel(bands[p.band[i]]);
        let cur = p.cur[i];
        if (cur < 0) cur = target;
        else if (this.t < p.at[i] || Math.abs(target - cur) < 1e-3) continue;
        else cur += clamp(target - cur, -dt * 0.9, dt * 0.9);
        p.cur[i] = cur;
        d.position.set(p.x[i], p.y[i], p.z[i]);
        d.rotation.set(0, p.rot[i], 0);
        d.scale.set(p.sx[i], p.sy[i] * (0.7 + 0.3 * cur), p.sx[i]);
        d.updateMatrix();
        p.mesh.setMatrixAt(i, d.matrix);
        p.mesh.setColorAt(i, this.tmp.copy(PLANT_DEAD).lerp(PLANT_LIVE, cur));
      }
    }
  }

  /**
   * Віха чистоти поясу: від точки `from` розходиться хвиля — корали й трава поясу оживають тоді,
   * коли вона до них дійде (ближчі раніше).
   */
  wave(band: number, from: THREE.Vector3): void {
    for (const c of this.corals) {
      if (c.band === band && c.grow < 1) c.at = this.t + Math.hypot(c.pos.x - from.x, c.pos.z - from.z) / WAVE_SPEED;
    }
    for (const p of this.plants) {
      for (let i = 0; i < p.band.length; i++) {
        if (p.band[i] === band) p.at[i] = this.t + Math.hypot(p.x[i] - from.x, p.z[i] - from.z) / WAVE_SPEED;
      }
    }
  }

  /** Новий вид повернувся: зграя пропливає повз водолаза і пливе на свій маршрут. */
  reveal(id: SpeciesId, diver: THREE.Vector3, from?: THREE.Vector3): void {
    for (const f of this.fauna) if (f.def.id === id) this.flyby(f, diver, from);
  }

  /** Зону очищено: усі її мешканці пропливають повз водолаза. */
  parade(band: number, diver: THREE.Vector3): void {
    for (const f of this.fauna) if (f.def.band === band && f.vis >= 0.5 && f.intro < 0) this.flyby(f, diver);
  }

  private flyby(f: Fauna, diver: THREE.Vector3, from?: THREE.Vector3): void {
    const L = f.def.look!;
    f.origin.copy(diver);
    f.dir = null;
    f.intro = 0;
    // Ще невидимі з'являються одразу на прямій; ті, що вже плавають, спершу підтягуються до неї
    f.flyIn = f.vis < 0.05 ? 0 : 1.5;
    const fb = FLYBY[L.behavior];
    if (!fb) f.flyEnd = FLOOR_STAY;
    else {
      const stagger = L.behavior === 'school' ? 0.4 * fb.v : (f.agents.length - 1) * fb.gap;
      f.flyEnd = (fb.back + fb.ahead + stagger) / fb.v;
      if (from) {
        // Звільнений із сітки: пряма починається там, де він висів, — тварина не зникає й не з'являється деінде
        const a = f.agents[0];
        f.origin.copy(from);
        const d = (f.dir = this.flyDir(f, a));
        const side = fb.side * d.side;
        f.origin.set(from.x + d.x * fb.back + d.z * side, from.y - fb.h, from.z + d.z * fb.back - d.x * side);
        f.flyIn = 0;
        f.vis = 0.71; // ease(0.71) ≈ 0.8 — розмір у сітці; далі плавно доростає до свого
        a.yaw = Math.atan2(d.x, d.z);
      }
    }
  }

  update(dt: number, bands: number[], present: (id: SpeciesId) => boolean): void {
    this.t += dt;
    this.updateCorals(dt, bands);
    this.updatePlants(dt, bands);
    for (const f of this.fauna) this.updateFauna(f, dt, present(f.def.id));
  }

  private updateCorals(dt: number, bands: number[]): void {
    const d = this.d;
    d.rotation.set(0, 0, 0);
    for (const c of this.corals) {
      const target = bands[c.band] + 1e-6 >= c.threshold && this.t >= c.at ? 1 : 0;
      let g: number;
      if (c.grow < 0) g = target;
      else if (c.grow === target) continue;
      else {
        if (target === 1 && c.grow === 0) this.onBloom(c.pos, c.color);
        g = target > c.grow ? Math.min(1, c.grow + dt * 1.6) : Math.max(0, c.grow - dt * 1.6);
      }
      c.grow = g;
      d.position.copy(c.pos);
      d.quaternion.copy(c.quat);
      // Ріст із пружним «перестрибуванням» — корал наче розквітає
      d.scale.setScalar(c.size * (0.3 + 0.7 * backOut(g)));
      d.updateMatrix();
      const m = this.coralMeshes[c.mesh];
      m.setMatrixAt(c.index, d.matrix);
      m.setColorAt(c.index, this.tmp.copy(DEAD).lerp(c.color, Math.min(1, g * 1.4)));
    }
  }

  /**
   * Напрямок проплиття для риби: від водолаза до центру її маршруту (кожна група — до свого).
   * Повертає одиничний вектор у dir (x, z) і бік (±1), з якого група пропливає повз.
   */
  private flyDir(f: Fauna, a: Agent): { x: number; z: number; side: number } {
    if (f.dir) return f.dir;
    let x = a.path.cx - f.origin.x;
    let z = a.path.cz - f.origin.z;
    let len = Math.hypot(x, z);
    if (len < 3) {
      x = Math.cos(a.path.ph);
      z = Math.sin(a.path.ph);
      len = 1;
    }
    return { x: x / len, z: z / len, side: Math.sin(a.path.ph2) >= 0 ? 1 : -1 };
  }

  /** Де риба зараз на прямій повз водолаза: з'являється позаду, пропливає збоку і пливе далі до свого маршруту. */
  private flyPos(f: Fauna, a: Agent, i: number, out: THREE.Vector3): THREE.Vector3 {
    const L = f.def.look!;
    const fb = FLYBY[L.behavior];
    const school = L.behavior === 'school';
    const d = this.flyDir(f, a);
    // s — скільки метрів риба пропливла вздовж прямої відносно водолаза (0 — поруч із ним)
    const s = f.intro * fb.v - fb.back - (school ? a.lag * fb.v * 0.5 : i * fb.gap);
    const side = (fb.side + (school ? 0 : (i % 3) * 0.7)) * d.side;
    return out.set(
      f.origin.x + d.x * s - d.z * side + (school ? a.ox : 0),
      f.origin.y + fb.h + (school ? a.oy : Math.sin(this.t * 1.3 + a.ph) * 0.2),
      f.origin.z + d.z * s + d.x * side + (school ? a.oz : 0),
    );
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
    // w: 0 — своїм маршрутом, 1 — на прямій повз водолаза
    let w = 0;
    if (f.intro >= 0) {
      f.intro += dt;
      w = (f.flyIn > 0 ? smoothstep(0, f.flyIn, f.intro) : 1) * (1 - smoothstep(f.flyEnd, f.flyEnd + FLY_OUT, f.intro));
      if (f.intro >= f.flyEnd + FLY_OUT) f.intro = -1;
    }
    f.agents.forEach((a, i) => {
      const p = a.path;
      const tt = t - a.lag;
      const pos = a.pos;
      let roll = 0;
      let pitch = 0;
      let size = 1;
      if (L.behavior === 'floor' || L.behavior === 'still') {
        // Краб бігає боком уздовж своєї осі, не розвертаючись
        const s = Math.sin(tt * p.w * 2.2 + p.ph) * p.rx;
        if (w > 0.5) {
          // Латкою збоку від водолаза, у бік свого маршруту; потім зариваються в пісок і виринають уже вдома
          const dir = this.flyDir(f, a);
          const ang = i * 2.4;
          const r = 0.6 + Math.sqrt(i) * 0.55;
          const cx = f.origin.x + dir.x * 2 - dir.z * 3 * dir.side;
          const cz = f.origin.z + dir.z * 2 + dir.x * 3 * dir.side;
          pos.set(cx + Math.cos(ang) * r + Math.cos(a.ph) * s * 0.3, 0, cz + Math.sin(ang) * r - Math.sin(a.ph) * s * 0.3);
        } else pos.set(p.cx + Math.cos(a.ph) * (s + a.ox), 0, p.cz - Math.sin(a.ph) * (s + a.ox) + a.oz);
        if (w > 0) size = Math.min(1, Math.abs(w - 0.5) * 4);
        [pos.x, pos.z] = clearOfRocks(pos.x, pos.z, f.r); // камінь оббігає збоку
        pos.y = heightAt(pos.x, pos.z) + 0.02;
        a.yaw = a.ph;
        roll = L.behavior === 'floor' ? Math.sin(t * 14 + a.ph) * 0.06 : 0;
      } else {
        const ang = tt * p.w + p.ph;
        pos.x = p.cx + Math.sin(ang) * p.rx + a.ox + Math.sin(t * 0.9 + a.ph) * 0.25;
        pos.z = p.cz + Math.sin(ang * 0.73 + p.ph2) * p.rz + a.oz + Math.cos(t * 0.8 + a.ph) * 0.25;
        pos.y = heightAt(pos.x, pos.z) + p.h + a.oy + Math.sin(t * 0.37 + p.ph) * p.hy;
        if (w > 0) pos.lerp(this.flyPos(f, a, i, this.e), w);
        // Камінь перепливає згори; якщо він сягає майже поверхні — оминає збоку
        const top = WORLD.surfaceY - 0.4;
        let rock = rockTop(pos.x, pos.z, f.r) + f.below;
        if (rock > top) {
          [pos.x, pos.z] = clearOfRocks(pos.x, pos.z, f.r, top - f.below, top);
          rock = rockTop(pos.x, pos.z, f.r) + f.below;
        }
        const floor = heightAt(pos.x, pos.z);
        pos.y = clamp(Math.max(pos.y, rock), floor + 0.4, top);
        if (a.first) {
          a.prev.copy(pos);
          a.first = false;
        }
        const v = this.v.subVectors(pos, a.prev);
        const h = Math.hypot(v.x, v.z);
        const turn = h > 1e-5 ? wrapAngle(Math.atan2(v.x, v.z) - a.yaw) * Math.min(1, dt * 5) : 0;
        a.yaw += turn;
        a.bend += (clamp((turn / Math.max(dt, 1e-3)) * 0.45, -1, 1) - a.bend) * (1 - Math.exp(-dt * 6));
        pitch = clamp(-Math.atan2(v.y, Math.max(h, 1e-5)), -0.5, 0.5);
        if (L.behavior === 'glide') roll = Math.sin(t * 1.6 + a.ph) * 0.25;
        else if (L.behavior === 'giant') roll = Math.sin(t * 0.4) * 0.08;
        else roll = Math.sin(t * 9 + a.ph) * 0.05;
      }
      a.prev.copy(pos);
      const wiggle = L.model.startsWith('fish') ? Math.sin(t * 10 + a.ph) * 0.04 : 0;
      d.position.copy(pos);
      d.rotation.set(pitch, a.yaw + wiggle, roll);
      const sc = L.scale * ease * size;
      d.scale.set(bendScale(sc, a.bend), sc, sc);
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

/** Рослини оживають сходинками: 0% — прибиті, 25% — третина, 50% — дві третини, 75% і далі — повністю. */
function plantLevel(clean: number): number {
  return Math.min(1, Math.floor(clean * 4 + 1e-6) / 3);
}

/** Ріст із перестрибуванням (~10%) і поверненням — як пружина. */
function backOut(x: number): number {
  const s = 1.70158;
  const u = x - 1;
  return 1 + (s + 1) * u * u * u + s * u * u;
}
