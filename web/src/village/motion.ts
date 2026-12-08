// Where villagers stand and which way they turn. No Three.js here, so the tests can load it.
import type { Actor } from "./director.ts";
import { BENCHES, BUILDINGS, type Building, CHAT_SPOTS, COLS, door, ROWS, type Tile, VILLAGERS } from "./map.ts";

export const NEIGHBOURS = ["Chief", ...Object.keys(VILLAGERS)];

/** Ground position of a villager on a tile, in world units (one tile = 1). People sharing a tile stand apart. */
export function feet(name: string, [x, y]: Tile): [number, number] {
  const nudge = (NEIGHBOURS.indexOf(name) - 3.5) * 0.07;
  const lane = ((NEIGHBOURS.indexOf(name) % 3) - 1) * 0.14;
  return [x + 0.5 + nudge - COLS / 2, y + 0.62 + lane - ROWS / 2];
}

/** Turn from one heading toward another the short way round, by at most `step` radians. */
export function turn(from: number, to: number, step: number) {
  const d = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return Math.abs(d) <= step ? to : from + Math.sign(d) * step;
}

/** The floor of a building: its middle in world units, and its size. */
export function frame(b: Building) {
  const w = b.w - 0.3, d = b.h - 0.6;
  const front = b.y + b.h - ROWS / 2 - 0.12;
  // The tower is square and stands over its own door.
  if (b.id === "watchtower") return { cx: door(b.id)[0] + 0.5 - COLS / 2, cz: front - 0.65, w, d };
  return { cx: b.x + b.w / 2 - COLS / 2, cz: front - d / 2, w, d };
}

export const TOWER_DECK = 1.35;

/** The middle of a villager's own room, in world units. */
export const homeAt = (name: string): [number, number] => [VILLAGERS[name].home[0] + 0.5 - COLS / 2, VILLAGERS[name].home[1] + 0.45 - ROWS / 2];
const FLOOR = 0.06;

// Positions inside a building, measured from its middle. The furniture in workplaces.ts is built around them.
export const ANVIL: [number, number] = [0.22, 0.24];
export const DUMMIES: [number, number][] = [[0.34, 0.1], [-0.8, -0.2]];
type Station = { at: [number, number]; look: [number, number]; y?: number };

// The council table in the Town Hall. The Chief has the head of it; every villager has a seat of their own.
export const TABLE: [number, number] = [0, 0.18];
export const CHIEF_SEAT: [number, number] = [0, -0.72];
export const SEATS: [number, number][] = [
  [-0.88, -0.38], [-0.88, 0.2], [-0.88, 0.78], [0.88, -0.38], [0.88, 0.2], [0.88, 0.78], [0, 1.08],
];
export const AT_TABLE = ["meeting", "briefing"];
/** The first place is the owner's own; the others are for visitors. */
export const STATIONS: Record<string, Station[]> = {
  forge: [{ at: [-0.14, 0.18], look: ANVIL }, { at: [0.72, 0.44], look: [0.85, 0.12] }],
  library: [{ at: [0, -0.18], look: [0, 0.5] }, { at: [-0.7, 0.05], look: [-1.0, -0.5] }, { at: [0.68, 0.05], look: [0.9, -0.5] }],
  workshop: [{ at: [-0.18, 0.08], look: [-0.7, -0.22] }, { at: [0.45, 0.28], look: [0.82, 0.1] }],
  court: [{ at: [0, -0.34], look: [0, 0.5], y: 0.16 }, { at: [0.45, 0.35], look: [0, -0.3] }],
  trading: [{ at: [0, -0.02], look: [0, 0.6] }, { at: [-0.6, 0.0], look: [-1.0, 0.0] }],
  fields: [{ at: [0.05, 0.2], look: [0.6, 0.45] }, { at: [-0.7, 0.35], look: [0, 0.45] }],
  training: [
    { at: [-0.05, 0.18], look: DUMMIES[0] },
    { at: [-0.5, 0.05], look: DUMMIES[1] },
    { at: [0.72, 0.22], look: [0.95, -0.38] },
  ],
  watchtower: [{ at: [-0.1, 0.1], look: [0.45, -0.2] }, { at: [-0.45, 0.2], look: [-0.45, -0.5] }],
};

/** The building a villager is working in, if they are at one. */
export function workingAt(name: string, a: Actor): Building | undefined {
  if (name === "Chief" || a.path.length || (a.doing !== "working" && a.doing !== "reviewing")) return undefined;
  return BUILDINGS.find((b) => b.id in STATIONS && String(door(b.id)) === String(a.tile));
}

/** The anvil in world units, where the hammer's sparks fly. */
export function anvilSpot(): [number, number] {
  const { cx, cz } = frame(BUILDINGS.find((b) => b.id === "forge")!);
  return [cx + ANVIL[0], cz + ANVIL[1]];
}

/** `room` is the building the villager is in: out of sight from the village, seen by going inside. */
export type Stand = { x: number; z: number; y?: number; face?: number; room?: string };

/** Where a villager heads for, which way they turn once there, and whether that is indoors. */
export function stand(name: string, a: Actor, indoors: boolean): Stand {
  const [x, z] = feet(name, a.tile);
  if (a.path.length) return { x, z };
  const there = (place: Tile) => place[0] === a.tile[0] && place[1] === a.tile[1];
  const [kind, i, side] = a.spot.split(":");
  const middle = (tile: Tile): [number, number] => [tile[0] + 0.5 - COLS / 2, tile[1] + 0.5 - ROWS / 2];

  if (there(door("townhall"))) {
    const { cx, cz } = frame(BUILDINGS.find((b) => b.id === "townhall")!);
    if (name === "Chief") return { x: cx + CHIEF_SEAT[0], z: cz + CHIEF_SEAT[1], y: FLOOR, face: 0, room: "townhall" };
    if (AT_TABLE.includes(a.doing)) {
      const [sx, sz] = SEATS[Object.keys(VILLAGERS).indexOf(name)];
      // Side seats face across the table, the one at the foot faces the Chief.
      return { x: cx + sx, z: cz + sz, y: FLOOR, face: sx ? (sx < 0 ? Math.PI / 2 : -Math.PI / 2) : Math.PI, room: "townhall" };
    }
  }

  const work = workingAt(name, a);
  if (work) {
    const places = STATIONS[work.id];
    const own = VILLAGERS[name]?.workplace === work.id;
    const station = places[own ? 0 : 1 + (NEIGHBOURS.indexOf(name) % (places.length - 1))];
    const { cx, cz } = frame(work);
    return {
      x: cx + station.at[0],
      z: cz + station.at[1],
      y: station.y ?? FLOOR,
      face: Math.atan2(station.look[0] - station.at[0], station.look[1] - station.at[1]),
      room: work.id === "training" ? undefined : work.id, // the training ground is out in the open
    };
  }

  if (a.doing === "sleeping" && indoors && name in VILLAGERS && there(door(`home:${name}`))) {
    const [hx, hy] = homeAt(name);
    return { x: hx, z: hy, y: FLOOR, face: 0, room: `home:${name}` };
  }
  if (a.doing === "resting" && kind === "bench" && there(BENCHES[+i])) {
    const [bx, bz] = middle(a.tile);
    return { x: bx, z: bz, face: 0 };
  }
  if (a.doing === "chatting" && kind === "chat" && there(CHAT_SPOTS[+i][+side])) {
    const [cx, cz] = middle(a.tile);
    const toward = side === "0" ? 1 : -1;
    return { x: cx + 0.18 * toward, z: cz, face: (Math.PI / 2) * toward };
  }
  if (a.doing === "watering") return { x: x - 0.15, z, face: -Math.PI / 2 };
  return { x, z };
}

export type Spot = { x: number; z: number; leadX: number; leadZ: number; phase: number; yaw: number };
export const spotAt = (x: number, z: number): Spot => ({ x, z, leadX: x, leadZ: z, phase: 0, yaw: 0 });

/**
 * Move toward a point and return the speed. A lead point walks there at a steady pace and the figure trails it,
 * which eases starts and stops and rounds the corners.
 */
export function follow(s: Spot, tx: number, tz: number, pace: number, dt: number, jump = false): number {
  const dx = tx - s.leadX, dz = tz - s.leadZ;
  const distance = Math.hypot(dx, dz);
  // A jump of several tiles is history being replayed or a reset: no point walking it.
  if (jump || distance > 3.5) {
    Object.assign(s, { x: tx, z: tz, leadX: tx, leadZ: tz });
    return 0;
  }
  if (distance > 0) {
    const reach = Math.min(distance, pace * dt);
    s.leadX += (dx / distance) * reach;
    s.leadZ += (dz / distance) * reach;
  }
  const k = 1 - Math.exp(-dt * 6);
  const mx = (s.leadX - s.x) * k, mz = (s.leadZ - s.z) * k;
  s.x += mx;
  s.z += mz;
  const moved = Math.hypot(mx, mz);
  // Longer strides when quicker, so hurrying never turns the legs into a blur.
  s.phase += (moved * Math.PI) / (0.26 + 0.08 * pace);
  const speed = dt > 0 ? moved / dt : 0;
  if (speed > 0.12) s.yaw = turn(s.yaw, Math.atan2(mx, mz), dt * 6);
  return speed;
}

export const ELBOW_ROOM = 0.42; // tiles between the middles of two people

/** Nobody stands in anybody: push apart any two who are too close. */
export function separate(people: Spot[]): void {
  for (let i = 0; i < people.length; i++)
    for (let j = i + 1; j < people.length; j++) {
      const a = people[i], b = people[j];
      let dx = b.x - a.x, dz = b.z - a.z;
      const apart = Math.hypot(dx, dz);
      if (apart >= ELBOW_ROOM) continue;
      if (apart < 0.001) [dx, dz] = [1, 0];
      const push = (ELBOW_ROOM - apart) / 2 / (apart < 0.001 ? 1 : apart);
      a.x -= dx * push;
      a.z -= dz * push;
      b.x += dx * push;
      b.z += dz * push;
    }
}
