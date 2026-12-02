import * as THREE from 'three';
import { WORLD, CLEANERS, TURTLE, SEAL, DOLPHIN, NETS, clamp } from './config';
import { heightAt } from './world';
import { model } from './assets';
import { bendScale, modelMaterial } from './water';
import type { TrashField, TrashItem } from './trash';

interface Mover {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  pitch: number;
  /** Вигин тіла на повороті, −1…1 (див. bendScale у water.ts). */
  bend: number;
}

interface Cleaner extends Mover {
  state: 'follow' | 'seek' | 'bring';
  item: TrashItem | null;
  think: number;
}

interface Turtle extends Mover {
  state: 'idle' | 'go' | 'carry' | 'rest';
  item: TrashItem | null;
  think: number;
  wander: number;
}

export interface HelperCtx {
  diver: THREE.Vector3;
  /** Швидкість водолаза: прибиральники її враховують, щоб не відставати. */
  diverVel: THREE.Vector3;
  /** Точка над кошиком. */
  base: THREE.Vector3;
  /** Вільні місця в мішку з урахуванням резерву. */
  free: number;
  /** Чи можуть прибиральники брати нові завдання. */
  active: boolean;
  trash: TrashField;
  /** Де має бути дельфін, коли водолаз у нього на спині (Diver.seatOf). */
  seat: { pos: THREE.Vector3; quat: THREE.Quaternion };
}

export interface HelperOut {
  toDiver: TrashItem[];
  delivered: TrashItem[];
}

const tmp = new THREE.Vector3();
const target = new THREE.Vector3();
const euler = new THREE.Euler(0, 0, 0, 'YXZ');
const swimQ = new THREE.Quaternion();
/** Дельфін-помічник: розмір і за скільки секунд підпливає під водолаза. */
const DOLPHIN_SCALE = 0.9;
const MOUNT_TIME = 0.35;

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function mover(at: THREE.Vector3): Mover {
  return { pos: at.clone(), vel: new THREE.Vector3(), yaw: 0, pitch: 0, bend: 0 };
}

/** Плавно веде до цілі; toVel — швидкість цілі, якщо вона сама рухається. Повертає відстань до цілі. */
function steer(m: Mover, to: THREE.Vector3, maxSpeed: number, dt: number, accel = 4, toVel?: THREE.Vector3): number {
  tmp.subVectors(to, m.pos);
  const d = tmp.length();
  const sp = Math.min(maxSpeed, d * 2.5);
  if (d > 1e-4) tmp.multiplyScalar(sp / d);
  else tmp.set(0, 0, 0);
  // Біля рухомої цілі не гальмуємо до нуля, а пливемо з нею — інакше відстаємо на сталу відстань
  if (toVel) {
    tmp.add(toVel);
    const s = tmp.length();
    if (s > maxSpeed) tmp.multiplyScalar(maxSpeed / s);
  }
  m.vel.lerp(tmp, 1 - Math.exp(-dt * accel));
  m.pos.addScaledVector(m.vel, dt);
  const floor = heightAt(m.pos.x, m.pos.z);
  m.pos.y = clamp(m.pos.y, floor + 0.35, WORLD.surfaceY - 0.3);
  const h = Math.hypot(m.vel.x, m.vel.z);
  const turn = h > 0.15 ? wrapAngle(Math.atan2(m.vel.x, m.vel.z) - m.yaw) * Math.min(1, dt * 8) : 0;
  m.yaw += turn;
  m.bend += (clamp((turn / Math.max(dt, 1e-3)) * 0.3, -1, 1) - m.bend) * (1 - Math.exp(-dt * 6));
  m.pitch = clamp(-Math.atan2(m.vel.y, Math.max(h, 0.001)), -0.6, 0.6) * Math.min(1, h);
  return d;
}

/** Вантажник (черепаха чи тюлень): сам возить сміття до кошика. */
interface HaulerKind {
  list: Turtle[];
  mesh: THREE.InstancedMesh;
  stats: { speed: number; range: number };
  scale: number;
  /** Як сильно гойдається вбік на ходу. */
  roll: number;
}

/** Помічники: риби-прибиральники, черепахи й тюлені-вантажники і дельфін-буксир. */
export class Helpers {
  towing = false;
  towCooldown = 0;
  private readonly cleaners: Cleaner[] = [];
  private readonly turtles: Turtle[] = [];
  private readonly seals: Turtle[] = [];
  private dolphin: Mover | null = null;
  /** 0…1 — дельфін підплив під водолаза (буксир). */
  private ride = 0;
  private readonly cleanerMesh: THREE.InstancedMesh;
  private readonly turtleMesh: THREE.InstancedMesh;
  private readonly sealMesh: THREE.InstancedMesh;
  private readonly haulers: HaulerKind[];
  private readonly dolphinMesh: THREE.Mesh;
  private readonly d = new THREE.Object3D();
  private t = 0;

  constructor(scene: THREE.Scene) {
    this.d.rotation.order = 'YXZ';
    this.cleanerMesh = new THREE.InstancedMesh(
      model('fish_cleaner'),
      modelMaterial({ caustics: true, swim: 'fish', amp: 0.1, freq: 14, len: 0.6 }, { emissive: 0x1f5fd0, emissiveIntensity: 0.35 }),
      CLEANERS.max,
    );
    this.cleanerMesh.count = 0;
    this.cleanerMesh.frustumCulled = false;
    this.turtleMesh = new THREE.InstancedMesh(model('turtle'), modelMaterial({ caustics: true, swim: 'flap', amp: 0.18, freq: 2.6, len: 0.5, x0: 0.4 }), NETS.length);
    this.turtleMesh.count = 0;
    this.turtleMesh.frustumCulled = false;
    this.sealMesh = new THREE.InstancedMesh(model('seal'), modelMaterial({ caustics: true, swim: 'body', amp: 0.18, freq: 6, len: 0.9 }), NETS.length);
    this.sealMesh.count = 0;
    this.sealMesh.frustumCulled = false;
    this.haulers = [
      { list: this.turtles, mesh: this.turtleMesh, stats: TURTLE, scale: 1, roll: 0.12 },
      { list: this.seals, mesh: this.sealMesh, stats: SEAL, scale: 0.85, roll: 0.05 },
    ];
    this.dolphinMesh = new THREE.Mesh(model('dolphin'), modelMaterial({ caustics: true, swim: 'body', amp: 0.14, freq: 5, len: 1.35 }));
    this.dolphinMesh.visible = false;
    this.dolphinMesh.rotation.order = 'YXZ';
    scene.add(this.cleanerMesh, this.turtleMesh, this.sealMesh, this.dolphinMesh);
  }

  get turtleCount(): number {
    return this.turtles.length;
  }

  get sealCount(): number {
    return this.seals.length;
  }

  get hasDolphin(): boolean {
    return this.dolphin !== null;
  }

  setCleaners(n: number, at: THREE.Vector3): void {
    while (this.cleaners.length < n) {
      const m = mover(at);
      m.pos.x += (Math.random() - 0.5) * 2;
      m.pos.z += (Math.random() - 0.5) * 2;
      this.cleaners.push({ ...m, state: 'follow', item: null, think: Math.random() * 0.5 });
    }
    this.cleanerMesh.count = this.cleaners.length;
  }

  addTurtle(at: THREE.Vector3): void {
    this.turtles.push({ ...mover(at), state: 'idle', item: null, think: 1.5, wander: Math.random() * 6 });
    this.turtleMesh.count = this.turtles.length;
  }

  addSeal(at: THREE.Vector3): void {
    this.seals.push({ ...mover(at), state: 'idle', item: null, think: 1.5, wander: Math.random() * 6 });
    this.sealMesh.count = this.seals.length;
  }

  addDolphin(at: THREE.Vector3): void {
    this.dolphin = mover(at);
    this.dolphinMesh.visible = true;
  }

  /** Скасувати завдання прибиральників (водолаз знепритомнів). */
  dropCleaners(trash: TrashField): void {
    for (const c of this.cleaners) {
      if (c.item) trash.release(c.item);
      c.item = null;
      c.state = 'follow';
    }
  }

  /** Човен переплив: усі пливуть за ним. */
  teleport(trash: TrashField, diver: THREE.Vector3, base: THREE.Vector3): void {
    this.dropCleaners(trash);
    for (const c of this.cleaners) c.pos.copy(diver).add(tmp.set(Math.random() - 0.5, 0.5, Math.random() - 0.5));
    for (const tt of [...this.turtles, ...this.seals]) {
      if (tt.item) trash.release(tt.item);
      tt.item = null;
      tt.state = 'idle';
      tt.pos.copy(base).add(tmp.set((Math.random() - 0.5) * 6, 0.5, (Math.random() - 0.5) * 6));
    }
    if (this.dolphin) this.dolphin.pos.copy(diver).add(tmp.set(2, 1, -1));
  }

  canTow(): boolean {
    return !!this.dolphin && !this.towing && this.towCooldown <= 0;
  }

  startTow(): void {
    if (this.canTow()) this.towing = true;
  }

  endTow(): void {
    if (!this.towing) return;
    this.towing = false;
    this.towCooldown = DOLPHIN.cooldown;
  }

  update(dt: number, ctx: HelperCtx, out: HelperOut): void {
    this.t += dt;
    if (!this.towing && this.towCooldown > 0) this.towCooldown = Math.max(0, this.towCooldown - dt);
    this.updateCleaners(dt, ctx, out);
    for (const h of this.haulers) this.updateHaulers(dt, ctx, out, h);
    this.updateDolphin(dt, ctx);
  }

  private updateCleaners(dt: number, ctx: HelperCtx, out: HelperOut): void {
    const { diver, diverVel, trash } = ctx;
    const n = this.cleaners.length;
    let free = ctx.free;
    // Водолаз із прокачаними ластами (чи на дельфіні) швидший за рибок — тоді вони пливуть ще швидше за нього
    const vd = Math.hypot(diverVel.x, diverVel.z);
    const base = Math.max(CLEANERS.speed, vd * 1.3);
    this.cleaners.forEach((c, i) => {
      let speed = base;
      let follow: THREE.Vector3 | undefined;
      if (c.state === 'follow') {
        follow = diverVel;
        speed = Math.max(base, vd + 4);
        const a = this.t * 1.3 + (i / n) * Math.PI * 2;
        target.set(diver.x + Math.cos(a) * 1.8, diver.y + 0.5 + Math.sin(this.t * 2 + i) * 0.25, diver.z + Math.sin(a) * 1.8);
        c.think -= dt;
        if (ctx.active && free >= 1 && c.think <= 0) {
          c.think = 0.3 + Math.random() * 0.2;
          const it = trash.nearestIdle(diver, CLEANERS.seekRadius, 1, undefined, Infinity, -1, false, true);
          if (it) {
            trash.claim(it, true);
            free -= it.slots;
            c.item = it;
            c.state = 'seek';
          }
        }
      } else if (c.state === 'seek' && c.item) {
        target.copy(c.item.pos).y += 0.25;
        if (c.pos.distanceTo(target) < 0.45) {
          trash.tow(c.item, c.pos);
          c.state = 'bring';
        }
      } else if (c.state === 'bring' && c.item) {
        // Із підібраним сміттям — одразу наздоганяє: що далі відстала, то швидше
        target.copy(diver);
        follow = diverVel;
        speed = Math.max(base * 1.1, vd + 6 + c.pos.distanceTo(diver));
        tmp.copy(c.pos).y -= 0.15;
        trash.moveTowed(c.item, tmp);
        if (c.pos.distanceTo(diver) < 0.75) {
          trash.handToDiver(c.item);
          out.toDiver.push(c.item);
          c.item = null;
          c.state = 'follow';
        }
      }
      steer(c, target, speed, dt, 5, follow);
      this.write(this.cleanerMesh, i, c, 0.5, Math.sin(this.t * 12 + i) * 0.15);
    });
    if (n) this.cleanerMesh.instanceMatrix.needsUpdate = true;
  }

  private updateHaulers(dt: number, ctx: HelperCtx, out: HelperOut, h: HaulerKind): void {
    const { base, trash } = ctx;
    h.list.forEach((tt, i) => {
      let speed = h.stats.speed;
      switch (tt.state) {
        case 'idle': {
          tt.wander += dt * 0.25;
          const a = tt.wander + i * 2.1;
          target.set(base.x + Math.cos(a) * 7, base.y + 1, base.z + Math.sin(a) * 7);
          tt.think -= dt;
          if (tt.think <= 0) {
            tt.think = 0.6;
            const it = trash.nearestIdle(tt.pos, Infinity, 2, base, h.stats.range);
            if (it) {
              trash.claim(it, false);
              tt.item = it;
              tt.state = 'go';
            }
          }
          break;
        }
        case 'go':
          target.copy(tt.item!.pos).y += 0.35;
          if (tt.pos.distanceTo(target) < 0.6) {
            trash.tow(tt.item!, tt.pos);
            tt.state = 'carry';
          }
          break;
        case 'carry':
          target.copy(base);
          speed *= 0.85;
          tmp.copy(tt.pos).y -= 0.35;
          trash.moveTowed(tt.item!, tmp);
          if (tt.pos.distanceTo(base) < 1.4) {
            out.delivered.push(tt.item!);
            tt.item = null;
            tt.state = 'rest';
            tt.think = 0.8;
          }
          break;
        case 'rest':
          target.copy(base).y += 0.8;
          tt.think -= dt;
          if (tt.think <= 0) tt.state = 'idle';
          break;
      }
      steer(tt, target, speed, dt, 2.5);
      const paddle = Math.sin(this.t * 3 + i) * h.roll;
      this.write(h.mesh, i, tt, h.scale, paddle);
    });
    if (h.list.length) h.mesh.instanceMatrix.needsUpdate = true;
  }

  private updateDolphin(dt: number, ctx: HelperCtx): void {
    const dl = this.dolphin;
    if (!dl) return;
    const { diver, seat } = ctx;
    const mesh = this.dolphinMesh;
    if (this.towing) {
      // Підпливає під водолаза, той лягає йому на спину й хапається за плавець
      steer(dl, seat.pos, 30, dt, 10);
      this.ride = Math.min(1, this.ride + dt / MOUNT_TIME);
    } else {
      if (this.ride > 0) {
        // Відпустили: пливе далі з того місця й з тією ж швидкістю, що й водолаз
        dl.pos.copy(mesh.position);
        dl.vel.copy(ctx.diverVel);
        dl.yaw = euler.setFromQuaternion(mesh.quaternion, 'YXZ').y;
        this.ride = 0;
      }
      const a = this.t * 0.7;
      target.set(diver.x + Math.cos(a) * 3.5, diver.y + 1.3 + Math.sin(this.t * 1.3) * 0.7, diver.z + Math.sin(a) * 3.5);
      steer(dl, target, 9, dt, 3);
    }
    swimQ.setFromEuler(euler.set(dl.pitch + Math.sin(this.t * 4) * 0.08, dl.yaw, Math.sin(this.t * 2) * 0.15));
    const k = this.ride * this.ride * (3 - 2 * this.ride);
    mesh.position.lerpVectors(dl.pos, seat.pos, k);
    mesh.quaternion.slerpQuaternions(swimQ, seat.quat, k);
    mesh.scale.set(bendScale(DOLPHIN_SCALE, dl.bend * (1 - k)), DOLPHIN_SCALE, DOLPHIN_SCALE);
  }

  private write(mesh: THREE.InstancedMesh, i: number, m: Mover, scale: number, roll: number): void {
    const d = this.d;
    d.position.copy(m.pos);
    d.rotation.set(m.pitch, m.yaw, roll);
    d.scale.set(bendScale(scale, m.bend), scale, scale);
    d.updateMatrix();
    mesh.setMatrixAt(i, d.matrix);
  }
}
