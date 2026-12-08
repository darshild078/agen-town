// Each villager's own output: everything it said and did, and the file changes of its task.
import { useEffect, useMemo, useRef, useState } from "react";
import { type AgentInfo, get } from "./api";
import { Files } from "./Diff";
import type { Plan, Task, VillageEvent } from "./data";
import { NeedsYou } from "./Owner";
import { color } from "./Team";

/** One saved event, in full: this is the agent's output window, so nothing is shortened. */
function Line({ event: e }: { event: VillageEvent }) {
  const p = e.payload;
  const time = <time dateTime={e.at}>{new Date(e.at).toLocaleTimeString()}</time>;
  const body = (() => {
    switch (e.type) {
      case "PLAN_REQUESTED":
        return <p>Asked to plan: {p.goal}</p>;
      case "PLAN_CREATED":
        return <p className="good">Plan {p.plan_id} made, with {p.tasks} task{p.tasks === 1 ? "" : "s"}.</p>;
      case "PLAN_REJECTED":
        return <p className="bad">The plan was refused by the checks: {p.error}</p>;
      case "PLAN_FAILED":
        return <p className="bad">Planning failed ({p.outcome}): {p.text}</p>;
      case "TASK_ASSIGNED":
        return <p className="head">Took task {e.task_id}: {p.brief}</p>;
      case "AGENT_REPLY":
        return <p className="said">{p.text}</p>;
      case "TOOL_EXECUTED":
        return (
          <p className="tool">
            {p.tool} <code>{p.target ?? ""}</code>
          </p>
        );
      case "TOOL_DENIED":
        return <p className="bad">Not allowed to use {p.tool}</p>;
      case "TESTS_RUN":
        return (
          <details className={p.passed ? "good" : "bad"} open={!p.passed}>
            <summary>{p.passed ? "Tests passed" : "Tests failed"}</summary>
            <pre>{p.output}</pre>
          </details>
        );
      case "CHANGES_COMMITTED":
        return <p className="good">Committed {String(p.commit).slice(0, 10)}</p>;
      case "RUN_FINISHED":
        return (
          <div className={p.outcome === "completed" ? "end" : "end bad"}>
            <b>Run {String(p.outcome).replace("_", " ")}</b>
            {p.text && <p>{p.text}</p>}
          </div>
        );
      case "REVIEW_VERDICT":
        return (
          <div className={p.verdict === "pass" ? "end" : "end bad"}>
            <b>{p.verdict === "pass" ? "Passed the change" : "Asked for changes"}</b>
            {p.findings && <p>{p.findings}</p>}
          </div>
        );
      case "REVIEW_FAILED":
        return <p className="bad">The review did not finish: {p.text}</p>;
      case "MESSAGE_SENT":
        return (
          <p className="said">
            To {p.to} ({p.type}): {p.body}
          </p>
        );
      case "MESSAGE_REPLIED":
        return (
          <p className="said">
            Answer to {p.to}: {p.body}
          </p>
        );
      case "TASK_BLOCKED":
        return <p className="bad">Blocked: {p.reason}</p>;
      default:
        return <p>{e.type.toLowerCase().replaceAll("_", " ")}</p>;
    }
  })();
  return (
    <li className={`line ${e.type.toLowerCase()}`}>
      {time}
      {body}
    </li>
  );
}

export function AgentOutput({
  name,
  info,
  events,
  plans,
  busy,
  runningPlan,
  review,
  newGoal,
  close,
}: {
  name: string;
  info: AgentInfo | undefined;
  events: VillageEvent[];
  plans: Plan[];
  busy: boolean;
  runningPlan: number | null;
  review: (task: number) => void;
  newGoal: () => void;
  close: () => void;
}) {
  const chief = name === "Chief";
  const [history, setHistory] = useState<VillageEvent[]>([]);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"output" | "changes">("output");
  const [taskId, setTaskId] = useState<number | null>(null);
  const log = useRef<HTMLOListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  // Reload when a new event of this villager arrives on the live stream.
  const newest = useMemo(() => events.filter((e) => e.agent === name).at(-1)?.id ?? 0, [events, name]);
  useEffect(() => {
    const abort = new AbortController();
    get<VillageEvent[]>(`/api/agents/${encodeURIComponent(name)}/events`, abort.signal)
      .then((list) => (setHistory(list), setError("")))
      .catch((e) => abort.signal.aborted || setError(e.message));
    return () => abort.abort();
  }, [name, newest]);

  useEffect(() => {
    setTaskId(null);
    setTab("output");
    heading.current?.focus({ preventScroll: true });
  }, [name]);

  // Keep the newest output in view, unless the reader scrolled up to read.
  useEffect(() => {
    const el = log.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight;
  }, [history]);

  const tasks = useMemo(() => [...new Set(history.flatMap((e) => (e.task_id === null ? [] : [e.task_id])))], [history]);
  const shownTask = taskId ?? info?.task?.id ?? tasks.at(-1) ?? null;
  const working = !!info?.working;
  const byId = useMemo(() => new Map<number, Task>(plans.flatMap((p) => p.tasks.map((t) => [t.id, t]))), [plans]);
  const used = (id: number) => {
    const u = byId.get(id)?.usage[name];
    return u ? `, ${u.input_tokens.toLocaleString()} tokens in, ${u.output_tokens.toLocaleString()} out` : "";
  };
  const label = { output: "Output", changes: "File changes" };

  // Group the log by task, so a reader sees where one job ends and the next begins.
  let lastTask: number | null | undefined;
  return (
    <section className="panel output" aria-label={`${name}'s output`}>
      <header>
        <i style={{ background: color(name) }} aria-hidden="true" />
        <div>
          <h2 ref={heading} tabIndex={-1}>
            {name}
          </h2>
          {info && (
            <p>
              {info.profession}, model {info.model}, {info.can_write ? "can change files" : "read only"} (
              {info.tools.join(", ")})
              {info.skills.length > 0 &&
                `. Skills: ${info.skills.map((s) => (s.installed ? s.name : `${s.name} (not installed)`)).join(", ")}`}
            </p>
          )}
          <p className={working ? "now working" : "now"}>
            {!working ? "Free" : info?.task ? `Working on task ${info.task.id}: ${info.task.title}` : "Planning a goal"}
          </p>
        </div>
        <button type="button" className="close" onClick={close} aria-label="Close">
          ×
        </button>
      </header>

      {chief ? (
        <div className="tabs">
          <button type="button" className="primary" onClick={newGoal}>
            Give the Chief a new goal
          </button>
        </div>
      ) : (
        <div className="tabs" role="tablist">
          {(["output", "changes"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
              {label[t]}
            </button>
          ))}
        </div>
      )}
      {!chief && (
        <div className="desk">
          <NeedsYou plans={plans} busy={busy} runningPlan={runningPlan} review={review} only={name} />
        </div>
      )}
      {error && (
        <p className="problem" role="alert">
          {error}
        </p>
      )}

      {tab === "output" ? (
        <ol className="log" ref={log}>
          {history.length === 0 && <li className="empty">{name} has not done anything yet.</li>}
          {history.map((e) => {
            const header = e.task_id !== lastTask && (
              <li key={`t${e.id}`} className="task-head">
                {e.task_id === null
                  ? "Planning"
                  : `Task ${e.task_id}${byId.get(e.task_id) ? `: ${byId.get(e.task_id)!.title}` : ""}${used(e.task_id)}`}
              </li>
            );
            lastTask = e.task_id;
            return [header, <Line key={e.id} event={e} />];
          })}
        </ol>
      ) : (
        <div className="changes">
          {tasks.length === 0 || shownTask === null ? (
            <p className="empty">{name} has no tasks with file changes.</p>
          ) : (
            <>
              <label>
                Task{" "}
                <select value={shownTask} onChange={(e) => setTaskId(Number(e.target.value))}>
                  {tasks.map((id) => (
                    <option key={id} value={id}>
                      Task {id}
                    </option>
                  ))}
                </select>
              </label>
              <Files taskId={shownTask} live={working} version={newest} />
            </>
          )}
        </div>
      )}
    </section>
  );
}
