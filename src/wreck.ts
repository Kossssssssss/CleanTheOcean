// Тверді перешкоди гавані: затонулий корабель (стінки) і палі причалу (кола).
// Лише геометрія й зіткнення — сцену будує world.ts. Форма корпусу — та сама, що в blender/build_models.py (WRECK_*).
import type * as THREE from 'three';
import { REGION, type RegionDef } from './config';

/** Локально: x — упоперек, z — від корми (−16) до носа (+16). Півширина корпусу в точках уздовж z. */
const HULL: [number, number][] = [[-16, 4.0], [-12, 4.8], [6, 4.8], [10, 4.2], [12, 3.5], [13.5, 2.6], [15, 1.4], [16, 0]];
/** Пробоїна в борту +x: від z0 до z1. */
const BREACH: [number, number] = [-4.0, -0.5];
/** Корма відламана: прохід |x| < STERN_GAP. */
const STERN_GAP = 1.6;
/** Перегородки: z, двері від x0 до x1. */
const BULKHEADS: [number, number, number][] = [[-7, 1.2, 3.6], [5, -3.6, -1.2]];
/** Котел у машинному відділенні: x, z, радіус. */
const BOILER: [number, number, number] = [-2.2, -11, 0.9];
const PILING_R = 0.34;
/** Довжина корпусу від центру до носа/корми. */
const HALF_LEN = 16;

interface Seg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
}
interface Circle {
  x: number;
  z: number;
  r: number;
}

export function hullHalfWidth(z: number): number {
  if (z < HULL[0][0] || z > HULL[HULL.length - 1][0]) return 0;
  for (let i = 1; i < HULL.length; i++) {
    const [z1, w1] = HULL[i];
    if (z <= z1) {
      const [z0, w0] = HULL[i - 1];
      return w0 + ((w1 - w0) * (z - z0)) / (z1 - z0);
    }
  }
  return 0;
}

/** Локальні координати корабля для точки світу (wreck — опис корабля в регіоні). */
export function wreckLocal(w: NonNullable<RegionDef['wreck']>, x: number, z: number): [number, number] {
  const c = Math.cos(w.yaw);
  const s = Math.sin(w.yaw);
  const dx = x - w.x;
  const dz = z - w.z;
  return [dx * c - dz * s, dx * s + dz * c];
}

function toWorld(w: NonNullable<RegionDef['wreck']>, lx: number, lz: number): [number, number] {
  const c = Math.cos(w.yaw);
  const s = Math.sin(w.yaw);
  return [w.x + lx * c + lz * s, w.z - lx * s + lz * c];
}

let cache: { region: RegionDef; segs: Seg[]; circles: Circle[] } | null = null;

/** Стінки й круглі перешкоди поточного регіону у світових координатах. */
function obstacles(): { segs: Seg[]; circles: Circle[] } {
  if (cache?.region === REGION) return cache;
  const segs: Seg[] = [];
  const circles: Circle[] = [];
  const w = REGION.wreck;
  if (w) {
    const add = (ax: number, az: number, bx: number, bz: number) => {
      const [x0, z0] = toWorld(w, ax, az);
      const [x1, z1] = toWorld(w, bx, bz);
      segs.push({ ax: x0, az: z0, bx: x1, bz: z1 });
    };
    // Борти: ламана по HULL; на борту +x — розрив на місці пробоїни
    for (const side of [-1, 1]) {
      const pts: [number, number][] = HULL.map(([z, hw]) => [side * hw, z]);
      for (let i = 1; i < pts.length; i++) {
        const [ax, az] = pts[i - 1];
        const [bx, bz] = pts[i];
        if (side > 0 && az < BREACH[1] && bz > BREACH[0]) {
          if (az < BREACH[0]) add(ax, az, side * hullHalfWidth(BREACH[0]), BREACH[0]);
          if (bz > BREACH[1]) add(side * hullHalfWidth(BREACH[1]), BREACH[1], bx, bz);
        } else add(ax, az, bx, bz);
      }
    }
    const tw = HULL[0][1];
    add(-tw, -HALF_LEN, -STERN_GAP, -HALF_LEN);
    add(STERN_GAP, -HALF_LEN, tw, -HALF_LEN);
    for (const [z, d0, d1] of BULKHEADS) {
      const hw = hullHalfWidth(z);
      add(-hw, z, d0, z);
      add(d1, z, hw, z);
    }
    const [bx, bz] = toWorld(w, BOILER[0], BOILER[1]);
    circles.push({ x: bx, z: bz, r: BOILER[2] });
  }
  for (const p of pilings()) circles.push({ x: p.x, z: p.z, r: PILING_R });
  cache = { region: REGION, segs, circles };
  return cache;
}

/** Палі причалу поточного регіону. */
export function pilings(): { x: number; z: number }[] {
  const p = REGION.pier;
  if (!p) return [];
  const out: { x: number; z: number }[] = [];
  for (const x of p.xs) for (let z = p.z0; z <= p.z1 + 1e-6; z += p.dz) out.push({ x, z });
  return out;
}

/** Точка всередині корпусу (margin > 0 — разом із запасом довкола). */
export function inWreck(x: number, z: number, margin = 0): boolean {
  const w = REGION.wreck;
  if (!w) return false;
  const [lx, lz] = wreckLocal(w, x, z);
  if (Math.abs(lz) > HALF_LEN + margin) return false;
  const hw = Math.max(hullHalfWidth(Math.max(-HALF_LEN, Math.min(HALF_LEN, lz))), margin > 0 ? 1 : 0);
  return Math.abs(lx) < hw + margin;
}

/** Відсунути точку від стінок і паль, щоб предмет (або камера, walls = false) не застряг у них. */
export function clearOf(x: number, z: number, margin: number, walls = true): [number, number] {
  const { segs, circles } = obstacles();
  for (const s of walls ? segs : []) {
    const [qx, qz] = closest(s, x, z);
    const dx = x - qx;
    const dz = z - qz;
    const d = Math.hypot(dx, dz);
    if (d < margin) {
      // Відсуваємо по нормалі до стінки (якщо точка рівно на стінці — у бік її лівої нормалі)
      const nx = d > 1e-4 ? dx / d : -(s.bz - s.az);
      const nz = d > 1e-4 ? dz / d : s.bx - s.ax;
      const nl = Math.hypot(nx, nz) || 1;
      x += (nx / nl) * (margin - d);
      z += (nz / nl) * (margin - d);
    }
  }
  for (const c of circles) {
    const dx = x - c.x;
    const dz = z - c.z;
    const d = Math.hypot(dx, dz);
    const m = c.r + margin;
    if (d < m) {
      x = c.x + (d > 1e-4 ? dx / d : 1) * m;
      z = c.z + (d > 1e-4 ? dz / d : 0) * m;
    }
  }
  return [x, z];
}

function closest(s: Seg, x: number, z: number): [number, number] {
  const ex = s.bx - s.ax;
  const ez = s.bz - s.az;
  const t = Math.max(0, Math.min(1, ((x - s.ax) * ex + (z - s.az) * ez) / (ex * ex + ez * ez)));
  return [s.ax + ex * t, s.az + ez * t];
}

/** Відрізки p→q і a→b перетинаються. */
function crosses(px: number, pz: number, qx: number, qz: number, s: Seg): boolean {
  const d1 = (s.bx - s.ax) * (pz - s.az) - (s.bz - s.az) * (px - s.ax);
  const d2 = (s.bx - s.ax) * (qz - s.az) - (s.bz - s.az) * (qx - s.ax);
  if (d1 * d2 > 0) return false;
  const d3 = (qx - px) * (s.az - pz) - (qz - pz) * (s.ax - px);
  const d4 = (qx - px) * (s.bz - pz) - (qz - pz) * (s.bx - px);
  return d3 * d4 <= 0;
}

/**
 * Не пускає водолаза крізь стінки й палі: (px, pz) — де він був до кроку, pos/vel — після.
 * Повертає true, якщо вперся в перешкоду.
 */
export function collide(px: number, pz: number, pos: THREE.Vector3, vel: THREE.Vector3, r: number): boolean {
  const { segs, circles } = obstacles();
  if (!segs.length && !circles.length) return false;
  let hit = false;
  // Швидкий рух (буксир дельфіна) може «перестрибнути» тонку стінку — тоді лишаємось по цей бік і ковзаємо вздовж
  for (const s of segs) {
    if (!crosses(px, pz, pos.x, pos.z, s)) continue;
    const ex = s.bx - s.ax;
    const ez = s.bz - s.az;
    const el = Math.hypot(ex, ez) || 1;
    const along = ((pos.x - px) * ex + (pos.z - pz) * ez) / (el * el);
    pos.x = px + ex * along;
    pos.z = pz + ez * along;
    hit = true;
  }
  for (let iter = 0; iter < 2; iter++) {
    for (const s of segs) {
      const [qx, qz] = closest(s, pos.x, pos.z);
      hit = pushOut(pos, vel, qx, qz, r) || hit;
    }
    for (const c of circles) {
      const dx = pos.x - c.x;
      const dz = pos.z - c.z;
      const d = Math.hypot(dx, dz);
      if (d >= c.r + r || d < 1e-5) continue;
      hit = pushOut(pos, vel, c.x + (dx / d) * c.r, c.z + (dz / d) * c.r, r) || hit;
    }
  }
  return hit;
}

function pushOut(pos: THREE.Vector3, vel: THREE.Vector3, qx: number, qz: number, r: number): boolean {
  const dx = pos.x - qx;
  const dz = pos.z - qz;
  const d = Math.hypot(dx, dz);
  if (d >= r || d < 1e-5) return false;
  const nx = dx / d;
  const nz = dz / d;
  pos.x = qx + nx * r;
  pos.z = qz + nz * r;
  const vn = vel.x * nx + vel.z * nz;
  if (vn < 0) {
    vel.x -= nx * vn;
    vel.z -= nz * vn;
  }
  return true;
}
