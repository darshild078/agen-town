// Run with: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { demoEvents } from "./demo.ts";
import { attend, direct, fastForward, newWorld, roam, tick, type World } from "./director.ts";
import { BENCHES, BUILDINGS, CHAT_SPOTS, door, findPath, isOpen, VILLAGERS, WAIT_SPOTS, WATER_SPOT } from "./map.ts";

const event = (type: string, payload: Record<string, any>, task_id: number | null = 1, agent: string | null = null) => ({
  id: 1,
  type,
  payload,
  task_id,
  agent,
  at: "",
});

const settle = (world: World) => {
  for (let i = 0; i < 2000; i++) for (const a of Object.values(world.actors)) tick(a, true);
};

test("every door can be walked to from every home, without crossing buildings", () => {
  const places = [...BUILDINGS.map((b) => b.id), ...Object.keys(VILLAGERS).map((n) => `home:${n}`)];
  for (const from of places)
    for (const to of places) {
      const path = findPath(door(from), door(to));
      assert.ok(from === to || path.length > 0, `${from} -> ${to}`);
      assert.ok(path.every(isOpen));
    }
});

test("a job: briefed at the Town Hall, works at the forge, goes home to sleep", () => {
  const world = newWorld();
  const smith = world.actors.Blacksmith;
  direct(world, event("TASK_ASSIGNED", { agent: "Blacksmith", brief: "Make a hook" }));
  settle(world);
  assert.equal(smith.doing, "briefing");
  direct(world, event("AGENT_REPLY", { text: "Right away." }));
  settle(world);
  assert.deepEqual([smith.doing, smith.tile], ["working", door("forge")]);
  direct(world, event("TOOL_EXECUTED", { tool: "Read", target: "a\\b.py" }));
  settle(world);
  assert.deepEqual([smith.tile, smith.note], [door("library"), "Reading b.py"]);
  direct(world, event("RUN_FINISHED", { outcome: "completed" }));
  settle(world);
  assert.deepEqual([smith.doing, smith.tile], ["sleeping", door("home:Blacksmith")]);
});

test("nobody is left talking: the Chief goes back to work, an asker goes home once answered", () => {
  const world = newWorld();
  direct(world, event("MESSAGE_SENT", { type: "review_findings", from: "Owner", to: "Blacksmith", body: "x" }));
  direct(world, event("MESSAGE_SENT", { type: "question", from: "Weaver", to: "Farmer", body: "x" }));
  direct(world, event("MESSAGE_REPLIED", { from: "Farmer", to: "Weaver", body: "y" }));
  settle(world);
  const { Chief, Weaver, Farmer } = world.actors;
  assert.deepEqual([Chief.doing, Weaver.doing, Farmer.doing], ["working", "sleeping", "sleeping"]);
});

test("a run lost in a crash sends the villager home", () => {
  const world = newWorld();
  direct(world, event("TASK_ASSIGNED", { agent: "Farmer", brief: "x" }));
  direct(world, event("TASK_STATUS_CHANGED", { from: "running", to: "failed" }));
  settle(world);
  assert.equal(world.actors.Farmer.doing, "sleeping");
});

test("history is applied at once", () => {
  const world = newWorld();
  direct(world, event("TASK_ASSIGNED", { agent: "Weaver", brief: "x" }));
  direct(world, event("TOOL_EXECUTED", { tool: "Write", target: "x" }));
  fastForward(world);
  assert.deepEqual([world.actors.Weaver.tile, world.actors.Weaver.doing], [door("workshop"), "working"]);
});

test("the whole demo plays and everyone ends up asleep", () => {
  const world = newWorld();
  for (const e of demoEvents) {
    direct(world, e);
    for (let i = 0; i < 30; i++) for (const a of Object.values(world.actors)) tick(a, true);
  }
  settle(world);
  for (const name of Object.keys(VILLAGERS)) assert.equal(world.actors[name].doing, "sleeping", name);
});

test("villagers turn the short way round, even across the back", async () => {
  const { turn } = await import("./motion.ts");
  assert.ok(Math.abs(turn(3.0, -3.0, 0.1) - 3.1) < 1e-9, "from 3.0 toward -3.0 goes up through pi");
  assert.equal(turn(0, 0.05, 0.1), 0.05);
  assert.equal(turn(0, -1, 0.1), -0.1);
});

test("a reviewer reading the work speaks for itself and does not move the author", () => {
  const world = newWorld();
  world.tasks[1] = { agent: "Blacksmith", title: "t" };
  direct(world, event("TOOL_EXECUTED", { tool: "Read", target: "a.py" }, 1, "Judge"));
  direct(world, event("AGENT_REPLY", { text: "Looks sound." }, 1, "Judge"));
  assert.equal(world.actors.Blacksmith.queue.length, 0);
  assert.deepEqual(world.actors.Judge.queue, [{ say: "Looks sound." }]);
});

const run = (world: World, ticks: number) => {
  for (let i = 0; i < ticks; i++) for (const a of Object.values(world.actors)) tick(a, true);
};

test("walking is a walk: about a second per tile", () => {
  const world = newWorld();
  const smith = world.actors.Blacksmith;
  direct(world, event("TASK_ASSIGNED", { agent: "Blacksmith", brief: "x" }));
  const from = String(smith.tile);
  const visited = new Set<string>();
  for (let i = 0; i < 20; i++) {
    run(world, 1);
    visited.add(String(smith.tile));
  }
  visited.delete(from);
  assert.ok(visited.size >= 3 && visited.size <= 6, `${visited.size} tiles in 5 seconds`);
});

test("a villager stays a moment at a workplace, and skips trips already out of date", () => {
  const world = newWorld();
  const smith = world.actors.Blacksmith;
  world.tasks[1] = { agent: "Blacksmith", title: "t" };
  direct(world, event("TOOL_EXECUTED", { tool: "Edit", target: "a.py" }));
  for (let i = 0; i < 400 && smith.doing !== "working"; i++) run(world, 1);
  for (const target of ["b.py", "c.py", "d.py"]) direct(world, event("TOOL_EXECUTED", { tool: "Read", target }));
  assert.equal(smith.queue.length, 3, "one trip, to the newest file");
  run(world, 20);
  assert.deepEqual([smith.tile, smith.note], [door("forge"), "Writing a.py"]);
  settle(world);
  assert.deepEqual([smith.tile, smith.note], [door("library"), "Reading d.py"]);
});

test("a free villager lives its own life, and a task cuts that short at once", () => {
  const world = newWorld();
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const seen = new Set<string>();
  for (let i = 0; i < 6000; i++) {
    roam(world, random);
    run(world, 1);
    for (const a of Object.values(world.actors)) seen.add(a.doing);
  }
  for (const doing of ["resting", "sweeping", "watering", "chatting", "sleeping"]) assert.ok(seen.has(doing), doing);
  assert.ok(!seen.has("reviewing") && !seen.has("briefing"), "time off never looks like work");
  assert.equal(world.actors.Chief.doing, "working");

  direct(world, event("TASK_ASSIGNED", { agent: "Farmer", brief: "x" }));
  const farmer = world.actors.Farmer;
  assert.ok(farmer.queue.every((s) => !s.idle) && !farmer.off && !farmer.pause);
  for (let i = 0; i < 400 && farmer.doing !== "briefing"; i++) {
    roam(world, random);
    run(world, 1);
  }
  assert.equal(farmer.doing, "briefing");
});

test("people keep to the roads", async () => {
  const { isRoad } = await import("./map.ts");
  const path = findPath(door("forge"), door("trading"));
  assert.ok(path.filter(isRoad).length >= path.length - 3, JSON.stringify(path));
});

test("work is done inside the building, and a visitor does not stand on the owner", async () => {
  const { frame, stand, workingAt } = await import("./motion.ts");
  const world = newWorld();
  world.tasks[1] = { agent: "Blacksmith", title: "t" };
  direct(world, event("TOOL_EXECUTED", { tool: "Edit", target: "a.py" }));
  settle(world);
  const smith = world.actors.Blacksmith;
  const forge = BUILDINGS.find((b) => b.id === "forge")!;
  assert.equal(workingAt("Blacksmith", smith)?.id, "forge");
  const { cx, cz, w, d } = frame(forge);
  const at = stand("Blacksmith", smith, true);
  assert.ok(Math.abs(at.x - cx) < w / 2 && Math.abs(at.z - cz) < d / 2);
  assert.equal(at.room, "forge"); // out of sight from the village, seen by going in
  const visitor = stand("Farmer", smith, true);
  assert.ok(Math.hypot(visitor.x - at.x, visitor.z - at.z) > 0.4);
});

test("the council: all are summoned to their own seats, then only those with work stay and go to it", async () => {
  const { stand, ELBOW_ROOM, separate, spotAt } = await import("./motion.ts");
  const world = newWorld();
  const names = Object.keys(VILLAGERS);
  direct(world, event("PLAN_REQUESTED", { goal: "g" }, null));
  settle(world);
  assert.deepEqual(names.map((n) => world.actors[n].doing), names.map(() => "meeting"));
  const seats = ["Chief", ...names].map((n) => stand(n, world.actors[n], true));
  for (const [i, a] of seats.entries())
    for (const b of seats.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.z - b.z) >= ELBOW_ROOM, "own seat");

  direct(world, event("PLAN_CREATED", { tasks: 1, agents: ["Weaver"] }, null));
  settle(world);
  assert.deepEqual(
    names.map((n) => world.actors[n].doing),
    names.map((n) => (n === "Weaver" ? "meeting" : "sleeping")),
  );
  direct(world, event("TASK_ASSIGNED", { agent: "Weaver", brief: "x" }));
  direct(world, event("AGENT_REPLY", { text: "On it." }));
  settle(world);
  assert.deepEqual([world.actors.Weaver.doing, world.actors.Weaver.tile], ["working", door("workshop")]);

  const crowd = [spotAt(0, 0), spotAt(0, 0), spotAt(0.1, 0)];
  for (let i = 0; i < 20; i++) separate(crowd);
  for (const [i, a] of crowd.entries())
    for (const b of crowd.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > ELBOW_ROOM - 0.02);
});

test("every door and time-off spot can be walked to", () => {
  const spots = [
    ...BUILDINGS.map((b) => door(b.id)),
    ...Object.keys(VILLAGERS).map((n) => door(`home:${n}`)),
    ...BENCHES,
    ...CHAT_SPOTS.flat(),
    WATER_SPOT,
    ...WAIT_SPOTS,
  ];
  for (const spot of spots) {
    assert.ok(isOpen(spot), `${spot} is built on`);
    assert.deepEqual(findPath(door("townhall"), spot).at(-1) ?? door("townhall"), spot, `no way to ${spot}`);
  }
});

test("work waiting on the owner brings its author to the Town Hall, after the job in hand", () => {
  const world = newWorld();
  world.tasks[1] = { agent: "Blacksmith", title: "t" };
  direct(world, event("TOOL_EXECUTED", { tool: "Edit", target: "a.py" }));
  attend(world, ["Blacksmith"]); // still has the file to write
  settle(world);
  assert.deepEqual([world.actors.Blacksmith.doing, world.actors.Blacksmith.tile], ["working", door("forge")]);

  direct(world, event("RUN_FINISHED", { outcome: "completed" }));
  attend(world, ["Blacksmith"]);
  attend(world, ["Blacksmith"]); // calling again changes nothing
  settle(world);
  assert.deepEqual([world.actors.Blacksmith.doing, world.actors.Blacksmith.tile], ["waiting", WAIT_SPOTS[0]]);

  attend(world, []);
  settle(world);
  assert.deepEqual([world.actors.Blacksmith.doing, world.actors.Blacksmith.tile], ["sleeping", door("home:Blacksmith")]);
});
