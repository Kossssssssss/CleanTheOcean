import * as THREE from 'three';
import { WORLD, DOLPHIN, clamp } from './config';
import { heightAt, floorAt, GroundRing } from './world';
import { model } from './assets';
import { modelMaterial } from './water';
import { rockTop } from './rocks';

/** Тіло водолаза для зіткнень: радіус у площині XZ і скільки займає нижче й вище за pos.y. */
export const BODY = { r: 0.6, below: 0.45, above: 0.3 };
/** Над камінням водолаз тримається нижче, ніж над піском: центр — на стільки над верхом каменя. */
const ROCK_CLEAR = BODY.below + 0.35;

const UP = new THREE.Vector3(0, 1, 0);
/** Водолаз позначає свої пікселі в стенсилі: стрілка-компас (main.ts) малюється лише поза ним і не перекриває його. */
export const DIVER_STENCIL = 1;
const markStencil = <M extends THREE.Material>(m: M): M => {
  m.stencilWrite = true;
  m.stencilRef = DIVER_STENCIL;
  m.stencilZPass = THREE.ReplaceStencilOp;
  return m;
};
const tmpN = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();

/**
 * Верхи на дельфіні (у системі тіла водолаза): де дельфін (`y`, `z`, нахил носом униз `pitch`),
 * наскільки водолаз піднімається над дном, щоб дельфін не черкав пісок, і поза — руки тримають спинний плавець.
 */
const RIDE = { y: -0.42, z: 1.0, pitch: 0.1, lift: 0.35, tilt: -0.04, armX: -0.5, armIn: 0.3, elbow: 0.1, legSpread: 0.12 };
/** Де вздовж курсу (м від водолаза) лежить тіло дельфіна: від хвоста до носа. */
const RIDE_BODY = [-0.4, 0.2, 0.8, 1.4, 2.0, 2.5];
/** На скільки секунд уперед дивимось на дно, поки дельфін везе: на швидкості схил треба бачити заздалегідь. */
const RIDE_LOOK = 0.45;
/** Мінімум від дна (чи каменя) до центру водолаза верхи — тоді черево дельфіна не черкає рельєф. */
const RIDE_CLEAR = 1.0;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Сумка для сміття: модель на кожні 3 рівні «Мішка». Низ, горловина й радіус — див. build_bags() у blender/build_models.py. */
const BAGS = [
  { model: 'bag_1', bottom: -0.4, top: -0.07, r: 0.14 },
  { model: 'bag_2', bottom: -0.55, top: -0.1, r: 0.2 },
  { model: 'bag_3', bottom: -0.68, top: -0.12, r: 0.26 },
];
const BAG_TIER_LEVELS = 3;
/** Сумку збільшено, щоб її було видно з камери (разом із нею росте й купка сміття всередині). */
const BAG_SIZE = 1.35;

interface Limb {
  upper: THREE.Group;
  lower: THREE.Group;
}

/** Водолаз: плаває в площині XZ, сам тримає висоту над дном. */
export class Diver {
  readonly group = new THREE.Group();
  readonly pos = this.group.position;
  readonly vel = new THREE.Vector3();
  private readonly body = new THREE.Group();
  /** [ліва, права] */
  private readonly arms: Limb[] = [];
  private readonly legs: Limb[] = [];
  private readonly bag = new THREE.Group();
  private readonly bagMesh: THREE.Mesh;
  /** Свій матеріал у сумки: коли мішок повний, вона світиться жовтим. */
  private readonly bagMat: THREE.MeshLambertMaterial;
  private readonly fill: THREE.Mesh;
  private readonly ring = new GroundRing(64, 0x7ff0ff, 0.35);
  private readonly shadow: THREE.Mesh;
  private readonly shadowMat: THREE.MeshBasicMaterial;
  private yaw = 0;
  private slope = 0;
  private t = 0;
  private kickPhase = 0;
  private strokePhase = 0;
  private bagLevel = -1;
  private bagTier = 0;
  private bagFill = 0;
  private fillShown = 0;
  private bagPop = 0;
  /** Підстрибує, коли в мішок падає новий предмет. */
  private bagBump = 0;
  private bagTrail = 0;
  private bagRoll = 0;
  /** Згладжена швидкість повороту, рад/с: від неї нахил у віраж і вигин тіла. */
  private turnRate = 0;
  /** 0…1 — наскільки водолаз у позі «верхи на дельфіні». */
  private ride = 0;
  /** Точка на тілі водолаза, де під ним пливе дельфін. */
  private readonly seat = new THREE.Object3D();

  constructor(scene: THREE.Scene) {
    // Модель з Blender лежить уздовж +z (пливе «обличчям уперед»); руки, ноги й ласти — окремо, з початком у суглобі
    const mat = markStencil(modelMaterial());
    const part = (name: string, parent: THREE.Object3D, x: number, y: number, z: number) => {
      const g = new THREE.Group();
      g.position.set(x, y, z);
      g.add(new THREE.Mesh(model(name), mat));
      parent.add(g);
      return g;
    };
    this.body.add(new THREE.Mesh(model('diver_body'), mat));
    for (const s of [-1, 1]) {
      const k = s < 0 ? 'l' : 'r';
      const upper = part(`diver_uarm_${k}`, this.body, s * 0.19, 0, 0.36);
      upper.rotation.order = 'YXZ'; // спершу опустити руку, потім розвести в бік
      this.arms.push({ upper, lower: part(`diver_farm_${k}`, upper, s * 0.1, -0.12, 0.24) });
      const leg = part(`diver_leg_${k}`, this.body, s * 0.1, -0.02, -0.38);
      this.legs.push({ upper: leg, lower: part('diver_fin', leg, s * 0.02, 0, -0.66) });
    }

    // Сумка на правому стегні, всередині видно купку зібраного сміття
    this.bagMat = markStencil(modelMaterial());
    this.bagMesh = new THREE.Mesh(model(BAGS[0].model), this.bagMat);
    this.fill = new THREE.Mesh(model('bag_fill'), mat);
    this.fill.visible = false;
    this.bag.position.set(0.27, -0.1, -0.2);
    this.bag.add(this.bagMesh, this.fill);
    this.body.add(this.bag);
    this.seat.position.set(0, RIDE.y, RIDE.z);
    this.seat.rotation.x = RIDE.pitch;
    this.body.add(this.seat);

    this.group.add(this.body);
    scene.add(this.group);

    // Кільце на дні показує радіус сітки
    scene.add(this.ring.mesh);

    // М'яка тінь на дні: одразу видно, що водолаз пливе над самим дном, а не в товщі води
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.75)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    this.shadowMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      map: new THREE.CanvasTexture(c),
      transparent: true,
      depthWrite: false,
      fog: false, // туман перефарбував би чорне в колір води — тінь зникла б
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    // Витягнута вздовж тіла (з ластами ~2 м) і трохи ширша — щоб виглядала з-під водолаза
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 2.5).rotateX(-Math.PI / 2), this.shadowMat);
    this.shadow.renderOrder = -1;
    scene.add(this.shadow);
  }

  /** Тінь лягає на дно під водолазом і повторює нахил рельєфу. */
  private placeShadow(): void {
    const { x, z } = this.pos;
    const floor = floorAt(x, z);
    const e = 0.6;
    const hx = (floorAt(x + e, z) - floorAt(x - e, z)) / (2 * e);
    const hz = (floorAt(x, z + e) - floorAt(x, z - e)) / (2 * e);
    this.shadow.position.set(x, floor + 0.04, z);
    this.shadow.quaternion.setFromUnitVectors(UP, tmpN.set(-hx, 1, -hz).normalize()).multiply(tmpQ.setFromAxisAngle(UP, this.yaw));
    const h = this.pos.y - floor;
    this.shadowMat.opacity = 0.5 * clamp(1.6 - 0.4 * h, 0.35, 1);
    this.shadow.scale.setScalar(1 + 0.12 * h);
  }

  /** Точка біля регулятора — звідси виходять бульбашки. */
  mouth(out: THREE.Vector3): THREE.Vector3 {
    this.body.updateWorldMatrix(true, false);
    return this.body.localToWorld(out.set(0, 0.05, 0.85));
  }

  /** Де має бути дельфін, поки водолаз тримається в нього на спині (світові позиція й поворот). */
  seatOf(pos: THREE.Vector3, quat: THREE.Quaternion): void {
    this.seat.getWorldPosition(pos);
    this.seat.getWorldQuaternion(quat);
  }

  place(x: number, z: number): void {
    const floor = heightAt(x, z);
    this.pos.set(x, Math.max(Math.min(floor + WORLD.hover, WORLD.surfaceY), floor + 0.5), z);
    this.vel.set(0, 0, 0);
  }

  /** Поштовх (медуза відкидає водолаза). */
  push(x: number, z: number): void {
    this.vel.x += x;
    this.vel.z += z;
  }

  /** Рівень покращення «Мішок» і заповненість (0…1) — від них залежить вигляд сумки. */
  setBag(level: number, fill: number): void {
    if (level !== this.bagLevel) {
      const tier = Math.min(BAGS.length - 1, Math.floor(level / BAG_TIER_LEVELS));
      this.bagMesh.geometry = model(BAGS[tier].model);
      if (this.bagLevel >= 0) this.bagPop = 1;
      this.bagLevel = level;
      this.bagTier = tier;
    }
    const f = clamp(fill, 0, 1);
    if (f > this.bagFill + 1e-3) this.bagBump = 1;
    this.bagFill = f;
  }

  /** Куди летить підібране сміття: всередину сумки на поясі. */
  bagPos(out: THREE.Vector3): THREE.Vector3 {
    const tier = BAGS[this.bagTier];
    this.bag.updateWorldMatrix(true, false);
    return this.bag.localToWorld(out.set(0, (tier.bottom + tier.top) / 2, 0));
  }

  /**
   * `move` — бажаний напрям у світі (x, z), довжина ≤ 1. `tow` — точка, до якої пливемо автоматично (дельфін або клік по сміттю)
   * зі швидкістю `autoSpeed`. `riding` — тримаємось за дельфіна.
   */
  update(
    dt: number,
    move: { x: number; z: number },
    speed: number,
    magnet: number,
    tow: THREE.Vector3 | null = null,
    autoSpeed = DOLPHIN.towSpeed,
    riding = false,
  ): void {
    this.t += dt;
    this.ride += ((riding ? 1 : 0) - this.ride) * (1 - Math.exp(-dt * 6));
    const r = this.ride;
    let tx = move.x * speed;
    let tz = move.z * speed;
    // Інерція у воді: розганяється швидко (керування слухняне), а гальмує м'якше — ковзає
    let k = 1 - Math.exp(-dt * (Math.hypot(move.x, move.z) > 0.05 ? 7 : 4));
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
    let ty = Math.max(Math.min(floor + WORLD.hover + RIDE.lift * r, WORLD.surfaceY), floor + 0.5);
    // Каміння перепливає згори (вбік не пускає main.ts). Дивимось і трохи вперед — підніматись починаємо заздалегідь.
    const ax = this.pos.x + this.vel.x * 0.25;
    const az = this.pos.z + this.vel.z * 0.25;
    const rock = Math.max(rockTop(this.pos.x, this.pos.z, BODY.r), rockTop(ax, az, BODY.r)) + ROCK_CLEAR;
    let climb = rock > ty;
    if (climb) ty = Math.max(ty, Math.min(rock, WORLD.surfaceY));
    // Верхи: дельфін довгий і далеко попереду водолаза — дно й каміння дивимось під усім його тілом і ще попереду по курсу
    let bodyFloor = -Infinity;
    if (r > 0.01) {
      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      const groundAt = (s: number) => {
        const x = this.pos.x + fx * s;
        const z = this.pos.z + fz * s;
        return Math.max(heightAt(x, z), rockTop(x, z, 0.3));
      };
      for (const s of RIDE_BODY) bodyFloor = Math.max(bodyFloor, groundAt(s));
      const reach = Math.hypot(this.vel.x, this.vel.z) * RIDE_LOOK;
      let ahead = bodyFloor;
      for (let i = 1; i <= 4; i++) ahead = Math.max(ahead, groundAt(RIDE_BODY[RIDE_BODY.length - 1] + (reach * i) / 4));
      const need = Math.min(ahead + RIDE_CLEAR * r, WORLD.surfaceY);
      if (need > ty) {
        ty = need;
        climb = true;
      }
    }
    const y0 = this.pos.y;
    this.pos.y += (ty - this.pos.y) * (1 - Math.exp(-dt * (climb ? (r > 0.01 ? 10 : 7) : 4)));
    // Страховка: навіть якщо не встигли піднятись плавно — дельфін не входить у рельєф
    if (r > 0.5) this.pos.y = Math.max(this.pos.y, Math.min(bodyFloor + RIDE_CLEAR * 0.85, WORLD.surfaceY));

    const sp = Math.hypot(this.vel.x, this.vel.z);
    let turn = 0;
    if (sp > 0.3) {
      const target = Math.atan2(this.vel.x, this.vel.z);
      turn = wrapAngle(target - this.yaw) * (1 - Math.exp(-dt * 9));
      this.yaw += turn;
    }
    this.group.rotation.y = this.yaw;
    this.turnRate += (clamp(turn / Math.max(dt, 1e-3), -6, 6) * (1 - r) - this.turnRate) * (1 - Math.exp(-dt * 6));
    // Вигин на повороті: голова веде в бік повороту, ноги з ластами відстають назовні, тіло лягає у віраж
    const bendT = clamp(this.turnRate / 6, -1, 1);

    // Нахил уздовж схилу: пливе вниз — голова опущена, вгору — піднята. Видно, що він тримається дна.
    const vy = (this.pos.y - y0) / Math.max(dt, 1e-3);
    const slope = sp > 0.5 ? clamp(Math.atan2(-vy, sp), -0.5, 0.5) : 0;
    this.slope += (slope - this.slope) * (1 - Math.exp(-dt * 4));

    const kick = Math.min(1, sp / speed);
    this.body.position.y = Math.sin(this.t * 2) * 0.07 * (1 - 0.7 * r);
    this.body.rotation.z = Math.sin(this.t * 1.3) * 0.05 - bendT * 0.35;
    this.body.rotation.y = bendT * 0.18;
    this.body.rotation.x = lerp(0.12 - kick * 0.12, RIDE.tilt, r) + this.slope;

    // Ноги: поперемінний кроль від стегна, ласти запізнюються — «хлист».
    // Фазу накопичуємо, а не рахуємо як t·частота: інакше зміна швидкості смикає ласти.
    // На дельфіні ноги не гребуть — лише тріпочуть у потоці
    this.kickPhase += dt * lerp(2.6 + 4.4 * kick, 5, r);
    const legA = lerp(0.06 + 0.2 * kick, 0.05, r);
    const finA = lerp(0.1 + 0.3 * kick, 0.14, r);
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      this.legs[i].upper.rotation.x = s * legA * Math.sin(this.kickPhase);
      this.legs[i].upper.rotation.y = s * RIDE.legSpread * r + bendT * 0.38;
      this.legs[i].lower.rotation.x = s * finA * Math.sin(this.kickPhase - 1);
      this.legs[i].lower.rotation.y = bendT * 0.3;
    }

    // Руки: брас — розвести в боки й назад, зігнути лікті, підтягнути й витягнути вперед; на місці — ледве гребуть
    this.strokePhase += dt * (1.6 + 2.6 * kick);
    const a = this.strokePhase;
    const amp = 0.25 + 0.75 * kick;
    const sweep = 0.5 - 0.5 * Math.cos(a);
    const bend = 0.5 - 0.5 * Math.cos(a - 0.8);
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      const arm = this.arms[i];
      // Верхи: обидві руки тягнуться вперед до плавця, ледь здригаються від потоку
      const jig = Math.sin(this.t * 9 + i * 2) * 0.03;
      arm.upper.rotation.y = lerp(s * amp * 1.25 * sweep, -s * RIDE.armIn, r);
      arm.upper.rotation.x = lerp(amp * 0.35 * Math.sin(a), RIDE.armX + jig, r);
      arm.lower.rotation.y = lerp(-s * amp * 1.2 * bend, 0, r);
      arm.lower.rotation.x = lerp(amp * 0.3 * bend, RIDE.elbow, r);
    }

    // Сумка: росте з рівнем, на швидкості волочиться позаду, на поворотах відхиляється
    const tier = BAGS[this.bagTier];
    this.bagPop = Math.max(0, this.bagPop - dt * 2.5);
    this.bagBump = Math.max(0, this.bagBump - dt * 4);
    // Сумка помітна: більша, ніж була, роздувається з уловом і підстрибує на кожен предмет
    const grow = BAG_SIZE * (1 + 0.1 * (Math.max(0, this.bagLevel) - this.bagTier * BAG_TIER_LEVELS)) * (1 + 0.22 * this.fillShown);
    this.bag.scale.setScalar(grow * (1 + 0.3 * Math.sin(this.bagPop * Math.PI) + 0.18 * Math.sin(this.bagBump * Math.PI)));
    // Повна — світиться жовтим і пульсує: видно одразу, що пора до кошика
    const full = this.bagFill >= 0.999;
    this.bagMat.emissive.setRGB(1, 0.72, 0.15).multiplyScalar(full ? 0.35 + 0.25 * Math.sin(this.t * 7) : 0);
    this.bagTrail += (Math.min(1, sp / 6) * 0.85 - this.bagTrail) * (1 - Math.exp(-dt * 2.5));
    this.bagRoll += (clamp((-turn / Math.max(dt, 1e-3)) * 0.12, -0.4, 0.4) - this.bagRoll) * (1 - Math.exp(-dt * 3));
    this.bag.rotation.x = this.bagTrail + Math.sin(this.t * 1.7) * 0.06;
    this.bag.rotation.z = 0.22 + this.bagRoll + Math.sin(this.t * 1.2 + 1) * 0.05;
    this.fillShown += (this.bagFill - this.fillShown) * (1 - Math.exp(-dt * 5));
    const f = this.fillShown;
    this.fill.visible = f > 0.02;
    const w = tier.r * 2 * 0.82 * (0.45 + 0.55 * Math.sqrt(f));
    this.fill.scale.set(w, Math.max(0.001, (tier.top - tier.bottom) * 0.85 * f), w);
    this.fill.position.y = tier.bottom + 0.015;

    this.placeShadow();

    this.ring.mesh.visible = magnet > 0;
    if (magnet > 0) {
      this.ring.place(this.pos.x, this.pos.z, magnet * 0.93, magnet);
    }
  }
}
