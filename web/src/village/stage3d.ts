// The miniature: a floating island with the village, mountains, a stream and a little train.
// Everything is drawn from plain shapes in code. Villagers are added to `land` by the caller.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { bake, box, canvasTexture, cyl, forgetMaterials, group, mat, mesh, moves, rock, seeded } from "./kit3d";
import { townLife } from "./life";
import { building, C, forgetShingles, glowMaterial, house, type Place } from "./workplaces";
import { BENCHES, BUILDINGS, type Building, COLS, door, HOME_ROW, isOpen, isRoad, ROWS, VILLAGERS, WELL } from "./map";
import { anvilSpot, feet, type Spot } from "./motion";

const X = (x: number) => x - COLS / 2; // map coordinates (tile edges) to world units
const Z = (y: number) => y - ROWS / 2;

const ISLAND = { x0: -10.8, z0: -10.8, x1: 10.8, z1: 9.1, r: 1.7 };
const TRACK = { x: 10.05, z: 7.05, r: 1.3 };
const FOV = 30;
const HOME_THETA = 0;
const HOME_PHI = 0.93;

/** A rounded rectangle in the XY plane. */
function rounded(x0: number, y0: number, x1: number, y1: number, r: number) {
  const s = new THREE.Shape();
  s.moveTo(x0 + r, y0);
  s.lineTo(x1 - r, y0);
  s.quadraticCurveTo(x1, y0, x1, y0 + r);
  s.lineTo(x1, y1 - r);
  s.quadraticCurveTo(x1, y1, x1 - r, y1);
  s.lineTo(x0 + r, y1);
  s.quadraticCurveTo(x0, y1, x0, y1 - r);
  s.lineTo(x0, y0 + r);
  s.quadraticCurveTo(x0, y0, x0 + r, y0);
  return s;
}

/** Roughen a shape's vertices; equal positions move together, so the surface never tears. */
function roughen(geo: THREE.BufferGeometry, amount: number, keep: (y: number) => boolean, seed: number) {
  const pos = geo.attributes.position;
  const rnd = seeded(seed);
  const moved = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const [x, y, z] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    if (keep(y)) continue;
    const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
    if (!moved.has(key)) moved.set(key, rnd() - 0.5);
    const k = moved.get(key)!;
    pos.setXYZ(i, x * (1 + k * amount), y + k * amount * 0.6, z * (1 + k * amount));
  }
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------- ground

function island() {
  const g = group();
  const shape = rounded(ISLAND.x0, -ISLAND.z1, ISLAND.x1, -ISLAND.z0, ISLAND.r);
  const slab = (depth: number, color: string, top: number, bevel = 0) => {
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 14,
    });
    geo.rotateX(-Math.PI / 2);
    const o = mesh(geo, mat(color, { roughness: 1 }));
    o.position.y = top - depth - bevel;
    return o;
  };
  g.add(slab(0.16, C.grass, 0, 0.07), slab(0.8, C.soil, -0.21), slab(0.5, C.soilDeep, -1.01));

  // The rock the island grew from, hanging below it.
  const under = new THREE.ConeGeometry(1, 1, 12, 4);
  under.rotateX(Math.PI);
  roughen(under, 0.32, (y) => y > 0.49, 5);
  const colors: number[] = [];
  const top = new THREE.Color(C.soilDeep), low = new THREE.Color("#7f7468");
  for (let i = 0; i < under.attributes.position.count; i++) {
    const c = top.clone().lerp(low, Math.min(1, 0.5 - under.attributes.position.getY(i)));
    colors.push(c.r, c.g, c.b);
  }
  under.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const base = mesh(under, mat("#ffffff", { vertexColors: true }));
  base.scale.set((ISLAND.x1 - ISLAND.x0) * 0.45, 5, (ISLAND.z1 - ISLAND.z0) * 0.45);
  base.position.set(0, -1.51 - 2.5, (ISLAND.z0 + ISLAND.z1) / 2);
  g.add(base);
  return g;
}

/** Small floating islets beside the big one. They bob on their own. */
function islet(size: number, seed: number) {
  const g = group();
  const top = mesh(cyl(size, size * 0.92, size * 0.25, 9), C.grass, 0, 0, 0);
  const geo = new THREE.ConeGeometry(size * 0.92, size * 1.8, 9, 2);
  geo.rotateX(Math.PI);
  roughen(geo, 0.3, (y) => y > size * 0.89, seed);
  g.add(top, mesh(geo, "#8b7a68", 0, -size * 1.02, 0), pine(size * 0.9, seed % 2 === 0, -size * 0.25, size * 0.12, 0));
  if (size > 0.8) g.add(pine(size * 0.7, false, size * 0.4, size * 0.12, size * 0.25));
  return g;
}

function roads() {
  const g = group();
  const strip = (x0: number, z0: number, x1: number, z1: number, width: number) => {
    const horizontal = z0 === z1;
    const [w, d] = horizontal ? [Math.abs(x1 - x0) + width, width] : [width, Math.abs(z1 - z0) + width];
    const [cx, cz] = [(x0 + x1) / 2, (z0 + z1) / 2];
    const edge = mesh(box(w + 0.1, 0.02, d + 0.1), C.roadEdge, cx, 0.006, cz);
    const top = mesh(box(w, 0.03, d), mat(C.road, { roughness: 1 }), cx, 0.012, cz);
    edge.castShadow = top.castShadow = false;
    g.add(edge, top);
  };
  strip(X(0.25), Z(3.5), X(17.75), Z(3.5), 0.78);
  strip(X(0.25), Z(8.5), X(17.75), Z(8.5), 0.78);
  strip(X(9.5), Z(3.5), X(9.5), Z(8.5), 0.78);
  for (const b of BUILDINGS) {
    const [x, y] = door(b.id);
    const road = y <= 3 ? 3 : 8;
    if (y !== road) strip(X(x + 0.5), Z(y + 0.2), X(x + 0.5), Z(road + 0.5), 0.42);
  }
  return g;
}

/** Grass tufts and flowers, one draw call each. */
function meadow() {
  const rnd = seeded(23);
  const tufts = new THREE.InstancedMesh(new THREE.ConeGeometry(0.035, 0.13, 4), mat("#5f9b46"), 260);
  const flowers = new THREE.InstancedMesh(rock(0.04, 0), mat("#ffffff"), 90);
  const palette = ["#f7f3e6", "#f6c445", "#e86a6a", "#b48ee0", "#ff9fb8"].map((c) => new THREE.Color(c));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  let t = 0, f = 0;
  for (let i = 0; i < 2000 && (t < 260 || f < 90); i++) {
    const x = rnd() * COLS, y = rnd() * ROWS;
    if (!isOpen([Math.floor(x), Math.floor(y)]) || isRoad([Math.floor(x), Math.floor(y)])) continue;
    q.setFromEuler(new THREE.Euler(0, rnd() * 6, 0));
    const s = 0.7 + rnd() * 0.8;
    if (t < 260) {
      m.compose(new THREE.Vector3(X(x), 0.05 * s, Z(y)), q, new THREE.Vector3(s, s, s));
      tufts.setMatrixAt(t++, m);
    } else if (f < 90) {
      m.compose(new THREE.Vector3(X(x), 0.05, Z(y)), q, new THREE.Vector3(1, 1, 1));
      flowers.setMatrixAt(f, m);
      flowers.setColorAt(f++, palette[f % palette.length]);
    }
  }
  tufts.receiveShadow = flowers.receiveShadow = true;
  return group(tufts, flowers);
}

/** A stream along the front that spills over the edge. Returns the falling water so it can flow. */
function stream() {
  const g = group();
  const water = mat(C.water, { flatShading: false, roughness: 0.15, metalness: 0.1, emissive: "#1f6f9a", emissiveIntensity: 0.25 });
  const bank = mat("#d7c08c");
  const piece = (x0: number, z0: number, x1: number, z1: number) => {
    g.add(mesh(box(x1 - x0 + 0.16, 0.02, z1 - z0 + 0.16), bank, (x0 + x1) / 2, 0.008, (z0 + z1) / 2));
    const w = mesh(box(x1 - x0, 0.03, z1 - z0), water, (x0 + x1) / 2, 0.016, (z0 + z1) / 2);
    w.castShadow = false;
    g.add(w);
  };
  const pond = mesh(cyl(0.78, 0.78, 0.03, 20), water, -9.55, 0.016, 8.2);
  g.add(mesh(cyl(0.88, 0.88, 0.02, 20), bank, -9.55, 0.008, 8.2), pond);
  piece(-9.2, 7.92, 5.85, 8.48);
  piece(5.25, 8.2, 5.85, ISLAND.z1 + 0.02);
  // Stepping stones and reeds by the pond.
  for (const [x, z] of [[-8.6, 8.9], [-10.2, 7.6], [-8.9, 7.6]]) g.add(mesh(rock(0.12), "#9b968c", x, 0.05, z));
  for (let i = 0; i < 6; i++) g.add(mesh(cyl(0.008, 0.012, 0.28, 4), "#6c8f3a", -8.95 + (i % 3) * 0.07, 0.14, 8.75 + Math.floor(i / 3) * 0.08));

  const streaks = canvasTexture(64, 256, (ctx) => {
    ctx.fillStyle = "#7cc8ec";
    ctx.fillRect(0, 0, 64, 256);
    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = `rgba(255,255,255,${0.25 + Math.random() * 0.5})`;
      ctx.fillRect(Math.random() * 64, Math.random() * 256, 2 + Math.random() * 3, 20 + Math.random() * 60);
    }
  });
  streaks.wrapS = streaks.wrapT = THREE.RepeatWrapping;
  streaks.repeat.set(1, 2);
  const fall = new THREE.Mesh(
    new THREE.PlaneGeometry(0.6, 3.2),
    new THREE.MeshStandardMaterial({ map: streaks, transparent: true, opacity: 0.9, roughness: 0.2, emissive: "#3b9ccc", emissiveIntensity: 0.25, side: THREE.DoubleSide }),
  );
  fall.position.set(5.55, -1.58, ISLAND.z1 + 0.09);
  g.add(fall);
  return { g, streaks };
}

// ---------------------------------------------------------------- nature

function pine(s: number, snowy: boolean, x = 0, y = 0, z = 0) {
  const g = group(mesh(cyl(0.04 * s, 0.06 * s, 0.3 * s, 6), "#6b4a30", 0, 0.15 * s, 0));
  [[0.42, 0.55, 0.45], [0.33, 0.45, 0.78], [0.22, 0.36, 1.06]].forEach(([r, h, at], i) =>
    g.add(mesh(new THREE.ConeGeometry(r * s, h * s, 7), i % 2 ? C.pineLight : C.pine, 0, at * s, 0)),
  );
  if (snowy) g.add(mesh(new THREE.ConeGeometry(0.12 * s, 0.17 * s, 7), C.snow, 0, 1.18 * s, 0));
  g.position.set(x, y, z);
  return g;
}

function tree(s: number, seed: number) {
  const rnd = seeded(seed + 3);
  const greens = ["#5f9e4a", "#71b052", "#4f8c41", "#86bf5b"];
  const pick = () => greens[Math.floor(rnd() * greens.length)];
  const crown = group(
    mesh(rock(0.34 * s), pick(), 0, 0.2 * s, 0),
    mesh(rock(0.26 * s), pick(), 0.2 * s, 0.1 * s, 0.08 * s),
    mesh(rock(0.24 * s), pick(), -0.17 * s, 0.12 * s, -0.07 * s),
    mesh(rock(0.21 * s), pick(), 0.02 * s, 0.45 * s, 0.02 * s),
  );
  crown.position.y = 0.48 * s;
  return { g: group(mesh(cyl(0.05 * s, 0.08 * s, 0.55 * s, 6), "#7a5233", 0, 0.27 * s, 0), crown), crown };
}

function bush(s: number, berries: boolean) {
  const g = group(
    mesh(rock(0.2 * s), "#5c9a46", 0, 0.14 * s, 0),
    mesh(rock(0.16 * s), "#6fae52", 0.17 * s, 0.11 * s, 0.04 * s),
    mesh(rock(0.15 * s), "#4f8c41", -0.16 * s, 0.1 * s, -0.03 * s),
  );
  if (berries) for (const [x, y, z] of [[0.08, 0.27, 0.12], [-0.12, 0.2, 0.12], [0.2, 0.2, 0.12]]) g.add(mesh(rock(0.03, 0), "#e04848", x * s, y * s, z * s));
  return g;
}

function well() {
  const g = group(
    mesh(cyl(0.24, 0.26, 0.26, 12), C.stone, 0, 0.13, 0),
    mesh(cyl(0.18, 0.18, 0.02, 12), mat(C.water, { flatShading: false, roughness: 0.2 }), 0, 0.25, 0),
    mesh(box(0.05, 0.62, 0.05), C.timber, -0.22, 0.31, 0),
    mesh(box(0.05, 0.62, 0.05), C.timber, 0.22, 0.31, 0),
    mesh(cyl(0.015, 0.015, 0.48, 6).rotateZ(Math.PI / 2), C.timber, 0, 0.5, 0),
    mesh(box(0.08, 0.08, 0.08), "#8a5a3b", 0.05, 0.38, 0),
  );
  for (const s of [-1, 1]) {
    const slab = mesh(box(0.62, 0.04, 0.34), "#b0473a", 0, 0.68, s * 0.12);
    slab.rotation.x = s * 0.6;
    g.add(slab);
  }
  return g;
}

function mountains() {
  const g = group();
  const peaks: [number, number, number, number][] = [
    [-8.9, -8.9, 2.0, 3.3], [-5.6, -9.3, 2.7, 4.7], [-2.1, -8.9, 2.2, 3.6],
    [1.5, -9.4, 2.9, 5.3], [5.1, -9.0, 2.4, 4.0], [8.6, -8.9, 2.0, 3.1],
  ];
  peaks.forEach(([x, z, r, h], i) => {
    const geo = roughen(new THREE.ConeGeometry(r, h, 8, 3), 0.12, (y) => y > h / 2 - 0.01 || y < -h / 2 + 0.01, 40 + i);
    const peak = mesh(geo, C.peak, x, h / 2, z);
    const cap = mesh(new THREE.ConeGeometry(r * 0.43, h * 0.43, 8), C.snow, x, h - h * 0.215 + 0.01, z);
    cap.scale.set(1.04, 1, 1.04);
    peak.scale.z = cap.scale.z = 0.62;
    g.add(peak, cap);
    const hill = mesh(rock(r * 0.55, 1), "#76ad55", x + r * 0.45, 0, z + 1.0);
    hill.scale.set(1, 0.45, 0.6);
    g.add(hill);
  });
  return g;
}

// ---------------------------------------------------------------- train

function railLoop() {
  const shape = rounded(-TRACK.x, -TRACK.z, TRACK.x, TRACK.z, TRACK.r);
  const pts = shape.getSpacedPoints(720).map((p) => new THREE.Vector3(p.x, 0, p.y));
  pts.pop(); // the last repeats the first
  let length = 0;
  for (let i = 0; i < pts.length; i++) length += pts[i].distanceTo(pts[(i + 1) % pts.length]);
  const at = (s: number) => {
    const f = ((((s / length) * pts.length) % pts.length) + pts.length) % pts.length;
    const i = Math.floor(f);
    return pts[i].clone().lerp(pts[(i + 1) % pts.length], f - i);
  };
  const g = group();
  const count = Math.floor(length / 0.32);
  const sleepers = new THREE.InstancedMesh(box(0.46, 0.04, 0.1), mat("#7a5838"), count);
  const rails = new THREE.InstancedMesh(box(0.035, 0.04, 1), mat("#8f969e", { metalness: 0.6, roughness: 0.35 }), count * 2);
  const ballast = new THREE.InstancedMesh(box(0.62, 0.025, 0.34), mat("#b3a58f"), count);
  const m = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    const a = at(i * 0.32), b = at((i + 1) * 0.32);
    const yaw = Math.atan2(b.x - a.x, b.z - a.z);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    const side = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    m.compose(a.clone().setY(0.03), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw + Math.PI / 2, 0)), new THREE.Vector3(1, 1, 1));
    sleepers.setMatrixAt(i, m);
    m.compose(a.clone().setY(0.0125), q, new THREE.Vector3(1, 1, 1));
    ballast.setMatrixAt(i, m);
    const mid = a.clone().lerp(b, 0.5);
    const len = a.distanceTo(b) + 0.01;
    for (const [j, s] of [[0, 1], [1, -1]]) {
      m.compose(mid.clone().addScaledVector(side, s * 0.12).setY(0.065), q, new THREE.Vector3(1, 1, len));
      rails.setMatrixAt(i * 2 + j, m);
    }
  }
  sleepers.receiveShadow = rails.receiveShadow = ballast.receiveShadow = true;
  g.add(ballast, sleepers, rails);
  return { g, at, length };
}

function wheelPair(z: number) {
  const g = group();
  for (const x of [-0.2, 0.2]) {
    const w = mesh(cyl(0.085, 0.085, 0.05, 14), "#b03a2e", x, 0.1, z);
    w.rotation.z = Math.PI / 2;
    g.add(w);
  }
  return g;
}

function locomotive() {
  const g = group(mesh(box(0.42, 0.1, 1.0), "#2b2b2b", 0, 0.19, 0));
  const boiler = mesh(cyl(0.17, 0.17, 0.62, 16), "#2f6b4f", 0, 0.38, 0.17);
  boiler.rotation.x = Math.PI / 2;
  const nose = mesh(cyl(0.175, 0.175, 0.08, 16), "#1f2a25", 0, 0.38, 0.5);
  nose.rotation.x = Math.PI / 2;
  g.add(boiler, nose, mesh(box(0.38, 0.04, 0.62), "#d6b04a", 0, 0.21, 0.17));
  g.add(mesh(cyl(0.065, 0.05, 0.22, 10), "#2b2b2b", 0, 0.62, 0.34), mesh(cyl(0.085, 0.085, 0.04, 10), "#2b2b2b", 0, 0.74, 0.34));
  g.add(mesh(rock(0.05, 0), "#d6b04a", 0, 0.58, 0.05));
  g.add(mesh(box(0.46, 0.44, 0.36), "#2f6b4f", 0, 0.44, -0.3), mesh(box(0.54, 0.05, 0.46), "#a33b2e", 0, 0.68, -0.3));
  for (const x of [-0.235, 0.235]) g.add(mesh(box(0.01, 0.14, 0.16), glowMaterial(), x, 0.5, -0.3));
  const lamp = mesh(rock(0.04, 1), mat("#fff3c0", { emissive: "#ffd46b", emissiveIntensity: 1.2 }), 0, 0.42, 0.55);
  const catcher = mesh(new THREE.ConeGeometry(0.22, 0.16, 4), "#a33b2e", 0, 0.12, 0.56);
  catcher.rotation.set(Math.PI / 2, Math.PI / 4, 0);
  catcher.scale.set(1, 1, 0.5);
  g.add(lamp, catcher, wheelPair(0.3), wheelPair(0), wheelPair(-0.3));
  return g;
}

function carriage(color: string, coal: boolean) {
  const g = group(mesh(box(0.42, 0.08, 0.86), "#2b2b2b", 0, 0.18, 0), wheelPair(0.28), wheelPair(-0.28));
  if (coal) {
    g.add(mesh(box(0.44, 0.24, 0.8), color, 0, 0.34, 0));
    for (let i = 0; i < 6; i++) g.add(mesh(rock(0.07, 0), "#2a2a2e", -0.1 + (i % 3) * 0.1, 0.47, -0.22 + Math.floor(i / 3) * 0.4));
  } else {
    g.add(mesh(box(0.44, 0.36, 0.8), color, 0, 0.4, 0), mesh(box(0.5, 0.05, 0.86), "#5c3a2c", 0, 0.6, 0));
    for (const x of [-0.225, 0.225]) for (const z of [-0.22, 0.05, 0.3]) g.add(mesh(box(0.01, 0.13, 0.14), glowMaterial(), x, 0.45, z));
  }
  return g;
}

// ---------------------------------------------------------------- sky

function cloud(s: number, seed: number) {
  const rnd = seeded(seed);
  const white = mat("#ffffff", { flatShading: false, roughness: 1, emissive: "#ffffff", emissiveIntensity: 0.32 });
  const g = group();
  for (let i = 0; i < 6; i++) {
    const r = (0.5 + rnd() * 0.5) * s;
    const puff = mesh(rock(r, 2), white, (rnd() - 0.5) * 2.2 * s, (rnd() - 0.3) * 0.4 * s, (rnd() - 0.5) * 0.9 * s);
    puff.castShadow = puff.receiveShadow = false;
    g.add(puff);
  }
  g.scale.y = 0.7;
  return g;
}

// ---------------------------------------------------------------- particles

type Puff = { m: THREE.Mesh; life: number; max: number; v: THREE.Vector3; size: number; spark: boolean };

// ---------------------------------------------------------------- the stage

export type Stage = {
  land: THREE.Group;
  setLit(places: Set<string>): void;
  update(dt: number, t: number): void;
  render(): void;
  toScreen(v: THREE.Vector3): { x: number; y: number; hidden: boolean };
  spark(at: THREE.Vector3): void;
  openDoors(homes: Set<string>): void;
  passersBy: Spot[]; // the townsfolk, so villagers and they keep out of each other's way
  zoom(by: number): void;
  home(): void;
  dispose(): void;
};

export function createStage(host: HTMLElement, still: boolean): Stage {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 200);
  scene.add(new THREE.HemisphereLight("#e4f2ff", "#8a7656", 1.25));
  const sun = new THREE.DirectionalLight("#fff0d4", 2.5);
  sun.position.set(-9, 17, 9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 60 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.025;
  sun.shadow.radius = 3;
  scene.add(sun);

  const land = group();
  scene.add(land);
  land.add(island(), roads(), meadow(), mountains());
  const water = stream();
  land.add(moves(water.g));

  const places: Record<string, Place> = {};
  const flags: THREE.Object3D[] = [];
  let hands: [THREE.Object3D, THREE.Object3D] | undefined;
  const moving: { id: string; animate: (t: number, busy: boolean) => void }[] = [];
  for (const b of BUILDINGS) {
    const built = building(b);
    land.add(built.root);
    built.root.updateMatrix();
    places[b.id] = { ...built.place, smoke: built.place.smoke?.applyMatrix4(built.root.matrix) };
    if (built.flag) flags.push(built.flag);
    if (built.hands) hands = built.hands;
    if (built.animate) moving.push({ id: b.id, animate: built.animate });
  }
  for (const [x, y] of BENCHES) {
    const bench = group(
      mesh(box(0.72, 0.035, 0.2), "#9a6b3f", 0, 0.085, -0.02),
      mesh(box(0.72, 0.1, 0.03), "#9a6b3f", 0, 0.2, -0.13),
    );
    for (const side of [-0.31, 0.31]) bench.add(mesh(box(0.045, 0.2, 0.18), C.timber, side, 0.08, -0.05));
    bench.position.set(X(x + 0.5), 0, Z(y + 0.5));
    land.add(bench);
  }

  const [ax, az] = anvilSpot();
  const anvilAt = new THREE.Vector3(ax, 0.2, az);

  const homeDoors: Record<string, THREE.Object3D> = {};
  let open = new Set<string>();
  for (const name of Object.keys(VILLAGERS)) {
    const home = VILLAGERS[name].home;
    const h = house({ w: 0.74, d: 0.6, wall: 0.62, roof: VILLAGERS[name].color, doorX: 0, small: true });
    h.g.position.set(X(home + 0.5), 0, Z(HOME_ROW + 0.5) - 0.02);
    h.g.updateMatrix();
    land.add(h.g);
    homeDoors[name] = h.leaf;
    places[`home:${name}`] = { glow: h.glow, smoke: h.smoke.applyMatrix4(h.g.matrix) };
    // With motion reduced nobody goes indoors, so they need somewhere to sit.
    const [sx, sz] = feet(name, door(`home:${name}`));
    if (still) land.add(mesh(cyl(0.1, 0.11, 0.12, 9), "#8a5a3b", sx, 0.06, sz - 0.04));
  }

  // Trees, bushes and the well, placed as in the old flat map.
  const sways: { crown: THREE.Object3D; seed: number }[] = [];
  const PROPS: [number, number, "tree" | "bush" | "well", number][] = [
    [4.5, 1.6, "tree", 1.05], [7.5, 1.9, "tree", 0.8], [11.5, 1.7, "tree", 0.95], [14.4, 1.6, "tree", 0.85],
    [4.2, 5.6, "tree", 1.1], [8.3, 7.4, "bush", 1], [13.5, 5.2, "tree", 1.0], [17.5, 6.7, "tree", 0.9],
    [0.5, 6.9, "tree", 1.0], [WELL[0] + 0.5, WELL[1] + 0.5, "well", 1], [0.6, 11.6, "tree", 0.95], [17.4, 11.6, "tree", 1.05],
    [3, 11.7, "bush", 0.9], [7, 11.7, "bush", 0.8], [11, 11.7, "bush", 0.9], [15, 11.7, "bush", 0.85],
  ];
  PROPS.forEach(([x, y, kind, s], i) => {
    let o: THREE.Object3D;
    if (kind === "tree") {
      const t = tree(s, i);
      sways.push({ crown: moves(t.crown), seed: i });
      o = t.g;
    } else o = kind === "bush" ? bush(s, i % 2 === 0) : well();
    o.position.set(X(x), 0, Z(y));
    land.add(o);
  });
  // A pine wood between the track and the mountains, and along the sides.
  const rnd = seeded(77);
  for (let i = 0; i < 26; i++) land.add(pine(0.75 + rnd() * 0.5, rnd() < 0.35, -9.8 + i * 0.78 + (rnd() - 0.5) * 0.3, 0, -7.75 - rnd() * 0.55));
  for (const s of [-1, 1]) for (let z = -5.2; z < 6; z += 1.5 + rnd() * 0.6) land.add(pine(0.55 + rnd() * 0.25, false, s * (9.45 + (rnd() - 0.5) * 0.1), 0, z));
  for (let i = 0; i < 9; i++) land.add(bush(0.6 + rnd() * 0.3, rnd() < 0.3).translateX(-8.5 + i * 1.9 + rnd() * 0.5).translateZ(7.62));

  const islets = [islet(1.0, 2), islet(0.7, 3), islet(0.55, 4)];
  const isletHome = [new THREE.Vector3(-13.6, -1.8, 2.5), new THREE.Vector3(13.4, -2.6, -2.5), new THREE.Vector3(12.2, -0.9, 6.4)];
  islets.forEach((o, i) => {
    o.position.copy(isletHome[i]);
    land.add(moves(o));
  });

  const rail = railLoop();
  land.add(rail.g);
  bake(land); // everything added so far stays put, except what is marked as moving
  const train = [locomotive(), carriage("#e0b84a", false), carriage("#c0503e", false), carriage("#5b616b", true)];
  train.forEach((c) => land.add(c));
  let trainAt = 0;

  // Clouds below and behind the island, and two invisible ones whose shadows drift over the village.
  const clouds = [
    [-0.4, 17, -3.5, 1.3], [0.5, 18, -2.2, 1.0], [1.6, 16, -4.5, 1.4], [2.6, 19, 2.5, 1.1],
    [3.3, 17, -1.5, 1.2], [4.3, 18, 3.5, 1.0], [5.3, 16, -5, 1.5],
  ].map(([angle, radius, y, s], i) => {
    const c = cloud(s, i + 1);
    land.add(c);
    return { c, angle, radius, y };
  });
  const shade = new THREE.MeshStandardMaterial({ colorWrite: false, depthWrite: false });
  const shadows = [0, 1].map((i) => {
    const c = group();
    for (let j = 0; j < 4; j++) {
      const p = new THREE.Mesh(rock(1.1 + j * 0.2, 1), shade);
      p.position.set(j * 1.2 - 1.8, 0, (j % 2) * 0.8);
      p.castShadow = true;
      c.add(p);
    }
    c.position.set(-20 + i * 22, 8, -3 + i * 6);
    scene.add(c);
    return c;
  });

  const life_ = townLife(land);

  const puffs: Puff[] = [];
  const emit = (at: THREE.Vector3, spark: boolean, dark = false) => {
    let p = puffs.find((q) => q.life >= q.max);
    if (!p) {
      if (puffs.length >= 120) return;
      const material = new THREE.MeshStandardMaterial({ color: "#ffffff", transparent: true, depthWrite: false, roughness: 1 });
      const m = new THREE.Mesh(rock(1, 1), material);
      land.add(m);
      p = { m, life: 0, max: 0, v: new THREE.Vector3(), size: 1, spark };
      puffs.push(p);
    }
    const material = p.m.material as THREE.MeshStandardMaterial;
    p.spark = spark;
    p.life = 0;
    p.m.visible = true;
    p.m.position.copy(at);
    if (spark) {
      material.color.set("#ffb347");
      material.emissive.set("#ff8a1e");
      material.emissiveIntensity = 2;
      p.max = 0.45;
      p.size = 0.025;
      p.v.set((Math.random() - 0.5) * 1.4, 0.8 + Math.random() * 1.2, (Math.random() - 0.5) * 1.4);
    } else {
      material.color.set(dark ? "#9a948c" : "#ffffff");
      material.emissive.set("#000000");
      material.emissiveIntensity = 0;
      p.max = 3 + Math.random();
      p.size = 0.07;
      p.v.set(0.12 + Math.random() * 0.06, 0.42 + Math.random() * 0.12, (Math.random() - 0.5) * 0.05);
    }
  };
  const smokeClock: Record<string, number> = {};
  let lit = new Set<string>();

  // Camera: drag to turn the world; it drifts gently and comes back to the front when left alone.
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.enableDamping = !still;
  controls.dampingFactor = 0.08;
  controls.minPolarAngle = 0.45;
  controls.maxPolarAngle = 1.25;
  controls.touches = { ONE: undefined as never, TWO: THREE.TOUCH.ROTATE };
  renderer.domElement.style.touchAction = "pan-y";
  controls.target.set(0, -0.4, -0.6);
  const view = new THREE.Spherical(1, HOME_PHI, HOME_THETA);
  let fit = 30;
  let zoomBy = 1;
  let idleSince = -1e9;
  let clock = 0;
  let intro = still ? 1 : 0;
  controls.addEventListener("start", () => (idleSince = Infinity));
  controls.addEventListener("end", () => (idleSince = clock));

  const resize = () => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const half = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    fit = Math.max(12.2 / (half * camera.aspect), 9.4 / half);
    if (intro >= 1) {
      view.radius = fit * zoomBy;
      camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(view));
    }
  };
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(new THREE.Spherical(fit * (still ? 1 : 1.75), still ? HOME_PHI : 0.5, still ? HOME_THETA : 0.5)));

  const offset = new THREE.Vector3();
  return {
    land,
    passersBy: life_.people,
    openDoors(next) {
      open = next;
    },
    setLit(next) {
      lit = next;
    },
    update(dt, t) {
      clock = t;
      const life = still ? 0 : 1;
      land.position.y = 0.06 * Math.sin(t * 0.5) * life;

      // Camera.
      offset.copy(camera.position).sub(controls.target);
      view.setFromVector3(offset);
      if (intro < 1) {
        intro = Math.min(1, intro + dt / 2.4);
        const k = 1 - Math.pow(2, -10 * intro);
        view.radius = fit * zoomBy * (1.75 - 0.75 * k);
        view.phi = 0.5 + (HOME_PHI - 0.5) * k;
        view.theta = 0.5 * (1 - k) + HOME_THETA * k;
        controls.enabled = intro >= 1;
      } else {
        view.radius += (fit * zoomBy - view.radius) * Math.min(1, dt * 4);
        if (!still && t - idleSince > 7) {
          const want = HOME_THETA + 0.28 * Math.sin(t * 0.09);
          const theta = view.theta + Math.atan2(Math.sin(want - view.theta), Math.cos(want - view.theta));
          view.theta += (theta - view.theta) * Math.min(1, dt * 0.6);
          view.phi += (HOME_PHI - view.phi) * Math.min(1, dt * 0.6);
        }
      }
      camera.position.copy(controls.target).add(offset.setFromSpherical(view));
      controls.update();

      // Windows warm up and cool down; the forge flickers.
      for (const [id, p] of Object.entries(places)) {
        const target = lit.has(id) ? (p.dark ? 1.6 + 0.5 * Math.sin(t * 13) * Math.sin(t * 7) * life : 1.5) : 0.04;
        p.glow.emissiveIntensity += (target - p.glow.emissiveIntensity) * Math.min(1, dt * 3);
        if (!p.smoke || still) continue;
        smokeClock[id] = (smokeClock[id] ?? Math.random() * 2) - dt;
        if (smokeClock[id] < 0) {
          smokeClock[id] = lit.has(id) ? 0.38 : 1.4;
          emit(p.smoke, false, p.dark);
        }
      }

      for (const { crown, seed } of sways) crown.rotation.set(0.04 * Math.sin(t * 1.1 + seed) * life, 0, 0.05 * Math.sin(t * 0.9 + seed * 2) * life);
      flags.forEach((f, i) => (f.rotation.y = (0.35 * Math.sin(t * 3 + i) + 0.12 * Math.sin(t * 7.3)) * life));
      if (hands) {
        const now = new Date();
        const minutes = now.getHours() * 60 + now.getMinutes();
        hands[0].rotation.z = -((minutes % 720) / 720) * Math.PI * 2;
        hands[1].rotation.z = -(now.getMinutes() / 60) * Math.PI * 2;
      }
      islets.forEach((o, i) => (o.position.y = isletHome[i].y + 0.25 * Math.sin(t * 0.6 + i * 2) * life));
      clouds.forEach(({ c, angle, radius, y }, i) => {
        const a = angle + t * 0.012 * life * (i % 2 ? 1 : -1);
        c.position.set(Math.sin(a) * radius, y + 0.3 * Math.sin(t * 0.3 + i) * life, Math.cos(a) * radius - 1);
      });
      shadows.forEach((c, i) => {
        c.position.x = ((c.position.x + dt * 0.5 * life + 24) % 48) - 24;
        c.position.z = -3 + i * 6;
      });
      water.streaks.offset.y += dt * 1.6 * life;
      if (!still) {
        life_.update(dt, t);
        for (const m of moving) m.animate(t, lit.has(m.id));
      }
      for (const [name, leaf] of Object.entries(homeDoors)) {
        const want = open.has(name) ? -1.8 : 0;
        leaf.rotation.y += (want - leaf.rotation.y) * Math.min(1, dt * 7);
      }

      // The train goes round.
      trainAt += dt * 1.5 * life;
      train.forEach((car, i) => {
        const s = trainAt - i * 0.98;
        const a = rail.at(s), b = rail.at(s + 0.1);
        car.position.set(a.x, 0.02, a.z);
        car.rotation.y = Math.atan2(b.x - a.x, b.z - a.z);
      });
      if (!still && Math.random() < dt * 2.5) emit(train[0].localToWorld(new THREE.Vector3(0, 0.78, 0.34)).sub(land.position), false);
      if (!still && Math.random() < dt * 2.5) emit(new THREE.Vector3(5.55 + (Math.random() - 0.5) * 0.5, -3.1, ISLAND.z1 + 0.2), false);

      for (const p of puffs) {
        if (p.life >= p.max) continue;
        p.life += dt;
        const k = p.life / p.max;
        if (k >= 1) {
          p.m.visible = false;
          continue;
        }
        if (p.spark) p.v.y -= 4.5 * dt;
        p.m.position.addScaledVector(p.v, dt);
        p.m.scale.setScalar(p.spark ? p.size : p.size * (1 + k * 2));
        (p.m.material as THREE.MeshStandardMaterial).opacity = p.spark ? 1 - k : 0.5 * (1 - k) * Math.min(1, k * 6);
      }
    },
    render() {
      renderer.render(scene, camera);
    },
    toScreen(v) {
      const p = v.clone().project(camera);
      return { x: ((p.x + 1) / 2) * host.clientWidth, y: ((1 - p.y) / 2) * host.clientHeight, hidden: p.z > 1 };
    },
    spark(at) {
      if (!still) for (let i = 0; i < 6; i++) emit(at ?? anvilAt, true);
    },
    zoom(by) {
      zoomBy = THREE.MathUtils.clamp(zoomBy * by, 0.45, 1.3);
    },
    home() {
      zoomBy = 1;
      idleSince = -1e9;
    },
    dispose() {
      observer.disconnect();
      controls.dispose();
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.geometry.dispose();
        for (const m of [o.material].flat()) {
          (m as THREE.MeshStandardMaterial).map?.dispose();
          m.dispose();
        }
      });
      forgetShingles();
      forgetMaterials();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

export const anvilTop = () => {
  const [x, z] = anvilSpot();
  return new THREE.Vector3(x, 0.2, z);
};
