// The owner's decisions: approve a plan, approve, send back, retry or cancel a task.
// Used on the task board, in the village, and in each villager's window.
import { useState } from "react";
import { act } from "./api";
import type { Plan, Task, Usage } from "./data";
import { needsYou } from "./plans";

/** A button that runs one owner action and shows why the engine refused it. */
export function useAction() {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const run = async (path: string, body?: unknown) => {
    setPending(true);
    setError("");
    try {
      await act(path, body);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setPending(false);
    }
  };
  return { run, error, pending };
}

const n = (x: number) => x.toLocaleString();

/** Tokens per villager on one task: their own runs, reviews and answers. */
export function UsageTable({ usage }: { usage: Record<string, Usage> }) {
  const rows = Object.entries(usage);
  if (!rows.length) return null;
  return (
    <table className="usage-table">
      <caption>Tokens used on this task</caption>
      <thead>
        <tr>
          <th scope="col">Villager</th>
          <th scope="col">Runs</th>
          <th scope="col">In</th>
          <th scope="col">Out</th>
          <th scope="col">API price</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, u]) => (
          <tr key={name}>
            <th scope="row">{name}</th>
            <td>{u.runs}</td>
            <td>{n(u.input_tokens)}</td>
            <td>{n(u.output_tokens)}</td>
            <td>${u.cost_usd.toFixed(3)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Why a task stopped, in words, so the owner can decide what to do next. */
function Failure({ task }: { task: Task }) {
  if (task.status !== "failed") return null;
  if (task.merge_problem) return <pre className="problem">{task.merge_problem}</pre>;
  if (task.tests && !task.tests.passed)
    return (
      <details className="problem-box" open>
        <summary>The tests failed. What pytest said:</summary>
        <pre>{task.tests.output}</pre>
      </details>
    );
  const why: Record<string, string> = {
    step_limit: `${task.agent} used up its step limit before finishing. Try again, or give it a smaller task.`,
    timeout: `${task.agent} ran out of time before finishing.`,
    failed: `${task.agent}'s run failed.`,
  };
  return <p className="problem">{why[task.outcome ?? ""] ?? "The task stopped. Its villager's output says why."}</p>;
}

export function TaskActions({ task, busy }: { task: Task; busy: boolean }) {
  const { run, error, pending } = useAction();
  const [reason, setReason] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const canCancel = !["done", "cancelled", "running", "approved"].includes(task.status);
  return (
    <div className="actions">
      {task.status === "in_review" && (
        <>
          <button type="button" className="primary" disabled={pending} onClick={() => run(`/api/tasks/${task.id}/approve`)}>
            {pending ? "Adding…" : "Approve: put in my files"}
          </button>
          <button type="button" disabled={pending} onClick={() => setRejecting(!rejecting)}>
            Send back
          </button>
        </>
      )}
      {task.status === "failed" && (
        <button type="button" className="primary" disabled={pending} onClick={() => run(`/api/tasks/${task.id}/retry`)}>
          Try again
        </button>
      )}
      {canCancel && (
        <button
          type="button"
          disabled={pending}
          onClick={() => confirm(`Cancel task ${task.id} and every task that depends on it?`) && run(`/api/tasks/${task.id}/cancel`)}
        >
          Cancel task
        </button>
      )}
      {rejecting && (
        <form
          className="reject"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await run(`/api/tasks/${task.id}/reject`, { reason })) setRejecting(false);
          }}
        >
          <label htmlFor={`why${task.id}`}>What must change?</label>
          <textarea id={`why${task.id}`} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button type="submit" disabled={!reason.trim() || pending}>
            Send back to {task.agent}
          </button>
        </form>
      )}
      {task.status === "in_review" && busy && <p className="note">Approving works while other tasks run. Nothing is committed.</p>}
      {error && (
        <p className="problem" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function TaskCard({
  task,
  busy,
  open,
  review,
  compact,
}: {
  task: Task;
  busy: boolean;
  open?: (name: string) => void;
  review?: (task: number) => void;
  compact?: boolean; // long briefs and reports fold away, for the village
}) {
  const fold = (title: string, text: string) =>
    compact ? (
      <details className="fold">
        <summary>{title}</summary>
        <p>{text}</p>
      </details>
    ) : (
      <p className="report">{text}</p>
    );
  return (
    <li className="task" data-villager={task.agent}>
      <details open={task.status === "in_review" || task.status === "failed"}>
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
        {fold("The brief", task.brief)}
        {task.summary && fold(`${task.agent}'s report`, task.summary)}
        {task.review &&
          fold(
            task.review.verdict === "pass" ? "Review passed" : "Review asked for changes",
            Object.entries(task.review.findings)
              .map(([reviewer, findings]) => `${reviewer}: ${findings}`)
              .join("\n\n"),
          )}
        <Failure task={task} />
        {task.ignored.length > 0 && (
          <p className="problem">
            Your .gitignore hides these from Git; approving still copies them: {task.ignored.join(", ")}
          </p>
        )}
        {task.retries > 0 && <p>Tried again {task.retries === 1 ? "once" : `${task.retries} times`}</p>}
        <UsageTable usage={task.usage} />
        {task.agent && open && (
          <button type="button" className="link" onClick={() => open(task.agent!)}>
            See {task.agent}'s output and changes
          </button>
        )}
        {review && task.commit && (
          <button type="button" className="see-changes" onClick={() => review(task.id)}>
            See the changes
          </button>
        )}
        <TaskActions task={task} busy={busy} />
      </details>
    </li>
  );
}

export function PlanHeader({ plan, running }: { plan: Plan; running: boolean }) {
  const { run, error, pending } = useAction();
  const open = plan.tasks.some((t) => !["done", "cancelled"].includes(t.status));
  return (
    <div className="plan-head">
      <p className="goal">{plan.goal}</p>
      <p className="note">
        In <code>{plan.workspace}</code>, changes go to <code>{plan.base_branch}</code> as uncommitted files
      </p>
      {!plan.approved ? (
        <div className="row">
          <strong>Nothing runs until you approve.</strong>
          <button type="button" className="primary" disabled={pending} onClick={() => run(`/api/plans/${plan.id}/approve`)}>
            Approve and run
          </button>
        </div>
      ) : (
        open &&
        !running && (
          <div className="row">
            <button type="button" disabled={pending} onClick={() => run(`/api/plans/${plan.id}/run`)}>
              Run what can run
            </button>
          </div>
        )
      )}
      {error && (
        <p className="problem" role="alert">
          {error}
        </p>
      )}
      {plan.usage.runs > 0 && (
        <p className="usage">
          {plan.usage.runs} Claude run{plan.usage.runs === 1 ? "" : "s"}, {n(plan.usage.input_tokens ?? 0)} tokens in,{" "}
          {n(plan.usage.output_tokens)} out, about ${plan.usage.cost_usd.toFixed(2)} at API prices. Your Pro plan is not
          billed this.
        </p>
      )}
    </div>
  );
}

/** Everything waiting on the owner, across all goals, so it can be decided without leaving the village. */
export function NeedsYou({
  plans,
  busy,
  runningPlan,
  open,
  review,
  only,
}: {
  plans: Plan[];
  busy: boolean;
  runningPlan: number | null;
  open?: (name: string) => void;
  review?: (task: number) => void;
  only?: string; // one villager's tasks
}) {
  const all = needsYou(plans);
  const waiting = only ? [] : all.proposals;
  const tasks = all.tasks.filter((t) => !only || t.agent === only);
  if (!waiting.length && !tasks.length) return null;
  return (
    <section className="needs-you" aria-label="Needs your decision">
      {waiting.map((plan) => (
        <div key={plan.id} className="plan-proposal">
          <PlanHeader plan={plan} running={busy && runningPlan === plan.id} />
          <ol className="proposed">
            {plan.tasks.map((t) => (
              <li key={t.id} data-villager={t.agent}>
                <b>{t.title}</b> <span className="who">for the {t.agent}</span>
                {t.depends_on.length > 0 && <span className="note">, after task {t.depends_on.join(" and ")}</span>}
                <p>{t.brief}</p>
              </li>
            ))}
          </ol>
        </div>
      ))}
      <ul>
        {tasks.map((t) => (
          <TaskCard key={t.id} task={t} busy={busy} open={open} review={review} compact />
        ))}
      </ul>
    </section>
  );
}
