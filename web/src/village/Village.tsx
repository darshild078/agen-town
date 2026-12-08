import { useEffect, useRef, useState } from "react";
import { Vector3 } from "three";
import type { Plan, VillageEvent } from "../data";
import { awaitingOwner, needsYou } from "../plans";
import { demoEvents } from "./demo";
import { type Actor, attend, direct, fastForward, newWorld, roam, tick, type World } from "./director";
import { BUILDINGS, door, type Tile, VILLAGERS } from "./map";
import { follow, NEIGHBOURS, separate, type Spot, spotAt, stand, turn, workingAt } from "./motion";
import { makePerson, type Person, pose, workStyle } from "./people3d";
import { skyAt } from "./sky";
import { anvilTop, createStage, roofOf, type Stage } from "./stage3d";
import { type Bench, Workbench } from "./Workbench";

// One step of the village logic. Drawing runs every frame in between, so walking is smooth.
const TICK_MS = 260;
const DEMO_EVENT_MS = 4800; // long enough to walk somewhere between events
// Real planning takes a while too: time for everyone to reach the table and hear the plan.
const DEMO_PAUSE_MS: Record<string, number> = { PLAN_REQUESTED: 22000, PLAN_CREATED: 8000 };
const SCALE = 1.3;
const BENCH_PX = 372; // the changes panel and its margin
const AT_WORK = ["working", "reviewing"];
const hourNow = () => {
  const now = new Date();
  return now.getHours() + now.getMinutes() / 60;
};
const PLACES = [...BUILDINGS.map((b) => b.id), ...Object.keys(VILLAGERS).map((n) => `home:${n}`)];

function knownTasks(world: World, plans: Plan[]) {
  for (const task of plans.flatMap((p) => p.tasks))
    if (task.agent) world.tasks[task.id] = { agent: task.agent, title: task.title };
}

const nameOf = (place: string) =>
  place.startsWith("home:") ? `${place.slice(5)}'s house` : BUILDINGS.find((b) => b.id === place)!.label;
// The training ground is out in the open, so there is no inside to go to.
const INDOORS = PLACES.filter((place) => place !== "training");
const BUSY = ["working", "reviewing", "meeting", "briefing"];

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
  follow: followName = null,
  inset = 0,
  onEnter,
  onReview,
  onNeeds,
}: {
  events: VillageEvent[];
  plans: Plan[] | null;
  onPick?: (name: string) => void;
  follow?: string | null; // the villager the camera stays with
  inset?: number; // px of the right edge covered by a panel
  onEnter?: () => void; // going inside needs that edge for the changes
  onReview?: (task: number) => void; // someone waiting at the Town Hall was clicked
  onNeeds?: () => void; // a plan waiting for approval was clicked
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
  // The demo story is not real work, so nothing in it waits on the owner.
  const owed = demo || !plans ? {} : awaitingOwner(plans);
  const planWaiting = !demo && !!plans && needsYou(plans).proposals.length > 0;
  const owedRef = useRef(owed);
  owedRef.current = owed;
  const reviewRef = useRef(onReview);
  reviewRef.current = onReview;
  const [entered, setEntered] = useState<string | null>(null);
  const enteredRef = useRef(entered);
  enteredRef.current = entered;
  const bench = useRef<Bench | null>(null); // whose changes are beside the room
  const [benchClosed, setBenchClosed] = useState(false);
  const benchShown = useRef(false);
  useEffect(() => {
    setBenchClosed(false);
    if (entered) onEnter?.();
  }, [entered]);

  useEffect(() => {
    if (!entered) return;
    const leave = (e: KeyboardEvent) => e.key === "Escape" && setEntered(null);
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  }, [entered]);
  const view = useRef({ follow: followName, inset });
  view.current = { follow: followName, inset };
  const [sky, setSky] = useState(() => skyAt(hourNow()));
  const frameEl = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setSky(skyAt(hourNow())), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const skyRef = useRef(sky);
  skyRef.current = sky;

  useEffect(() => {
    const timer = window.setInterval(() => {
      attend(world.current, Object.keys(owedRef.current));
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
    const watched = new Vector3();
    let shown: ReturnType<typeof skyAt> | null = null;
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
      if (shown !== skyRef.current) stage.daylight((shown = skyRef.current));
      const { follow: who, inset: covered } = view.current;
      stage.inset(covered || (benchShown.current && window.innerWidth >= 992 ? BENCH_PX : 0));
      const spot = who ? spots[who] : undefined;
      stage.follow(spot ? watched.set(spot.x, heights[who!] ?? 0, spot.z) : null);
      const room = enteredRef.current;
      stage.enter(room);
      stage.update(dt, t);
      const briefed = NEIGHBOURS.some((n) => actors[n].doing === "briefing" && !actors[n].path.length);
      const W = host.clientWidth - covered;

      const moved = NEIGHBOURS.map((name) => {
        const a = actors[name];
        const goal = stand(name, a, !still);
        const s = (spots[name] ??= spotAt(goal.x, goal.z));
        // More than a tile behind what the logic says: quicken to catch up.
        const behind = Math.min(2.5, Math.max(1, Math.hypot(goal.x - s.leadX, goal.z - s.leadZ)));
        const speed = follow(s, goal.x, goal.z, (behind * 1000) / (TICK_MS * a.pace), dt, still);
        return { goal, speed, s };
      });
      // Those indoors are out of the way of people outside.
      separate([...moved.filter((m) => !m.goal.room).map((m) => m.s), ...stage.passersBy]);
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
        const indoors = !!goal.room && arrived;
        // From the village, those indoors are out of sight; inside a room, only those in it are there.
        p.root.visible = room ? goal.room === room : !indoors;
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
        if (hit && p.root.visible) stage.spark(anvilTop());

        // Someone inside a building is spoken for from its roof.
        if (!room && indoors) anchor.copy(roofOf(goal.room!));
        else anchor.set(s.x, h + 0.86 * SCALE, s.z);
        const at = stage.toScreen(anchor);
        const away = !!room && goal.room !== room;
        onScreen.current[name] = { ...at, hidden: at.hidden || !p.root.visible };
        const tag = tags.current[name];
        if (tag) {
          // Labels never cover each other: one that would is stacked above.
          let y = at.y;
          if (tag.querySelector(".name, small, button")) {
            while (labels.some((l) => Math.abs(l.x - at.x) < 62 && Math.abs(l.y - y) < 17)) y -= 17;
            labels.push({ x: at.x, y });
          }
          tag.style.transform = `translate(${at.x.toFixed(1)}px, ${y.toFixed(1)}px)`;
          tag.style.zIndex = String(Math.round(at.y));
          tag.hidden = at.hidden || away;
        }
        const bubble = bubbles.current[name];
        if (bubble) {
          const half = bubble.offsetWidth / 2;
          const left = Math.min(Math.max(at.x - half, 6), W - 2 * half - 6);
          const top = Math.max(at.y - bubble.offsetHeight - 26, 6);
          bubble.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
          bubble.style.setProperty("--tail", `${(at.x - left).toFixed(1)}px`);
          bubble.style.opacity = away ? "0" : "1"; // hidden until placed, so it never flashes in the corner
        }
      });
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
      if (best) {
        const due = world.current.actors[best].doing === "waiting" ? owedRef.current[best] : undefined;
        return due && reviewRef.current ? reviewRef.current(due.task) : pickRef.current(best);
      }
      if (enteredRef.current) return;
      const place = stage.entranceAt(x, y);
      if (place) setEntered(place);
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
  // Who has gone in somewhere, and so is only seen from inside it.
  const roomOf = (name: string) => (actors[name].path.length ? undefined : stand(name, actors[name], !still).room);
  const here = entered ? NEIGHBOURS.filter((name) => roomOf(name) === entered) : [];
  const meeting = NEIGHBOURS.some((name) => name !== "Chief" && BUSY.includes(actors[name].doing));
  // The changes stay up after their author steps out, so they can still be read.
  const worker = here.find((name) => name !== "Chief" && AT_WORK.includes(actors[name].doing));
  if (!entered || bench.current?.room !== entered) bench.current = null;
  if (entered && worker) bench.current = { room: entered, name: worker, here: true };
  else if (bench.current) bench.current = { ...bench.current, here: false };
  // A panel the owner opened takes the same side, so it wins.
  const showBench = !!bench.current && !benchClosed && !inset;
  benchShown.current = showBench;
  // The whole of <main> goes full screen, so the panels and the progress line come along.
  const fullScreen = () =>
    document.fullscreenElement ? document.exitFullscreen() : frameEl.current?.closest("main")?.requestFullscreen();

  return (
    <div className="village" ref={frameEl}>
      <div className="stage" style={{ background: sky.background }}>
        <div ref={canvasHost} className="world" role="img" aria-label="The village in 3D. Drag to move around, right-drag to turn, scroll to zoom. Click a building to go inside, or a villager to see their output." />
        {!entered && <div className="tiltshift" aria-hidden="true" />}
        {entered && (
          <div className={showBench ? "room-bar beside" : "room-bar"} role="status">
            <button type="button" onClick={() => setEntered(null)}>
              Back to village
            </button>
            <strong>{nameOf(entered)}</strong>
            <span>
              {here.length
                ? here.map((name) => `${name}${actors[name].note && BUSY.includes(actors[name].doing) ? `: ${actors[name].note}` : ""}`).join(", ")
                : "Nobody is inside."}
            </span>
          </div>
        )}
        {NEIGHBOURS.map((name) => {
          const a = actors[name];
          const room = roomOf(name);
          const note = name !== "Chief" && a.note && !a.bubble && (a.doing === "working" || a.doing === "reviewing") ? a.note : "";
          const busy = name === "Chief" ? meeting : BUSY.includes(a.doing);
          const company = room ? NEIGHBOURS.filter((n) => roomOf(n) === room && (n === "Chief" ? meeting : BUSY.includes(actors[n].doing))) : [];
          const due = a.doing === "waiting" && !a.path.length ? owed[name] : undefined;
          return (
            <div key={name} className="tag" ref={(el) => void (tags.current[name] = el)}>
              {!entered && due ? (
                <button type="button" className="peek due" onClick={() => onReview?.(due.task)}>
                  <b>{name}</b> {due.failed ? "failed, needs you" : "review my work"}
                </button>
              ) : !entered && name === "Chief" && planWaiting ? (
                <button type="button" className="peek due" onClick={() => onNeeds?.()}>
                  <b>Chief</b> approve the plan
                </button>
              ) : !entered && room && busy ? (
                company[0] === name && (
                  <button type="button" className="peek" title={`Go inside: ${company.join(", ")}`} onClick={() => setEntered(room)}>
                    {company.length > 1 ? (
                      `${company.length} inside`
                    ) : (
                      <>
                        <b>{name}</b> {note || "inside"}
                      </>
                    )}
                  </button>
                )
              ) : (
                <>
                  {(name === followName || (entered && room === entered)) && <span className="name">{name}</span>}
                  {note && <small>{note}</small>}
                </>
              )}
              {a.doing === "sleeping" && !a.path.length && (
                <span className="zzz" aria-hidden="true">
                  <i>z</i>
                  <i>z</i>
                  <i>z</i>
                </span>
              )}
            </div>
          );
        })}
        {NEIGHBOURS.filter((name) => actors[name].bubble).map((name) => (
          <div key={name} className="bubble" ref={(el) => void (bubbles.current[name] = el)}>
            <b>{name}</b> {actors[name].bubble}
          </div>
        ))}
      </div>

      {showBench && <Workbench bench={bench.current!} events={events} demo={demo} close={() => setBenchClosed(true)} />}

      <div className="controls">
        <button type="button" aria-pressed={demo} onClick={() => setDemo(!demo)}>
          {demo ? "Stop demo" : "Play demo"}
        </button>
        <label>
          <input type="checkbox" checked={!talk} onChange={(e) => setTalk(!e.target.checked)} /> Skip dialogues
        </label>
        <select aria-label="Go inside a building" value={entered ?? ""} onChange={(e) => setEntered(e.target.value || null)}>
          <option value="">Go inside…</option>
          {INDOORS.map((place) => (
            <option key={place} value={place}>
              {nameOf(place)}
            </option>
          ))}
        </select>
        <button type="button" aria-label="Zoom in" onClick={() => stageRef.current?.zoom(0.8)}>
          +
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => stageRef.current?.zoom(1.25)}>
          −
        </button>
        <button type="button" onClick={() => stageRef.current?.home()}>
          Reset view
        </button>
        <button type="button" onClick={fullScreen}>
          Full screen
        </button>
        {demo && <strong>Demo story, not real work</strong>}
      </div>
    </div>
  );
}
