// What the dashboard works out from the saved data: where a goal stands, what waits on the owner,
// and how events and diffs are grouped. Pure functions, so they are tested without a browser.
import type { Plan, Task, VillageEvent } from "./data";

export const STEPS = ["Planned", "Approved", "Building", "Testing", "Reviewing", "In your files"] as const;

/** Everything waiting on the owner, across all goals. */
export function needsYou(plans: Plan[]) {
  const proposals = plans.filter((p) => !p.approved && p.tasks.some((t) => t.status === "pending"));
  const tasks = plans.flatMap((p) => p.tasks.filter((t) => t.status === "in_review" || t.status === "failed"));
  return { proposals, tasks, count: proposals.length + tasks.length };
}

export type Tone = "you" | "busy" | "bad" | "good" | "quiet";

export function planStatus(plan: Plan, running: boolean): { label: string; tone: Tone } {
  const has = (...statuses: string[]) => plan.tasks.some((t) => statuses.includes(t.status));
  if (!plan.approved && has("pending")) return { label: "Waiting for your approval", tone: "you" };
  if (running) return { label: "Running", tone: "busy" };
  if (has("in_review")) return { label: "Waiting for your review", tone: "you" };
  if (has("failed")) return { label: "Stopped", tone: "bad" };
  if (plan.tasks.every((t) => t.status === "done" || t.status === "cancelled"))
    return has("done") ? { label: "Done", tone: "good" } : { label: "Cancelled", tone: "quiet" };
  return { label: "Paused", tone: "quiet" };
}

/** The step one task is on: an index into STEPS, or STEPS.length when it is finished. */
function stepOf(t: Task) {
  if (t.status === "done") return STEPS.length;
  if (t.phase === "reviewing") return 4;
  if (t.status === "in_review" || t.status === "approved" || t.merge_problem) return 5;
  if (t.phase === "testing" || (t.status === "failed" && t.tests && !t.tests.passed)) return 3;
  return 2;
}

/** A goal is only as far along as its slowest task, not counting tasks still waiting for an earlier one. */
export function progress(plan: Plan) {
  const live = plan.tasks.filter((t) => t.status !== "cancelled");
  const total = live.length;
  const done = live.filter((t) => t.status === "done").length;
  if (!total) return { at: 1, stopped: true, done, total };
  if (!plan.approved) return { at: 1, stopped: false, done, total };
  const finished = new Set(live.filter((t) => t.status === "done").map((t) => t.id));
  const blocked = (t: Task) => t.status === "pending" && t.depends_on.some((id) => !finished.has(id));
  const moving = live.filter((t) => !blocked(t));
  const at = Math.min(...(moving.some((t) => t.status !== "done") ? moving : live).map(stepOf));
  return { at, stopped: live.some((t) => t.status === "failed" && stepOf(t) === at), done, total };
}

/** Events by task, the most recently active task first, newest event first inside each. */
export function groupByTask(events: VillageEvent[]) {
  const groups = new Map<number | null, VillageEvent[]>();
  for (let i = events.length - 1; i >= 0; i--) {
    const list = groups.get(events[i].task_id);
    if (list) list.push(events[i]);
    else groups.set(events[i].task_id, [events[i]]);
  }
  return [...groups].map(([task_id, list]) => ({ task_id, events: list }));
}

export type FileDiff = { path: string; lines: string[]; added: number; removed: number };

/** One Git diff, cut into files. Committed and uncommitted parts of a file are joined. */
export function splitDiff(text: string): FileDiff[] {
  const files = new Map<string, FileDiff>();
  for (const part of text.split(/^(?=diff --git )/m)) {
    if (!part.startsWith("diff --git ")) continue;
    const lines = part.replace(/\n$/, "").split("\n");
    const path = lines[0].slice(lines[0].lastIndexOf(" b/") + 3);
    const file = files.get(path) ?? { path, lines: [], added: 0, removed: 0 };
    files.set(path, file);
    // Everything before the first hunk is Git's bookkeeping; the file's name is already on screen.
    const start = lines.findIndex((l) => l.startsWith("@@") || l.startsWith("Binary "));
    for (const line of start < 0 ? [] : lines.slice(start)) {
      file.lines.push(line);
      if (line.startsWith("+")) file.added++;
      else if (line.startsWith("-")) file.removed++;
    }
  }
  return [...files.values()];
}

/** The task a villager is on, going by their own events, and the file they last wrote to in it. */
export function workOf(events: VillageEvent[], name: string): { task: number; file?: string } | null {
  let task: number | null = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.agent !== name || e.task_id === null || (task !== null && e.task_id !== task)) continue;
    task = e.task_id;
    if (e.type === "TOOL_EXECUTED" && ["Edit", "Write"].includes(e.payload.tool) && e.payload.target)
      return { task, file: String(e.payload.target).replaceAll("\\", "/") };
  }
  return task === null ? null : { task };
}

/** For each villager with work waiting on the owner, the task to show: one to approve before one that failed. */
export function awaitingOwner(plans: Plan[]) {
  const waiting: Record<string, { task: number; failed: boolean }> = {};
  for (const t of needsYou(plans).tasks) {
    // Still with the reviewers (not the owner's turn yet), or given to nobody.
    if (!t.agent || (t.status === "in_review" && t.phase === "reviewing")) continue;
    const failed = t.status === "failed";
    if (!waiting[t.agent] || (waiting[t.agent].failed && !failed)) waiting[t.agent] = { task: t.id, failed };
  }
  return waiting;
}
