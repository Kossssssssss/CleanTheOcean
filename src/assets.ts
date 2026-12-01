// Моделі з Blender (blender/build_models.py → src/assets/ocean.glb).
// Кожен кореневий вузол GLB зливається в одну геометрію з кольорами матеріалів у вершинах.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import oceanUrl from './assets/ocean.glb?url';

const lib = new Map<string, THREE.BufferGeometry>();
/** Моделі, у яких є світні частини (матеріал з Emission у Blender). */
const glowing = new Set<string>();

/** GLB стиснутий gltfpack: координати й нормалі квантовані в цілі числа — переводимо у float перед трансформацією. */
function toFloat3(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute {
  const out = new Float32Array(a.count * 3);
  for (let i = 0; i < a.count; i++) {
    out[i * 3] = a.getX(i);
    out[i * 3 + 1] = a.getY(i);
    out[i * 3 + 2] = a.getZ(i);
  }
  return new THREE.BufferAttribute(out, 3);
}

function bake(mesh: THREE.Mesh, toRoot: THREE.Matrix4): THREE.BufferGeometry {
  const src = mesh.geometry;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', toFloat3(src.attributes.position));
  g.setAttribute('normal', toFloat3(src.attributes.normal));
  if (src.index) g.setIndex(src.index.clone());
  g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(toRoot, mesh.matrixWorld));
  const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
  const c = mat.color ?? new THREE.Color(1, 1, 1);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(col, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  // Світіння: 1 — грань світиться власним кольором (див. glow у water.ts), 0 — звичайна
  const e = mat.emissive;
  const glow = e && (e.r || e.g || e.b) ? (Math.max(e.r, e.g, e.b) / Math.max(c.r, c.g, c.b, 1e-3)) * (mat.emissiveIntensity ?? 1) : 0;
  g.setAttribute('glow', new THREE.BufferAttribute(new Float32Array(n).fill(glow), 1));
  return g;
}

export async function loadModels(): Promise<void> {
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(oceanUrl);
  gltf.scene.updateMatrixWorld(true);
  for (const root of gltf.scene.children) {
    const toRoot = root.matrixWorld.clone().invert();
    let parts: THREE.BufferGeometry[] = [];
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) parts.push(bake(o as THREE.Mesh, toRoot));
    });
    if (!parts.length) continue;
    if (parts.some((p) => !p.index)) parts = parts.map((p) => (p.index ? p.toNonIndexed() : p));
    const g = mergeGeometries(parts);
    parts.forEach((p) => p.dispose());
    if (!g) throw new Error(`Cannot merge model ${root.name}`);
    g.computeBoundingSphere();
    if ((g.attributes.glow.array as Float32Array).some((v) => v > 0)) glowing.add(root.name);
    lib.set(root.name, g);
  }
}

/** Чи є в моделі світні частини — тоді її матеріалу треба PatchOpts.glow. */
export function glows(name: string): boolean {
  return glowing.has(name);
}

export function model(name: string): THREE.BufferGeometry {
  const g = lib.get(name);
  if (!g) throw new Error(`Model "${name}" is missing in ocean.glb`);
  return g;
}
