// Підводна атмосфера: каустики на дні, градієнтний туман, поверхня знизу, анімація плавання.
import * as THREE from 'three';

export const WATER = {
  time: { value: 0 },
  caustic: { value: 0.6 },
};

let lowQuality = false;
export function setWaterQuality(low: boolean): void {
  lowQuality = low;
}

// ---------- туман із градієнтом: угорі світліше, внизу темніше ----------
// Підміняємо стандартні шматки шейдерів three, тож це діє на всі матеріали з туманом.
THREE.ShaderChunk.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogDir;
#endif`;
THREE.ShaderChunk.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogDir = transpose(mat3(viewMatrix)) * mvPosition.xyz;
#endif`;
THREE.ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogDir;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif`;
THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  float fogUp = normalize( vFogDir ).y;
  vec3 fogCol = fogColor * mix( 0.55, 1.45, smoothstep( -0.7, 0.9, fogUp ) );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogCol, fogFactor );
#endif`;

// ---------- каустики (межі комірок Вороного) ----------
// Рахувати Вороного в кожному пікселі дорого (десятки sin на піксель) — на телефонах це з'їдало більшість кадру.
// Тож відстань до межі комірок рахуємо один раз у безшовну текстуру, а в шейдері лише читаємо її двома шарами,
// що повільно пливуть у різні боки й трохи хвилюються. Зберігаємо саме відстань, а не готовий малюнок,
// тож лінії лишаються різкими навіть зблизька.
const C_CELLS = 8; // комірок на сторону текстури
const C_SIZE = 256;
const C_RANGE = 0.4; // яку відстань (у комірках) вміщує 0…255

function makeCausticTexture(): THREE.DataTexture {
  let seed = 0x2f6b1d;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const pts = Float32Array.from({ length: C_CELLS * C_CELLS * 2 }, () => 0.08 + 0.84 * rnd());
  const wrap = (v: number) => ((v % C_CELLS) + C_CELLS) % C_CELLS;
  const data = new Uint8Array(C_SIZE * C_SIZE);
  const k = C_CELLS / C_SIZE;
  for (let y = 0; y < C_SIZE; y++) {
    for (let x = 0; x < C_SIZE; x++) {
      const px = (x + 0.5) * k;
      const py = (y + 0.5) * k;
      const ix = Math.floor(px);
      const iy = Math.floor(py);
      let d1 = 8;
      let d2 = 8;
      for (let gy = -1; gy <= 1; gy++) {
        for (let gx = -1; gx <= 1; gx++) {
          const j = (wrap(iy + gy) * C_CELLS + wrap(ix + gx)) * 2;
          const d = Math.hypot(ix + gx + pts[j] - px, iy + gy + pts[j + 1] - py);
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) d2 = d;
        }
      }
      data[y * C_SIZE + x] = Math.min(255, Math.round(((d2 - d1) / C_RANGE) * 255));
    }
  }
  const tex = new THREE.DataTexture(data, C_SIZE, C_SIZE, THREE.RedFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
let causticTex: THREE.DataTexture | null = null;

const CAUSTICS_GLSL = /* glsl */ `
uniform sampler2D uCausticTex;
float cCells(vec2 p) {
  return texture2D(uCausticTex, p * ${(1 / C_CELLS).toFixed(4)}).r * ${C_RANGE.toFixed(2)};
}
float caustics(vec2 p, float t) {
  p += 0.35 * vec2(sin(p.y * 0.7 + t * 0.6), cos(p.x * 0.6 - t * 0.5));
  float a = 1.0 - smoothstep(0.0, 0.16, cCells(p * 0.45 + t * vec2(0.11, 0.07)));
#ifdef CAUSTIC_LQ
  return a * a;
#else
  float b = 1.0 - smoothstep(0.0, 0.16, cCells(p * 0.62 + 7.3 + t * vec2(-0.08, 0.13)));
  return a * a * 0.7 + b * b * 0.5 + a * b * 0.6;
#endif
}`;

export type Swim = 'fish' | 'body' | 'flap' | 'jelly' | 'sway';

export interface PatchOpts {
  caustics?: boolean;
  swim?: Swim;
  /** Амплітуда в одиницях моделі. */
  amp?: number;
  freq?: number;
  /** Половина довжини (або висота для sway). */
  len?: number;
  /** Для flap: з якої |x| починають рухатись крила/ласти. */
  x0?: number;
  /** Сила світіння граней з атрибутом glow (див. assets.ts): світні тварини й сміття видно в темряві. */
  glow?: number;
}

const SWIM_GLSL: Record<Swim, string> = {
  fish: `{
    float u = position.z / uSwLen;
    float w = clamp((0.3 - u) / 1.3, 0.0, 1.0);
    transformed.x += sin(uTime * uSwFreq + swPh * 5.0 - u * 3.0) * uSwAmp * (w * w - 0.06);
  }`,
  body: `{
    float u = position.z / uSwLen;
    float w = clamp((0.2 - u) / 1.2, 0.0, 1.0);
    transformed.y += sin(uTime * uSwFreq + swPh * 3.0 - u * 2.5) * uSwAmp * w * w;
  }`,
  flap: `{
    float w = max(abs(position.x) - uSwX0, 0.0) / uSwLen;
    transformed.y += sin(uTime * uSwFreq + swPh * 4.0 - position.z * 1.5) * uSwAmp * w * (1.0 + w);
  }`,
  jelly: `{
    float w = max(-position.y, 0.0);
    transformed.x += sin(uTime * 1.6 + swPh * 3.0 + position.y * 3.0) * uSwAmp * w;
    transformed.z += cos(uTime * 1.3 + swPh * 2.0 + position.y * 2.6) * uSwAmp * w;
  }`,
  sway: `{
    float h = max(position.y, 0.0) / uSwLen;
    float s = h * h;
    transformed.x += sin(uTime * uSwFreq + swPh + position.y * 0.8) * uSwAmp * s;
    transformed.z += cos(uTime * uSwFreq * 0.8 + swPh * 1.3) * uSwAmp * 0.6 * s;
  }`,
};

/** Додає каустики і/або анімацію плавання до Lambert-матеріалу. */
export function patchMaterial<T extends THREE.Material>(mat: T, o: PatchOpts): T {
  const key = JSON.stringify(o) + (lowQuality ? 'lq' : '');
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = WATER.time;
    sh.uniforms.uCaustic = WATER.caustic;
    if (o.caustics) sh.uniforms.uCausticTex = { value: (causticTex ??= makeCausticTexture()) };
    sh.uniforms.uSwAmp = { value: o.amp ?? 0.1 };
    sh.uniforms.uSwFreq = { value: o.freq ?? 8 };
    sh.uniforms.uSwLen = { value: o.len ?? 0.6 };
    sh.uniforms.uSwX0 = { value: o.x0 ?? 0 };
    if (o.glow) sh.uniforms.uGlow = { value: o.glow };
    if (lowQuality) sh.defines = { ...sh.defines, CAUSTIC_LQ: '' };

    let vs = sh.vertexShader;
    vs = vs.replace(
      '#include <common>',
      `#include <common>
      uniform float uTime;
      uniform float uSwAmp;
      uniform float uSwFreq;
      uniform float uSwLen;
      uniform float uSwX0;
      varying vec3 vCWorld;
      varying float vCUp;
      ${o.glow ? 'attribute float glow; varying float vGlow;' : ''}`,
    );
    if (o.glow) vs = vs.replace('#include <begin_vertex>', '#include <begin_vertex>\n vGlow = glow;');
    if (o.swim) {
      vs = vs.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float swPh = 0.0;
        #ifdef USE_INSTANCING
          swPh = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.23;
        #else
          swPh = modelMatrix[3].x * 0.37 + modelMatrix[3].z * 0.23;
        #endif
        ${SWIM_GLSL[o.swim]}`,
      );
    }
    vs = vs.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      vec4 cW = vec4(transformed, 1.0);
      vec4 cN = vec4(objectNormal, 0.0);
      #ifdef USE_INSTANCING
        cW = instanceMatrix * cW;
        cN = instanceMatrix * cN;
      #endif
      cW = modelMatrix * cW;
      vCWorld = cW.xyz;
      vCUp = normalize((modelMatrix * cN).xyz).y;`,
    );
    sh.vertexShader = vs;

    if (o.glow) {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uGlow;\nvarying float vGlow;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vGlow * uGlow;');
    }
    if (o.caustics) {
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uTime;
          uniform float uCaustic;
          varying vec3 vCWorld;
          varying float vCUp;
          ${CAUSTICS_GLSL}`,
        )
        .replace(
          '#include <opaque_fragment>',
          `float cDepth = exp(min(vCWorld.y, 0.0) / 16.0);
          float cLit = caustics(vCWorld.xz, uTime) * uCaustic * cDepth * clamp(vCUp * 0.9 + 0.1, 0.0, 1.0);
          outgoingLight += diffuseColor.rgb * cLit * vec3(0.85, 1.0, 0.95);
          #include <opaque_fragment>`,
        );
    }
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

/** Lambert із кольорами у вершинах — базовий матеріал для моделей з Blender. */
export function modelMaterial(o: PatchOpts = { caustics: true }, extra: THREE.MeshLambertMaterialParameters = {}) {
  return patchMaterial(new THREE.MeshLambertMaterial({ vertexColors: true, ...extra }), o);
}

// ---------- поверхня води, видима знизу ----------
export function createSurface(): { mesh: THREE.Mesh; deep: THREE.Color; sky: THREE.Color } {
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    { uDeep: { value: new THREE.Color() }, uSky: { value: new THREE.Color() } },
  ]);
  uniforms.uTime = WATER.time;
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      varying vec3 vW;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        vec4 mvPosition = viewMatrix * w;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uDeep;
      uniform vec3 uSky;
      varying vec3 vW;
      #include <fog_pars_fragment>
      void main() {
        vec2 p = vW.xz;
        float t = uTime;
        vec2 g = 0.35 * vec2(cos(p.x * 0.35 + t * 0.9), cos(p.y * 0.31 - t * 0.7))
               + 0.25 * vec2(cos(p.x * 0.8 + p.y * 0.3 - t * 1.4), cos(p.y * 0.9 - p.x * 0.2 + t * 1.1))
               + 0.15 * vec2(cos(p.x * 2.1 + p.y * 0.7 + t * 2.2), cos(p.y * 1.9 - p.x * 0.5 - t * 2.0));
        vec3 N = normalize(vec3(g.x * 0.3, -1.0, g.y * 0.3));
        vec3 V = normalize(cameraPosition - vW);
        float c = dot(N, V);
        // Вікно Снелла: під кутом бачимо небо, збоку — повне внутрішнє відбиття
        float win = smoothstep(0.58, 0.74, c);
        float rip = 0.5 + 0.5 * (g.x + g.y);
        vec3 col = mix(uDeep * (0.85 + 0.3 * rip), uSky * (0.8 + 0.4 * rip), win);
        col += vec3(1.0) * pow(max(c, 0.0), 40.0) * 0.6 * win;
        gl_FragColor = vec4(col, mix(0.96, 0.7, win));
        #include <fog_fragment>
      }`,
    fog: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(320, 320).rotateX(-Math.PI / 2), mat);
  return { mesh, deep: uniforms.uDeep.value, sky: uniforms.uSky.value };
}

/** Тло-сфера навколо камери з тим самим градієнтом, що й туман. */
export function createBackdrop(): { mesh: THREE.Mesh; color: THREE.Color } {
  const color = new THREE.Color();
  const mat = new THREE.ShaderMaterial({
    uniforms: { uFog: { value: color } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uFog;
      varying vec3 vDir;
      void main() {
        float up = normalize(vDir).y;
        gl_FragColor = vec4(uFog * mix(0.55, 1.45, smoothstep(-0.7, 0.9, up)), 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(150, 24, 16), mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return { mesh, color };
}
