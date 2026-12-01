import * as THREE from 'three';
import { WORLD, BAND_LEN, REGION } from './config';
import { heightAt } from './world';
import { model } from './assets';
import { patchMaterial } from './water';
import { CulledMesh } from './cull';
import { clearOfRocks, footprint, rockTop } from './rocks';

interface Jelly {
  hx: number;
  hz: number;
  r: number;
  y: number;
  ph: number;
  band: number;
  /** Зникає, коли чистота поясу перевищить поріг. */
  threshold: number;
  vis: number;
  pos: THREE.Vector3;
}

export interface Sting {
  hit: boolean;
  dx: number;
  dz: number;
}

/** Медузи-перешкоди: жалять (мінус кисень) і зникають з очищенням води. */
export class Jellies {
  private readonly list: Jelly[] = [];
  private readonly mesh: THREE.InstancedMesh;
  private readonly d = new THREE.Object3D();
  private readonly sting: Sting = { hit: false, dx: 0, dz: 0 };
  private cooldown = 0;
  private t = 0;
  /** Для каміння: радіус дзвона і на скільки центр має бути вище за верх каменя, щоб щупальця не зачіпали. */
  private readonly rockR: number;
  private readonly below: number;

  constructor(scene: THREE.Scene, rand: () => number) {
    REGION.jellies.forEach((n, band) => {
      for (let i = 0; i < n; i++) {
        const hx = (rand() * 2 - 1) * (WORLD.halfWidth - 10);
        const hz = band * BAND_LEN + 5 + rand() * (BAND_LEN - 10);
        this.list.push({
          hx,
          hz,
          r: 1.5 + rand() * 2.5,
          y: 1 + rand() * 1.6,
          ph: rand() * 6.28,
          band,
          threshold: 0.35 + rand() * 0.5,
          vis: 0,
          pos: new THREE.Vector3(hx, heightAt(hx, hz) + 2, hz),
        });
      }
    });
    const mat = patchMaterial(
      new THREE.MeshLambertMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.72,
        emissive: 0xff4fa8,
        emissiveIntensity: 0.3,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      { swim: 'jelly', amp: 0.12 },
    );
    const geo = model('jelly');
    if (!geo.boundingBox) geo.computeBoundingBox();
    this.rockR = footprint(geo);
    // Щупальця на піку пульсації видовжуються на 12% (див. scale в update)
    this.below = -geo.boundingBox!.min.y * 1.12 + 0.1;
    this.mesh = new CulledMesh(geo, mat, this.list.length);
    scene.add(this.mesh);
  }

  /** `canSting` — водолаз у грі (не на базі, не непритомний). */
  update(dt: number, bands: number[], diver: THREE.Vector3, canSting: boolean): Sting {
    this.t += dt;
    this.cooldown = Math.max(0, this.cooldown - dt);
    const s = this.sting;
    s.hit = false;
    const d = this.d;
    this.list.forEach((j, i) => {
      const on = bands[j.band] < j.threshold;
      j.vis += ((on ? 1 : 0) - j.vis) * Math.min(1, dt * 0.8);
      const a = this.t * 0.15 + j.ph;
      let x = j.hx + Math.cos(a) * j.r;
      let z = j.hz + Math.sin(a) * j.r;
      // Камінь перепливає згори разом зі щупальцями; якщо він сягає майже поверхні — оминає збоку
      const top = WORLD.surfaceY - 0.4;
      let rock = rockTop(x, z, this.rockR) + this.below;
      if (rock > top) {
        [x, z] = clearOfRocks(x, z, this.rockR, top - this.below, top);
        rock = rockTop(x, z, this.rockR) + this.below;
      }
      const pulse = Math.sin(this.t * 2.6 + j.ph);
      j.pos.set(x, Math.max(heightAt(x, z) + j.y, rock) + pulse * 0.15, z);

      if (canSting && this.cooldown <= 0 && j.vis > 0.5) {
        const dx = diver.x - j.pos.x;
        const dz = diver.z - j.pos.z;
        const h = Math.hypot(dx, dz);
        if (h < 1.1 && Math.abs(diver.y - j.pos.y) < 1.5) {
          s.hit = true;
          s.dx = h > 1e-3 ? dx / h : 1;
          s.dz = h > 1e-3 ? dz / h : 0;
          this.cooldown = 1.5;
        }
      }

      const sc = j.vis < 0.01 ? 0 : j.vis;
      d.position.copy(j.pos);
      d.rotation.set(Math.sin(this.t * 0.7 + j.ph) * 0.15, a, 0);
      d.scale.set(sc * (1 - pulse * 0.08), sc * (1 + pulse * 0.12), sc * (1 - pulse * 0.08));
      d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
    return s;
  }
}
