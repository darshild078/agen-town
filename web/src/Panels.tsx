// The side panel and what opens in it: your decisions, a new goal, and past goals.
// Also the progress line of the goal in view.
import { type ReactNode, useEffect, useRef } from "react";
import type { Plan } from "./data";
import { planStatus, progress, STEPS } from "./plans";

/** A panel floating over the village or board. Focus moves to it when it opens, Escape closes it. */
export function Panel({ title, close, wide, children }: { title: string; close: () => void; wide?: boolean; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), [title]);
  return (
    <section className={wide ? "panel wide" : "panel"} aria-label={title}>
      <header>
        <h2 ref={heading} tabIndex={-1}>
          {title}
        </h2>
        <button type="button" className="close" onClick={close} aria-label="Close">
          ×
        </button>
      </header>
      <div className="panel-body">{children}</div>
    </section>
  );
}

export function ProgressLine({ plan }: { plan: Plan }) {
  const { at, stopped, done, total } = progress(plan);
  return (
    <div className="progress">
      <p title={plan.goal}>{plan.goal}</p>
      <ol aria-label="Progress of this goal">
        {STEPS.map((step, i) => {
          const state = i < at ? "done" : i > at ? "ahead" : stopped ? "stopped" : "now";
          return (
            <li key={step} className={state} aria-current={i === at ? "step" : undefined}>
              {step}
              {state === "stopped" && <span> (stopped)</span>}
            </li>
          );
        })}
      </ol>
      {total > 1 && at > 1 && (
        <small>
          {done} of {total} tasks in your files
        </small>
      )}
    </div>
  );
}

const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function History({
  plans,
  current,
  runningPlan,
  choose,
}: {
  plans: Plan[];
  current: number | undefined;
  runningPlan: number | null;
  choose: (id: number) => void;
}) {
  if (!plans.length) return <p className="empty">No goals yet.</p>;
  return (
    <ul className="history">
      {plans.map((p) => {
        const status = planStatus(p, runningPlan === p.id);
        return (
          <li key={p.id}>
            <button type="button" aria-current={p.id === current ? "true" : undefined} onClick={() => choose(p.id)}>
              <span className="goal-text">{p.goal}</span>
              <span className="meta">
                <b className={status.tone}>{status.label}</b>
                <time dateTime={p.created}>{date.format(new Date(p.created))}</time>
                <span>{short.format((p.usage.input_tokens ?? 0) + (p.usage.output_tokens ?? 0))} tokens</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
