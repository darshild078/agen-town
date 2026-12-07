// Run with: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { demoEvents } from "./demo.ts";
import { direct, fastForward, newWorld, tick, type World } from "./director.ts";
import { BUILDINGS, door, findPath, isOpen, VILLAGERS } from "./map.ts";

const event = (type: string, payload: Record<string, any>, task_id: number | null = 1) => ({
  id: 1,
  type,
  payload,
  task_id,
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
