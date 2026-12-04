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
/** Телефон: спрощена вода й менше прозорих ефектів. */
export const waterLowQuality = (): boolean => lowQuality;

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
  /** Пісок дна: брижі, великі плями й зернистість (лише разом із caustics). */
  sand?: boolean;
  /** Сила теплого контуру по краях, що злегка пульсує: так сміття не сплутати з камінням і декором. */
  rim?: number;
}

const SAND_GLSL = /* glsl */ `
float sandHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float sandNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(sandHash(i), sandHash(i + vec2(1.0, 0.0)), u.x), mix(sandHash(i + vec2(0.0, 1.0)), sandHash(i + vec2(1.0, 1.0)), u.x), u.y);
}`;

/**
 * Пісок: великі світлі й темні плями (видно здалеку), а зблизька — хвилясті брижі від течії й дрібне зерно.
 * Брижі робимо тоном, а не нормаллю: світло падає майже згори, і нахил брижів на ньому не видно.
 * Далеко брижі й зерно гаснуть, щоб не мерехтіли.
 */
const SAND_FRAG = /* glsl */ `
{
  vec2 sp = vCWorld.xz;
  float sTone = (sandNoise(sp * 0.09) * 0.6 + sandNoise(sp * 0.31 + 7.0) * 0.4 - 0.5) * 0.32;
  #ifndef CAUSTIC_LQ
    float sDist = distance(vCWorld, cameraPosition);
    float sNear = 1.0 - smoothstep(14.0, 38.0, sDist);
    if (sNear > 0.0) {
      vec2 sw = vec2(sandNoise(sp * 0.14 + 3.0), sandNoise(sp * 0.14 - 9.0)) * 3.2;
      float ph = dot(sp + sw, vec2(0.8, 0.6)) * 8.0;
      float rip = sin(ph) + 0.3 * sin(2.0 * ph);
      float ra = sNear * smoothstep(0.75, 0.95, vCUp) * (0.5 + 0.5 * sandNoise(sp * 0.2 + 1.0));
      sTone += rip * 0.17 * ra;
      sTone += (sandNoise(sp * 11.0) - 0.5) * 0.12 * (1.0 - smoothstep(5.0, 16.0, sDist));
    }
  #endif
  diffuseColor.rgb *= 1.0 + sTone;
}`;

/**
 * Вигин тіла на поворотах. Кривизну (−1…1) модуль кладе в матрицю самої тварини — x-масштаб більший за y-масштаб
 * на BEND_CODE·кривизна (0.2% — на око не видно). Так вона їде разом з екземпляром і після відсікання (cull.ts),
 * без окремого атрибута. Див. bendScale().
 */
export const BEND_CODE = 0.002;

/** Масштаб по x для тварини з масштабом `s` і кривизною `bend` (додатна — поворот уліво, до +x моделі). */
export function bendScale(s: number, bend: number): number {
  return s * (1 + BEND_CODE * Math.max(-1, Math.min(1, bend)));
}

// Голова й хвіст ідуть дугою в бік повороту: тіло вигинається, а не крутиться як палиця
const BEND_GLSL = `transformed.x += swBend * uSwLen * 0.32 * (u * u - 0.25);`;

const SWIM_GLSL: Record<Swim, string> = {
  fish: `{
    float u = position.z / uSwLen;
    float w = clamp((0.3 - u) / 1.3, 0.0, 1.0);
    transformed.x += sin(uTime * uSwFreq + swPh * 5.0 - u * 3.0) * uSwAmp * (w * w - 0.06);
    ${BEND_GLSL}
  }`,
  body: `{
    float u = position.z / uSwLen;
    float w = clamp((0.2 - u) / 1.2, 0.0, 1.0);
    transformed.y += sin(uTime * uSwFreq + swPh * 3.0 - u * 2.5) * uSwAmp * w * w;
    ${BEND_GLSL}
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
        float swBend = 0.0;
        #ifdef USE_INSTANCING
          swPh = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.23;
          swBend = length(instanceMatrix[0].xyz) / max(length(instanceMatrix[1].xyz), 1e-6) - 1.0;
        #else
          swPh = modelMatrix[3].x * 0.37 + modelMatrix[3].z * 0.23;
          swBend = length(modelMatrix[0].xyz) / max(length(modelMatrix[1].xyz), 1e-6) - 1.0;
        #endif
        swBend = clamp(swBend / ${BEND_CODE.toFixed(4)}, -1.0, 1.0);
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
    if (o.rim) {
      sh.uniforms.uRim = { value: o.rim };
      sh.uniforms.uRimT = WATER.time;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uRim;\nuniform float uRimT;')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          float rimF = 1.0 - abs(dot(normalize(vViewPosition), normal));
          totalEmissiveRadiance += vec3(1.0, 0.9, 0.55) * pow(rimF, 2.0) * uRim * (0.75 + 0.25 * sin(uRimT * 3.0));`,
        );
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
          ${CAUSTICS_GLSL}
          ${o.sand ? SAND_GLSL : ''}`,
        )
        .replace('#include <color_fragment>', `#include <color_fragment>\n${o.sand ? SAND_FRAG : ''}`)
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

// ---------- небо над водою ----------
const SKY_GLSL = /* glsl */ `
// Небо над водою: градієнт від блідого горизонту до синього зеніту, сонце там, звідки світить світло сцени,
// і купчасті хмари на «стелі», що повільно пливуть. Видно, коли камера над водою (тло-сфера), а сонце відбивається й на морі.
const vec3 SUN_DIR = vec3(0.302, 0.905, -0.302);
const vec3 SKY_HORIZON = vec3(0.86, 0.93, 0.98);
// Хеш без sin: sin великих чисел на частині відеокарт неточний — хмари різались прямими краями
float skHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float skNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(skHash(i), skHash(i + vec2(1.0, 0.0)), u.x), mix(skHash(i + vec2(0.0, 1.0)), skHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float skFbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * skNoise(p);
    p = p * 2.03 + vec2(17.0, 9.0);
    a *= 0.5;
  }
  return s;
}
vec3 skyColor(vec3 D, float t) {
  float h = max(D.y, 0.0);
  vec3 col = mix(SKY_HORIZON, vec3(0.3, 0.56, 0.92), pow(h, 0.5));
  float sd = max(dot(D, SUN_DIR), 0.0);
  col += vec3(1.0, 0.95, 0.8) * (pow(sd, 8.0) * 0.3 + pow(sd, 400.0) * 2.5);
  vec2 cuv = D.xz / max(D.y, 0.15) * 0.55 + vec2(t * 0.012, t * 0.006);
  float n = skFbm(cuv);
  float cl = smoothstep(0.44, 0.62, n) * smoothstep(0.04, 0.3, h);
  vec3 cloud = mix(vec3(0.7, 0.74, 0.8), vec3(1.0), smoothstep(0.5, 0.85, n)) + vec3(1.0, 0.95, 0.85) * pow(sd, 6.0) * 0.35;
  return mix(col, cloud, cl * 0.92);
}
`;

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
      ${SKY_GLSL}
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
        if (cameraPosition.y > vW.y) {
          // Згори: море — вода, що під кутом відбиває світлий небосхил; на брижах блищить сонце; удалині тоне в серпанку
          vec3 Nu = normalize(vec3(-g.x * 0.12, 1.0, -g.y * 0.12));
          float fr = pow(1.0 - max(dot(Nu, V), 0.0), 4.0);
          vec3 sea = mix(mix(uDeep * 0.6, vec3(0.04, 0.24, 0.38), 0.55) * (0.9 + 0.2 * rip), SKY_HORIZON, 0.08 + 0.8 * fr);
          sea += vec3(1.0, 0.95, 0.85) * pow(max(dot(reflect(-V, Nu), SUN_DIR), 0.0), 150.0) * 1.2;
          float far = distance(cameraPosition, vW);
          sea = mix(sea, SKY_HORIZON, 1.0 - exp(-far * far * 0.00012));
          gl_FragColor = vec4(sea, 0.97);
          return;
        }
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
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(440, 520).rotateX(-Math.PI / 2), mat);
  return { mesh, deep: uniforms.uDeep.value, sky: uniforms.uSky.value };
}

/** Тло-сфера навколо камери з тим самим градієнтом, що й туман; над водою — небо з хмарами (`above` 0…1). */
export function createBackdrop(): { mesh: THREE.Mesh; color: THREE.Color; above: { value: number } } {
  const color = new THREE.Color();
  const above = { value: 0 };
  const mat = new THREE.ShaderMaterial({
    uniforms: { uFog: { value: color }, uAbove: above, uTime: WATER.time },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uFog;
      uniform float uAbove;
      uniform float uTime;
      varying vec3 vDir;
      ${SKY_GLSL}
      void main() {
        vec3 D = normalize(vDir);
        vec3 col = uFog * mix(0.55, 1.45, smoothstep(-0.7, 0.9, D.y));
        if (uAbove > 0.0) col = mix(col, D.y > 0.0 ? skyColor(D, uTime) : SKY_HORIZON, uAbove);
        gl_FragColor = vec4(col, 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(150, 24, 16), mat);
  // Останнім із непрозорого й з тестом глибини: фарбує лише пікселі, яких ніщо не закрило, а не весь екран
  mesh.renderOrder = 2;
  mesh.frustumCulled = false;
  return { mesh, color, above };
}
