export type Tile = [number, number];

export const COLS = 18;
export const ROWS = 12;
export const SIZE = 48;

export type Building = { id: string; label: string; x: number; y: number; w: number; h: number; roof: string };

export const BUILDINGS: Building[] = [
  { id: "library", label: "Library", x: 1, y: 0, w: 3, h: 2, roof: "#2f6f9f" },
  { id: "watchtower", label: "Watchtower", x: 5, y: 0, w: 2, h: 2, roof: "#4a5568" },
  { id: "townhall", label: "Town Hall", x: 8, y: 0, w: 3, h: 3, roof: "#2f5168" },
  { id: "court", label: "Court", x: 12, y: 0, w: 2, h: 2, roof: "#7a1f3d" },
  { id: "fields", label: "Fields", x: 15, y: 0, w: 3, h: 2, roof: "#6f8f2a" },
  { id: "forge", label: "Forge", x: 1, y: 4, w: 3, h: 2, roof: "#b5472b" },
  { id: "workshop", label: "Workshop", x: 5, y: 5, w: 3, h: 2, roof: "#8b4a9c" },
  { id: "training", label: "Training Grounds", x: 10, y: 5, w: 3, h: 2, roof: "#8a6d3b" },
  { id: "trading", label: "Trading Post", x: 14, y: 4, w: 3, h: 2, roof: "#b98a14" },
];

export const VILLAGERS: Record<string, { color: string; workplace: string; home: number }> = {
  Blacksmith: { color: "#d15a3a", workplace: "forge", home: 2 },
  Farmer: { color: "#8bb035", workplace: "fields", home: 4 },
  Weaver: { color: "#a95fbd", workplace: "workshop", home: 6 },
  Librarian: { color: "#4390c8", workplace: "library", home: 8 },
  Guard: { color: "#718096", workplace: "watchtower", home: 10 },
  Judge: { color: "#a82f56", workplace: "court", home: 12 },
  Merchant: { color: "#d9a41c", workplace: "trading", home: 14 },
};
export const HOME_ROW = 9;

const key = ([x, y]: Tile) => `${x},${y}`;

const walls = new Set<string>();
for (const b of BUILDINGS)
  for (let x = b.x; x < b.x + b.w; x++) for (let y = b.y; y < b.y + b.h; y++) walls.add(key([x, y]));
for (const v of Object.values(VILLAGERS)) walls.add(key([v.home, HOME_ROW]));

export const isOpen = ([x, y]: Tile) => x >= 0 && y >= 0 && x < COLS && y < ROWS && !walls.has(key([x, y]));

/** The tile in front of a building, or of a villager's house for "home:Name". */
export function door(place: string): Tile {
  if (place.startsWith("home:")) return [VILLAGERS[place.slice(5)].home, HOME_ROW + 1];
  const b = BUILDINGS.find((building) => building.id === place)!;
  return [b.x + Math.floor(b.w / 2), b.y + b.h];
}

/** Shortest walk by breadth-first search, without the starting tile. */
export function findPath(from: Tile, to: Tile): Tile[] {
  const cameFrom = new Map<string, Tile | null>([[key(from), null]]);
  const queue: Tile[] = [from];
  while (queue.length) {
    const tile = queue.shift()!;
    if (key(tile) === key(to)) break;
    const [x, y] = tile;
    for (const next of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as Tile[]) {
      if (isOpen(next) && !cameFrom.has(key(next))) {
        cameFrom.set(key(next), tile);
        queue.push(next);
      }
    }
  }
  const path: Tile[] = [];
  for (let t: Tile | null = to; t && cameFrom.get(key(t)); t = cameFrom.get(key(t))!) path.unshift(t);
  return path;
}
