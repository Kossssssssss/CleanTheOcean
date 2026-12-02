// Каміння — тверді тіла. Для кожного каменя у світових координатах записано, як далеко від його вертикальної осі
// сягає поверхня: на LEVELS висотах (від низу до верху) і в SECTORS напрямках. Цього досить, щоб водолаз
// не пропливав крізь камінь (а низький — перепливав згори), а сміття й сітки не лежали всередині.
import type * as THREE from 'three';

const SECTORS = 24;
const LEVELS = 7;

interface Rock {
  x: number;
  z: number;
  /** Висота нижнього рівня і крок між рівнями. */
  y0: number;
  dy: number;
  /** Найбільший радіус — для швидкого відсіву. */
  rMax: number;
  /** Радіус поверхні: [рівень * SECTORS + сектор]. */
  r: Float32Array;
}

const rocks: Rock[] = [];
const NONE: Rock[] = [];

/** Сітка для швидкого пошуку (риб багато й щокадру): клітинка CELL м, камінь записано в усі клітинки, яких сягає з запасом PAD. */
const CELL = 6;
const PAD = 2;
const grid = new Map<number, Rock[]>();
const cellKey = (ix: number, iz: number) => (ix + 1000) * 2000 + iz + 1000;

/** Каміння, яке може зачепити коло радіуса r з центром (x, z). */
function near(x: number, z: number, r: number): readonly Rock[] {
  if (r > PAD) return rocks;
  return grid.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL))) ?? NONE;
}

/** Найбільший радіус моделі в площині XZ (до масштабу). */
export function footprint(geo: THREE.BufferGeometry): number {
  const p = geo.attributes.position;
  let r = 0;
  for (let i = 0; i < p.count; i++) r = Math.max(r, Math.hypot(p.getX(i), p.getZ(i)));
  return r;
}

/** Додати камінь: модель і матриця екземпляра (та сама, що в setMatrixAt). */
export function addRock(geo: THREE.BufferGeometry, m: THREE.Matrix4): void {
  const p = geo.attributes.position;
  const idx = geo.index;
  const e = m.elements;
  const cx = e[12];
  const cz = e[14];
  // Точки поверхні у світі: вершини й центри граней
  const vc = p.count;
  const tris = (idx ? idx.count : vc) / 3;
  const n = vc + tris;
  const W = new Float32Array(n * 3);
  for (let i = 0; i < vc; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    W[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
    W[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    W[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  for (let t = 0; t < tris; t++) {
    const o = (vc + t) * 3;
    for (let k = 0; k < 3; k++) {
      const v = (idx ? idx.getX(t * 3 + k) : t * 3 + k) * 3;
      for (let c = 0; c < 3; c++) W[o + c] += W[v + c] / 3;
    }
  }
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let i = 1; i < n * 3; i += 3) {
    y0 = Math.min(y0, W[i]);
    y1 = Math.max(y1, W[i]);
  }
  const dy = Math.max((y1 - y0) / (LEVELS - 1), 1e-3);
  const r = new Float32Array(LEVELS * SECTORS);
  for (let i = 0; i < n; i++) {
    const dx = W[i * 3] - cx;
    const dz = W[i * 3 + 2] - cz;
    const c = Math.round((W[i * 3 + 1] - y0) / dy) * SECTORS + (Math.floor(sectorOf(dx, dz)) % SECTORS);
    r[c] = Math.max(r[c], Math.hypot(dx, dz));
  }
  // Сектор без жодної точки (буває біля верхівки) — за сусідами
  for (let pass = 0; pass < 2; pass++) {
    const src = r.slice();
    for (let j = 0; j < LEVELS; j++) {
      const o = j * SECTORS;
      for (let s = 0; s < SECTORS; s++) {
        if (src[o + s] === 0) r[o + s] = Math.max(src[o + ((s + 1) % SECTORS)], src[o + ((s + SECTORS - 1) % SECTORS)]);
      }
    }
  }
  let rMax = 0;
  for (const v of r) rMax = Math.max(rMax, v);
  const rock = { x: cx, z: cz, y0, dy, rMax, r };
  rocks.push(rock);
  const ext = rMax + PAD;
  for (let ix = Math.floor((cx - ext) / CELL); ix <= Math.floor((cx + ext) / CELL); ix++) {
    for (let iz = Math.floor((cz - ext) / CELL); iz <= Math.floor((cz + ext) / CELL); iz++) {
      const key = cellKey(ix, iz);
      const list = grid.get(key);
      if (list) list.push(rock);
      else grid.set(key, [rock]);
    }
  }
}

/** Напрямок (dx, dz) у секторах, 0…SECTORS. */
function sectorOf(dx: number, dz: number): number {
  const a = (Math.atan2(dz, dx) / (Math.PI * 2)) * SECTORS;
  return a < 0 ? a + SECTORS : a;
}

/** Радіус каменя на рівні j у напрямку a (між центрами секторів — лінійно). */
function ring(k: Rock, j: number, a: number): number {
  const u = a - 0.5 + SECTORS;
  const s = Math.floor(u);
  const f = u - s;
  const o = j * SECTORS;
  return k.r[o + (s % SECTORS)] * (1 - f) + k.r[o + ((s + 1) % SECTORS)] * f;
}

/** Радіус каменя на дробовому рівні l (0…LEVELS−1). */
function radiusAt(k: Rock, a: number, l: number): number {
  const j = Math.min(Math.floor(l), LEVELS - 2);
  const g = l - j;
  return ring(k, j, a) * (1 - g) + ring(k, j + 1, a) * g;
}

/** Найбільший радіус каменя в напрямку a на висотах ya…yb (0 — камінь цих висот не сягає). */
function span(k: Rock, a: number, ya: number, yb: number): number {
  const la = (ya - k.y0) / k.dy;
  const lb = (yb - k.y0) / k.dy;
  if (lb < 0 || la > LEVELS - 1) return 0;
  // Між рівнями радіус лінійний: максимум — на краях відрізка або на рівнях усередині
  let R = 0;
  if (la >= 0) R = radiusAt(k, a, la);
  if (lb <= LEVELS - 1) R = Math.max(R, radiusAt(k, a, lb));
  const j1 = Math.min(LEVELS - 1, Math.floor(lb));
  for (let j = Math.max(0, Math.ceil(la)); j <= j1; j++) R = Math.max(R, ring(k, j, a));
  return R;
}

/** Висота поверхні каменя на відстані rho від осі в напрямку a; −∞, якщо камінь туди не сягає. */
function surface(k: Rock, a: number, rho: number): number {
  for (let j = LEVELS - 1; j >= 0; j--) {
    const R = ring(k, j, a);
    if (R < rho) continue;
    if (j === LEVELS - 1) return k.y0 + k.dy * j;
    const Rn = ring(k, j + 1, a);
    return k.y0 + k.dy * (j + (R - rho) / Math.max(R - Rn, 1e-4));
  }
  return -Infinity;
}

/** Найвища точка каміння під колом радіуса r з центром (x, z); −∞, якщо каміння тут немає. */
export function rockTop(x: number, z: number, r = 0): number {
  let top = -Infinity;
  for (const k of near(x, z, r)) {
    const dx = x - k.x;
    const dz = z - k.z;
    const lim = k.rMax + r;
    if (dx * dx + dz * dz >= lim * lim) continue;
    top = Math.max(top, surface(k, sectorOf(dx, dz), Math.max(0, Math.hypot(dx, dz) - r)));
  }
  return top;
}

const P = { x: 0, z: 0 };

/** Виштовхнути коло радіуса r (висоти ya…yb) з центром у P із каміння вбік; швидкість у бік каменя гаситься. */
function push(r: number, ya: number, yb: number, vel: THREE.Vector3 | null): boolean {
  let hit = false;
  for (let iter = 0; iter < 2; iter++) {
    for (const k of near(P.x, P.z, r)) {
      const dx = P.x - k.x;
      const dz = P.z - k.z;
      const lim = k.rMax + r;
      if (dx * dx + dz * dz >= lim * lim) continue;
      const R = span(k, sectorOf(dx, dz), ya, yb);
      const d = Math.hypot(dx, dz);
      if (R <= 0 || d >= R + r) continue;
      const nx = d > 1e-4 ? dx / d : 1;
      const nz = d > 1e-4 ? dz / d : 0;
      P.x = k.x + nx * (R + r);
      P.z = k.z + nz * (R + r);
      if (vel) {
        const vn = vel.x * nx + vel.z * nz;
        if (vn < 0) {
          vel.x -= nx * vn;
          vel.z -= nz * vn;
        }
      }
      hit = true;
    }
  }
  return hit;
}

/** Не пускає тіло радіуса r, що займає висоти ya…yb, у каміння. Повертає true, якщо вперлось. */
export function collideRocks(pos: THREE.Vector3, vel: THREE.Vector3, r: number, ya: number, yb: number): boolean {
  P.x = pos.x;
  P.z = pos.z;
  const hit = push(r, ya, yb, vel);
  pos.x = P.x;
  pos.z = P.z;
  return hit;
}

/** Відсунути предмет (x, z) від каміння на margin; ya…yb — висоти предмета (за замовчуванням — увесь камінь). */
export function clearOfRocks(x: number, z: number, margin: number, ya = -Infinity, yb = Infinity): [number, number] {
  P.x = x;
  P.z = z;
  push(margin, ya, yb, null);
  return [P.x, P.z];
}

/** Перед перебудовою світу (інше море): каміння старого моря більше ні з чим не зіштовхується. */
export function resetRocks(): void {
  rocks.length = 0;
  grid.clear();
}
