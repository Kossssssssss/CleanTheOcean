// Гавань: важке сміття піднімаємо надувними мішками, нафтові плями розчиняємо розпилювачем.
import * as THREE from 'three';
import { SALVAGE, sprayStats } from './config';
import { model } from './assets';
import { modelMaterial } from './water';
import { warmups } from './cull';
import type { Bubbles } from './bubbles';
import type { TrashField, TrashItem } from './trash';

/** Скільки триває надування мішка перед підйомом, с. */
const INFLATE = 1.2;

interface Lift {
  it: TrashItem;
  t: number;
  vy: number;
  bags: THREE.Mesh[];
  /** Де вздовж предмета закріплені мішки (локальна z). */
  offsets: number[];
}

export interface SalvageOut {
  /** Яка дія триває біля водолаза. */
  action: 'attach' | 'spray' | null;
  progress: number;
  /** Чого бракує біля найближчого важкого предмета чи плями. */
  need: 'lift' | 'bags' | 'sprayer' | null;
  /** Скільки мішків щойно використано. */
  used: number;
  /** Підняті на поверхню предмети й розчинені плями — за них нараховуємо монети. */
  done: TrashItem[];
  /** Водолаз у нафтовій плямі. */
  inOil: boolean;
}

export class Salvage {
  /** Чи є в регіоні важке сміття або нафта. */
  readonly any: boolean;
  private readonly items: TrashItem[];
  private readonly lifts: Lift[] = [];
  private readonly pool: THREE.Mesh[] = [];
  private readonly bagMat = modelMaterial();
  private readonly out: SalvageOut = { action: null, progress: 0, need: null, used: 0, done: [], inOil: false };
  private attachIt: TrashItem | null = null;
  private attachT = 0;
  private readonly progress = new Map<TrashItem, number>();
  private readonly v = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private t = 0;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly trash: TrashField,
    private readonly bubbles: Bubbles,
  ) {
    this.items = trash.items.filter((it) => it.special);
    this.any = this.items.length > 0;
    if (this.any) {
      const bag = new THREE.Mesh(model('lift_bag'), this.bagMat);
      this.pool.push(bag);
      warmups.push(bag);
    }
  }

  /** Відстань по горизонталі від водолаза до краю предмета (пляма, що зменшується, не тікає з-під розпилювача). */
  gap(it: TrashItem, p: THREE.Vector3): number {
    return Math.hypot(it.pos.x - p.x, it.pos.z - p.z) - it.radius;
  }

  /** Водолаз досить близько, щоб чіпляти мішок чи розпилювати. */
  near(it: TrashItem, p: THREE.Vector3, spray: number): boolean {
    const range = it.special === 'oil' && spray > 0 ? sprayStats(spray).range : SALVAGE.reach;
    return this.gap(it, p) < range && Math.abs(it.pos.y + it.height / 2 - p.y) < 5;
  }

  update(dt: number, diver: THREE.Vector3, o: { live: boolean; bags: number; lift: number; spray: number }): SalvageOut {
    this.t += dt;
    const out = this.out;
    out.action = null;
    out.progress = 0;
    out.need = null;
    out.used = 0;
    out.done.length = 0;
    out.inOil = false;
    this.animateLifts(dt);
    if (!this.any) return out;

    // Найближчий предмет, з яким можна щось зробити
    let best: TrashItem | null = null;
    let bestGap = Infinity;
    for (const it of this.items) {
      if (it.state !== 'idle') continue;
      const g = this.gap(it, diver);
      if (it.special === 'oil' && g < it.radius * (it.scale - 1) + 0.2 && Math.abs(it.pos.y - diver.y) < 1.2) out.inOil = true;
      if (g < bestGap && this.near(it, diver, o.spray)) {
        bestGap = g;
        best = it;
      }
    }
    if (best !== this.attachIt) this.attachT = 0;
    this.attachIt = null;
    if (!o.live || !best) return out;

    if (best.special === 'lift') {
      if (o.lift <= 0) out.need = 'lift';
      else if (o.bags < best.bags) out.need = 'bags';
      else {
        this.attachIt = best;
        this.attachT += dt;
        out.action = 'attach';
        out.progress = Math.min(1, this.attachT / SALVAGE.attachTime);
        if (this.attachT >= SALVAGE.attachTime) {
          out.used = best.bags;
          this.attachT = 0;
          this.attachIt = null;
          this.startLift(best);
        }
      }
      return out;
    }

    // Нафта: розпилюємо абсорбент, пляма зменшується
    if (o.spray <= 0) {
      out.need = 'sprayer';
      return out;
    }
    const p = Math.min(1, (this.progress.get(best) ?? 0) + dt * sprayStats(o.spray).rate);
    this.progress.set(best, p);
    best.scale = 1 - 0.75 * p;
    out.action = 'spray';
    out.progress = p;
    // Струмінь абсорбенту: білі бульбашки від водолаза до плями
    if (Math.random() < dt * 30) {
      const k = Math.random();
      this.v.copy(diver).lerp(best.pos, k);
      this.bubbles.emit(this.v, 1, 0.25 + k * 0.5, 0.7 + k * 0.6);
    }
    if (p >= 1) {
      this.progress.delete(best);
      this.bubbles.emit(best.pos, 30, 1.6, 1.2);
      out.done.push(best);
    }
    return out;
  }

  private startLift(it: TrashItem): void {
    this.trash.startLift(it);
    const offsets = it.bags > 1 ? [-1.5, 1.5] : [0];
    const bags = offsets.map(() => {
      const m = this.pool.pop() ?? new THREE.Mesh(model('lift_bag'), this.bagMat);
      m.scale.setScalar(0.01);
      this.scene.add(m);
      return m;
    });
    this.lifts.push({ it, t: 0, vy: 0, bags, offsets });
    this.bubbles.emit(it.pos, 20, it.radius * 0.6, 1);
  }

  private animateLifts(dt: number): void {
    for (let i = this.lifts.length - 1; i >= 0; i--) {
      const L = this.lifts[i];
      const it = L.it;
      L.t += dt;
      const inflate = Math.min(1, L.t / INFLATE);
      if (L.t > INFLATE) {
        // Спливає з прискоренням і легко погойдується
        L.vy = Math.min(SALVAGE.liftSpeed, L.vy + dt * 1.6);
        it.pos.y += L.vy * dt;
        const s = L.t - INFLATE;
        this.e.set(Math.sin(s * 1.3) * 0.05, 0, Math.sin(s * 0.9 + 1) * 0.05);
        it.quat.copy(it.base).multiply(this.q.setFromEuler(this.e));
        if (Math.random() < dt * 8) this.bubbles.emit(it.pos, 2, it.radius * 0.5, 1);
      } else {
        // Мішки надуваються, предмет смикається з мулу
        this.e.set(0, 0, Math.sin(L.t * 30) * 0.01 * inflate);
        it.quat.copy(it.base).multiply(this.q.setFromEuler(this.e));
      }
      this.trash.pose(it);
      const pop = inflate < 1 ? 1 - Math.pow(1 - inflate, 3) * Math.cos(inflate * 5) : 1;
      L.bags.forEach((b, k) => {
        this.v.set(0, it.height, L.offsets[k]).applyQuaternion(it.quat).add(it.pos);
        b.position.copy(this.v);
        b.quaternion.copy(it.quat);
        b.scale.setScalar(Math.max(0.01, pop * 1.4));
      });
      // Верх предмета дійшов до поверхні — човен його забирає
      if (it.pos.y + it.height > -0.6) {
        for (const b of L.bags) {
          this.scene.remove(b);
          this.pool.push(b);
        }
        this.bubbles.emit(it.pos, 40, it.radius, 1.4);
        this.lifts.splice(i, 1);
        this.out.done.push(it);
      }
    }
  }
}
