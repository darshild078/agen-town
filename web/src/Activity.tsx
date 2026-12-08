// What has happened, grouped by task, with an icon for the kind of thing and long notes folded.
import type { VillageEvent } from "./data";
import { describe, detail } from "./describe";
import { groupByTask } from "./plans";

const PATHS = {
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  pen: "M4 20l1-4L16 5l3 3L8 19zM13.5 7.5l3 3",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4 4",
  check: "M5 12.5l4.5 4.5L19 7",
  cross: "M7 7l10 10M17 7L7 17",
  talk: "M4 5h16v11H10l-5 4v-4H4z",
  eye: "M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  flag: "M6 21V4h11l-2 4 2 4H6",
  dot: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
};

function kind({ type, payload: p }: VillageEvent): [keyof typeof PATHS, string] {
  if (type === "TOOL_EXECUTED") return [p.tool === "Edit" || p.tool === "Write" ? "pen" : p.tool === "Read" ? "file" : "search", ""];
  if (type === "TESTS_RUN") return p.passed ? ["check", "good"] : ["cross", "bad"];
  if (type === "REVIEW_VERDICT" || type === "REVIEW_COMPLETED") return p.verdict === "pass" ? ["check", "good"] : ["eye", "bad"];
  if (type === "REVIEW_STARTED") return ["eye", ""];
  if (["TASK_COMPLETED", "MERGE_COMPLETED", "PLAN_APPROVED"].includes(type)) return ["check", "good"];
  if (["MERGE_FAILED", "TASK_BLOCKED", "TOOL_DENIED", "PLAN_FAILED", "PLAN_REJECTED", "REVIEW_FAILED"].includes(type)) return ["cross", "bad"];
  if (["AGENT_REPLY", "MESSAGE_SENT", "MESSAGE_REPLIED"].includes(type)) return ["talk", ""];
  if (["APPROVAL_REQUIRED", "TASK_ASSIGNED", "PLAN_REQUESTED", "PLAN_CREATED"].includes(type)) return ["flag", type === "APPROVAL_REQUIRED" ? "bad" : ""];
  return ["dot", ""];
}

const SHOWN = 4; // per task, before "earlier" folds the rest away

export function Activity({ events, titles, open }: { events: VillageEvent[]; titles: Map<number, string>; open: (name: string) => void }) {
  if (!events.length) return <p className="empty">Nothing has happened yet. Give the village a goal to start.</p>;

  const line = (e: VillageEvent) => {
    const [icon, tone] = kind(e);
    const more = detail(e);
    return (
      <li key={e.id} className={tone}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d={PATHS[icon]} />
        </svg>
        <div>
          {e.agent && (
            <button type="button" className="link" onClick={() => open(e.agent!)}>
              {e.agent}
            </button>
          )}{" "}
          {more ? (
            <details>
              <summary>{describe(e)}</summary>
              <p>{more}</p>
            </details>
          ) : (
            <span>{describe(e)}</span>
          )}
        </div>
        <time dateTime={e.at}>{new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
      </li>
    );
  };

  return (
    <ul className="feed">
      {groupByTask(events).map((group, i) => (
        <li key={group.task_id ?? "village"}>
          <details open={i < 2}>
            <summary>{group.task_id === null ? "Planning and runs" : (titles.get(group.task_id) ?? `Task ${group.task_id}`)}</summary>
            <ol>{group.events.slice(0, SHOWN).map(line)}</ol>
            {group.events.length > SHOWN && (
              <details className="earlier">
                <summary>{group.events.length - SHOWN} earlier</summary>
                <ol>{group.events.slice(SHOWN).map(line)}</ol>
              </details>
            )}
          </details>
        </li>
      ))}
    </ul>
  );
}
