import { useEffect, useRef, useState } from "react";
import type { Plan, VillageEvent } from "../data";
import { demoEvents } from "./demo";
import { direct, fastForward, newWorld, roam, tick, type World } from "./director";
import { BUILDINGS, COLS, HOME_ROW, ROWS, SIZE, VILLAGERS } from "./map";

const TICK_MS = 160;
const DEMO_EVENT_MS = 2600;
const NEIGHBOURS = ["Chief", ...Object.keys(VILLAGERS)];

function knownTasks(world: World, plans: Plan[]) {
  for (const task of plans.flatMap((p) => p.tasks))
    if (task.agent) world.tasks[task.id] = { agent: task.agent, title: task.title };
}

export function Village({ events, plans }: { events: VillageEvent[]; plans: Plan[] | null }) {
  const world = useRef(newWorld());
  const seen = useRef(0);
  const [, redraw] = useState(0);
  const [talk, setTalk] = useState(true);
  const [demo, setDemo] = useState(false);
  const talkRef = useRef(talk);
  talkRef.current = talk;

  useEffect(() => {
    const timer = window.setInterval(() => {
      roam(world.current);
      for (const actor of Object.values(world.current.actors)) tick(actor, talkRef.current);
      redraw((n) => n + 1);
    }, TICK_MS);
    return () => window.clearInterval(timer);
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
    const timer = window.setInterval(() => {
      if (next < demoEvents.length) direct(world.current, demoEvents[next++]);
    }, DEMO_EVENT_MS);
    return () => {
      window.clearInterval(timer);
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
      </div>

      <svg viewBox={`0 0 ${COLS * SIZE} ${ROWS * SIZE}`} role="img" aria-label="Map of the village">
        <rect width="100%" height="100%" className="grass" />
        <rect y={3 * SIZE} width="100%" height={SIZE} className="road" />
        <rect y={8 * SIZE} width="100%" height={SIZE} className="road" />
        <rect x={9 * SIZE} y={3 * SIZE} width={SIZE} height={5 * SIZE} className="road" />

        {BUILDINGS.map((b) => (
          <g key={b.id} transform={`translate(${b.x * SIZE} ${b.y * SIZE})`}>
            <rect x="6" y={b.h * SIZE * 0.4} width={b.w * SIZE - 12} height={b.h * SIZE * 0.6 - 2} className="wall" />
            <polygon
              points={`0,${b.h * SIZE * 0.42} ${(b.w * SIZE) / 2},4 ${b.w * SIZE},${b.h * SIZE * 0.42}`}
              fill={b.roof}
            />
            <text x={(b.w * SIZE) / 2} y={b.h * SIZE - 12} className="sign">
              {b.label}
            </text>
          </g>
        ))}

        {Object.entries(VILLAGERS).map(([name, v]) => (
          <g key={name} transform={`translate(${v.home * SIZE} ${HOME_ROW * SIZE})`}>
            <rect x="8" y="18" width={SIZE - 16} height={SIZE - 20} className="wall" />
            <polygon points={`2,20 ${SIZE / 2},2 ${SIZE - 2},20`} fill={v.color} />
          </g>
        ))}

        {NEIGHBOURS.map((name) => {
          const a = actors[name];
          const [x, y] = a.tile;
          // Villagers sharing a tile stand a little apart.
          const nudge = (NEIGHBOURS.indexOf(name) - 3.5) * 3;
          return (
            <g
              key={name}
              className={`villager ${a.doing}`}
              style={{ transform: `translate(${x * SIZE + SIZE / 2 + nudge}px, ${y * SIZE + SIZE / 2}px)` }}
            >
              <g className="body">
                <path d="M-11 16 Q-11 -2 0 -2 Q11 -2 11 16 Z" fill={VILLAGERS[name]?.color ?? "#3d3a55"} />
                <circle cy="-9" r="8" fill="#f0c9a0" />
                {name === "Chief" && <polygon points="-9,-15 -9,-24 -4,-19 0,-25 4,-19 9,-24 9,-15" fill="#e8b923" />}
              </g>
              <text y="27" className="name">
                {name}
              </text>
              {a.doing === "sleeping" && !a.path.length && (
                <text x="10" y="-14" className="snore">
                  z
                </text>
              )}
            </g>
          );
        })}

        {/* Bubbles last, so nobody stands in front of the words. */}
        {NEIGHBOURS.filter((name) => actors[name].bubble).map((name) => {
          const [x, y] = actors[name].tile;
          const left = Math.min(Math.max(x * SIZE - 66, 4), COLS * SIZE - 184);
          const above = y > 2;
          return (
            <foreignObject key={name} x={left} y={above ? y * SIZE - 80 : (y + 1) * SIZE} width="180" height="80">
              <div className={above ? "bubble above" : "bubble"}>
                <p>{actors[name].bubble}</p>
              </div>
            </foreignObject>
          );
        })}
      </svg>

      <ul className="roster">
        {NEIGHBOURS.map((name) => (
          <li key={name}>
            <i style={{ background: VILLAGERS[name]?.color ?? "#3d3a55" }} />
            <b>{name}</b> {actors[name].doing}
            {actors[name].note && `: ${actors[name].note}`}
          </li>
        ))}
      </ul>
    </div>
  );
}
