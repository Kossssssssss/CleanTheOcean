import * as THREE from 'three';

const VERT = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
uniform float uScale;
varying float vA;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vA = aAlpha;
  gl_PointSize = aSize * uScale / max(-mv.z, 0.1);
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
varying float vA;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float r = length(p) * 2.0;
  if (r > 1.0) discard;
  float rim = smoothstep(0.6, 0.95, r) * smoothstep(1.0, 0.92, r);
  float hl = smoothstep(0.3, 0.0, length(p - vec2(-0.15, -0.18)));
  float a = (rim * 0.8 + hl * 0.9 + 0.08) * vA;
  gl_FragColor = vec4(vec3(0.85, 0.97, 1.0), a);
}`;

/** Бульбашки: видих водолаза, підібране сміття, розрізані сітки. */
export class Bubbles {
  private readonly n: number;
  private readonly pos: Float32Array;
  private readonly size: Float32Array;
  private readonly alpha: Float32Array;
  private readonly vel: Float32Array;
  private readonly life: Float32Array;
  private readonly geo = new THREE.BufferGeometry();
  private readonly mat: THREE.ShaderMaterial;
  private next = 0;
  private t = 0;

  constructor(scene: THREE.Scene, max = 220) {
    this.n = max;
    this.pos = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.vel = new Float32Array(max);
    this.life = new Float32Array(max);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { uScale: { value: 800 } },
      transparent: true,
      depthWrite: false,
    });
    const pts = new THREE.Points(this.geo, this.mat);
    pts.frustumCulled = false;
    scene.add(pts);
  }

  setViewport(heightPx: number, fovDeg: number): void {
    this.mat.uniforms.uScale.value = heightPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
  }

  emit(at: THREE.Vector3, count: number, spread = 0.12, sizeMul = 1): void {
    for (let k = 0; k < count; k++) {
      const i = this.next;
      this.next = (this.next + 1) % this.n;
      this.pos[i * 3] = at.x + (Math.random() - 0.5) * spread;
      this.pos[i * 3 + 1] = at.y + (Math.random() - 0.5) * spread;
      this.pos[i * 3 + 2] = at.z + (Math.random() - 0.5) * spread;
      this.size[i] = (0.03 + Math.random() * 0.06) * sizeMul;
      this.vel[i] = 0.7 + Math.random() * 0.6;
      this.life[i] = 0.001;
    }
  }

  update(dt: number): void {
    this.t += dt;
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) {
        this.alpha[i] = 0;
        continue;
      }
      this.life[i] += dt;
      const iy = i * 3 + 1;
      // Більші бульбашки спливають швидше і хитаються
      this.pos[iy] += dt * (this.vel[i] + this.size[i] * 6);
      this.pos[i * 3] += Math.sin(this.t * 7 + i) * dt * 0.25;
      this.pos[i * 3 + 2] += Math.cos(this.t * 6 + i * 1.7) * dt * 0.25;
      this.size[i] += dt * 0.004;
      const top = this.pos[iy] > -0.15;
      this.alpha[i] = Math.min(1, this.life[i] * 6) * (top ? 0 : 1);
      if (top || this.life[i] > 12) this.life[i] = 0;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
  }
}
