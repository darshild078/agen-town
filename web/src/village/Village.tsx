import { useEffect, useRef, useState } from "react";
import { Vector3 } from "three";
import type { Plan, VillageEvent } from "../data";
import { demoEvents } from "./demo";
import { type Actor, direct, fastForward, newWorld, OFF_DUTY, roam, tick, type World } from "./director";
import { BUILDINGS, COLS, door, HOME_ROW, ROWS, type Tile, VILLAGERS } from "./map";
import { follow, NEIGHBOURS, separate, type Spot, spotAt, stand, turn, workingAt } from "./motion";
import { makePerson, type Person, pose, workStyle } from "./people3d";
import { anvilTop, createStage, type Stage } from "./stage3d";

// One step of the village logic. Drawing runs every frame in between, so walking is smooth.
const TICK_MS = 260;
const DEMO_EVENT_MS = 4800; // long enough to walk somewhere between events
// Real planning takes a while too: time for everyone to reach the table and hear the plan.
const DEMO_PAUSE_MS: Record<string, number> = { PLAN_REQUESTED: 22000, PLAN_CREATED: 8000 };
const SCALE = 1.3;
const PLACES = [...BUILDINGS.map((b) => b.id), ...Object.keys(VILLAGERS).map((n) => `home:${n}`)];

function knownTasks(world: World, plans: Plan[]) {
  for (const task of plans.flatMap((p) => p.tasks))
    if (task.agent) world.tasks[task.id] = { agent: task.agent, title: task.title };
}

const same = (a: Tile, b: Tile) => a[0] === b[0] && a[1] === b[1];

/** Which windows glow: the town hall, workplaces in use, and homes whose owner is asleep. */
function lights(actors: Record<string, Actor>) {
  const on = new Set<string>(["townhall"]);
  for (const [name, a] of Object.entries(actors)) {
    if (a.path.length) continue;
    if (a.doing === "sleeping") on.add(`home:${name}`);
    if (a.doing === "working" || a.doing === "reviewing")
      for (const place of PLACES) if (same(door(place), a.tile)) on.add(place);
  }
  return [...on].sort().join(" ");
}

const homeDoor = (name: string): [number, number] => [VILLAGERS[name].home + 0.5 - COLS / 2, HOME_ROW + 0.8 - ROWS / 2];

/** Which way a villager faces when standing still. */
function restingYaw(name: string, a: Actor, someoneBriefed: boolean) {
  if (name === "Chief") return someoneBriefed ? 0 : 0.2;
  if (a.doing === "briefing") return Math.PI / 2; // toward the Chief
  return 0;
}

export function Village({
  events,
  plans,
  onPick,
}: {
  events: VillageEvent[];
  plans: Plan[] | null;
  onPick?: (name: string) => void;
}) {
  const world = useRef(newWorld());
  const seen = useRef(0);
  const canvasHost = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const tags = useRef<Record<string, HTMLDivElement | null>>({});
  const bubbles = useRef<Record<string, HTMLDivElement | null>>({});
  const onScreen = useRef<Record<string, { x: number; y: number; hidden: boolean }>>({});
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  const [still] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [, redraw] = useState(0);
  const [talk, setTalk] = useState(true);
  const [demo, setDemo] = useState(false);
  const talkRef = useRef(talk);
  talkRef.current = talk;

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!still) roam(world.current); // strolling about is motion for show only
      for (const actor of Object.values(world.current.actors)) tick(actor, talkRef.current);
      redraw((n) => n + 1);
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [still]);

  // The 3D stage, and every frame: glide villagers, pose their joints, pin their names and words over them.
  useEffect(() => {
    const host = canvasHost.current!;
    const stage = createStage(host, still);
    stageRef.current = stage;
    const people: Record<string, Person> = {};
    for (const name of NEIGHBOURS) {
      const p = makePerson(name);
      p.root.scale.setScalar(SCALE);
      stage.land.add(p.root);
      people[name] = p;
    }
    const spots: Record<string, Spot> = {};
    const heights: Record<string, number> = {};
    const anchor = new Vector3();
    let lit = "";
    let last = performance.now();
    let frame = 0;

    const step = (now: number) => {
      frame = requestAnimationFrame(step);
      if (document.hidden || !host.offsetParent) {
        last = now;
        return;
      }
      const dt = Math.min((now - last) / 1000, 0.06);
      last = now;
      const t = now / 1000;
      const actors = world.current.actors;
      const lights_ = lights(actors);
      if (lights_ !== lit) stage.setLit(new Set((lit = lights_).split(" ")));
      stage.update(dt, t);
      const briefed = NEIGHBOURS.some((n) => actors[n].doing === "briefing" && !actors[n].path.length);
      const W = host.clientWidth;

      const doors = new Set<string>();
      const moved = NEIGHBOURS.map((name) => {
        const a = actors[name];
        const goal = stand(name, a, !still);
        const s = (spots[name] ??= spotAt(goal.x, goal.z));
        // More than a tile behind what the logic says: quicken to catch up.
        const behind = Math.min(2.5, Math.max(1, Math.hypot(goal.x - s.leadX, goal.z - s.leadZ)));
        const speed = follow(s, goal.x, goal.z, (behind * 1000) / (TICK_MS * a.pace), dt, still);
        return { goal, speed, s };
      });
      // Those indoors at home are out of the way.
      separate([...moved.filter((m) => !m.goal.inside).map((m) => m.s), ...stage.passersBy]);
      const labels: { x: number; y: number }[] = [];
      NEIGHBOURS.forEach((name, seed) => {
        const a = actors[name];
        const p = people[name];
        const { goal, speed, s } = moved[seed];
        const arrived = !a.path.length && Math.hypot(goal.x - s.x, goal.z - s.z) < 0.2;
        if (speed <= 0.12) {
          const face = goal.face ?? restingYaw(name, a, briefed);
          s.yaw = still ? face : turn(s.yaw, face, dt * 5);
        }
        // Up onto the floor or the tower once there; back to the ground on the way out.
        const rise = arrived ? (goal.y ?? 0) : 0;
        const h = (heights[name] = still ? rise : (heights[name] ?? 0) + (rise - (heights[name] ?? 0)) * Math.min(1, dt * 4));
        p.root.position.set(s.x, h, s.z);
        p.root.rotation.y = s.yaw;
        p.root.visible = !(goal.inside && arrived);
        // A house door stands open while its owner passes through.
        if (name in VILLAGERS && p.root.visible) {
          const [doorX, doorZ] = homeDoor(name);
          if (Math.hypot(s.x - doorX, s.z - doorZ) < 0.45 && (goal.inside || speed > 0.12)) doors.add(name);
        }
        const hit = pose(p, {
          speed,
          doing: a.doing,
          arrived,
          style: workStyle(name, workingAt(name, a)?.id),
          speaking: !!a.bubble,
          phase: s.phase,
          t,
          dt,
          seed,
          still,
        });
        if (hit) stage.spark(anvilTop());

        anchor.set(s.x, h + 0.86 * SCALE, s.z).add(stage.land.position);
        const at = stage.toScreen(anchor);
        onScreen.current[name] = at;
        const tag = tags.current[name];
        if (tag) {
          // Names never cover each other: one that would is stacked above.
          let y = at.y;
          while (labels.some((l) => Math.abs(l.x - at.x) < 62 && Math.abs(l.y - y) < 17)) y -= 17;
          labels.push({ x: at.x, y });
          tag.style.transform = `translate(${at.x.toFixed(1)}px, ${y.toFixed(1)}px)`;
          tag.style.zIndex = String(Math.round(at.y));
          tag.hidden = at.hidden;
        }
        const bubble = bubbles.current[name];
        if (bubble) {
          const half = bubble.offsetWidth / 2;
          const left = Math.min(Math.max(at.x - half, 6), W - 2 * half - 6);
          const top = Math.max(at.y - bubble.offsetHeight - 26, 6);
          bubble.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
          bubble.style.setProperty("--tail", `${(at.x - left).toFixed(1)}px`);
          bubble.style.opacity = "1"; // hidden until placed, so it never flashes in the corner
        }
      });
      stage.openDoors(doors);
      stage.render();
    };
    frame = requestAnimationFrame(step);

    // A click (not a drag to turn the world) on a villager opens their output.
    let down = { x: 0, y: 0 };
    const press = (e: PointerEvent) => void (down = { x: e.clientX, y: e.clientY });
    const pick = (e: PointerEvent) => {
      if (!pickRef.current || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      const box = host.getBoundingClientRect();
      const x = e.clientX - box.left, y = e.clientY - box.top;
      let best = "", near = 40; // px around the figure, which stands just below its name tag
      for (const [name, at] of Object.entries(onScreen.current)) {
        const d = Math.hypot(at.x - x, at.y + 18 - y);
        if (!at.hidden && d < near) [best, near] = [name, d];
      }
      if (best) pickRef.current(best);
    };
    host.addEventListener("pointerdown", press);
    host.addEventListener("pointerup", pick);
    return () => {
      host.removeEventListener("pointerdown", press);
      host.removeEventListener("pointerup", pick);
      cancelAnimationFrame(frame);
      stage.dispose();
      stageRef.current = null;
    };
  }, []);

  // Live events. The first batch is history, so nobody acts it out.
  useEffect(() => {
    if (demo || !events.length) return;
    const first = seen.current === 0;
    // Wait for the plans on first load: they say which villager each task belongs to.
    if (!plans) return;
    knownTasks(world.current, plans);
    for (const event of events) if (event.id > seen.current) direct(world.current, event);
    seen.current = events[events.length - 1].id;
    if (first) fastForward(world.current);
  }, [events, plans, demo]);

  useEffect(() => {
    if (!demo) return;
    world.current = newWorld();
    let next = 0;
    let timer = 0;
    const play = () => {
      if (next >= demoEvents.length) return;
      const event = demoEvents[next++];
      direct(world.current, event);
      timer = window.setTimeout(play, DEMO_PAUSE_MS[event.type] ?? DEMO_EVENT_MS);
    };
    timer = window.setTimeout(play, 1000);
    return () => {
      window.clearTimeout(timer);
      world.current = newWorld(); // back to the real village, rebuilt from history
      seen.current = 0;
    };
  }, [demo]);

  const actors = world.current.actors;

  return (
    <div className="village">
      <div className="controls">
        <button type="button" aria-pressed={demo} onClick={() => setDemo(!demo)}>
          {demo ? "Stop demo" : "Play demo"}
        </button>
        <label>
          <input type="checkbox" checked={!talk} onChange={(e) => setTalk(!e.target.checked)} /> Skip dialogues
        </label>
        {demo && <strong>Demo story, not real work</strong>}
        <span className="view">
          <button type="button" aria-label="Zoom in" onClick={() => stageRef.current?.zoom(0.8)}>
            +
          </button>
          <button type="button" aria-label="Zoom out" onClick={() => stageRef.current?.zoom(1.25)}>
            −
          </button>
          <button type="button" onClick={() => stageRef.current?.home()}>
            Reset view
          </button>
        </span>
      </div>

      <div className="stage">
        <div ref={canvasHost} className="world" role="img" aria-label="The village as a small 3D world. Drag to turn it, click a villager to see their output." />
        <div className="tiltshift" aria-hidden="true" />
        {NEIGHBOURS.map((name) => (
          <div key={name} className="tag" ref={(el) => void (tags.current[name] = el)} aria-hidden="true">
            <span>{name}</span>
            {name !== "Chief" && actors[name].note && !actors[name].bubble && (actors[name].doing === "working" || actors[name].doing === "reviewing") && (
              <small>{actors[name].note}</small>
            )}
            {actors[name].doing === "sleeping" && !actors[name].path.length && (
              <span className="zzz">
                <i>z</i>
                <i>z</i>
                <i>z</i>
              </span>
            )}
          </div>
        ))}
        {NEIGHBOURS.filter((name) => actors[name].bubble).map((name) => (
          <div key={name} className="bubble" ref={(el) => void (bubbles.current[name] = el)}>
            <b>{name}</b> {actors[name].bubble}
          </div>
        ))}
        <p className="hint">Drag to turn the village. Click a villager to see their work.</p>
      </div>

      <ul className="roster">
        {NEIGHBOURS.map((name) => (
          <li key={name}>
            <button type="button" className="link" onClick={() => onPick?.(name)}>
              <i style={{ background: VILLAGERS[name]?.color ?? "#3b4a8c" }} />
              <b>{name}</b> {name !== "Chief" && OFF_DUTY.includes(actors[name].doing) && "free, "}
              {actors[name].doing}
              {actors[name].note && `: ${actors[name].note}`}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
