// The countryside and the village's own dressing: ground, paths, square, river, woods and cottages.
// Decoration only; where people can walk is decided in map.ts.
import * as THREE from "three";
import { box, cyl, group, mat, mesh, moves, rock, seeded } from "./kit3d";
import { BUILDINGS, COLS, isOpen, isRoad, PATHS, ROWS, SQUARE, TREE, VILLAGERS, WELL, WING } from "./map";
import type { Kit, Roof } from "./models";
import { frame, homeAt } from "./motion";
import { flagOn, glowMaterial, type Place, roofMaterial, signboard } from "./workplaces";

const X = (x: number) => x - COLS / 2;
const Z = (y: number) => y - ROWS / 2;

/** Through the village and out the other side. In map tiles. */
const RIVER: [number, number][] = [[-26, 17], [-10, 16.2], [-1, 15.4], [6, 16.4], [10, 15.8], [15, 15.2], [21, 16], [24.5, 12], [23.5, 5], [26, -3], [25, -16]];
/** Roads that carry on past the edge of the village, so it does not end there. */
const BEYOND: [number, number][][] = [
  [[0.2, 3.6], [-4, 4.4], [-9, 3], [-18, 4.5], [-28, 3]],
  [[19.8, 3.8], [22, 3.4], [25, 4.6], [31, 3.5], [40, 5]],
  [[10.5, 12.6], [10, 15], [10.4, 18.5], [9, 23], [11, 32]],
];

const curve = (points: [number, number][]) => new THREE.CatmullRomCurve3(points.map(([x, y]) => new THREE.Vector3(X(x), 0, Z(y))));

/** A strip of ground along a curve, with slightly uneven edges. */
function ribbon(points: [number, number][], width: number, color: string, y: number, seed: number) {
  const line = curve(points);
  const steps = Math.ceil(line.getLength() * 4);
  const rnd = seeded(seed);
  const at: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const p = line.getPointAt(i / steps);
    const along = line.getTangentAt(i / steps);
    const half = (width / 2) * (0.9 + rnd() * 0.2);
    at.push(p.x + along.z * half, y, p.z - along.x * half, p.x - along.z * half, y, p.z + along.x * half);
    if (i < steps) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(at, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  const strip = new THREE.Mesh(geo, mat(color, { roughness: 1, side: THREE.DoubleSide }));
  strip.receiveShadow = true;
  return strip;
}

/** How far a tile position is from any of these lines. */
function distance(x: number, y: number, lines: THREE.Vector3[][]) {
  let near = Infinity;
  for (const line of lines) for (const p of line) near = Math.min(near, Math.hypot(p.x - X(x), p.z - Z(y)));
  return near;
}

/** Everything that needs no model, so the village is there before they arrive. */
export function ground() {
  const g = group();
  // Meadow in uneven patches of green, far past anything the camera can reach.
  const plain = new THREE.PlaneGeometry(160, 160, 120, 120).rotateX(-Math.PI / 2);
  const shades = ["#86a650", "#7d9e49", "#90ae57", "#769645"].map((c) => new THREE.Color(c));
  const pos = plain.attributes.position;
  const colors: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const k = Math.sin(x * 0.31 + Math.sin(z * 0.17) * 2) + Math.sin(z * 0.43 + x * 0.11) + 0.6 * Math.sin((x + z) * 0.9);
    const c = shades[Math.min(3, Math.max(0, Math.floor((k + 2.6) / 1.3)))];
    colors.push(c.r, c.g, c.b);
  }
  plain.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const meadow = new THREE.Mesh(plain, mat("#ffffff", { vertexColors: true, roughness: 1 }));
  meadow.receiveShadow = true;
  g.add(meadow);

  [...PATHS, ...BEYOND].forEach((p, i) => g.add(ribbon(p, 0.98, "#b29466", 0.006 + i * 0.0001, 3 + i), ribbon(p, 0.7, "#cdb184", 0.014 + i * 0.0001, 30 + i)));
  g.add(ribbon(RIVER, 2.7, "#c9b88a", 0.02, 61), ribbon(RIVER, 2.0, "#5b9fbe", 0.026, 62));

  // The square: trodden earth set with cobbles.
  const disc = (r: number, color: string, y: number) => {
    const m = new THREE.Mesh(new THREE.CircleGeometry(r, 40).rotateX(-Math.PI / 2), mat(color, { roughness: 1 }));
    m.position.set(X(SQUARE.x), y, Z(SQUARE.y));
    m.receiveShadow = true;
    return m;
  };
  g.add(disc(SQUARE.r + 0.14, "#b29466", 0.017), disc(SQUARE.r, "#c6b595", 0.019));
  const rnd = seeded(9);
  const stones = new THREE.InstancedMesh(cyl(0.11, 0.12, 0.02, 7), mat("#b5a788"), 170);
  const m = new THREE.Matrix4();
  for (let i = 0; i < 170; i++) {
    const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * (SQUARE.r - 0.15);
    const s = 0.6 + rnd() * 0.8;
    m.makeScale(s, 1, s).setPosition(X(SQUARE.x) + Math.cos(a) * r, 0.02, Z(SQUARE.y) + Math.sin(a) * r);
    stones.setMatrixAt(i, m);
  }
  stones.receiveShadow = true;
  g.add(stones);

  // Hills on the skyline.
  for (const [x, z, r, h] of [[-26, -24, 13, 5], [-6, -30, 17, 7], [17, -27, 12, 5.5], [34, -14, 11, 4], [-37, -4, 10, 4]]) {
    const hill = mesh(new THREE.IcosahedronGeometry(r, 2), "#66874a", x, -r * 0.05, z);
    hill.scale.y = h / r;
    hill.castShadow = false;
    g.add(hill);
  }
  return g;
}

type Style = { walls: "stone" | "wood"; roof: Roof };
const COTTAGES: Record<string, Style> = {
  Blacksmith: { walls: "stone", roof: "tile" },
  Farmer: { walls: "wood", roof: "thatch" },
  Weaver: { walls: "stone", roof: "plum" },
  Librarian: { walls: "stone", roof: "slate" },
  Guard: { walls: "wood", roof: "moss" },
  Judge: { walls: "stone", roof: "tile" },
  Merchant: { walls: "wood", roof: "thatch" },
};
const WORKPLACES: Record<string, Style & { storeys: number }> = {
  library: { walls: "stone", roof: "slate", storeys: 2 },
  townhall: { walls: "stone", roof: "tile", storeys: 2 },
  court: { walls: "stone", roof: "plum", storeys: 2 },
  fields: { walls: "wood", roof: "thatch", storeys: 1 },
  forge: { walls: "stone", roof: "tile", storeys: 1 },
  workshop: { walls: "wood", roof: "plum", storeys: 1 },
  trading: { walls: "wood", roof: "moss", storeys: 1 },
};
const SIZE = 0.78; // one cell of a cottage, in tiles

/**
 * A house of `cells` rooms side by side under one ridge, facing the camera. `door` is the cell with the door,
 * `deep` how many rooms go back from the front.
 */
function block(kit: Kit, cells: number, storeys: number, door: number, c: Style, deep = 1) {
  const house = group();
  const wall = c.walls === "wood" ? "wall-wood" : "wall";
  for (let i = 0; i < cells; i++) {
    const x = i - (cells - 1) / 2;
    const front = (deep - 1) / 2;
    for (let level = 0; level < storeys; level++) {
      const ahead = (model: string, z: number, turn: number) => house.add(kit.place(model, x, z, { y: level, turn, roof: c.roof }));
      ahead(level === 0 && i === door ? `${wall}-door` : `${wall}-window-shutters`, front, -Math.PI / 2);
      ahead(wall, -front, Math.PI / 2);
      for (let j = 0; j < deep; j++) {
        if (i === 0) ahead(`${wall}-window-shutters`, j - front, Math.PI);
        if (i === cells - 1) ahead(`${wall}-window-shutters`, j - front, 0);
      }
    }
    const roof = kit.place("roof-gable", x, 0, { y: storeys, roof: c.roof });
    roof.scale.set(1, deep > 1 ? 1.5 : 1, deep);
    house.add(roof);
  }
  house.add(kit.place("chimney", -cells / 2 + 0.1, -0.15, { y: storeys - 0.1, size: 0.85 }));
  return house;
}

/** The lamp by each door and where its chimney smokes. The lamp lights while its owner sleeps. */
export function lamps() {
  const g = group();
  const places: Record<string, Place> = {};
  for (const name of Object.keys(VILLAGERS)) {
    const [x, z] = homeAt(name);
    const glow = glowMaterial();
    g.add(mesh(box(0.09, 0.11, 0.09), glow, x + 0.3, 0.52, z + 0.5), mesh(cyl(0.012, 0.012, 0.5, 5), "#4d3a2a", x + 0.3, 0.25, z + 0.5));
    // A strip of the owner's colour over the door says whose house it is.
    g.add(mesh(box(0.3, 0.07, 0.03), VILLAGERS[name].color, x, SIZE * 0.88, z + SIZE / 2 + 0.01));
    // The chimney stands at the left end of the house.
    const left = x + (WING[name] < 0 ? -SIZE : 0) - SIZE * 0.4;
    places[`home:${name}`] = { glow, smoke: new THREE.Vector3(left, SIZE * 1.85, z - 0.12) };
  }
  return { g: moves(g), places };
}

/** A building's outside, in world units: where its front is, how high its walls go and one room's width. */
function shell(id: string) {
  const b = BUILDINGS.find((building) => building.id === id)!;
  const { cx, cz, w, d } = frame(b);
  const style = WORKPLACES[id];
  const size = w / b.w;
  return { b, cx, cz, w, d, style, size, front: cz + d / 2, top: style.storeys * size };
}

/**
 * What tells each building apart, and needs no model: its name, the lamps by its door (lit while someone
 * is inside), chimney smoke, towers, columns and awnings.
 */
export function fronts() {
  const g = group();
  const places: Record<string, Place> = {};
  const flags: THREE.Object3D[] = [];
  let hands: [THREE.Object3D, THREE.Object3D] | undefined;

  for (const id of Object.keys(WORKPLACES)) {
    const { b, cx, cz, w, front, top, size } = shell(id);
    const door = cx + (b.w % 2 ? 0 : size / 2);
    const glow = glowMaterial(id === "forge" ? "#ff7a22" : undefined);
    places[id] = { glow };
    for (const side of [-0.34, 0.34]) g.add(mesh(box(0.09, 0.13, 0.09), glow, door + side * size, size * 0.62, front + 0.07));
    g.add(mesh(box(0.52 * size, 0.06, 0.3), "#a9a395", door, 0.03, front + 0.14)); // the step
    const sign = signboard(b.label, w - 0.5, 0.34);
    sign.position.set(cx, size + 0.08, front + 0.16);
    sign.rotation.x = -0.25;
    g.add(sign);

    if (id === "forge") {
      const x = cx - w / 2 + 0.28;
      g.add(mesh(box(0.42, top + 1.5, 0.42), "#9a5a44", x, (top + 1.5) / 2, cz - 0.2), mesh(box(0.52, 0.1, 0.52), "#4a3a34", x, top + 1.5, cz - 0.2));
      places[id] = { glow, smoke: new THREE.Vector3(x, top + 1.62, cz - 0.2), dark: true };
      // The furnace mouth, an anvil and a barrel by the door.
      g.add(mesh(box(0.4, 0.34, 0.06), "#6f5a50", x + 0.18, 0.2, front + 0.04), mesh(box(0.26, 0.2, 0.06), glow, x + 0.18, 0.18, front + 0.07));
      g.add(mesh(box(0.14, 0.12, 0.1), "#3f444c", cx + w / 2 - 0.35, 0.06, front + 0.28), mesh(box(0.28, 0.08, 0.13), "#5b616b", cx + w / 2 - 0.35, 0.16, front + 0.28));
      g.add(mesh(cyl(0.12, 0.11, 0.28, 10), "#7a4d2c", cx + w / 2 - 0.08, 0.14, front + 0.14));
    } else places[id].smoke = new THREE.Vector3(cx - w / 2 + 0.1 * size, top + 0.85 * size, cz - 0.15 * size);

    if (id === "library") {
      const x = cx + w / 2 + 0.05;
      g.add(mesh(cyl(0.38, 0.42, top + 0.7, 10), "#cdbd9c", x, (top + 0.7) / 2, front - 0.3));
      g.add(mesh(new THREE.ConeGeometry(0.52, 0.85, 10), roofMaterial("#4f6578", 2, 1), x, top + 1.1, front - 0.3));
      for (const y of [0.55, top + 0.35]) g.add(mesh(box(0.12, 0.2, 0.04), glow, x, y, front + 0.1));
    }
    if (id === "court") {
      for (let i = 0; i < 4; i++) {
        const x = cx - w / 2 + 0.12 + (i * (w - 0.24)) / 3;
        g.add(mesh(cyl(0.07, 0.085, top - 0.1, 12), "#f4f0e6", x, (top - 0.1) / 2, front + 0.36), mesh(box(0.2, 0.07, 0.2), "#f4f0e6", x, 0.035, front + 0.36));
      }
      g.add(mesh(box(w + 0.1, 0.14, 0.5), "#f4f0e6", cx, top - 0.03, front + 0.22));
      const tri = new THREE.Shape([new THREE.Vector2(-w / 2 - 0.05, 0), new THREE.Vector2(w / 2 + 0.05, 0), new THREE.Vector2(0, 0.5)]);
      g.add(mesh(new THREE.ExtrudeGeometry(tri, { depth: 0.2, bevelEnabled: false }), "#ebe5d6", cx, top + 0.04, front + 0.26));
      sign.position.set(cx, top + 0.18, front + 0.5);
      sign.rotation.x = 0;
    }
    if (id === "workshop" || id === "trading") {
      const stripes = id === "trading" ? ["#c8503c", "#f6efdc"] : ["#8b4a9c", "#e8d3ee"];
      for (let i = 0; i < 9; i++) {
        const stripe = mesh(box(w / 9, 0.035, 0.5), stripes[i % 2], cx - w / 2 + (i + 0.5) * (w / 9), size * 0.86, front + 0.26);
        stripe.rotation.x = 0.4;
        g.add(stripe);
      }
      sign.position.set(cx, size * 1.04 + 0.08, front + 0.2);
      for (const x of [-w / 2 + 0.1, w / 2 - 0.1]) g.add(mesh(cyl(0.025, 0.025, size * 0.78, 6), "#6e4a2f", cx + x, size * 0.39, front + 0.48));
      ["#e46a8c", "#6aa7e4", "#f2c94c"].forEach((c, i) => {
        const x = cx + w / 2 - 0.55 + i * 0.17;
        g.add(mesh(box(0.15, 0.13, 0.18), "#9a6b3f", x, 0.065, front + 0.34), mesh(rock(0.07, 1), c, x, 0.17, front + 0.34));
      });
    }
    if (id === "fields") {
      for (const [x, z] of [[-0.9, 0.3], [-0.62, 0.42], [-0.78, 0.34]]) g.add(mesh(cyl(0.16, 0.16, 0.24, 10).rotateZ(Math.PI / 2), "#d9b54a", cx + x, x === -0.78 ? 0.4 : 0.16, front + z * 0.6));
      for (let i = 0; i < 3; i++) for (let j = 0; j < 6; j++) g.add(mesh(rock(0.07, 0), j % 2 ? "#6fae3f" : "#e0902a", cx + 0.35 + j * 0.16, 0.07, front + 0.16 + i * 0.17));
    }
    if (id === "townhall") {
      const y0 = top + 1.45;
      const z = front - 0.45;
      g.add(mesh(box(0.78, y0 + 0.3, 0.7), "#d8c8a4", cx, (y0 + 0.3) / 2, z), mesh(box(0.9, 0.09, 0.82), "#6e4a2f", cx, y0 + 0.32, z));
      const cap = mesh(new THREE.ConeGeometry(0.64, 0.85, 4), roofMaterial("#9a5038", 1, 1), cx, y0 + 0.78, z);
      cap.rotation.y = Math.PI / 4;
      g.add(cap);
      const face = new THREE.Mesh(new THREE.CircleGeometry(0.25, 28), new THREE.MeshStandardMaterial({ color: "#fbf5e6", roughness: 0.6 }));
      face.position.set(cx, y0, z + 0.36);
      g.add(face);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        g.add(mesh(box(0.025, 0.025, 0.01), "#3a2a1e", cx + Math.sin(a) * 0.2, y0 + Math.cos(a) * 0.2, z + 0.365));
      }
      const hand = (len: number, width: number) => {
        const h = group(mesh(box(width, len, 0.01), "#2b2118", 0, len / 2, 0));
        h.position.set(cx, y0, z + 0.38);
        g.add(h);
        return moves(h);
      };
      hands = [hand(0.13, 0.028), hand(0.19, 0.018)];
      flags.push(flagOn(g, cx, y0 + 1.15, z, "#e3b93c"));
      for (const s of [-1, 1]) g.add(mesh(box(0.22, 0.6, 0.03), "#2f5168", cx + s * (w / 2 - 0.3), top - 0.45, front + 0.07), mesh(rock(0.06, 0), "#e3b93c", cx + s * (w / 2 - 0.3), top - 0.35, front + 0.09));
    }
  }
  return { g, places, flags, hands };
}

/** The models: houses, cottages, woods, gardens and street things. Returns what turns. */
export function dressing(kit: Kit) {
  const g = group();

  for (const [name, c] of Object.entries(COTTAGES)) {
    const [x, z] = homeAt(name);
    const wing = WING[name];
    // Two rooms: the door one on the owner's tile, the other beside it.
    const house = block(kit, 2, 1, wing > 0 ? 0 : 1, c);
    house.position.set(x + (wing * SIZE) / 2, 0, z);
    house.scale.setScalar(SIZE);
    g.add(house);
    g.add(kit.place("plant_bushLarge", x + wing * (SIZE + 0.55), z + 0.2, { size: 1.1 }));
    g.add(kit.place("flower_redA", x - 0.44, z + 0.5), kit.place("flower_yellowA", x - 0.3, z + 0.54), kit.place("flower_purpleA", x + 0.44, z + 0.52));
  }

  // The workplaces: whole houses, the work going on inside.
  for (const id of Object.keys(WORKPLACES)) {
    const { b, cx, cz, d, style, size } = shell(id);
    const house = block(kit, b.w, style.storeys, Math.floor(b.w / 2), style, 2);
    house.position.set(cx, 0, cz);
    house.scale.set(size, size, d / 2);
    g.add(house);
  }

  // The square: the old tree, the fountain, market stalls and lamps.
  g.add(kit.place("tree_oak", X(TREE[0] + 0.5), Z(TREE[1] + 0.5), { size: 2.1 }));
  g.add(kit.place("fountain-round-detail", X(WELL[0] + 0.5), Z(WELL[1] + 0.5), { size: 0.46 }));
  const street: [string, number, number, number, number][] = [
    // model, tile x, tile y, turn, size
    ["lantern", 7.9, 4.9, 0, 0.7], ["lantern", 11.9, 4.9, 0, 0.7], ["lantern", 8.1, 9.6, 0, 0.7], ["lantern", 11.6, 9.7, 0, 0.7],
    ["lantern", 3.6, 3.9, 0, 0.7], ["lantern", 15.7, 3.9, 0, 0.7],
    ["cart", 12.6, 9.4, 0.7, 0.8], ["cart", 4.5, 5.7, -1.1, 0.75], ["stall", 19.4, 5.6, -0.5, 0.8], ["stall-green", 12.4, 13.4, 0.2, 0.8],
    ["log_stack", 4.5, 6.6, 0.2, 1.1], ["stump_round", 4.9, 6.2, 0, 1], 
    ["rock_largeA", 0.4, 12.9, 0.4, 0.9], ["rock_smallA", 6.4, 8.9, 1, 1],
  ];
  for (const [name, x, y, turn, size] of street) g.add(kit.place(name, X(x), Z(y), { turn, size }));

  // Trees within the village, off the paths and clear of the buildings.
  const inside: [string, number, number, number][] = [
    ["tree_default", 0.6, 1.2, 1], ["tree_pineRoundA", 5.4, 1.5, 1.1], ["tree_detailed", 12.4, 1.2, 1], ["tree_fat", 16.3, 1.0, 1],
    ["tree_default", 0.5, 6.1, 1.1], ["tree_detailed", 6.4, 5.0, 0.9], ["tree_fat", 19.4, 8.6, 1.1], ["tree_pineTallA", 0.4, 12.2, 1.1],
    ["tree_default", 2.8, 13.4, 1], ["tree_oak", 12.4, 13.4, 1], ["tree_detailed", 16.4, 13.3, 1], ["tree_pineRoundA", 19.5, 13.2, 1.1],
  ];
  for (const [name, x, y, size] of inside) g.add(kit.place(name, X(x), Z(y), { size, turn: x * 3 }));

  // Wheat and pumpkins east of the Farmer's fields.
  const wheat = [], pumpkins = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 7; j++) wheat.push({ x: X(20.7 + i * 0.5), z: Z(0.2 + j * 0.42), turn: i + j, size: 1 });
  for (let i = 0; i < 5; i++) pumpkins.push({ x: X(20.8 + i * 0.55), z: Z(5.4 + (i % 2) * 0.3), turn: i * 2, size: 1 });
  g.add(kit.scatter("crops_wheatStageB", wheat), kit.scatter("crop_pumpkin", pumpkins));

  // The bridge where the south road leaves.
  const bridge = kit.place("bridge_wood", X(10.1), Z(15.8), { size: 1 });
  bridge.scale.set(1.4, 1.1, 3);
  g.add(bridge);

  // Woods all round, thicker further out, with gaps for the roads, river and fields.
  const keepOff = [...BEYOND, RIVER].map((p) => curve(p).getSpacedPoints(260));
  const rnd = seeded(41);
  const woods: Record<string, { x: number; z: number; turn: number; size: number }[]> = {};
  const species = ["tree_pineRoundA", "tree_pineTallA", "tree_default", "tree_detailed", "tree_fat", "tree_oak"];
  for (let i = 0; i < 2600; i++) {
    const x = -30 + rnd() * 80, y = -24 + rnd() * 56;
    const out = Math.max(-x, x - COLS, -y, y - ROWS);
    if (out < 1.6 || (x > 19.8 && x < 24 && y > -0.5 && y < 6.5) || distance(x, y, keepOff) < 1.6) continue;
    if (out < 7 && rnd() > out / 9) continue;
    // In front of the village the trees stay low and sparse, so they hide nothing.
    if (y > ROWS && rnd() < 0.6) continue;
    const kind = species[Math.floor(rnd() * (y < 0 ? 4 : species.length))];
    (woods[kind] ??= []).push({ x: X(x), z: Z(y), turn: rnd() * 6, size: (y > ROWS ? 0.75 : 1) * (0.9 + rnd() * 0.8) });
  }
  for (const [kind, at] of Object.entries(woods)) g.add(kit.scatter(kind, at));

  // Grass, flowers and bushes in the open.
  const small: Record<string, { x: number; z: number; turn: number; size: number }[]> = {};
  const kinds = ["grass_large", "grass_large", "grass_large", "flower_redA", "flower_yellowA", "flower_purpleA", "plant_bush", "rock_smallA"];
  for (let i = 0; i < 900; i++) {
    const x = -8 + rnd() * 36, y = -5 + rnd() * 24;
    const tile: [number, number] = [Math.floor(x), Math.floor(y)];
    const within = x > 0 && x < COLS && y > 0 && y < ROWS;
    if (within && (!isOpen(tile) || isRoad(tile))) continue;
    if (Math.hypot(x - SQUARE.x, y - SQUARE.y) < SQUARE.r + 0.3 || distance(x, y, keepOff) < 1.3) continue;
    const kind = kinds[Math.floor(rnd() * kinds.length)];
    (small[kind] ??= []).push({ x: X(x), z: Z(y), turn: rnd() * 6, size: 0.6 + rnd() * 0.5 });
  }
  for (const [kind, at] of Object.entries(small)) g.add(kit.scatter(kind, at));

  // A windmill beyond the fields and a mill wheel on the river.
  const tower = group(mesh(cyl(0.75, 1.05, 2.6, 9), "#d9cbab", 0, 1.3, 0), mesh(new THREE.ConeGeometry(0.98, 1.1, 9), "#a5543a", 0, 3.15, 0));
  tower.position.set(X(21.8), 0, Z(-2.6));
  g.add(tower);
  const sails = moves(group(kit.place("windmill", 0, 0, { turn: -Math.PI / 2 })));
  sails.position.set(X(21.8), 2.4, Z(-2.6) + 1.0);
  const wheel = moves(group(kit.place("watermill", 0, 0, { turn: -Math.PI / 2 })));
  wheel.position.set(X(1.2), 0.5, Z(15.2));
  const millHouse = block(kit, 2, 1, 0, { walls: "wood", roof: "thatch" });
  millHouse.position.set(X(1.2), 0, Z(14));
  g.add(millHouse, sails, wheel);

  return {
    g,
    turn(dt: number) {
      sails.rotation.z -= dt * 0.5;
      wheel.rotation.z += dt * 0.8;
    },
  };
}
