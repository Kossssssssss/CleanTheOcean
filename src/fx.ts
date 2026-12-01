import * as THREE from 'three';

// Ефекти «життя повертається»: іскри на місці підібраного сміття й над коралом, що ожив,
// і хвиля, що розходиться від водолаза на віхах чистоти зони.

const MAX = 400;
/** Скільки триває хвиля, с, і до якого радіуса доходить, м. */
const WAVE_TIME = 2.6;
const WAVE_R = 50;

const SPARK_VERT = /* glsl */ `
attribute float aAlpha;
attribute float aSize;
attribute vec3 aColor;
uniform float uScale;
varying float vA;
varying vec3 vC;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float dist = max(-mv.z, 0.1);
  vA = aAlpha * (1.0 - smoothstep(20.0, 40.0, dist));
  vC = aColor;
  gl_PointSize = uScale * aSize / dist;
  gl_Position = projectionMatrix * mv;
}`;

const SPARK_FRAG = /* glsl */ `
varying float vA;
varying vec3 vC;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float r = length(p);
  float core = smoothstep(0.5, 0.0, r);
  float rays = max(smoothstep(0.08, 0.0, abs(p.x)), smoothstep(0.08, 0.0, abs(p.y))) * smoothstep(0.5, 0.05, r);
  float a = (core * core * core + rays * 0.7) * vA;
  if (a < 0.01) discard;
  gl_FragColor = vec4(vC * a, a);
}`;

// Оболонка хвилі світиться лише краєм — на екрані це кільце, що розбігається; туман гасить далеку частину
const WAVE_VERT = /* glsl */ `
varying vec3 vN;
varying vec3 vV;
varying float vDepth;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const WAVE_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uAlpha;
uniform float uFog;
varying vec3 vN;
varying vec3 vV;
varying float vDepth;
void main() {
  float rim = 1.0 - abs(dot(normalize(vN), normalize(vV)));
  float a = pow(rim, 3.0) * uAlpha * exp(-uFog * uFog * vDepth * vDepth * 0.5);
  if (a < 0.003) discard;
  gl_FragColor = vec4(uColor * a, a);
}`;

const SPARK_GOLD = new THREE.Color(0xfff1c2);

export class Fx {
  private readonly pos = new Float32Array(MAX * 3);
  private readonly vel = new Float32Array(MAX * 3);
  private readonly life = new Float32Array(MAX);
  private readonly span = new Float32Array(MAX);
  private readonly alpha = new Float32Array(MAX);
  private readonly size = new Float32Array(MAX);
  private readonly base = new Float32Array(MAX);
  private readonly color = new Float32Array(MAX * 3);
  private readonly geo = new THREE.BufferGeometry();
  private readonly mat: THREE.ShaderMaterial;
  private next = 0;
  private alive = 0;
  private t = 0;
  private readonly waves: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial; t: number }[] = [];
  private readonly rgb = { r: 0, g: 0, b: 0 };

  constructor(scene: THREE.Scene) {
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(this.color, 3));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: SPARK_VERT,
      fragmentShader: SPARK_FRAG,
      uniforms: { uScale: { value: 400 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(this.geo, this.mat);
    points.frustumCulled = false;
    scene.add(points);

    const sphere = new THREE.SphereGeometry(1, 48, 24);
    for (let i = 0; i < 3; i++) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: WAVE_VERT,
        fragmentShader: WAVE_FRAG,
        uniforms: { uColor: { value: new THREE.Color(0.55, 0.95, 1) }, uAlpha: { value: 0 }, uFog: { value: 0.03 } },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(sphere, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.waves.push({ mesh, mat, t: -1 });
    }
  }

  /** Розмір іскри в пікселях на відстані 1 м. */
  setViewport(heightPx: number, fovDeg: number): void {
    this.mat.uniforms.uScale.value = (0.55 * heightPx) / (2 * Math.tan((fovDeg * Math.PI) / 360));
  }

  /** Кілька іскор, що спалахують і повільно здіймаються. */
  sparkle(at: THREE.Vector3, count = 10, color: THREE.Color = SPARK_GOLD, spread = 0.5): void {
    color.getRGB(this.rgb, THREE.SRGBColorSpace);
    // Колір корала — трохи висвітлюємо, щоб іскра світилась, а не була темною цяткою
    const lift = (v: number) => 0.45 + 0.55 * v;
    for (let k = 0; k < count; k++) {
      const i = this.next;
      this.next = (this.next + 1) % MAX;
      const o = i * 3;
      this.pos[o] = at.x + (Math.random() - 0.5) * spread;
      this.pos[o + 1] = at.y + 0.15 + Math.random() * spread * 0.6;
      this.pos[o + 2] = at.z + (Math.random() - 0.5) * spread;
      const a = Math.random() * Math.PI * 2;
      const h = 0.3 + Math.random() * 0.7;
      this.vel[o] = Math.cos(a) * h;
      this.vel[o + 1] = 0.6 + Math.random() * 0.9;
      this.vel[o + 2] = Math.sin(a) * h;
      this.span[i] = this.life[i] = 0.8 + Math.random() * 0.7;
      this.base[i] = 0.35 + Math.random() * 0.35;
      this.color[o] = lift(this.rgb.r);
      this.color[o + 1] = lift(this.rgb.g);
      this.color[o + 2] = lift(this.rgb.b);
    }
    this.alive = MAX;
  }

  /** Хвиля від точки: кільце світла розбігається на всю зону. */
  wave(at: THREE.Vector3): void {
    const w = this.waves.find((x) => x.t < 0) ?? this.waves.reduce((a, b) => (a.t > b.t ? a : b));
    w.t = 0;
    w.mesh.position.copy(at);
    w.mesh.visible = true;
  }

  update(dt: number, fogDensity: number): void {
    this.t += dt;
    for (const w of this.waves) {
      if (w.t < 0) continue;
      w.t += dt;
      const p = w.t / WAVE_TIME;
      if (p >= 1) {
        w.t = -1;
        w.mesh.visible = false;
        continue;
      }
      w.mesh.scale.setScalar(1.5 + WAVE_R * (1 - Math.pow(1 - p, 3)));
      w.mat.uniforms.uAlpha.value = 0.9 * Math.pow(1 - p, 1.5);
      w.mat.uniforms.uFog.value = fogDensity;
    }

    if (!this.alive) return;
    let any = 0;
    const damp = Math.exp(-dt * 1.8);
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) {
        if (this.alpha[i] !== 0) this.alpha[i] = this.size[i] = 0;
        continue;
      }
      any++;
      this.life[i] -= dt;
      const o = i * 3;
      this.vel[o] *= damp;
      this.vel[o + 2] *= damp;
      this.vel[o + 1] = this.vel[o + 1] * damp + dt * 0.4;
      this.pos[o] += this.vel[o] * dt;
      this.pos[o + 1] += this.vel[o + 1] * dt;
      this.pos[o + 2] += this.vel[o + 2] * dt;
      const k = 1 - Math.max(0, this.life[i]) / this.span[i];
      const twinkle = 0.65 + 0.35 * Math.sin(this.t * 18 + i * 1.7);
      this.alpha[i] = Math.pow(Math.sin(Math.PI * k), 0.6) * twinkle;
      this.size[i] = this.base[i] * (1 - 0.4 * k);
    }
    this.alive = any;
    for (const name of ['position', 'aAlpha', 'aSize', 'aColor']) this.geo.attributes[name].needsUpdate = true;
  }
}
