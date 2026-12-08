import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plan, Task } from "./data";
import { awaitingOwner, groupByTask, needsYou, planStatus, progress, splitDiff, STEPS, workOf } from "./plans.ts";

const task = (status: string, more: Partial<Task> = {}) =>
  ({ status, phase: null, tests: null, depends_on: [], ...more }) as unknown as Task;
const plan = (approved: boolean, ...tasks: Task[]) => ({ approved, tasks }) as Plan;

test("a goal waits for the owner, then follows its slowest task", () => {
  assert.equal(planStatus(plan(false, task("pending")), false).tone, "you");
  assert.equal(progress(plan(false, task("pending"))).at, 1);
  assert.equal(progress(plan(true, task("done"), task("running", { phase: "testing" }))).at, 3);
  assert.equal(progress(plan(true, task("in_review", { phase: "reviewing" }))).at, 4);
  assert.equal(progress(plan(true, task("in_review"))).at, 5);
  assert.deepEqual(progress(plan(true, task("done"), task("cancelled"))), { at: STEPS.length, stopped: false, done: 1, total: 1 });
});

test("a task waiting for an earlier one does not hold the line back", () => {
  const first = task("in_review", { id: 1 });
  assert.equal(progress(plan(true, first, task("pending", { id: 2, depends_on: [1] }))).at, 5);
});

test("a failed test run stops the line at Testing", () => {
  const failed = plan(true, task("failed", { tests: { passed: false, output: "" } }));
  assert.deepEqual([progress(failed).at, progress(failed).stopped], [3, true]);
  assert.equal(planStatus(failed, false).label, "Stopped");
});

test("needs you counts proposals, reviews and failures", () => {
  const waiting = needsYou([plan(false, task("pending")), plan(true, task("in_review"), task("failed"), task("done"))]);
  assert.equal(waiting.count, 3);
});

test("events are grouped by task, most recent first", () => {
  const groups = groupByTask([1, 2, 1].map((task_id, i) => ({ id: i, task_id }) as never));
  assert.deepEqual(groups.map((g) => [g.task_id, g.events.map((e) => e.id)]), [[1, [2, 0]], [2, [1]]]);
});

test("a diff is cut into files, and parts of one file are joined", () => {
  const part = (path: string, body: string) => `diff --git a/${path} b/${path}\nindex 1..2\n--- a/${path}\n+++ b/${path}\n${body}\n`;
  const files = splitDiff(part("web/a b.ts", "@@ -1 +1 @@\n-x\n+y") + part("web/a b.ts", "@@ -3 +3 @@\n+z"));
  assert.equal(files.length, 1);
  assert.deepEqual([files[0].path, files[0].added, files[0].removed], ["web/a b.ts", 2, 1]);
});

test("a villager's work is their latest task and the file they last wrote to in it", () => {
  const e = (agent: string, task_id: number, type: string, payload: Record<string, any> = {}) => ({ id: 1, at: "", agent, task_id, type, payload });
  const events = [
    e("Farmer", 1, "TOOL_EXECUTED", { tool: "Edit", target: "/w/old.py" }),
    e("Farmer", 2, "TASK_ASSIGNED"),
    e("Farmer", 2, "TOOL_EXECUTED", { tool: "Write", target: "C:\\w\\db\\users.py" }),
    e("Farmer", 2, "TOOL_EXECUTED", { tool: "Read", target: "/w/other.py" }),
    e("Weaver", 3, "TASK_ASSIGNED"),
  ];
  assert.deepEqual(workOf(events, "Farmer"), { task: 2, file: "C:/w/db/users.py" });
  assert.deepEqual(workOf(events, "Weaver"), { task: 3 });
  assert.equal(workOf(events, "Judge"), null);
});

test("a villager waits for the owner over finished or failed work, not while it is still being reviewed", () => {
  const task = (id: number, agent: string, status: string, phase: string | null = null) => ({ id, agent, status, phase });
  const plans = [
    { approved: true, tasks: [task(1, "Farmer", "failed"), task(2, "Farmer", "in_review"), task(3, "Weaver", "in_review", "reviewing"), task(4, "Guard", "done")] },
  ] as any;
  assert.deepEqual(awaitingOwner(plans), { Farmer: { task: 2, failed: false } });
});
