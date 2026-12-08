export type Tile = [number, number];

export const COLS = 20;
export const ROWS = 14;
export const SIZE = 48;

export type Building = { id: string; label: string; x: number; y: number; w: number; h: number; roof: string };

export const BUILDINGS: Building[] = [
  { id: "library", label: "Library", x: 2, y: 1, w: 3, h: 2, roof: "#5d7488" },
  { id: "watchtower", label: "Watchtower", x: 6, y: 0, w: 2, h: 2, roof: "#5f6670" },
  { id: "townhall", label: "Town Hall", x: 9, y: 0, w: 3, h: 3, roof: "#9a5038" },
  { id: "court", label: "Court", x: 13, y: 1, w: 2, h: 2, roof: "#8a4350" },
  { id: "fields", label: "Fields", x: 17, y: 1, w: 3, h: 2, roof: "#74883a" },
  { id: "forge", label: "Forge", x: 1, y: 5, w: 3, h: 2, roof: "#a5543a" },
  { id: "workshop", label: "Workshop", x: 16, y: 7, w: 3, h: 2, roof: "#8d5f7c" },
  { id: "training", label: "Training Grounds", x: 3, y: 9, w: 3, h: 2, roof: "#8a6d3b" },
  { id: "trading", label: "Trading Post", x: 13, y: 7, w: 3, h: 2, roof: "#b89146" },
];

export const VILLAGERS: Record<string, { color: string; workplace: string; home: Tile }> = {
  Blacksmith: { color: "#d15a3a", workplace: "forge", home: [5, 5] },
  Farmer: { color: "#8bb035", workplace: "fields", home: [16, 11] },
  Weaver: { color: "#a95fbd", workplace: "workshop", home: [15, 4] },
  Librarian: { color: "#4390c8", workplace: "library", home: [1, 9] },
  Guard: { color: "#718096", workplace: "watchtower", home: [7, 11] },
  Judge: { color: "#a82f56", workplace: "court", home: [12, 11] },
  Merchant: { color: "#d9a41c", workplace: "trading", home: [18, 11] },
};

/** Each cottage has a second room in the tile to its left (-1) or right (1). */
export const WING: Record<string, 1 | -1> = { Blacksmith: 1, Farmer: -1, Weaver: 1, Librarian: -1, Guard: -1, Judge: 1, Merchant: 1 };

/** The village square, and the old tree that stands in it. In tiles. */
export const SQUARE = { x: 9.9, y: 7.1, r: 2.7 };
export const TREE: Tile = [8, 6];

/** The dirt paths, drawn as curves. In tiles, as continuous positions. */
export const PATHS: [number, number][][] = [
  [[0.2, 3.6], [3.5, 3.3], [7.4, 3.9], [10.5, 3.4], [14.4, 3.8], [18.4, 3.3], [19.8, 3.8]],
  [[10.5, 3.4], [9.6, 4.8], [9.9, 7.1]],
  [[9.9, 7.1], [7.2, 8.4], [4.6, 7.5], [2.4, 7.4], [0.8, 8.3], [1.4, 10.6]],
  [[9.9, 7.1], [12.4, 9.6], [14.6, 10.3], [17.2, 9.5], [17.6, 9.3]],
  [[9.9, 7.1], [9.5, 10], [10.5, 12.6], [13.5, 12.4], [16.5, 12.7], [18.6, 11.6]],
  [[9.5, 10], [7.6, 12.5], [5, 11.5], [1.4, 10.6]],
];

const key = ([x, y]: Tile) => `${x},${y}`;

const walls = new Set<string>();
for (const b of BUILDINGS)
  for (let x = b.x; x < b.x + b.w; x++) for (let y = b.y; y < b.y + b.h; y++) walls.add(key([x, y]));
for (const [name, v] of Object.entries(VILLAGERS)) {
  walls.add(key(v.home));
  walls.add(key([v.home[0] + WING[name], v.home[1]]));
}

/** Places for time off. Decoration only. */
export const BENCHES: Tile[] = [[7, 5], [12, 5], [7, 9], [12, 8]];
export const WELL: Tile = [11, 6];
/** Outside the Town Hall, one place for each villager waiting on the owner. */
export const WAIT_SPOTS: Tile[] = [[9, 3], [11, 3], [8, 3], [12, 3], [7, 3], [13, 3], [10, 3]];
export const WATER_SPOT: Tile = [12, 6];
/** Where two can stand and talk: the first faces right, the second left. */
export const CHAT_SPOTS: [Tile, Tile][] = [[[9, 8], [10, 8]], [[8, 4], [9, 4]], [[10, 11], [11, 11]]];
walls.add(key(WELL));
walls.add(key(TREE));

// A tile is road when a path runs through it.
const road = new Set<string>();
for (const path of PATHS)
  for (let i = 1; i < path.length; i++)
    for (let k = 0; k <= 1; k += 0.05)
      road.add(key([Math.floor(path[i - 1][0] + (path[i][0] - path[i - 1][0]) * k), Math.floor(path[i - 1][1] + (path[i][1] - path[i - 1][1]) * k)]));

export const isRoad = (tile: Tile) => road.has(key(tile));

export const isOpen = ([x, y]: Tile) => x >= 0 && y >= 0 && x < COLS && y < ROWS && !walls.has(key([x, y]));

/** The tile in front of a building, or of a villager's house for "home:Name". */
export function door(place: string): Tile {
  if (place.startsWith("home:")) {
    const [x, y] = VILLAGERS[place.slice(5)].home;
    return [x, y + 1];
  }
  const b = BUILDINGS.find((building) => building.id === place)!;
  return [b.x + Math.floor(b.w / 2), b.y + b.h];
}

/** The walk, without the starting tile. Roads are quicker than grass, so people keep to them. */
export function findPath(from: Tile, to: Tile): Tile[] {
  const cameFrom = new Map<string, Tile | null>([[key(from), null]]);
  const cost = new Map<string, number>([[key(from), 0]]);
  const frontier: Tile[] = [from];
  while (frontier.length) {
    // shortcut: a sorted array instead of a heap, fine for a map of 280 tiles.
    frontier.sort((a, b) => cost.get(key(a))! - cost.get(key(b))!);
    const tile = frontier.shift()!;
    if (key(tile) === key(to)) break;
    const [x, y] = tile;
    for (const next of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as Tile[]) {
      const total = cost.get(key(tile))! + (isRoad(next) ? 1 : 1.7);
      if (!isOpen(next) || total >= (cost.get(key(next)) ?? Infinity)) continue;
      cost.set(key(next), total);
      cameFrom.set(key(next), tile);
      frontier.push(next);
    }
  }
  const path: Tile[] = [];
  for (let t: Tile | null = to; t && cameFrom.get(key(t)); t = cameFrom.get(key(t))!) path.unshift(t);
  return path;
}
