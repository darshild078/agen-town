// Turns saved events into what villagers do. Display only: nothing here ever reaches the engine.
import type { VillageEvent } from "../data";
import { door, findPath, isOpen, type Tile, VILLAGERS } from "./map.ts";

export type Doing = "sleeping" | "walking" | "briefing" | "working" | "reviewing" | "talking" | "roaming";

export type Step =
  | { go: string | Tile }
  | { say: string; ticks?: number }
  | { doing: Doing; note?: string };

export type Actor = {
  tile: Tile;
  path: Tile[];
  queue: Step[];
  bubble: string;
  bubbleTicks: number;
  doing: Doing;
  note: string;
};

export type World = {
  actors: Record<string, Actor>;
  tasks: Record<number, { agent: string; title: string }>;
  briefed: Record<string, boolean>; // waiting for the villager's first reply
  finished: string[]; // real titles, for idle chatter
};

const SAY_TICKS = 18;
const QUEUE_LIMIT = 14;

const actor = (tile: Tile): Actor => ({
  tile,
  path: [],
  queue: [],
  bubble: "",
  bubbleTicks: 0,
  doing: "sleeping",
  note: "",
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

const home = (name: string): Step[] => [{ doing: "walking" }, { go: `home:${name}` }, { doing: "sleeping" }];

/** Queue what an event means for each villager involved. */
export function direct(world: World, event: VillageEvent): void {
  const p = event.payload;
  const task = event.task_id === null ? undefined : world.tasks[event.task_id];
  const add = (name: string | undefined, ...steps: Step[]) => {
    const who = name ? world.actors[name] : undefined;
    if (!who) return;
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
      add("Chief", { say: `New goal: ${short(p.goal)}` });
      break;
    case "PLAN_CREATED":
      add("Chief", { say: `${p.tasks} task${p.tasks === 1 ? "" : "s"} planned. Your approval, please.` });
      break;
    case "TASK_ASSIGNED": {
      if (event.task_id !== null)
        world.tasks[event.task_id] = { agent: p.agent, title: task?.title ?? short(p.brief, 40) };
      world.briefed[p.agent] = true;
      const [x, y] = door("townhall");
      add(p.agent, { doing: "walking" }, { go: [x - 1, y] }, { doing: "briefing" });
      add("Chief", { say: short(p.brief) });
      break;
    }
    case "AGENT_REPLY":
      if (!task) break;
      if (world.briefed[task.agent]) {
        delete world.briefed[task.agent];
        add(task.agent, { say: short(p.text) }, ...workAt(task.agent, VILLAGERS[task.agent]?.workplace, task.title));
      } else add(task.agent, { say: short(p.text) });
      break;
    case "TOOL_EXECUTED": {
      if (!task || !VILLAGERS[task.agent]) break;
      delete world.briefed[task.agent];
      const file = String(p.target ?? "").split(/[\\/]/).pop();
      const writing = p.tool === "Edit" || p.tool === "Write";
      add(
        task.agent,
        ...workAt(
          task.agent,
          writing ? VILLAGERS[task.agent].workplace : "library",
          `${writing ? "Writing" : "Reading"} ${file}`,
        ),
      );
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
      break;
    case "MERGE_COMPLETED":
      add("Chief", { say: `Merged into ${p.into}.` });
      break;
    case "MERGE_FAILED":
      add("Chief", { say: "That merge failed." });
      break;
    case "TASK_COMPLETED":
      if (task) {
        world.finished = [...world.finished.slice(-4), task.title];
        add("Chief", { say: `Done: ${short(task.title, 50)}` });
      }
      break;
  }
}

/** Advance one villager by one tick. `talk` off skips speech bubbles. */
export function tick(a: Actor, talk: boolean): void {
  if (a.bubbleTicks > 0 && --a.bubbleTicks === 0) a.bubble = "";
  if (a.path.length) {
    a.tile = a.path.shift()!;
    return;
  }
  if (a.bubbleTicks > 0) return;
  while (a.queue.length) {
    const step = a.queue.shift()!;
    if ("go" in step) {
      const target = typeof step.go === "string" ? door(step.go) : step.go;
      a.path = findPath(a.tile, target);
      if (a.path.length) return;
    } else if ("say" in step) {
      if (!talk) continue;
      a.bubble = step.say;
      a.bubbleTicks = step.ticks ?? SAY_TICKS;
      return;
    } else {
      a.doing = step.doing;
      a.note = step.note ?? "";
    }
  }
}

/** Jump to where the history leaves everyone, with no walking or talking. */
export function fastForward(world: World): void {
  for (const a of Object.values(world.actors)) {
    for (const step of a.queue) {
      if ("go" in step) a.tile = typeof step.go === "string" ? door(step.go) : step.go;
      else if ("doing" in step) {
        a.doing = step.doing;
        a.note = step.note ?? "";
      }
    }
    a.queue = [];
    a.path = [];
    a.bubble = "";
  }
}

/** Decoration only: now and then a sleeping villager takes a stroll. */
export function roam(world: World, random: () => number = Math.random): void {
  for (const [name, a] of Object.entries(world.actors)) {
    if (name === "Chief" || a.doing !== "sleeping" || a.queue.length || a.path.length || random() > 0.002) continue;
    const spot: Tile = [Math.floor(random() * 18), random() < 0.5 ? 3 : 8];
    if (!isOpen(spot)) continue;
    const news = world.finished[Math.floor(random() * world.finished.length)];
    a.queue.push(
      { doing: "roaming" },
      { go: spot },
      ...(news ? [{ say: `Heard "${short(news, 30)}" got done.` }] : []),
      ...home(name),
    );
  }
}
