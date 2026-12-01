// Западина: що глибше, то темніше; водолаз світить ліхтарем, поки є заряд.
import * as THREE from 'three';
import { REGION, clamp } from './config';

/** Темрява на глибині depth: 0 — день, 1 — світить лише ліхтар. У морях без REGION.dark — завжди 0. */
export function darknessAt(depth: number): number {
  const d = REGION.dark;
  if (!d) return 0;
  const t = clamp((depth - d.from) / (d.to - d.from), 0, 1);
  return t * t * (3 - 2 * t);
}

const BEAM_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vN;
varying vec3 vV;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

// Конус світла: яскравий біля ліхтаря, згасає вдалину й до країв (де дивимось на нього збоку)
const BEAM_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vV;
void main() {
  float along = pow(vUv.y, 1.5);
  float rim = abs(dot(normalize(vN), normalize(vV)));
  gl_FragColor = vec4(uColor, along * rim * rim * uOpacity);
}`;

export interface LampState {
  /** Точка, з якої світить ліхтар (голова водолаза). */
  head: THREE.Vector3;
  /** Куди дивиться камера (кут повороту) і як пливе водолаз — туди й світимо. */
  yaw: number;
  vel: THREE.Vector3;
  dark: number;
  on: boolean;
  /** Заряд 0…1: на останніх відсотках ліхтар блимає. */
  charge: number;
  range: number;
}

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);

/** Ліхтар водолаза: прожектор уперед, слабке світло навколо й видимий промінь у каламуті. */
export class Lamp {
  private readonly spot = new THREE.SpotLight(0xfff0d8, 0, 16, 0.52, 0.55, 0.8);
  private readonly aura = new THREE.PointLight(0x9fd8ff, 0, 7, 1);
  private readonly beam: THREE.Mesh;
  private readonly beamMat: THREE.ShaderMaterial;
  private readonly dir = new THREE.Vector3(0, 0, 1);
  private readonly want = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private level = 0;
  private flick = 1;
  private flickT = 0;

  constructor(scene: THREE.Scene) {
    // Обидва світла існують з першого кадру (інтенсивність 0): інакше шейдери перекомпілювались би посеред гри
    scene.add(this.spot, this.spot.target, this.aura);
    this.beamMat = new THREE.ShaderMaterial({
      vertexShader: BEAM_VERT,
      fragmentShader: BEAM_FRAG,
      uniforms: { uColor: { value: new THREE.Color(0xfff0d0) }, uOpacity: { value: 0 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    // Конус вершиною в початку координат, відкритий уздовж −y; довжина й ширина — масштабом
    const geo = new THREE.ConeGeometry(1, 1, 24, 1, true).translate(0, -0.5, 0);
    this.beam = new THREE.Mesh(geo, this.beamMat);
    this.beam.frustumCulled = false;
    this.beam.renderOrder = 4;
    scene.add(this.beam);
  }

  update(dt: number, s: LampState): void {
    // Плавно вмикається й вимикається
    this.level += ((s.on ? 1 : 0) - this.level) * (1 - Math.exp(-dt * 8));
    // Ледь живий — блимає
    this.flickT -= dt;
    if (this.flickT <= 0) {
      this.flickT = 0.05 + Math.random() * 0.12;
      this.flick = s.charge < 0.12 ? (Math.random() < 0.3 ? 0.15 : 0.7 + Math.random() * 0.3) : 1;
    }
    const k = this.level * this.flick;

    // Напрям: куди дивиться камера, трохи в бік руху, і вниз на дно
    const sp = Math.hypot(s.vel.x, s.vel.z);
    this.want.set(Math.sin(s.yaw), 0, Math.cos(s.yaw));
    if (sp > 0.5) this.want.addScaledVector(this.tmp.set(s.vel.x / sp, 0, s.vel.z / sp), 0.6);
    this.want.normalize();
    this.want.y = -0.5;
    this.want.normalize();
    this.dir.lerp(this.want, 1 - Math.exp(-dt * 6)).normalize();

    this.spot.position.copy(s.head);
    this.spot.target.position.copy(s.head).addScaledVector(this.dir, 6);
    this.spot.distance = s.range;
    this.spot.intensity = 26 * k * s.dark;
    // Навколо водолаза — завжди трохи світла, щоб і без ліхтаря було видно себе й дно під собою
    this.aura.position.copy(s.head).addScaledVector(UP, 1.4);
    this.aura.intensity = s.dark * (1.6 + 2.6 * k);

    this.beam.visible = k * s.dark > 0.01;
    if (this.beam.visible) {
      const len = s.range * 0.8;
      const rad = len * Math.tan(this.spot.angle * 0.75);
      this.beam.position.copy(s.head).addScaledVector(this.dir, 0.25);
      this.beam.quaternion.setFromUnitVectors(DOWN, this.dir);
      this.beam.scale.set(rad, len, rad);
      this.beamMat.uniforms.uOpacity.value = 0.22 * k * s.dark;
    }
  }
}
