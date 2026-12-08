// Turns saved events into what villagers do. Display only: nothing here ever reaches the engine.
import type { VillageEvent } from "../data";
import { BENCHES, CHAT_SPOTS, door, findPath, isOpen, type Tile, VILLAGERS, WAIT_SPOTS, WATER_SPOT } from "./map.ts";

export type Doing =
  | "sleeping" | "walking" | "meeting" | "briefing" | "working" | "reviewing" | "talking" | "waiting"
  | "roaming" | "resting" | "sweeping" | "watering" | "chatting";

/** Time off. Nothing here may look like work on a task. */
export const OFF_DUTY: Doing[] = ["sleeping", "roaming", "resting", "sweeping", "watering", "chatting"];

// `idle` steps are decoration and give way to real events. `tool` trips are replaced by newer ones.
export type Step = { idle?: boolean; tool?: boolean } & (
  | { go: string | Tile }
  | { say: string; ticks?: number }
  | { doing: Doing; note?: string }
  | { wait: number }
);

export type Actor = {
  tile: Tile;
  path: Tile[];
  queue: Step[];
  bubble: string;
  bubbleTicks: number;
  doing: Doing;
  note: string;
  wait: number; // ticks until the current stride reaches its tile
  pace: number; // ticks per tile
  pause: number; // ticks of lingering over something
  stay: number; // ticks before leaving a workplace for another
  off: boolean; // following a routine of its own
  spot: string; // the bench or chat spot taken
};

export type World = {
  actors: Record<string, Actor>;
  tasks: Record<number, { agent: string; title: string }>;
  briefed: Record<string, boolean>; // waiting for the villager's first reply
  finished: string[]; // real titles, for idle chatter
};

const SAY_TICKS = 18;
const LISTEN_TICKS = 16; // hear who got what before leaving
const QUEUE_LIMIT = 14;
const STAY_TICKS = 32; // about 8 seconds at a workplace before a tool call sends them elsewhere
// Ticks per tile: ambling when free, walking when there is work, hurrying when far behind the events.
const AMBLE = 6;
const WALK = 4;
const HURRY = 2;
const BEHIND = 5; // queued steps

const actor = (tile: Tile): Actor => ({
  tile,
  path: [],
  queue: [],
  bubble: "",
  bubbleTicks: 0,
  doing: "sleeping",
  note: "",
  wait: 0,
  pace: WALK,
  pause: 0,
  stay: 0,
  off: false,
  spot: "",
});

export function newWorld(): World {
  const actors: Record<string, Actor> = { Chief: actor(door("townhall")) };
  actors.Chief.doing = "working";
  for (const name of Object.keys(VILLAGERS)) actors[name] = actor(door(`home:${name}`));
  return { actors, tasks: {}, briefed: {}, finished: [] };
}

export const short = (text: unknown, length = 70) => {
  const line = String(text ?? "").split("\n")[0];
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
};

const summon: Step[] = [{ doing: "walking" }, { go: "townhall" }, { doing: "meeting" }];

/** Seated at the council table, or on the way to it. */
const atTable = (a: Actor) =>
  a.doing === "meeting" || a.queue.some((s) => "doing" in s && s.doing === "meeting");

const home = (name: string): Step[] => [{ doing: "walking" }, { go: `home:${name}` }, { doing: "sleeping" }];

/** Queue what an event means for each villager involved. */
export function direct(world: World, event: VillageEvent): void {
  const p = event.payload;
  const task = event.task_id === null ? undefined : world.tasks[event.task_id];
  const add = (name: string | undefined, ...steps: Step[]) => {
    const who = name ? world.actors[name] : undefined;
    if (!who) return;
    if (who.off) interrupt(who);
    // Only the latest file matters: drop trips to earlier ones that have not started.
    if (steps.some((s) => s.tool)) who.queue = who.queue.filter((s) => !s.tool);
    who.queue.push(...steps);
    // A fast run outpaces the walking: drop old chatter before falling far behind.
    while (who.queue.length > QUEUE_LIMIT) {
      const spare = who.queue.findIndex((s) => "say" in s);
      who.queue.splice(spare < 0 ? 0 : spare, 1);
    }
  };
  const workAt = (name: string, place: string, note: string): Step[] => [
    { doing: "walking" },
    { go: place },
    { doing: "working", note },
  ];

  switch (event.type) {
    case "PLAN_REQUESTED":
      // Everyone is called to the council table while the Chief splits up the goal.
      for (const name of Object.keys(VILLAGERS))
        if (OFF_DUTY.includes(world.actors[name].doing) || world.actors[name].doing === "meeting")
          add(name, ...summon);
      add("Chief", { say: `Everyone to the table. New goal: ${short(p.goal)}` });
      break;
    case "PLAN_CREATED": {
      const given: string[] = p.agents ?? [];
      // Those with a task stay seated until it starts. The rest are free to go.
      for (const name of Object.keys(VILLAGERS))
        if (!given.includes(name) && atTable(world.actors[name])) add(name, { wait: LISTEN_TICKS }, ...home(name));
      const who = given.length ? ` for ${given.join(" and ")}` : "";
      add("Chief", { say: `${p.tasks} task${p.tasks === 1 ? "" : "s"}${who}. Your approval, please.` });
      break;
    }
    case "PLAN_FAILED":
      for (const name of Object.keys(VILLAGERS))
        if (atTable(world.actors[name])) add(name, ...home(name));
      break;
    case "TASK_ASSIGNED": {
      if (event.task_id !== null)
        world.tasks[event.task_id] = { agent: p.agent, title: task?.title ?? short(p.brief, 40) };
      world.briefed[p.agent] = true;
      add(p.agent, { doing: "walking" }, { go: "townhall" }, { doing: "briefing" });
      add("Chief", { say: `${p.agent}: ${short(p.brief)}` });
      break;
    }
    case "AGENT_REPLY":
      if (!task) break;
      // A reviewer or an answerer speaking about someone else's task.
      if (event.agent && event.agent !== task.agent) {
        add(event.agent, { say: short(p.text) });
        break;
      }
      if (world.briefed[task.agent]) {
        delete world.briefed[task.agent];
        add(task.agent, { say: short(p.text) }, ...workAt(task.agent, VILLAGERS[task.agent]?.workplace, task.title));
      } else add(task.agent, { say: short(p.text) });
      break;
    case "TOOL_EXECUTED": {
      if (!task || !VILLAGERS[task.agent] || (event.agent && event.agent !== task.agent)) break;
      delete world.briefed[task.agent];
      const file = String(p.target ?? "").split(/[\\/]/).pop();
      const writing = p.tool === "Edit" || p.tool === "Write";
      const trip = workAt(
        task.agent,
        writing ? VILLAGERS[task.agent].workplace : "library",
        `${writing ? "Writing" : "Reading"} ${file}`,
      );
      add(task.agent, ...trip.map((s) => ({ ...s, tool: true })));
      break;
    }
    case "TESTS_RUN":
      if (task)
        add(task.agent, ...workAt(task.agent, "training", "Testing"), {
          say: p.passed ? "The tests pass." : "The tests fail.",
        });
      break;
    case "REVIEW_STARTED":
      for (const name of p.reviewers ?? [])
        add(name, { doing: "walking" }, { go: VILLAGERS[name]?.workplace }, { doing: "reviewing", note: task?.title });
      break;
    case "REVIEW_COMPLETED":
      for (const [name, findings] of Object.entries(p.findings ?? {}))
        add(name, { say: short(findings) }, ...home(name));
      break;
    case "REVIEW_FAILED":
      add(p.reviewer, { say: "I could not finish the review." }, ...home(p.reviewer));
      break;
    case "APPROVAL_REQUIRED":
      add("Chief", { say: `Look closely: ${p.reasons.join(", ")}` });
      break;
    case "MESSAGE_SENT":
    case "MESSAGE_REPLIED": {
      const sender = p.from === "Owner" ? "Chief" : p.from;
      // A question is carried to the other's workplace, and the answer is given there.
      const place = VILLAGERS[event.type === "MESSAGE_REPLIED" ? sender : p.to]?.workplace;
      const walk: Step[] = sender !== "Chief" && place ? [{ doing: "walking" }, { go: place }] : [];
      add(sender, ...walk, { doing: "talking", note: `to ${p.to}` }, { say: `To ${p.to}: ${short(p.body)}` });
      // Someone who asked a question stays to hear the answer.
      if (sender === "Chief") add(sender, { doing: "working" });
      else if (p.type !== "question") add(sender, ...home(sender));
      if (event.type === "MESSAGE_REPLIED" && p.to !== "Chief") add(p.to, ...home(p.to));
      break;
    }
    case "TASK_BLOCKED":
      if (task) add(task.agent, { say: `I'm stuck: ${short(p.reason)}` });
      break;
    case "RUN_FINISHED":
      if (!task) break;
      delete world.briefed[task.agent];
      if (p.outcome === "rate_limited") add(task.agent, { say: "Usage limit. I'll rest." });
      if (p.outcome === "failed") add(task.agent, { say: "That did not work." });
      add(task.agent, ...home(task.agent));
      break;
    case "TASK_STATUS_CHANGED":
      // A run lost to a crash is failed on restart and never reports that it finished.
      if (task && p.from === "running" && p.to === "failed") add(task.agent, ...home(task.agent));
      // A cancelled task leaves nobody waiting at the table for it.
      if (task && p.to === "cancelled" && world.actors[task.agent] && atTable(world.actors[task.agent]))
        add(task.agent, ...home(task.agent));
      break;
    case "MERGE_COMPLETED":
      add("Chief", { say: `Added to ${p.into}.` });
      break;
    case "MERGE_FAILED":
      add("Chief", { say: "That could not be added." });
      break;
    case "TASK_COMPLETED":
      if (task) {
        world.finished = [...world.finished.slice(-4), task.title];
        add("Chief", { say: `Done: ${short(task.title, 50)}` });
      }
      break;
  }
}

/** Real work calls: whatever they were doing for themselves stops here. */
function interrupt(a: Actor): void {
  a.queue = a.queue.filter((s) => !s.idle);
  a.path = [];
  a.pause = 0;
  a.off = false;
  a.spot = "";
  if (a.doing !== "sleeping") a.doing = "roaming";
}

const target = (go: string | Tile): Tile => (typeof go === "string" ? door(go) : go);

/** Advance one villager by one tick. `talk` off skips speech bubbles. */
export function tick(a: Actor, talk: boolean): void {
  if (a.bubbleTicks > 0 && --a.bubbleTicks === 0) a.bubble = "";
  if (a.stay > 0) a.stay--;
  if (a.wait > 0 && --a.wait > 0) return;
  if (a.path.length) {
    a.tile = a.path.shift()!;
    a.pace = a.queue.filter((s) => !s.idle).length > BEHIND ? HURRY : a.off ? AMBLE : WALK;
    a.wait = a.pace;
    return;
  }
  if (a.pause > 0) {
    a.pause--;
    return;
  }
  if (a.bubbleTicks > 0) return;
  while (a.queue.length) {
    const step = a.queue[0];
    // Finish a moment's work before walking off to another place.
    if (a.stay > 0 && "doing" in step && step.doing === "walking") {
      const next = a.queue.find((s) => "go" in s);
      if (next && "go" in next && String(target(next.go)) !== String(a.tile)) return;
    }
    a.queue.shift();
    if ("go" in step) {
      a.path = findPath(a.tile, target(step.go));
      if (a.path.length) return;
    } else if ("say" in step) {
      if (!talk) continue;
      a.bubble = step.say;
      a.bubbleTicks = step.ticks ?? SAY_TICKS;
      return;
    } else if ("wait" in step) {
      a.pause = step.wait;
      return;
    } else {
      a.doing = step.doing;
      a.note = step.note ?? "";
      if (step.tool && step.doing === "working") a.stay = STAY_TICKS;
    }
  }
}

/** Jump to where the history leaves everyone, with no walking or talking. */
export function fastForward(world: World): void {
  for (const a of Object.values(world.actors)) {
    for (const step of a.queue) {
      if ("go" in step) a.tile = target(step.go);
      else if ("doing" in step) {
        a.doing = step.doing;
        a.note = step.note ?? "";
      }
    }
    a.queue = [];
    a.path = [];
    a.bubble = "";
    a.bubbleTicks = a.wait = a.pause = a.stay = 0;
  }
}

/**
 * Those with work waiting on the owner stand outside the Town Hall until it is dealt with.
 * Safe to call on every tick; anyone with a job still to do finishes it first.
 */
export function attend(world: World, waiting: string[]): void {
  Object.keys(VILLAGERS).forEach((name, i) => {
    const a = world.actors[name];
    const last = [...a.queue].reverse().find((s) => "doing" in s && !s.idle);
    const heading = last && "doing" in last ? last.doing : a.doing; // what they will be doing once they get there
    if (!waiting.includes(name)) {
      if (heading === "waiting") a.queue.push(...home(name));
      return;
    }
    if (!OFF_DUTY.includes(heading)) return;
    interrupt(a);
    a.queue = a.queue.filter((s) => "say" in s); // no need to go home first
    a.queue.push({ doing: "walking" }, { go: WAIT_SPOTS[i] }, { doing: "waiting" });
  });
}

const isFree = (a: Actor) =>
  OFF_DUTY.includes(a.doing) && !a.queue.length && !a.path.length && !a.wait && !a.pause && !a.bubbleTicks;

/** Decoration only: a villager with no task goes about town life. */
export function roam(world: World, random: () => number = Math.random): void {
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
  const between = (from: number, to: number) => from + Math.floor(random() * (to - from));
  const taken = (spot: string) => Object.values(world.actors).some((a) => a.spot === spot);

  const send = (a: Actor, where: Tile, doing: Doing, ticks: number, spot = "", say = "") => {
    a.off = true;
    a.spot = spot;
    const steps: Step[] = [{ doing: "roaming" }, { go: where }, { doing }];
    if (say) steps.push({ say });
    steps.push({ wait: ticks });
    a.queue.push(...steps.map((s) => ({ ...s, idle: true })));
  };

  for (const [name, a] of Object.entries(world.actors)) {
    // The Chief stays at the Town Hall. The random wait keeps everyone from setting off at once.
    if (name === "Chief" || !isFree(a) || random() > 0.06) continue;
    a.spot = "";
    const home = door(`home:${name}`);
    const news = world.finished.length ? `Heard "${short(pick(world.finished), 30)}" got done.` : "";
    const choice = random();

    if (choice < 0.28) {
      const spot: Tile = [between(0, 18), random() < 0.5 ? 3 : 8];
      if (isOpen(spot)) send(a, spot, "roaming", between(10, 30));
    } else if (choice < 0.48) {
      const bench = BENCHES.findIndex((_, i) => !taken(`bench:${i}`));
      if (bench >= 0) send(a, BENCHES[bench], "resting", between(50, 120), `bench:${bench}`);
    } else if (choice < 0.6) {
      send(a, home, "sweeping", between(30, 70));
    } else if (choice < 0.72) {
      if (taken("well")) continue;
      send(a, WATER_SPOT, "watering", between(16, 30), "well");
    } else if (choice < 0.86) {
      const friend = pick(
        Object.entries(world.actors).filter(([n, o]) => n !== name && n !== "Chief" && isFree(o)),
      )?.[1];
      const spot = CHAT_SPOTS.findIndex((_, i) => !taken(`chat:${i}:0`) && !taken(`chat:${i}:1`));
      if (!friend || spot < 0) continue;
      const ticks = between(50, 100);
      send(a, CHAT_SPOTS[spot][0], "chatting", ticks, `chat:${spot}:0`, news);
      send(friend, CHAT_SPOTS[spot][1], "chatting", ticks, `chat:${spot}:1`);
    } else {
      send(a, home, "sleeping", between(60, 160));
    }
  }
}
