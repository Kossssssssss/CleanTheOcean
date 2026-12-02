// Відсікання екземплярів: відеокарта отримує лише ті корали, траву, риб і сміття, які камера може побачити.
import * as THREE from 'three';

const all: CulledMesh[] = [];
const frustum = new THREE.Frustum();
const viewProj = new THREE.Matrix4();
const fwd = new THREE.Vector3();
const center = new THREE.Vector3();

/**
 * InstancedMesh, що малює лише видимі екземпляри: у полі зору камери й ближче, ніж усе ховає туман.
 * Модулі, як і раніше, пишуть setMatrixAt/setColorAt за своїми індексами — це йде в окремі масиви,
 * а cullInstances() перед кадром пакує видимі на початок буфера. Без цього вершинний шейдер щокадру
 * проганяв ~1 млн трикутників, більшість яких позаду камери чи в тумані. Сітка має стояти в початку координат.
 */
export class CulledMesh extends THREE.InstancedMesh {
  /** Скільки екземплярів у модуля (count — скільки з них зараз малюється). */
  private total!: number;
  private src!: Float32Array;
  private srcColor: Float32Array | null = null;
  /** x, y, z, радіус обмежувальної сфери кожного екземпляра; радіус 0 — схований (масштаб 0). */
  private spheres!: Float32Array;
  private idx!: Int32Array;
  private keys: Float64Array | null = null;
  private local!: THREE.Sphere;
  private dirty = true;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, count: number) {
    super(geometry, material, Math.max(1, count));
    this.total = count;
    this.count = count;
    this.frustumCulled = false; // відсікаємо самі, по кожному екземпляру
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    this.local = geometry.boundingSphere!;
    this.src = (this.instanceMatrix.array as Float32Array).slice();
    this.spheres = new Float32Array(Math.max(1, count) * 4);
    this.idx = new Int32Array(Math.max(1, count)).fill(-1);
    const m = new THREE.Matrix4();
    for (let i = 0; i < count; i++) this.setMatrixAt(i, m.fromArray(this.src, i * 16));
    all.push(this);
  }

  override setMatrixAt(i: number, m: THREE.Matrix4): this {
    if (!this.src) return super.setMatrixAt(i, m); // виклик із конструктора InstancedMesh
    m.toArray(this.src, i * 16);
    const e = m.elements;
    const s = Math.sqrt(Math.max(e[0] * e[0] + e[1] * e[1] + e[2] * e[2], e[4] * e[4] + e[5] * e[5] + e[6] * e[6], e[8] * e[8] + e[9] * e[9] + e[10] * e[10]));
    center.copy(this.local.center).applyMatrix4(m);
    const o = i * 4;
    this.spheres[o] = center.x;
    this.spheres[o + 1] = center.y;
    this.spheres[o + 2] = center.z;
    // Із запасом: анімація плавання трохи виводить вершини за межі моделі
    this.spheres[o + 3] = s < 1e-6 ? 0 : this.local.radius * s * 1.15 + 0.3;
    this.dirty = true;
    return this;
  }

  override getMatrixAt(i: number, m: THREE.Matrix4): THREE.Matrix4 {
    return m.fromArray(this.src, i * 16);
  }

  override setColorAt(i: number, c: THREE.Color): this {
    if (!this.srcColor) {
      super.setColorAt(0, c); // створює instanceColor
      this.srcColor = new Float32Array(this.instanceColor!.array.length).fill(1);
    }
    c.toArray(this.srcColor, i * 3);
    this.dirty = true;
    return this;
  }

  override getColorAt(i: number, c: THREE.Color): THREE.Color {
    return this.srcColor ? c.fromArray(this.srcColor, i * 3) : c.setRGB(1, 1, 1);
  }

  cull(eye: THREE.Vector3, far: number): void {
    const sp = this.spheres;
    const idx = this.idx;
    const keys = (this.keys ??= new Float64Array(idx.length));
    const planes = frustum.planes;
    let changed = this.dirty;
    let k = 0;
    next: for (let i = 0; i < this.total; i++) {
      const o = i * 4;
      const r = sp[o + 3];
      if (r === 0) continue;
      const x = sp[o];
      const y = sp[o + 1];
      const z = sp[o + 2];
      // Туман залежить від глибини вздовж погляду, тож і відсікаємо за нею
      const depth = (x - eye.x) * fwd.x + (y - eye.y) * fwd.y + (z - eye.z) * fwd.z;
      if (depth - r > far) continue;
      for (let p = 0; p < 6; p++) {
        const n = planes[p].normal;
        if (n.x * x + n.y * y + n.z * z + planes[p].constant < -r) continue next;
      }
      // Ключ = глибина (кроками по 1/16 м) і номер в одному числі: звичайне числове сортування дає порядок
      keys[k++] = Math.floor(Math.min(Math.max(depth + 256, 0), 4095) * 16) * 65536 + i;
    }
    // Від ближніх до дальніх: дальнє, яке ближнє закриє, тест глибини відкидає ще до шейдера.
    // У густих заростях (трава, ламінарія) це в рази менше перемальовування тих самих пікселів, а картинка та сама.
    // Порядок міняється, лише коли екземпляри обганяють один одного за глибиною, тож і буфер оновлюємо рідко.
    keys.subarray(0, k).sort();
    for (let j = 0; j < k; j++) {
      const i = keys[j] % 65536;
      if (idx[j] !== i) {
        idx[j] = i;
        changed = true;
      }
    }
    if (k !== this.count) changed = true;
    this.count = k;
    this.visible = k > 0;
    if (!changed) return;
    this.dirty = false;
    const src = this.src;
    const dst = this.instanceMatrix.array as Float32Array;
    for (let j = 0; j < k; j++) {
      const a = idx[j] * 16;
      const b = j * 16;
      for (let q = 0; q < 16; q++) dst[b + q] = src[a + q];
    }
    this.instanceMatrix.clearUpdateRanges();
    this.instanceMatrix.addUpdateRange(0, k * 16);
    this.instanceMatrix.needsUpdate = true;
    if (this.srcColor && this.instanceColor) {
      const sc = this.srcColor;
      const dc = this.instanceColor.array as Float32Array;
      for (let j = 0; j < k; j++) {
        const a = idx[j] * 3;
        const b = j * 3;
        dc[b] = sc[a];
        dc[b + 1] = sc[a + 1];
        dc[b + 2] = sc[a + 2];
      }
      this.instanceColor.clearUpdateRanges();
      this.instanceColor.addUpdateRange(0, k * 3);
      this.instanceColor.needsUpdate = true;
    }
  }

  /** Прогрів: усі екземпляри в буфер, щоб відеокарта отримала їх ще під заставкою. Наступний cull() знову відсіче. */
  uncull(): void {
    (this.instanceMatrix.array as Float32Array).set(this.src);
    this.instanceMatrix.clearUpdateRanges();
    this.instanceMatrix.needsUpdate = true;
    if (this.srcColor && this.instanceColor) {
      (this.instanceColor.array as Float32Array).set(this.srcColor);
      this.instanceColor.clearUpdateRanges();
      this.instanceColor.needsUpdate = true;
    }
    this.idx.fill(-1);
    this.count = this.total;
    this.visible = true;
    this.dirty = true;
  }
}

/** Викликати раз на кадр перед render, коли камеру вже поставлено. `far` — глибина, далі якої туман ховає все. */
export function cullInstances(camera: THREE.Camera, far: number): void {
  camera.updateMatrixWorld();
  viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  frustum.setFromProjectionMatrix(viewProj);
  camera.getWorldDirection(fwd);
  for (const m of all) m.cull(camera.position, far);
}

/**
 * Чи може точкове світло освітити щось у кадрі: його куля дії (light.distance + margin) хоч краєм у полі зору
 * й ближче за туман. Поза нею світло дає рівно нуль, тож його можна вимкнути без жодної різниці в картинці.
 * Рахує за кадром, який поставив останній cullInstances().
 */
export function lightInView(light: THREE.PointLight, eye: THREE.Vector3, far: number, margin: number): boolean {
  const p = light.position;
  const r = light.distance + margin;
  if ((p.x - eye.x) * fwd.x + (p.y - eye.y) * fwd.y + (p.z - eye.z) * fwd.z - r > far) return false;
  for (const pl of frustum.planes) if (pl.normal.dot(p) + pl.constant < -r) return false;
  return true;
}

/** Усі CulledMesh — у повному складі (для прогріву). */
export function uncullAll(): void {
  for (const m of all) m.uncull();
}

/** Об'єкти, що з'являються в сцені лише посеред гри: прогрів ненадовго додає їх, щоб їхні шейдери скомпілювались заздалегідь. */
export const warmups: THREE.Object3D[] = [];

/** Перед перебудовою світу (інше море): забути старі меші, щоб їх не відсікати й не тримати в пам'яті. */
export function resetCull(): void {
  all.length = 0;
  warmups.length = 0;
}
