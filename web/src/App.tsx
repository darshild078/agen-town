import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Activity } from "./Activity";
import { AgentOutput } from "./Agents";
import { Brand } from "./Brand";
import { GoalForm, JobBar } from "./Control";
import { useVillage } from "./data";
import { Review } from "./Diff";
import { TokenMeter } from "./Meter";
import { NotifyButton } from "./notify";
import { NeedsYou, PlanHeader, TaskCard } from "./Owner";
import { History, Panel, ProgressLine } from "./Panels";
import { needsYou } from "./plans";
import { Team } from "./Team";

// The 3D village pulls in Three.js, so it loads on its own, after the task board.
const Village = lazy(() => import("./village/Village").then((m) => ({ default: m.Village })));

const COLUMNS: [string, string[]][] = [
  ["Waiting", ["pending", "ready"]],
  ["Working", ["running", "waiting_reply", "rate_limited"]],
  ["For your review", ["in_review", "approved", "rejected"]],
  ["Done", ["done"]],
  ["Stopped", ["failed", "cancelled"]],
];

/** What the side panel is showing. */
type Open =
  | { kind: "activity" | "needs" | "goal" | "history" }
  | { kind: "agent"; name: string }
  | { kind: "changes"; task: number }
  | null;

const PANEL_PX = 372; // the panel and its margin, so the village can centre itself beside it
const WIDE = "(min-width: 70rem)";

export function App() {
  const { events, plans, loaded, connected, job, agents, meter } = useVillage();
  const [chosen, setChosen] = useState<number | null>(null);
  const [view, setView] = useState<"village" | "board">(() =>
    localStorage.getItem("village.view") === "board" ? "board" : "village",
  );
  useEffect(() => localStorage.setItem("village.view", view), [view]);

  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const query = window.matchMedia(WIDE);
    const change = () => setWide(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);

  const [open, setOpen] = useState<Open>(() =>
    window.matchMedia(WIDE).matches && localStorage.getItem("village.activity") === "open" ? { kind: "activity" } : null,
  );
  const close = useCallback(() => setOpen(null), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);
  const toggle = (kind: "activity" | "needs" | "goal" | "history") => {
    if (kind === "activity") localStorage.setItem("village.activity", open?.kind === kind ? "closed" : "open");
    setOpen(open?.kind === kind ? null : { kind });
  };
  const openAgent = useCallback((name: string) => setOpen({ kind: "agent", name }), []);
  const openChanges = useCallback((task: number) => setOpen({ kind: "changes", task }), []);

  // A new goal takes the view as soon as the Chief's plan arrives.
  const newestPlan = plans[0]?.id;
  useEffect(() => setChosen(null), [newestPlan]);

  const plan = plans.find((p) => p.id === chosen) ?? plans[0];
  const tasks = plans.flatMap((p) => p.tasks);
  const titles = new Map(tasks.map((t) => [t.id, t.title] as const));
  const waiting = needsYou(plans).count;
  const busy = job.current !== null;
  const runningPlan = job.current?.plan_id ?? null;
  const reviewing = open?.kind === "changes" ? tasks.find((t) => t.id === open.task) : undefined;
  const agent = open?.kind === "agent" ? open.name : null;

  return (
    <div className={view === "village" ? "app village-view" : "app"}>
      <header className="top">
        <Brand />
        <nav className="views" aria-label="View">
          {(["village", "board"] as const).map((name) => (
            <button key={name} type="button" aria-pressed={view === name} onClick={() => setView(name)}>
              {name === "village" ? "Village" : "Task board"}
            </button>
          ))}
        </nav>
        <button type="button" aria-pressed={open?.kind === "history"} onClick={() => toggle("history")}>
          Goals
        </button>
        <button type="button" aria-pressed={open?.kind === "activity"} onClick={() => toggle("activity")}>
          Activity
        </button>
        <p role="status" className={connected ? "live" : "offline"}>
          {connected ? "Live" : "Cannot reach the village. Retrying."}
        </p>
        {meter && <TokenMeter meter={meter} />}
        <NotifyButton count={waiting} loaded={loaded} />
        <button type="button" className={waiting ? "needs waiting" : "needs"} aria-pressed={open?.kind === "needs"} onClick={() => toggle("needs")}>
          Needs you <b>{waiting}</b>
        </button>
        <button type="button" className="primary" aria-pressed={open?.kind === "goal"} onClick={() => toggle("goal")}>
          New goal
        </button>
      </header>
      <JobBar current={job.current} last={job.last} />

      <main className={open && open.kind !== "changes" ? "with-panel" : ""}>
        {/* Hidden, not removed, so villagers keep their places while you read the board. */}
        <section aria-label="Village" className="town" hidden={view !== "village"}>
          <Suspense fallback={<p className="loading">Loading the village…</p>}>
            <Village
              events={events}
              plans={loaded ? plans : null}
              onPick={openAgent}
              onEnter={close}
              onReview={openChanges}
              onNeeds={() => setOpen({ kind: "needs" })}
              follow={agent}
              inset={wide && open && open.kind !== "changes" ? PANEL_PX : 0}
            />
          </Suspense>
          {plan && <ProgressLine plan={plan} />}
        </section>
        <section aria-label="Task board" className="board" hidden={view !== "board"}>
          {plan ? (
            <>
              <PlanHeader plan={plan} running={busy && runningPlan === plan.id} />
              <ProgressLine plan={plan} />
              <div className="columns">
                {COLUMNS.map(([name, statuses]) => {
                  const here = plan.tasks.filter((t) => statuses.includes(t.status));
                  if (!here.length) return null;
                  return (
                    <div key={name} className="column">
                      <h2>
                        {name} <span>{here.length}</span>
                      </h2>
                      <ul>
                        {here.map((task) => (
                          <TaskCard key={task.id} task={task} busy={busy} open={openAgent} review={openChanges} compact />
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <p className="empty">No goals yet. Press New goal to give the village its first job.</p>
          )}
        </section>

        {open?.kind === "agent" && (
          <AgentOutput
            name={open.name}
            info={agents.find((a) => a.name === open.name)}
            events={events}
            plans={plans}
            busy={busy}
            runningPlan={runningPlan}
            review={openChanges}
            newGoal={() => setOpen({ kind: "goal" })}
            close={close}
          />
        )}
        {open?.kind === "activity" && (
          <Panel title="Activity" close={() => toggle("activity")}>
            <Activity events={events} titles={titles} open={openAgent} />
          </Panel>
        )}
        {open?.kind === "needs" && (
          <Panel title="Needs you" close={close}>
            {waiting === 0 && <p className="empty">Nothing is waiting for you.</p>}
            <NeedsYou plans={plans} busy={busy} runningPlan={runningPlan} open={openAgent} review={openChanges} />
          </Panel>
        )}
        {open?.kind === "goal" && (
          <Panel title="New goal" close={close}>
            <GoalForm busy={busy} sent={close} />
          </Panel>
        )}
        {open?.kind === "history" && (
          <Panel title="Goals" close={close}>
            <History plans={plans} current={plan?.id} runningPlan={runningPlan} choose={(id) => (setChosen(id), setView("board"))} />
          </Panel>
        )}
        {reviewing && (
          <Panel title="Changes" close={close} wide>
            <Review task={reviewing} busy={busy} />
          </Panel>
        )}
      </main>

      <Team agents={agents} meter={meter} selected={agent} open={openAgent} />
    </div>
  );
}
