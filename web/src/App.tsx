import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { AgentOutput, AgentStrip } from "./Agents";
import { GoalForm, JobBar } from "./Control";
import { useVillage } from "./data";
import { describe } from "./describe";
import { TokenMeter } from "./Meter";
import { NeedsYou, PlanHeader, TaskCard } from "./Owner";

// The 3D village pulls in Three.js, so it loads on its own, after the task board.
const Village = lazy(() => import("./village/Village").then((m) => ({ default: m.Village })));

const COLUMNS: [string, string[]][] = [
  ["Waiting", ["pending", "ready"]],
  ["Working", ["running", "waiting_reply", "rate_limited"]],
  ["For your review", ["in_review", "approved", "rejected"]],
  ["Done", ["done"]],
  ["Stopped", ["failed", "cancelled"]],
];

export function App() {
  const { events, plans, loaded, connected, job, agents, meter } = useVillage();
  const [chosen, setChosen] = useState<number | null>(null);
  const [view, setView] = useState<"village" | "board">(() =>
    localStorage.getItem("village.view") === "board" ? "board" : "village",
  );
  useEffect(() => localStorage.setItem("village.view", view), [view]);
  const [agent, setAgent] = useState<string | null>(null);
  const plan = plans.find((p) => p.id === chosen) ?? plans[0];
  const titles = new Map(plans.flatMap((p) => p.tasks.map((t) => [t.id, t.title] as const)));
  const close = useCallback(() => setAgent(null), []);
  const busy = job.current !== null;

  return (
    <>
      <header>
        <h1>AGENTOWN</h1>
        <nav>
          {(["board", "village"] as const).map((name) => (
            <button key={name} type="button" aria-pressed={view === name} onClick={() => setView(name)}>
              {name === "village" ? "Village" : "Task board"}
            </button>
          ))}
        </nav>
        {plans.length > 0 && (
          <label>
            Goal
            <select value={plan.id} onChange={(e) => setChosen(Number(e.target.value))}>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id}. {p.goal}
                </option>
              ))}
            </select>
          </label>
        )}
        {meter && <TokenMeter meter={meter} />}
        <p role="status" className={connected ? "live" : "offline"}>
          {connected ? "Live" : "Cannot reach the village. Retrying."}
        </p>
      </header>
      <AgentStrip agents={agents} open={setAgent} />
      <JobBar current={job.current} last={job.last} />

      <main className={agent ? "with-output" : ""}>
        <div className="work">
          {/* Hidden, not removed, so villagers keep their places while you read the board. */}
          <section aria-label="Village" hidden={view !== "village"}>
            <Suspense fallback={<p>Loading the village…</p>}>
              <Village events={events} plans={loaded ? plans : null} onPick={setAgent} />
            </Suspense>
            <NeedsYou plans={plans} busy={busy} runningPlan={job.current?.plan_id ?? null} open={setAgent} />

          </section>
          <section aria-label="Task board" className="board" hidden={view !== "board"}>
            <GoalForm busy={busy} />
            {plan && (
              <>
                <PlanHeader plan={plan} running={busy && job.current?.plan_id === plan.id} />
                <div className="columns">
                  {COLUMNS.map(([name, statuses]) => {
                    const tasks = plan.tasks.filter((t) => statuses.includes(t.status));
                    return (
                      <div key={name} className="column">
                        <h2>
                          {name} <span>{tasks.length}</span>
                        </h2>
                        <ul>
                          {tasks.map((task) => (
                            <TaskCard key={task.id} task={task} busy={busy} open={setAgent} />
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        </div>

        {agent ? (
          <AgentOutput
            name={agent}
            info={agents.find((a) => a.name === agent)}
            events={events}
            plans={plans}
            busy={busy}
            runningPlan={job.current?.plan_id ?? null}
            close={close}
          />
        ) : (
          <aside aria-label="Activity">
            <h2>Activity</h2>
            {events.length === 0 && <p className="empty">Nothing has happened yet.</p>}
            <ol reversed>
              {[...events].reverse().map((event) => (
                <li key={event.id}>
                  <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString()}</time>
                  <span>
                    {event.task_id !== null && <b>{titles.get(event.task_id) ?? `Task ${event.task_id}`}</b>}
                    {event.agent ? (
                      <button type="button" className="link who-link" onClick={() => setAgent(event.agent)}>
                        {event.agent}
                      </button>
                    ) : null}
                    {describe(event)}
                  </span>
                </li>
              ))}
            </ol>
          </aside>
        )}
      </main>
    </>
  );
}
