import * as THREE from 'three';
import { NETS, type NetDef } from './config';
import { heightAt } from './world';
import { model } from './assets';
import { modelMaterial } from './water';

/** Як виглядає кожна тварина в сітці. Кит — фінал западини: сітка втричі більша, різати довше. */
interface Look {
  model: string;
  mat: THREE.Material;
  scale: number;
  /** Висота тварини над дном, м. */
  y: number;
  /** Масштаб сітки. */
  net: number;
  /** Звідки можна різати (м від центру) і скільки секунд. */
  cut: number;
  time: number;
  /** Наскільки сильно смикається. */
  shake: number;
}

interface NetObj {
  def: NetDef;
  look: Look;
  group: THREE.Group;
  animal: THREE.Mesh;
  marker: THREE.Sprite;
  floorY: number;
  progress: number;
  rescued: boolean;
}

export interface NetResult {
  /** Індекс сітки, яку зараз ріжуть, або −1. */
  cutting: number;
  progress: number;
  /** Індекс щойно звільненої сітки, або −1. */
  freed: number;
}

/** Сітки-примари із заплутаними тваринами. Підплив і зачекай — сітку розрізано. */
export class Nets {
  private readonly nets: NetObj[] = [];
  private readonly res: NetResult = { cutting: -1, progress: 0, freed: -1 };
  private t = 0;

  constructor(scene: THREE.Scene) {
    const netMat = modelMaterial({ caustics: true }, { side: THREE.DoubleSide });
    const turtleMat = modelMaterial({ caustics: true, swim: 'flap', amp: 0.25, freq: 6, len: 0.5, x0: 0.4 });
    const dolphinMat = modelMaterial({ caustics: true, swim: 'body', amp: 0.2, freq: 7, len: 1.35 });
    const sealMat = modelMaterial({ caustics: true, swim: 'body', amp: 0.18, freq: 6, len: 0.9 });
    const whaleMat = modelMaterial({ caustics: true, swim: 'body', amp: 0.35, freq: 2.2, len: 5 });
    const small = { y: 1.2, net: 1, cut: 3.2, time: 2, shake: 1 };
    const LOOK: Record<NetDef['animal'], Look> = {
      turtle: { model: 'turtle', mat: turtleMat, scale: 1, ...small },
      dolphin: { model: 'dolphin', mat: dolphinMat, scale: 0.9, ...small },
      seal: { model: 'seal', mat: sealMat, scale: 1, ...small },
      whale: { model: 'whale', mat: whaleMat, scale: 0.8, y: 3.4, net: 3.2, cut: 7, time: 6, shake: 0.3 },
    };
    const markerMat = new THREE.SpriteMaterial({ map: markerTexture(), fog: false, depthTest: false, transparent: true });

    NETS.forEach((def, i) => {
      const floorY = heightAt(def.x, def.z);
      const group = new THREE.Group();
      group.position.set(def.x, floorY - 0.1, def.z);
      group.rotation.y = Math.PI + (i % 2 ? 0.3 : -0.3);
      const net = new THREE.Mesh(model('ghost_net'), netMat);
      const look = LOOK[def.animal];
      net.scale.setScalar(look.net);
      const animal = new THREE.Mesh(model(look.model), look.mat);
      animal.position.set(0, look.y, 0.45 * look.net);
      animal.rotation.order = 'YXZ';
      animal.scale.setScalar(look.scale);
      const marker = new THREE.Sprite(markerMat.clone());
      marker.position.set(0, 3.1 + 1.2 * look.net, 0);
      marker.scale.setScalar(1.5);
      marker.renderOrder = 5;
      group.add(net, animal, marker);
      scene.add(group);
      this.nets.push({ def, look, group, animal, marker, floorY, progress: 0, rescued: false });
    });
  }

  setRescued(i: number): void {
    const n = this.nets[i];
    n.rescued = true;
    n.group.visible = false;
  }

  animalWorldPos(i: number, out: THREE.Vector3): THREE.Vector3 {
    return this.nets[i].animal.getWorldPosition(out);
  }

  update(dt: number, diver: THREE.Vector3, cam: THREE.Vector3, active: boolean): NetResult {
    this.t += dt;
    const r = this.res;
    r.cutting = -1;
    r.freed = -1;
    this.nets.forEach((n, i) => {
      if (n.rescued) return;
      // Тварина смикається, намагаючись вирватись
      const sh = n.look.shake;
      n.animal.rotation.set(Math.sin(this.t * 5 + i) * 0.15 * sh, Math.PI / 2 + Math.sin(this.t * 3 + i) * 0.25 * sh, Math.sin(this.t * 7) * 0.3 * sh);
      n.group.rotation.x = Math.sin(this.t * 0.8 + i) * 0.04;

      const dist = Math.hypot(cam.x - n.def.x, cam.z - n.def.z);
      const fade = Math.min(smooth(6, 10, dist), 1 - smooth(55, 70, dist));
      (n.marker.material as THREE.SpriteMaterial).opacity = fade * (0.75 + 0.25 * Math.sin(this.t * 4));
      n.marker.position.y = 3.1 + 1.2 * n.look.net + Math.sin(this.t * 2 + i) * 0.2;

      const near =
        active && Math.hypot(diver.x - n.def.x, diver.z - n.def.z) < n.look.cut && Math.abs(diver.y - (n.floorY + 1.4)) < 3;
      if (near) {
        n.progress = Math.min(1, n.progress + dt / n.look.time);
        r.cutting = i;
        r.progress = n.progress;
        if (n.progress >= 1) {
          r.freed = i;
          r.cutting = -1;
        }
      } else {
        n.progress = Math.max(0, n.progress - dt * 0.5);
      }
    });
    return r;
  }
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function markerTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(255,140,40,0.95)';
  g.beginPath();
  g.arc(32, 32, 28, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = '#fff';
  g.lineWidth = 4;
  g.stroke();
  g.fillStyle = '#fff';
  g.font = 'bold 40px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('!', 32, 35);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
