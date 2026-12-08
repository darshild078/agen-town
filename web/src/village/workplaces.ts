// The buildings: closed houses to live in, and open-fronted workplaces so the work can be seen.
import * as THREE from "three";
import { box, canvasTexture, cyl, group, mesh, moves, rock, seeded } from "./kit3d";
import type { Building } from "./map";
import { ANVIL, DUMMIES, frame, SEATS, TABLE, TOWER_DECK } from "./motion";

export const C = {
  grass: "#8cc265", soil: "#a8714a", soilDeep: "#7d5236", road: "#e2cc9a", roadEdge: "#c4a774",
  wall: "#f3e6c8", gable: "#e8d9b8", timber: "#6e4a2f", stone: "#aaa293", door: "#7a4a2a", water: "#58b2dc",
  peak: "#8e90a0", snow: "#f6f9ff", pine: "#3f7a46", pineLight: "#4f9152",
};

export type Place = { glow: THREE.MeshStandardMaterial; smoke?: THREE.Vector3; dark?: boolean };

export const glowMaterial = (color = "#ffc46b") =>
  new THREE.MeshStandardMaterial({ color: "#3d4a5c", emissive: color, emissiveIntensity: 0.05, roughness: 0.3, flatShading: true });

function signboard(text: string, maxWidth: number, maxHeight = 0.3) {
  const tex = canvasTexture(1, 1, () => {});
  const c = tex.image as HTMLCanvasElement;
  const ctx = c.getContext("2d")!;
  const font = "600 44px Bahnschrift, 'DIN Alternate', 'Segoe UI', sans-serif";
  ctx.font = font;
  c.width = Math.ceil(ctx.measureText(text).width + 52);
  c.height = 72;
  ctx.fillStyle = "#6b4528";
  ctx.beginPath();
  ctx.roundRect(2, 2, c.width - 4, c.height - 4, 12);
  ctx.fill();
  ctx.strokeStyle = "#45291a";
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.font = font;
  ctx.fillStyle = "#fbefd2";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, c.width / 2, c.height / 2 + 2);
  tex.needsUpdate = true;
  const h = Math.min(maxHeight, (maxWidth * c.height) / c.width);
  const board = new THREE.Mesh(new THREE.PlaneGeometry((h * c.width) / c.height, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }));
  board.receiveShadow = true;
  return board;
}

let shingles: THREE.CanvasTexture | null = null;
function roofMaterial(color: string, w: number, l: number) {
  shingles ??= canvasTexture(64, 64, (ctx) => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = "#c9c9c9";
    for (let row = 0; row < 4; row++) {
      ctx.fillRect(0, row * 16 + 13, 64, 3);
      for (let i = 0; i < 4; i++) ctx.fillRect(((i * 16 + (row % 2) * 8) % 64), row * 16, 2, 14);
    }
  });
  const map = shingles.clone();
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(w * 1.6, l * 2.2);
  map.needsUpdate = true;
  return new THREE.MeshStandardMaterial({ color, map, roughness: 0.8, flatShading: true });
}

type HouseSpec = { w: number; d: number; wall: number; roof: string; doorX: number; label?: string; small?: boolean; glow?: string };

/** A timber-framed house. Origin at the middle of its floor; the door faces +Z. */
export function house(o: HouseSpec) {
  const { w, d, wall } = o;
  const k = o.small ? 0.72 : 1; // door and window size
  const g = group();
  const glow = glowMaterial(o.glow);
  g.add(mesh(box(w + 0.1, 0.14, d + 0.1), C.stone, 0, 0.07, 0));
  g.add(mesh(box(w, wall, d), C.wall, 0, wall / 2, 0));
  for (const [x, z] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) g.add(mesh(box(0.07, wall, 0.07), C.timber, (x * w) / 2, wall / 2, (z * d) / 2));
  g.add(mesh(box(w + 0.05, 0.07, d + 0.05), C.timber, 0, wall - 0.035, 0));

  // Roof: a gable filled in wall colour, two shingled slopes and a ridge.
  const rh = Math.min(d * 0.46, 0.95);
  const tri = new THREE.Shape([new THREE.Vector2(-d / 2, 0), new THREE.Vector2(d / 2, 0), new THREE.Vector2(0, rh)]);
  const gable = new THREE.ExtrudeGeometry(tri, { depth: w, bevelEnabled: false });
  gable.rotateY(Math.PI / 2);
  gable.translate(-w / 2, wall, 0);
  g.add(mesh(gable, C.gable));
  const a = Math.atan2(rh, d / 2);
  const slope = Math.hypot(d / 2, rh);
  const L = slope + 0.17;
  const roof = roofMaterial(o.roof, w, L);
  for (const s of [1, -1]) {
    const slab = mesh(box(w + 0.32, 0.07, L), roof);
    slab.rotation.x = s * a;
    const down = 0.085; // the eave hangs past the wall
    slab.position.set(0, wall + rh / 2 + 0.035 * Math.cos(a) - down * Math.sin(a), s * (d / 4 + 0.035 * Math.sin(a) + down * Math.cos(a)));
    g.add(slab);
  }
  g.add(mesh(box(w + 0.36, 0.07, 0.12), new THREE.Color(o.roof).multiplyScalar(0.7).getStyle(), 0, wall + rh + 0.03, 0));

  // Door, step, windows, flower boxes.
  const front = d / 2;
  g.add(mesh(box(0.36 * k, 0.6 * k, 0.04), C.timber, o.doorX, 0.14 + 0.3 * k, front + 0.01));
  g.add(mesh(box(0.28 * k, 0.52 * k, 0.04), "#2b1d14", o.doorX, 0.14 + 0.26 * k, front + 0.015)); // the doorway
  const leaf = group(
    mesh(box(0.28 * k, 0.52 * k, 0.025), C.door, 0.14 * k, 0.26 * k, 0),
    mesh(rock(0.018, 0), "#e0b84a", 0.22 * k, 0.25 * k, 0.022),
  );
  leaf.position.set(o.doorX - 0.14 * k, 0.14, front + 0.047); // hinged on the left
  moves(leaf);
  g.add(leaf);
  g.add(mesh(box(0.5 * k, 0.05, 0.22), C.stone, o.doorX, 0.025, front + 0.13));
  const win = (x: number, z: number, turn: number) => {
    const wgrp = group(
      mesh(box(0.27 * k, 0.27 * k, 0.04), C.timber),
      mesh(box(0.2 * k, 0.2 * k, 0.05), glow),
      mesh(box(0.2 * k, 0.025, 0.06), C.timber),
      mesh(box(0.025, 0.2 * k, 0.06), C.timber),
    );
    wgrp.position.set(x, o.small ? wall * 0.55 : 0.47, z);
    wgrp.rotation.y = turn;
    g.add(wgrp);
    return wgrp;
  };
  if (!o.small)
    for (const x of [-w / 2 + 0.34, w / 2 - 0.34]) {
      if (Math.abs(x - o.doorX) < 0.42) continue;
      win(x, front + 0.01, 0);
      g.add(mesh(box(0.3, 0.06, 0.08), C.timber, x, 0.3, front + 0.05));
      [-0.08, 0, 0.08].forEach((dx, i) => g.add(mesh(rock(0.035, 0), ["#e86a6a", "#f6c445", "#b48ee0"][i], x + dx, 0.355, front + 0.05)));
    }
  win(-w / 2 - 0.01, 0, -Math.PI / 2);
  win(w / 2 + 0.01, 0, Math.PI / 2);
  if (!o.small) for (const x of [-w / 4, w / 4]) win(x, -front - 0.01, Math.PI);

  const cx = w / 2 - (o.small ? 0.16 : 0.34);
  const roofAt = wall + rh * 0.5;
  const ch = o.small ? 0.36 : 0.55;
  g.add(mesh(box(0.2 * k, ch, 0.2 * k), "#a5523c", cx, roofAt + ch / 2 - 0.12, -d / 4));
  g.add(mesh(box(0.26 * k, 0.05, 0.26 * k), "#5c3a2c", cx, roofAt + ch - 0.12, -d / 4));
  if (o.label) {
    // On the front slope of the roof, where it can be read from above.
    const sign = signboard(o.label, w - 0.3, 0.46);
    const lift = 0.08, down = 0.14;
    sign.position.set(0, wall + rh / 2 + lift * Math.cos(a) - down * Math.sin(a), d / 4 + lift * Math.sin(a) + down * Math.cos(a));
    sign.rotation.x = a - Math.PI / 2;
    g.add(sign);
  }
  return { g, glow, leaf, smoke: new THREE.Vector3(cx, roofAt + ch - 0.05, -d / 4) };
}

/** An open lookout: the Guard climbs up and stands on the platform. */
function watchtower(label: string, roof: string) {
  const g = group();
  const glow = glowMaterial();
  g.add(mesh(box(1.25, 0.14, 1.25), C.stone, 0, 0.07, 0), mesh(box(0.95, 1.15, 0.95), "#c9bda8", 0, 0.7, 0));
  g.add(mesh(box(0.99, 0.06, 0.99), "#a89c88", 0, 0.72, 0), mesh(box(1.35, 0.1, 1.35), C.timber, 0, TOWER_DECK - 0.05, 0));
  for (const x of [-0.6, 0.6]) for (const z of [-0.6, 0.6]) g.add(mesh(box(0.08, 1.35, 0.08), C.timber, x, TOWER_DECK + 0.67, z));
  for (const [x, z] of [[-0.62, 0], [0.62, 0], [0, -0.62], [0, 0.62]])
    g.add(mesh(box(x ? 0.05 : 1.2, 0.05, x ? 1.2 : 0.05), "#9a7048", x, TOWER_DECK + 0.26, z));
  const cone = mesh(new THREE.ConeGeometry(0.98, 0.7, 4), roofMaterial(roof, 1, 1), 0, TOWER_DECK + 1.68, 0);
  cone.rotation.y = Math.PI / 4;
  g.add(cone);
  g.add(mesh(box(0.34, 0.55, 0.05), C.door, 0, 0.42, 0.49), mesh(box(0.5, 0.05, 0.22), C.stone, 0, 0.025, 0.64));
  for (const s of [-1, 1]) g.add(mesh(box(0.03, 1.2, 0.03), "#8a6a44", s * 0.09 + 0.34, 0.72, 0.52));
  for (let i = 0; i < 6; i++) g.add(mesh(box(0.2, 0.025, 0.025), "#8a6a44", 0.34, 0.25 + i * 0.19, 0.52));
  g.add(mesh(box(0.09, 0.28, 0.03), glow, -0.28, 0.95, 0.48));
  const sign = signboard(label, 0.95, 0.26);
  sign.position.set(0, TOWER_DECK - 0.22, 0.7);
  g.add(sign);
  const flag = flagOn(g, 0, TOWER_DECK + 2.0, 0, "#c0392b");
  return { g, glow, flag };
}

function flagOn(g: THREE.Group, x: number, y: number, z: number, color: string) {
  g.add(mesh(cyl(0.014, 0.014, 0.55, 6), "#6b4a30", x, y + 0.27, z));
  const flag = group(mesh(box(0.32, 0.18, 0.015), color, 0.16, 0, 0));
  flag.position.set(x, y + 0.45, z);
  moves(flag);
  g.add(flag);
  return flag;
}

function anvil() {
  return group(
    mesh(box(0.14, 0.12, 0.1), "#4a4f57", 0, 0.06, 0),
    mesh(box(0.26, 0.07, 0.12), "#5b616b", 0, 0.155, 0),
    mesh(new THREE.ConeGeometry(0.045, 0.12, 6).rotateZ(-Math.PI / 2), "#5b616b", 0.18, 0.155, 0),
  );
}

function barrel(x: number, z: number) {
  return group(mesh(cyl(0.11, 0.1, 0.26, 10), "#8a5a33", x, 0.13, z), mesh(cyl(0.113, 0.113, 0.03, 10), "#4a4a4a", x, 0.2, z));
}

// ---------------------------------------------------------------- workplaces

export type Workplace = {
  root: THREE.Group;
  place: Place;
  flag?: THREE.Object3D;
  hands?: [THREE.Object3D, THREE.Object3D];
  animate?: (t: number, busy: boolean) => void; // moves while someone is working there
};

const put = <T extends THREE.Object3D>(o: T, x: number, y: number, z: number) => {
  o.position.set(x, y, z);
  return o;
};

/** An open-fronted room, like a doll's house: floor, back wall, side walls and a strip of roof at the back. */
function room(w: number, d: number, o: { wall: string; floor: string; trim: string; height?: number; roof?: string; label: string }) {
  const h = o.height ?? 1.05;
  const g = group(mesh(box(w, 0.06, d), o.floor, 0, 0.03, 0), mesh(box(w, h, 0.09), o.wall, 0, h / 2, -d / 2));
  for (const s of [-1, 1]) {
    // Low at the front, so the inside can be seen from the sides too.
    g.add(mesh(box(0.09, h, d * 0.42), o.wall, (s * w) / 2, h / 2, -d / 2 + d * 0.21));
    g.add(mesh(box(0.09, 0.3, d * 0.58), o.wall, (s * w) / 2, 0.15, d / 2 - d * 0.29));
    g.add(mesh(box(0.13, h + 0.04, 0.13), o.trim, (s * w) / 2, h / 2, -d / 2 + d * 0.42));
  }
  if (o.roof) {
    const slab = mesh(box(w + 0.24, 0.07, 0.62), roofMaterial(o.roof, w, 0.62), 0, h + 0.14, -d / 2 + 0.02);
    slab.rotation.x = 0.42;
    g.add(slab);
  }
  const sign = signboard(o.label, w - 0.25, 0.44);
  sign.position.set(0, h + 0.46, -d / 2 + 0.02);
  sign.rotation.x = -0.4;
  g.add(sign);
  const glow = glowMaterial();
  for (const x of [-w / 2 + 0.28, w / 2 - 0.28]) g.add(mesh(box(0.2, 0.24, 0.02), glow, x, h * 0.72, -d / 2 + 0.06));
  return { g, glow, h };
}

function chimney(x: number, z: number, height: number, color: string) {
  return group(mesh(box(0.3, height, 0.3), color, x, height / 2, z), mesh(box(0.38, 0.07, 0.38), "#4a3a34", x, height, z));
}

const flame = (color: string) => new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.4, flatShading: true });

function fence(w: number, d: number) {
  const g = group();
  const post = (x: number, z: number) => g.add(mesh(box(0.06, 0.3, 0.06), C.timber, x, 0.15, z));
  for (let x = -w / 2; x <= w / 2 + 0.01; x += w / 6) post(x, -d / 2);
  for (const s of [-1, 1]) {
    for (let z = -d / 2; z <= d / 2 + 0.01; z += d / 3) post((s * w) / 2, z);
    for (const y of [0.13, 0.25]) g.add(mesh(box(0.03, 0.035, d), "#9a7048", (s * w) / 2, y, 0));
  }
  for (const y of [0.13, 0.25]) g.add(mesh(box(w, 0.035, 0.03), "#9a7048", 0, y, -d / 2));
  return g;
}

function signpost(label: string, x: number, z: number) {
  const sign = signboard(label, 1.1, 0.3);
  sign.position.set(x, 0.72, z);
  return group(mesh(box(0.06, 0.62, 0.06), C.timber, x, 0.31, z - 0.04), sign);
}

function forge(w: number, d: number, label: string): Workplace {
  const r = room(w, d, { wall: "#8d8580", floor: "#6b625c", trim: "#4d453f", roof: "#b5472b", label });
  const { g } = r;
  // Brick courses on the back wall.
  for (let y = 0.2; y < r.h; y += 0.18) g.add(mesh(box(w - 0.1, 0.02, 0.02), "#6f6760", 0, y, -d / 2 + 0.055));
  const fire = glowMaterial("#ff6a1a");
  g.add(
    put(group(
      mesh(box(0.72, 0.5, 0.48), "#9a5a44", 0, 0.25, 0),
      mesh(box(0.42, 0.26, 0.03), fire, 0, 0.3, 0.25),
      mesh(box(0.5, 0.4, 0.34), "#9a5a44", 0, 0.7, -0.06),
    ), -0.82, 0.06, -0.38),
  );
  g.add(chimney(-0.82, -0.52, 1.85, "#8a4a38"));
  const embers = [0, 1, 2].map((i) => moves(put(mesh(rock(0.045, 0), flame("#ffb13b")), -0.93 + i * 0.11, 0.3, -0.12)));
  const bellows = put(moves(group(mesh(new THREE.ConeGeometry(0.14, 0.34, 4).rotateZ(Math.PI / 2), "#6b3f22"))), -0.34, 0.3, -0.42);
  g.add(...embers, bellows);
  // Water trough, hanging tools and a stock of ingots.
  g.add(mesh(box(0.5, 0.2, 0.24), C.timber, 0.85, 0.16, 0.12), mesh(box(0.42, 0.02, 0.17), C.water, 0.85, 0.265, 0.12));
  for (let i = 0; i < 5; i++) {
    g.add(mesh(box(0.025, 0.28, 0.025), C.timber, 0.15 + i * 0.2, 0.66, -d / 2 + 0.09));
    g.add(mesh(box(0.1, 0.06, 0.05), "#4a4f57", 0.15 + i * 0.2, 0.5, -d / 2 + 0.09));
  }
  for (let i = 0; i < 6; i++) g.add(mesh(box(0.2, 0.05, 0.08), "#aab2bb", 0.75 + (i % 3) * 0.14, 0.09 + Math.floor(i / 3) * 0.055, -0.38));
  const anv = anvil();
  anv.position.set(ANVIL[0], 0.06, ANVIL[1]);
  g.add(anv);
  return {
    root: g,
    place: { glow: fire, smoke: new THREE.Vector3(-0.82, 1.92, -0.52), dark: true },
    animate(t, busy) {
      bellows.scale.y = busy ? 1 + 0.45 * Math.sin(t * 3.4) : 1;
      embers.forEach((e, i) => {
        const k = (t * 0.5 + i * 0.37) % 1;
        e.visible = busy;
        e.position.y = 0.34 + k * 0.35;
        e.scale.setScalar(1 - k);
      });
    },
  };
}

function library(w: number, d: number, label: string): Workplace {
  const r = room(w, d, { wall: "#5d7ea0", floor: "#8a5f3d", trim: "#3a2a20", height: 1.2, roof: "#2f6f9f", label });
  const { g } = r;
  const rnd = seeded(11);
  const spines = ["#b5473a", "#2f7a5a", "#d2a53c", "#6a4a9a", "#e8dcc0", "#2f5f8f"];
  for (const x of [-0.8, 0, 0.8]) {
    g.add(mesh(box(0.66, 0.92, 0.12), "#6e4526", x, 0.52, -d / 2 + 0.1));
    for (let shelf = 0; shelf < 3; shelf++)
      for (let i = 0; i < 8; i++) {
        const tall = 0.17 + rnd() * 0.07;
        const book = mesh(box(0.058, tall, 0.06), spines[Math.floor(rnd() * spines.length)], x - 0.25 + i * 0.07, 0.17 + shelf * 0.28 + tall / 2, -d / 2 + 0.17);
        book.castShadow = false;
        g.add(book);
      }
  }
  // Reading desk with an open book and a candle, a rug, piles of books and a ladder.
  g.add(mesh(box(0.95, 0.02, 0.8), "#9a3b3b", 0, 0.072, 0.12));
  g.add(mesh(box(0.62, 0.05, 0.3), "#7a4a2a", 0, 0.37, 0.16));
  for (const x of [-0.27, 0.27]) g.add(mesh(box(0.05, 0.3, 0.24), C.timber, x, 0.21, 0.16));
  for (const s of [-1, 1]) {
    const page = mesh(box(0.13, 0.014, 0.17), "#f6efdc", s * 0.068, 0.405, 0.16);
    page.rotation.z = s * 0.12;
    g.add(page);
  }
  g.add(mesh(cyl(0.018, 0.018, 0.09, 8), "#f2ead2", 0.25, 0.44, 0.14));
  const candle = moves(put(mesh(rock(0.026, 0), flame("#ffcb52")), 0.25, 0.51, 0.14));
  g.add(candle);
  for (const [x, z] of [[-1.05, 0.25], [1.05, 0.35]])
    for (let i = 0; i < 4; i++) g.add(mesh(box(0.22, 0.055, 0.17), spines[(i + (x > 0 ? 2 : 0)) % spines.length], x, 0.09 + i * 0.056, z));
  const ladder = group();
  for (const x of [-0.1, 0.1]) ladder.add(mesh(box(0.035, 1.05, 0.035), "#a57a4c", x, 0.5, 0));
  for (let i = 0; i < 5; i++) ladder.add(mesh(box(0.2, 0.025, 0.035), "#a57a4c", 0, 0.14 + i * 0.2, 0));
  ladder.position.set(1.12, 0.06, -0.28);
  ladder.rotation.set(-0.18, -0.25, 0);
  g.add(ladder);
  return {
    root: g,
    place: { glow: r.glow },
    animate(t) {
      candle.scale.set(1, 1.2 + 0.35 * Math.sin(t * 11) * Math.sin(t * 7), 1);
    },
  };
}

function workshop(w: number, d: number, label: string): Workplace {
  const r = room(w, d, { wall: "#e7cfe0", floor: "#c0925f", trim: "#7a4a6a", roof: "#8b4a9c", label });
  const { g } = r;
  const thread = ["#e46a8c", "#6aa7e4", "#f2c94c", "#7cc08a", "#b48ee0"];
  // The loom: an upright frame with threads, cloth growing from the bottom and a shuttle.
  const loom = group();
  for (const x of [-0.36, 0.36]) loom.add(mesh(box(0.06, 0.8, 0.08), "#7a5233", x, 0.4, 0));
  for (const y of [0.12, 0.78]) loom.add(mesh(box(0.8, 0.06, 0.08), "#7a5233", 0, y, 0));
  for (let i = 0; i < 12; i++) loom.add(mesh(box(0.01, 0.62, 0.01), "#f4efe2", -0.29 + i * 0.053, 0.45, 0));
  for (let i = 0; i < 4; i++) loom.add(mesh(box(0.62, 0.06, 0.02), thread[i], 0, 0.18 + i * 0.062, 0.012));
  const shuttle = moves(put(mesh(box(0.13, 0.045, 0.05), "#8a2a5a"), 0, 0.45, 0.04));
  loom.add(shuttle);
  loom.position.set(-0.7, 0.06, -0.22);
  loom.rotation.y = 0.45;
  g.add(loom);
  // Spinning wheel.
  const wheel = moves(group(mesh(new THREE.TorusGeometry(0.2, 0.022, 8, 24), "#7a5233")));
  for (let i = 0; i < 4; i++) wheel.add(mesh(box(0.018, 0.38, 0.018).rotateZ((i * Math.PI) / 4), "#9a7048"));
  wheel.position.set(0.82, 0.38, 0.1);
  wheel.rotation.y = -0.5;
  g.add(wheel, mesh(box(0.44, 0.05, 0.18), C.timber, 0.82, 0.14, 0.1), mesh(box(0.05, 0.28, 0.05), C.timber, 0.82, 0.2, 0.06));
  // Bolts of cloth on a shelf, and a basket of yarn.
  g.add(mesh(box(1.0, 0.04, 0.2), C.timber, 0.55, 0.58, -d / 2 + 0.15));
  for (let i = 0; i < 5; i++) g.add(mesh(cyl(0.07, 0.07, 0.17, 12).rotateX(Math.PI / 2), thread[i], 0.17 + i * 0.19, 0.67, -d / 2 + 0.15));
  g.add(mesh(cyl(0.18, 0.14, 0.15, 12), "#b08350", 0.4, 0.14, -0.3));
  thread.slice(0, 4).forEach((c, i) => g.add(mesh(rock(0.07, 1), c, 0.33 + (i % 2) * 0.13, 0.25, -0.36 + Math.floor(i / 2) * 0.11)));
  return {
    root: g,
    place: { glow: r.glow },
    animate(t, busy) {
      if (!busy) return;
      shuttle.position.x = 0.26 * Math.sin(t * 2.8);
      wheel.rotation.z = -t * 3.5;
    },
  };
}

function court(w: number, d: number, label: string): Workplace {
  const r = room(w, d, { wall: "#e9e4da", floor: "#cfc9bd", trim: "#f4f1ea", height: 1.2, roof: "#7a1f3d", label });
  const { g } = r;
  for (const s of [-1, 1])
    g.add(
      mesh(cyl(0.065, 0.075, 1.15, 12), "#f6f3ec", s * (w / 2 - 0.05), 0.63, d / 2 - 0.1),
      mesh(box(0.19, 0.07, 0.19), "#f6f3ec", s * (w / 2 - 0.05), 1.23, d / 2 - 0.1),
    );
  g.add(mesh(box(0.36, 0.015, d - 0.2), "#a8283c", 0, 0.068, 0.1));
  // The judge's raised bench, with the gavel block and the scales of justice.
  g.add(mesh(box(1.05, 0.1, 0.6), "#6b3e1f", 0, 0.11, -0.36));
  g.add(mesh(box(0.9, 0.3, 0.14), "#7a4a2a", 0, 0.31, -0.13), mesh(box(1.0, 0.045, 0.2), "#5a3218", 0, 0.48, -0.13));
  g.add(mesh(cyl(0.05, 0.055, 0.035, 12), "#4a2a14", -0.22, 0.52, -0.11));
  const beam = moves(group(mesh(box(0.36, 0.018, 0.018), "#d8b24a")));
  for (const s of [-1, 1]) beam.add(mesh(box(0.006, 0.09, 0.006), "#d8b24a", s * 0.17, -0.045, 0), mesh(cyl(0.065, 0.04, 0.02, 12), "#d8b24a", s * 0.17, -0.095, 0));
  beam.position.set(0.3, 0.7, -0.12);
  g.add(beam, mesh(cyl(0.012, 0.04, 0.2, 8), "#d8b24a", 0.3, 0.6, -0.12));
  for (const s of [-1, 1]) g.add(mesh(box(0.2, 0.5, 0.02), "#7a1f3d", s * 0.42, 0.75, -d / 2 + 0.07));
  return {
    root: g,
    place: { glow: r.glow },
    animate(t, busy) {
      beam.rotation.z = busy ? 0.16 * Math.sin(t * 1.3) : 0.04;
    },
  };
}

/** A market stall under a striped awning, rather than a house. */
function market(w: number, d: number, label: string): Workplace {
  const r = room(w, d, { wall: "#c99b62", floor: "#b79a6c", trim: "#6e4a2f", height: 0.95, label });
  const { g } = r;
  for (let i = 0; i < 9; i++) {
    const stripe = mesh(box(w / 9, 0.035, 0.66), i % 2 ? "#f6efdc" : "#d9583e", -w / 2 + (i + 0.5) * (w / 9), 1.12, -d / 2 + 0.2);
    stripe.rotation.x = 0.3;
    g.add(stripe);
  }
  g.add(mesh(box(1.25, 0.3, 0.24), "#9a6b3f", 0, 0.21, 0.3), mesh(box(1.34, 0.045, 0.3), "#7a4a2a", 0, 0.38, 0.3));
  for (let i = 0; i < 3; i++)
    for (let n = 0; n <= i; n++) g.add(mesh(cyl(0.038, 0.038, 0.014, 12), "#f2c94c", -0.45 + i * 0.1, 0.41 + n * 0.015, 0.3));
  const beam = moves(group(mesh(box(0.28, 0.015, 0.015), "#5b616b")));
  for (const s of [-1, 1]) beam.add(mesh(cyl(0.055, 0.035, 0.018, 10), "#aab2bb", s * 0.13, -0.06, 0));
  beam.position.set(0.38, 0.52, 0.3);
  g.add(beam, mesh(cyl(0.01, 0.03, 0.13, 8), "#5b616b", 0.38, 0.46, 0.3));
  g.add(barrel(0.98, 0.3), barrel(1.12, 0.05));
  ["#d9483b", "#e8a317", "#6fae52"].forEach((c, i) => {
    const x = -1.05 + (i % 2) * 0.06, z = -0.35 + i * 0.32;
    g.add(mesh(box(0.3, 0.17, 0.26), "#b08350", x, 0.15, z));
    for (let n = 0; n < 6; n++) g.add(mesh(rock(0.045, 1), c, x - 0.08 + (n % 3) * 0.08, 0.26, z - 0.05 + Math.floor(n / 3) * 0.1));
  });
  g.add(mesh(box(1.1, 0.04, 0.18), C.timber, 0.2, 0.55, -d / 2 + 0.14));
  for (let i = 0; i < 5; i++) g.add(mesh(cyl(0.05, 0.065, 0.14, 10), ["#6aa7e4", "#c98a4b", "#7cc08a"][i % 3], -0.22 + i * 0.22, 0.64, -d / 2 + 0.14));
  return {
    root: g,
    place: { glow: r.glow },
    animate(t, busy) {
      beam.rotation.z = busy ? 0.2 * Math.sin(t * 2.1) : 0.06;
    },
  };
}

/** Open farmland: furrows, crops, a little barn in the corner and a scarecrow. */
function farm(w: number, d: number, label: string): Workplace {
  const g = group(mesh(box(w, 0.03, d), "#9a6c46", 0, 0.015, 0), fence(w, d));
  const crops: THREE.Object3D[] = [];
  for (let row = 0; row < 4; row++) {
    const z = -0.2 + row * 0.27;
    g.add(mesh(box(w - 0.2, 0.05, 0.12), "#7d5236", 0, 0.045, z));
    for (let i = 0; i < 12; i++) {
      const x = -w / 2 + 0.2 + i * 0.21;
      if (Math.abs(x - 0.05) < 0.28 && (row === 1 || row === 2)) continue; // where the farmer stands
      const crop =
        row % 2
          ? mesh(new THREE.ConeGeometry(0.05, 0.28, 5), "#e2bf4a")
          : group(mesh(rock(0.07, 0), "#6fae3f"), mesh(rock(0.032, 0), i % 3 ? "#e0702a" : "#d9483b", 0.03, 0.04, 0.03));
      crop.position.set(x, row % 2 ? 0.2 : 0.12, z);
      crops.push(moves(crop));
      g.add(crop);
    }
  }
  const shed = house({ w: 0.9, d: 0.5, wall: 0.55, roof: "#a8503a", doorX: 0, small: true });
  shed.g.position.set(-w / 2 + 0.55, 0, -d / 2 + 0.28);
  g.add(shed.g);
  g.add(
    put(group(
      mesh(box(0.04, 0.62, 0.04), "#6b4a30", 0, 0.31, 0),
      mesh(box(0.42, 0.04, 0.04), "#6b4a30", 0, 0.44, 0),
      mesh(box(0.2, 0.2, 0.1), "#a8503a", 0, 0.4, 0),
      mesh(rock(0.09, 1), "#e3c36a", 0, 0.6, 0),
      mesh(new THREE.ConeGeometry(0.14, 0.12, 10), "#8a6d3b", 0, 0.7, 0),
    ), w / 2 - 0.3, 0, -d / 2 + 0.25),
  );
  g.add(signpost(label, 0.25, -d / 2 + 0.04));
  return {
    root: g,
    place: { glow: shed.glow },
    animate(t) {
      crops.forEach((c, i) => (c.rotation.z = 0.09 * Math.sin(t * 1.4 + i * 0.7)));
    },
  };
}

/** The test yard: straw dummies, a target and a weapon rack. Tests are run here. */
function yard(w: number, d: number, label: string): Workplace {
  const g = group(mesh(box(w, 0.03, d), "#d8c08a", 0, 0.015, 0), fence(w, d));
  const dummies = DUMMIES.map(([x, z]) => {
    const dummy = group(
      mesh(cyl(0.03, 0.03, 0.5, 6), "#6b4a30", 0, 0.25, 0),
      mesh(cyl(0.12, 0.1, 0.3, 8), "#d9b765", 0, 0.45, 0),
      mesh(rock(0.1, 1), "#d9b765", 0, 0.7, 0),
      mesh(box(0.46, 0.05, 0.05), "#6b4a30", 0, 0.52, 0),
      mesh(cyl(0.07, 0.07, 0.02, 14).rotateX(Math.PI / 2), "#c0392b", 0, 0.46, 0.12),
    );
    dummy.position.set(x, 0.02, z);
    g.add(dummy);
    return moves(dummy);
  });
  const target = group(
    mesh(cyl(0.26, 0.26, 0.05, 20).rotateX(Math.PI / 2), "#f2ece0", 0, 0.44, 0),
    mesh(cyl(0.17, 0.17, 0.06, 20).rotateX(Math.PI / 2), "#c0392b", 0, 0.44, 0),
    mesh(cyl(0.07, 0.07, 0.07, 16).rotateX(Math.PI / 2), "#f2ece0", 0, 0.44, 0),
  );
  for (const s of [-1, 1]) target.add(mesh(box(0.04, 0.42, 0.04), "#6b4a30", s * 0.13, 0.2, -0.05));
  target.position.set(w / 2 - 0.4, 0, -0.38);
  target.rotation.y = -0.5;
  g.add(target);
  for (let i = 0; i < 4; i++) g.add(mesh(cyl(0.012, 0.012, 0.55, 6), "#8a6a44", -w / 2 + 0.2 + i * 0.12, 0.3, -d / 2 + 0.1));
  g.add(mesh(box(0.5, 0.04, 0.08), C.timber, -w / 2 + 0.38, 0.3, -d / 2 + 0.1));
  g.add(signpost(label, 0.15, -d / 2 + 0.04));
  return {
    root: g,
    place: { glow: glowMaterial() },
    animate(t, busy) {
      dummies.forEach((o, i) => (o.rotation.z = busy ? 0.14 * Math.max(0, Math.sin(t * 4.6 + i * 2.4)) ** 6 : 0));
    },
  };
}

/** The Town Hall: a council room with the map of the plan, under the clock tower. */
function townhall(w: number, d: number, label: string): Workplace {
  const r = room(w, d, { wall: C.wall, floor: "#a8845a", trim: C.timber, height: 1.25, roof: "#2f5168", label });
  const { g } = r;
  // The council table with the map of the plan, and a seat for everyone.
  const [tx, tz] = TABLE;
  g.add(mesh(box(1.05, 0.05, 1.4), "#7a4a2a", tx, 0.3, tz), mesh(box(0.72, 0.012, 0.95), "#f0e4c2", tx, 0.332, tz));
  for (const z of [-0.6, 0.6]) g.add(mesh(box(0.85, 0.26, 0.06), C.timber, tx, 0.17, tz + z));
  ["#c0392b", "#2f6f9f", "#6f8f2a", "#c99a2e"].forEach((c, i) => g.add(mesh(rock(0.035, 0), c, tx - 0.12 + (i % 2) * 0.24, 0.37, tz - 0.28 + i * 0.18)));
  for (const [x, z] of SEATS) {
    g.add(mesh(box(0.24, 0.035, 0.24), "#8a5a33", x, 0.125, z), mesh(box(0.16, 0.1, 0.16), C.timber, x, 0.09, z));
    // The back of the chair is on the side away from the table.
    g.add(x ? mesh(box(0.035, 0.24, 0.24), "#8a5a33", x * 1.16, 0.25, z) : mesh(box(0.24, 0.24, 0.035), "#8a5a33", x, 0.25, z + 0.14));
  }
  for (const s of [-1, 1])
    g.add(mesh(box(0.28, 0.66, 0.02), "#2f5168", s * 0.85, 0.7, -d / 2 + 0.07), mesh(rock(0.07, 0), "#e3b93c", s * 0.85, 0.8, -d / 2 + 0.09));
  // The tower stands behind the council room.
  const y0 = 2.0;
  const z = -d / 2 - 0.16;
  g.add(mesh(box(0.56, y0 + 0.2, 0.34), C.wall, 0, (y0 + 0.2) / 2, z), mesh(box(0.68, 0.07, 0.46), C.timber, 0, y0 + 0.22, z));
  const cap = mesh(new THREE.ConeGeometry(0.46, 0.56, 4), roofMaterial("#2f5168", 1, 1), 0, y0 + 0.54, z);
  cap.rotation.y = Math.PI / 4;
  g.add(cap);
  const face = new THREE.Mesh(
    new THREE.CircleGeometry(0.21, 28),
    new THREE.MeshStandardMaterial({
      roughness: 0.6,
      map: canvasTexture(128, 128, (ctx) => {
        ctx.fillStyle = "#fbf5e6";
        ctx.beginPath();
        ctx.arc(64, 64, 60, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 7;
        ctx.strokeStyle = "#3a2a1e";
        ctx.stroke();
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          ctx.fillStyle = "#3a2a1e";
          ctx.fillRect(64 + Math.sin(a) * 46 - 3, 64 - Math.cos(a) * 46 - 3, 6, 6);
        }
      }),
    }),
  );
  face.position.set(0, y0 - 0.05, z + 0.18);
  g.add(face);
  const hand = (len: number, width: number) => {
    const h = group(mesh(box(width, len, 0.01), "#2b2118", 0, len / 2, 0));
    h.position.set(0, y0 - 0.05, z + 0.2);
    g.add(h);
    return moves(h);
  };
  const hands: [THREE.Object3D, THREE.Object3D] = [hand(0.11, 0.022), hand(0.16, 0.014)];
  return { root: g, place: { glow: r.glow }, hands, flag: flagOn(g, 0, y0 + 0.78, z, "#e3b93c") };
}

const MAKE: Record<string, (w: number, d: number, label: string) => Workplace> = {
  forge, library, workshop, court, townhall, trading: market, fields: farm, training: yard,
};

export function building(b: Building): Workplace {
  const { cx, cz, w, d } = frame(b);
  let built: Workplace;
  if (MAKE[b.id]) built = MAKE[b.id](w, d, b.label);
  else {
    const t = watchtower(b.label, b.roof);
    built = { root: t.g, place: { glow: t.glow }, flag: t.flag };
  }
  built.root.position.set(cx, 0, cz);
  return built;
}

export function forgetShingles() {
  shingles?.dispose();
  shingles = null;
}
