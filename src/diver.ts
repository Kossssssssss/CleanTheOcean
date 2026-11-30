import * as THREE from 'three';
import { WORLD, DOLPHIN, clamp } from './config';
import { heightAt } from './world';
import { model } from './assets';
import { modelMaterial } from './water';

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Водолаз: плаває в площині XZ, сам тримає висоту над дном. */
export class Diver {
  readonly group = new THREE.Group();
  readonly pos = this.group.position;
  readonly vel = new THREE.Vector3();
  private readonly body = new THREE.Group();
  private readonly finL = new THREE.Group();
  private readonly finR = new THREE.Group();
  private readonly ring: THREE.Mesh;
  private yaw = 0;
  private t = 0;

  constructor(scene: THREE.Scene) {
    // Модель з Blender лежить уздовж +z (пливе «обличчям уперед»), ласти окремо — щоб махали
    const mat = modelMaterial();
    this.body.add(new THREE.Mesh(model('diver_body'), mat));
    for (const [side, fin] of [[-1, this.finL], [1, this.finR]] as const) {
      fin.position.set(side * 0.12, -0.02, -1.04);
      fin.add(new THREE.Mesh(model('diver_fin'), mat));
      this.body.add(fin);
    }
    this.group.add(this.body);
    scene.add(this.group);

    // Кільце на дні показує радіус сітки
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.93, 1, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x7ff0ff, transparent: true, opacity: 0.35, depthWrite: false }),
    );
    scene.add(this.ring);
  }

  /** Точка біля регулятора — звідси виходять бульбашки. */
  mouth(out: THREE.Vector3): THREE.Vector3 {
    this.body.updateWorldMatrix(true, false);
    return this.body.localToWorld(out.set(0, 0.05, 0.85));
  }

  place(x: number, z: number): void {
    const floor = heightAt(x, z);
    this.pos.set(x, Math.max(Math.min(floor + WORLD.hover, WORLD.surfaceY), floor + 0.5), z);
    this.vel.set(0, 0, 0);
  }

  /** input.x — праворуч на екрані, input.y — від камери (углиб). */
  /** Поштовх (медуза відкидає водолаза). */
  push(x: number, z: number): void {
    this.vel.x += x;
    this.vel.z += z;
  }

  /** `move` — бажаний напрям у світі (x, z), довжина ≤ 1. `tow` — точка, до якої пливемо автоматично (дельфін або клік по сміттю) зі швидкістю `autoSpeed`. */
  update(
    dt: number,
    move: { x: number; z: number },
    speed: number,
    magnet: number,
    tow: THREE.Vector3 | null = null,
    autoSpeed = DOLPHIN.towSpeed,
    boosted = false,
  ): void {
    this.t += dt;
    let tx = move.x * speed;
    let tz = move.z * speed;
    let k = 1 - Math.exp(-dt * 3.5); // інерція у воді
    if (tow) {
      const dx = tow.x - this.pos.x;
      const dz = tow.z - this.pos.z;
      const d = Math.hypot(dx, dz) || 1;
      const sp = autoSpeed * Math.min(1, d / 2);
      tx = (dx / d) * sp;
      tz = (dz / d) * sp;
      speed = autoSpeed;
      k = 1 - Math.exp(-dt * (autoSpeed > 10 ? 6 : 3.5));
    }
    this.vel.x += (tx - this.vel.x) * k;
    this.vel.z += (tz - this.vel.z) * k;

    this.pos.x = clamp(this.pos.x + this.vel.x * dt, -WORLD.halfWidth + 4, WORLD.halfWidth - 4);
    this.pos.z = clamp(this.pos.z + this.vel.z * dt, WORLD.minZ, WORLD.maxZ);

    const floor = heightAt(this.pos.x, this.pos.z);
    const ty = Math.max(Math.min(floor + WORLD.hover, WORLD.surfaceY), floor + 0.5);
    this.pos.y += (ty - this.pos.y) * (1 - Math.exp(-dt * 4));

    const sp = Math.hypot(this.vel.x, this.vel.z);
    if (sp > 0.3) {
      const target = Math.atan2(this.vel.x, this.vel.z);
      this.yaw += wrapAngle(target - this.yaw) * (1 - Math.exp(-dt * 6));
    }
    this.group.rotation.y = this.yaw;

    const kick = Math.min(1, sp / speed);
    this.body.position.y = Math.sin(this.t * 2) * 0.07;
    this.body.rotation.z = Math.sin(this.t * 1.3) * 0.05;
    this.body.rotation.x = 0.12 - kick * 0.12;
    const f = Math.sin(this.t * (4 + kick * 7)) * (0.15 + 0.45 * kick);
    this.finL.rotation.x = f;
    this.finR.rotation.x = -f;

    this.ring.position.set(this.pos.x, floor + 0.12, this.pos.z);
    this.ring.visible = magnet > 0;
    this.ring.scale.setScalar(Math.max(magnet, 0.01));
    (this.ring.material as THREE.MeshBasicMaterial).color.set(boosted ? 0xffd166 : 0x7ff0ff);
  }
}
