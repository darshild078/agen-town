import type { VillageEvent } from "./data";

const fileName = (path: unknown) => String(path ?? "").split(/[\\/]/).pop();
const short = (text: unknown) => {
  const line = String(text ?? "").split("\n")[0];
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
};

const TOOL_VERB: Record<string, string> = {
  Read: "Read",
  Edit: "Edited",
  Write: "Wrote",
  Grep: "Searched for",
  Glob: "Looked for",
};

/** One plain sentence per saved event. */
export function describe({ type, payload: p }: VillageEvent): string {
  switch (type) {
    case "PLAN_REQUESTED":
      return `The Chief is planning: ${short(p.goal)}`;
    case "PLAN_CREATED":
      return `Plan ${p.plan_id} is ready with ${p.tasks} task${p.tasks === 1 ? "" : "s"}`;
    case "PLAN_REJECTED":
      return `A plan was refused: ${short(p.error)}`;
    case "PLAN_FAILED":
      return `Planning failed: ${short(p.text)}`;
    case "PLAN_APPROVED":
      return `You approved plan ${p.plan_id}`;
    case "TASK_STATUS_CHANGED":
      return `Now ${String(p.to).replace("_", " ")}`;
    case "TASK_ASSIGNED":
      return `${p.agent} took the job`;
    case "AGENT_REPLY":
      return `“${short(p.text)}”`;
    case "TOOL_EXECUTED":
      return `${TOOL_VERB[p.tool] ?? p.tool} ${fileName(p.target)}`;
    case "TOOL_DENIED":
      return `Refused: ${p.tool}`;
    case "TESTS_STARTED":
      return "Running the tests";
    case "TESTS_RUN":
      return p.passed ? "Tests passed" : "Tests failed";
    case "CHANGES_COMMITTED":
      return `Committed ${String(p.commit).slice(0, 7)}`;
    case "RUN_FINISHED":
      return `Run ${String(p.outcome).replace("_", " ")}`;
    case "REVIEW_STARTED":
      return `Review started by ${p.reviewers.join(" and ")}`;
    case "REVIEW_COMPLETED":
      return p.verdict === "pass" ? "Review passed" : "Review asked for changes";
    case "REVIEW_VERDICT":
      return p.verdict === "pass" ? "passed the change" : `asked for changes: ${short(p.findings)}`;
    case "JOB_STARTED":
      return p.kind === "plan" ? "Planning started" : `Plan ${p.plan_id} started running`;
    case "JOB_FINISHED":
      return `${p.kind === "plan" ? "Planning" : `Plan ${p.plan_id}`} ${p.ok ? "finished" : "stopped"}: ${short(p.message)}`;
    case "REVIEW_FAILED":
      return `The ${p.reviewer}'s review did not finish`;
    case "APPROVAL_REQUIRED":
      return `Check carefully: ${p.reasons.join(", ")}`;
    case "MESSAGE_SENT":
      return `${p.from} to ${p.to}: ${short(p.body)}`;
    case "MESSAGE_REPLIED":
      return `${p.from} answered ${p.to}: ${short(p.body)}`;
    case "MERGE_COMPLETED":
      return `Changes added to ${p.into}, not committed${p.not_copied?.length ? `; your own copies were kept: ${p.not_copied.join(", ")}` : ""}`;
    case "MERGE_FAILED":
      return "The changes could not be added";
    case "TASK_BLOCKED":
      return `Blocked: ${short(p.reason)}`;
    case "TASK_COMPLETED":
      return "Task done";
    default:
      return type.toLowerCase().replaceAll("_", " ");
  }
}

/** The whole of a note that `describe` had to shorten, or nothing. */
export function detail({ type, payload: p }: VillageEvent): string | null {
  const full: Record<string, unknown> = {
    PLAN_REQUESTED: p.goal,
    PLAN_REJECTED: p.error,
    PLAN_FAILED: p.text,
    AGENT_REPLY: p.text,
    REVIEW_VERDICT: p.findings,
    JOB_FINISHED: p.message,
    MESSAGE_SENT: p.body,
    MESSAGE_REPLIED: p.body,
    TASK_BLOCKED: p.reason,
  };
  const text = String(full[type] ?? "");
  return text.includes("\n") || text.length > 100 ? text : null;
}
