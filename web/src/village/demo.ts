// A scripted story in the same shape as real events, so the village can be shown without running agents.
import type { VillageEvent } from "../data";

const story: [string, number | null, Record<string, any>][] = [
  ["PLAN_REQUESTED", null, { goal: "Add password login to the shop" }],
  ["PLAN_CREATED", null, { plan_id: 1, tasks: 2, agents: ["Farmer", "Weaver"] }],
  ["TASK_ASSIGNED", 1, { agent: "Farmer", brief: "Create the users table with a migration" }],
  ["TASK_ASSIGNED", 2, { agent: "Weaver", brief: "Build the login form" }],
  ["AGENT_REPLY", 1, { text: "I'll sow the table and its migration." }],
  ["AGENT_REPLY", 2, { text: "I'll weave a form with clear errors." }],
  ["MESSAGE_SENT", 2, { type: "question", from: "Weaver", to: "Farmer", body: "Is the email column unique?" }],
  ["MESSAGE_REPLIED", 2, { from: "Farmer", to: "Weaver", body: "Yes, one account per email." }],
  ["TOOL_EXECUTED", 1, { tool: "Write", target: "migrations/users.py" }],
  ["TOOL_EXECUTED", 2, { tool: "Read", target: "app.py" }],
  ["TOOL_EXECUTED", 2, { tool: "Write", target: "login.tsx" }],
  ["TESTS_RUN", 1, { passed: true }],
  ["RUN_FINISHED", 1, { outcome: "completed" }],
  ["REVIEW_STARTED", 1, { reviewers: ["Judge", "Guard"] }],
  ["APPROVAL_REQUIRED", 1, { reasons: ["database migration"] }],
  ["TESTS_RUN", 2, { passed: true }],
  ["RUN_FINISHED", 2, { outcome: "completed" }],
  [
    "REVIEW_COMPLETED",
    1,
    { findings: { Judge: "The migration is sound.", Guard: "Passwords are hashed. Good." } },
  ],
  ["MERGE_COMPLETED", 1, { into: "main" }],
  ["TASK_COMPLETED", 1, {}],
  ["MESSAGE_SENT", 2, { type: "handoff", from: "Farmer", to: "Weaver", body: "The users table is ready." }],
];

export const demoEvents: VillageEvent[] = story.map(([type, task_id, payload], index) => ({
  id: index + 1,
  type,
  task_id,
  agent: null,
  payload,
  at: "",
}));
