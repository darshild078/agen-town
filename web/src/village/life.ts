// The town's own life: townsfolk, chickens, a dog and birds. All decoration. None of them has a name or
// stands for an agent, so nothing here can be mistaken for work.
import * as THREE from "three";
import { ball, box, cyl, group, mesh } from "./kit3d";
import { BENCHES, COLS, findPath, isOpen, ROWS, type Tile } from "./map";
import { follow, type Spot, spotAt } from "./motion";
import { type Look, makePerson, pose } from "./people3d";

const FOLK: Look[] = [
  { skin: "#e5b08a", hair: "#7a4a22", shirt: "#c8d3c0", legs: "#6a6f7a", boots: "#42342a" },
  { skin: "#9c6a48", hair: "#1e1612", shirt: "#d99a82", legs: "#55464a", boots: "#2e241e", robe: true },
  { skin: "#f0caa8", hair: "#c9a45a", shirt: "#8fb6c9", legs: "#4d5a6b", boots: "#33291f" },
  { skin: "#c48a62", hair: "#d8d2c6", shirt: "#b9a2c4", legs: "#5a4f66", boots: "#2c2420", robe: true },
];

const world = (x: number, y: number): [number, number] => [x - COLS / 2, y - ROWS / 2];
const between = (a: number, b: number) => a + Math.random() * (b - a);

/** Someone or something that walks to a point, lingers, and picks another. */
type Wanderer = { s: Spot; goal: [number, number]; route: Tile[]; tile: Tile; pause: number; pace: number };

const wanderer = (tile: Tile, pace: number): Wanderer => {
  const at = world(tile[0] + 0.5, tile[1] + 0.5);
  return { s: spotAt(...at), goal: at, route: [], tile, pause: between(0, 4), pace };
};

function stroll(w: Wanderer, dt: number): number {
  const speed = follow(w.s, w.goal[0], w.goal[1], w.pace, dt);
  if (Math.hypot(w.goal[0] - w.s.leadX, w.goal[1] - w.s.leadZ) > 0.02) return speed;
  const next = w.route.shift();
  if (next) {
    w.tile = next;
    w.goal = world(next[0] + 0.5, next[1] + 0.62);
    return speed;
  }
  w.pause -= dt;
  if (w.pause < 0) {
    const there: Tile =
      Math.random() < 0.25
        ? BENCHES[Math.floor(Math.random() * BENCHES.length)]
        : [Math.floor(between(0, COLS)), Math.random() < 0.5 ? 3 : 8];
    if (isOpen(there)) w.route = findPath(w.tile, there);
    w.pause = between(3, 11);
  }
  return speed;
}

function chicken(color: string) {
  const head = group(
    mesh(ball(0.045, 10, 8), color),
    mesh(new THREE.ConeGeometry(0.016, 0.045, 6).rotateX(Math.PI / 2), "#e8a317", 0, 0, 0.055),
    mesh(box(0.012, 0.03, 0.04), "#c8352b", 0, 0.048, 0),
  );
  head.position.set(0, 0.17, 0.075);
  const body = mesh(ball(0.075, 12, 10), color, 0, 0.11, 0);
  body.scale.set(0.85, 0.85, 1.15);
  const tail = mesh(new THREE.ConeGeometry(0.035, 0.09, 6), color, 0, 0.16, -0.09);
  tail.rotation.x = -0.7;
  const legs = [-0.03, 0.03].map((x) => mesh(cyl(0.007, 0.007, 0.07, 5), "#e8a317", x, 0.035, 0));
  return { g: group(body, tail, head, ...legs), head };
}

function dog() {
  const coat = "#a8713f";
  const head = group(
    mesh(ball(0.08, 12, 10), coat),
    mesh(box(0.06, 0.05, 0.08), "#c99a6a", 0, -0.02, 0.08),
    mesh(ball(0.016, 8, 6), "#241a14", 0, 0, 0.12),
  );
  for (const x of [-0.055, 0.055]) head.add(mesh(box(0.035, 0.08, 0.03), "#7a4f2a", x, 0.04, -0.01));
  head.position.set(0, 0.25, 0.16);
  const body = mesh(new THREE.CapsuleGeometry(0.08, 0.16, 4, 10).rotateX(Math.PI / 2), coat, 0, 0.17, 0);
  const tail = group(mesh(cyl(0.014, 0.022, 0.14, 6), coat, 0, 0.06, 0));
  tail.position.set(0, 0.2, -0.16);
  const legs = [[-0.055, 0.1], [0.055, 0.1], [-0.055, -0.1], [0.055, -0.1]].map(([x, z]) => {
    const leg = group(mesh(cyl(0.022, 0.018, 0.12, 6), coat, 0, -0.06, 0));
    leg.position.set(x, 0.13, z);
    return leg;
  });
  return { g: group(body, head, tail, ...legs), head, tail, legs };
}

function bird() {
  const wings = [-1, 1].map((side) => {
    const wing = group(mesh(box(0.2, 0.012, 0.08), "#3f4a55", side * 0.1, 0, 0));
    return wing;
  });
  return { g: group(mesh(ball(0.04, 8, 6), "#3f4a55"), ...wings), wings };
}

export function townLife(land: THREE.Group) {
  const folk = FOLK.map((look, i) => {
    const p = makePerson("Townsfolk", look);
    p.root.scale.setScalar(1.12); // a head shorter than the villagers
    land.add(p.root);
    return { p, w: wanderer([[2, 3], [15, 8], [9, 5], [6, 8]][i] as Tile, between(0.5, 0.75)) };
  });

  // Two small flocks, each keeping to its own patch of grass.
  const hens = [[15.6, 11.1], [16.3, 11.4], [15.9, 10.7], [13.6, 2.4], [14.3, 2.5]].map(([x, y], i) => {
    const c = chicken(i % 2 ? "#f4f0e6" : "#c98a4b");
    const home = world(x, y);
    land.add(c.g);
    c.g.position.set(home[0], 0, home[1]);
    return { ...c, home, s: spotAt(...home), goal: home, pause: between(0, 3) };
  });

  const hound = { ...dog(), w: wanderer([8, 8], 1.1) };
  hound.g.position.set(hound.w.s.x, 0, hound.w.s.z);
  land.add(hound.g);

  const flock = Array.from({ length: 5 }, () => {
    const b = bird();
    land.add(b.g);
    return b;
  });
  const fly = (t: number) =>
    flock.forEach((b, i) => {
      const a = t * 0.11 + i * 0.11 + (i % 2) * 0.05;
      const r = 7.5 + (i % 3) * 0.45;
      b.g.position.set(Math.sin(a) * r, 5.4 + 0.25 * Math.sin(t * 0.8 + i) + (i % 2) * 0.3, Math.cos(a) * r * 0.65 - 2);
      b.g.rotation.y = Math.atan2(Math.cos(a), -Math.sin(a) * 0.65);
      const beat = Math.sin(t * 7 + i * 1.3) * 0.55;
      b.wings[0].rotation.z = -beat;
      b.wings[1].rotation.z = beat;
    });

  const draw = (dt: number, t: number, still: boolean) => {
    folk.forEach(({ p, w }, i) => {
      const speed = still ? 0 : stroll(w, dt);
      const sitting = !w.route.length && BENCHES.some((b) => b[0] === w.tile[0] && b[1] === w.tile[1]);
      p.root.position.set(w.s.x, 0, w.s.z);
      p.root.rotation.y = speed > 0.12 ? w.s.yaw : sitting ? 0 : w.s.yaw;
      pose(p, {
        speed, doing: sitting ? "resting" : "roaming", arrived: !w.route.length, style: "idle",
        speaking: false, phase: w.s.phase, t, dt, seed: i + 8.5, still,
      });
    });
    if (still) return;

    hens.forEach((h, i) => {
      h.pause -= dt;
      if (h.pause < 0) {
        h.goal = [h.home[0] + between(-0.45, 0.45), h.home[1] + between(-0.35, 0.35)];
        h.pause = between(1.5, 5);
      }
      const speed = follow(h.s, h.goal[0], h.goal[1], 0.35, dt);
      h.g.position.set(h.s.x, speed > 0.1 ? 0.012 * Math.abs(Math.sin(t * 14 + i)) : 0, h.s.z);
      h.g.rotation.y = h.s.yaw;
      const peck = speed < 0.1 && Math.sin(t * 1.3 + i * 2) > 0.2;
      h.head.rotation.x = peck ? 0.5 + 0.5 * Math.abs(Math.sin(t * 7 + i)) : 0;
      h.head.position.y = peck ? 0.12 : 0.17;
    });

    const speed = stroll(hound.w, dt);
    hound.g.position.set(hound.w.s.x, 0, hound.w.s.z);
    hound.g.rotation.y = hound.w.s.yaw;
    const trot = speed > 0.12 ? Math.sin(hound.w.s.phase * 1.4) * 0.5 : 0;
    hound.legs.forEach((leg, i) => (leg.rotation.x = i === 0 || i === 3 ? trot : -trot));
    hound.tail.rotation.set(-0.5, 0, Math.sin(t * 6) * 0.35);
    hound.head.rotation.y = speed > 0.12 ? 0 : 0.5 * Math.sin(t * 0.6);
    fly(t);
  };

  fly(0);
  draw(0, 0, true);
  return { update: (dt: number, t: number) => draw(dt, t, false), people: folk.map((f) => f.w.s) };
}
