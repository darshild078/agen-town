// Small helpers for building the miniature out of plain shapes. All the art is ours, made in code.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const mats = new Map<string, THREE.MeshStandardMaterial>();

/** A shared material. Faceted by default: the low-poly look of a hand-made miniature. */
export function mat(color: string, extra: THREE.MeshStandardMaterialParameters = {}) {
  const key = color + JSON.stringify(extra);
  let m = mats.get(key);
  if (!m) mats.set(key, (m = new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true, ...extra })));
  return m;
}
export const forgetMaterials = () => mats.clear();

export function mesh(geo: THREE.BufferGeometry, material: THREE.Material | string, x = 0, y = 0, z = 0) {
  const o = new THREE.Mesh(geo, typeof material === "string" ? mat(material) : material);
  o.position.set(x, y, z);
  o.castShadow = true;
  o.receiveShadow = true;
  return o;
}

export const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
export const cyl = (top: number, bottom: number, h: number, seg = 10) => new THREE.CylinderGeometry(top, bottom, h, seg);
export const rock = (r: number, detail = 0) => new THREE.IcosahedronGeometry(r, detail);
export const ball = (r: number, w = 18, h = 14) => new THREE.SphereGeometry(r, w, h);

export function group(...children: THREE.Object3D[]) {
  const g = new THREE.Group();
  if (children.length) g.add(...children);
  return g;
}

/** Repeatable randomness, so the village looks the same on every load. */
export function seeded(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

export function canvasTexture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  draw(c.getContext("2d")!);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Mark something that moves, so `bake` leaves it alone. */
export const moves = <T extends THREE.Object3D>(o: T) => {
  o.userData.moves = true;
  return o;
};

/** Join the still scenery into one mesh per material: hundreds of draw calls become a few dozen. */
export function bake(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  const found = new Map<string, THREE.Mesh[]>();
  const walk = (o: THREE.Object3D) => {
    if (o.userData.moves) return;
    if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh) && !o.children.length && !Array.isArray(o.material)) {
      const key = `${o.material.uuid} ${o.castShadow} ${o.receiveShadow}`;
      found.set(key, [...(found.get(key) ?? []), o]);
    }
    o.children.forEach(walk);
  };
  walk(root);
  for (const meshes of found.values()) {
    if (meshes.length < 2) continue;
    const parts = meshes.map((m) => {
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      return g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, m.matrixWorld));
    });
    const joined = mergeGeometries(parts);
    parts.forEach((g) => g.dispose());
    if (!joined) continue; // shapes that cannot be joined stay as they are
    const whole = new THREE.Mesh(joined, meshes[0].material);
    whole.castShadow = meshes[0].castShadow;
    whole.receiveShadow = meshes[0].receiveShadow;
    meshes.forEach((m) => {
      m.removeFromParent();
      m.geometry.dispose();
    });
    root.add(whole);
  }
}
