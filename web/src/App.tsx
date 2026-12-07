import { useState } from "react";
import { type Task, useVillage } from "./data";
import { describe } from "./describe";
import { Village } from "./village/Village";

const COLUMNS: [string, string[]][] = [
  ["Waiting", ["pending", "ready"]],
  ["Working", ["running", "waiting_reply", "rate_limited"]],
  ["For your review", ["in_review", "approved", "rejected"]],
  ["Done", ["done"]],
  ["Stopped", ["failed", "cancelled"]],
];

function TaskCard({ task }: { task: Task }) {
  return (
    <li className="task" data-villager={task.agent}>
      <details>
        <summary>
          <span className="title">{task.title}</span>
          <span className="who">
            {task.agent}, task {task.id}
          </span>
          {task.status !== "done" && task.status !== "pending" && (
            <span className="note">{task.status.replace("_", " ")}</span>
          )}
          {task.status === "pending" && task.depends_on.length > 0 && (
            <span className="note">after task {task.depends_on.join(" and ")}</span>
          )}
          {task.risks.length > 0 && task.status !== "done" && (
            <span className="risk">Check carefully: {task.risks.join(", ")}</span>
          )}
        </summary>
        <p>{task.brief}</p>
        {task.summary && <p className="report">{task.summary}</p>}
        {task.review && (
          <div className="report">
            <strong>{task.review.verdict === "pass" ? "Review passed" : "Review asked for changes"}</strong>
            {Object.entries(task.review.findings).map(([reviewer, findings]) => (
              <p key={reviewer}>
                {reviewer}: {findings}
              </p>
            ))}
          </div>
        )}
        {task.commit && <p>Commit {task.commit.slice(0, 10)}</p>}
        {task.retries > 0 && <p>Tried again {task.retries === 1 ? "once" : `${task.retries} times`}</p>}
        {task.status === "in_review" && (
          <p>
            Accept it with <code>uv run python -m village.cli approve {task.id}</code>
          </p>
        )}
        {task.status === "failed" && (
          <p>
            Try again with <code>uv run python -m village.cli retry {task.id}</code>
          </p>
        )}
      </details>
    </li>
  );
}

export function App() {
  const { events, plans, loaded, connected } = useVillage();
  const [chosen, setChosen] = useState<number | null>(null);
  const [view, setView] = useState<"village" | "board">("village");
  const plan = plans.find((p) => p.id === chosen) ?? plans[0];
  const titles = new Map(plans.flatMap((p) => p.tasks.map((t) => [t.id, t.title] as const)));

  return (
    <>
      <header>
        <h1>Project Village</h1>
        <nav>
          {(["village", "board"] as const).map((name) => (
            <button key={name} type="button" aria-pressed={view === name} onClick={() => setView(name)}>
              {name === "village" ? "Village" : "Task board"}
            </button>
          ))}
        </nav>
        {view === "board" && plans.length > 0 && (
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
        <p role="status" className={connected ? "live" : "offline"}>
          {connected ? "Live" : "Cannot reach the village. Retrying."}
        </p>
      </header>

      <main>
        {/* Hidden, not removed, so villagers keep their places while you read the board. */}
        <section aria-label="Village" hidden={view !== "village"}>
          <Village events={events} plans={loaded ? plans : null} />
        </section>
        <section aria-label="Task board" className="board" hidden={view !== "board"}>
          {!plan ? (
            <p className="empty">
              No goals yet. Give the Chief one with <code>uv run python -m village.cli plan</code>.
            </p>
          ) : (
            <>
              <p className="goal">
                {plan.goal}
                {!plan.approved && (
                  <strong>
                    {" "}
                    Waiting for your approval: <code>uv run python -m village.cli approve-plan {plan.id}</code>
                  </strong>
                )}
              </p>
              {plan.usage.runs > 0 && (
                <p className="usage">
                  {plan.usage.runs} Claude run{plan.usage.runs === 1 ? "" : "s"},{" "}
                  {plan.usage.output_tokens.toLocaleString()} output tokens, about ${plan.usage.cost_usd.toFixed(2)} at
                  API prices. Your Pro plan is not billed this.
                </p>
              )}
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
                          <TaskCard key={task.id} task={task} />
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>

        <aside aria-label="Activity">
          <h2>Activity</h2>
          {events.length === 0 && <p className="empty">Nothing has happened yet.</p>}
          <ol reversed>
            {[...events].reverse().map((event) => (
              <li key={event.id}>
                <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString()}</time>
                <span>
                  {event.task_id !== null && (
                    <b>{titles.get(event.task_id) ?? `Task ${event.task_id}`}</b>
                  )}
                  {describe(event)}
                </span>
              </li>
            ))}
          </ol>
        </aside>
      </main>
    </>
  );
}
