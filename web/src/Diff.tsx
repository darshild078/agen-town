// A task's changes, one file at a time, with the owner's decision underneath.
import { useEffect, useMemo, useState } from "react";
import { type Changes, get } from "./api";
import type { Task } from "./data";
import { TaskActions } from "./Owner";
import { splitDiff } from "./plans";

const SOURCE: Record<Changes["source"], string> = {
  branch: "Not in your files yet. Approving copies them there, uncommitted.",
  merged: "These are already in your project folder.",
  workspace: "Edits in progress in the task's workspace.",
  none: "No file changes.",
};
const STATUS: Record<string, string> = { A: "new", M: "changed", D: "deleted", "??": "new" };

/** Every changed file with its lines. `live` re-reads while a villager is still editing; `focus` is the file they are on. */
export function Files({ taskId, live, version, focus }: { taskId: number; live?: boolean; version?: unknown; focus?: string }) {
  const [changes, setChanges] = useState<(Changes & { task: number }) | null>(null);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState("");

  useEffect(() => {
    let stop = false;
    const load = () =>
      get<Changes>(`/api/tasks/${taskId}/changes`)
        .then((c) => !stop && (setChanges({ ...c, task: taskId }), setError("")))
        .catch((e) => !stop && setError(e.message));
    load();
    const timer = live ? window.setInterval(load, 3000) : 0;
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [taskId, live, version]);

  const files = useMemo(() => splitDiff(changes?.diff ?? ""), [changes?.diff]);

  if (error)
    return (
      <p className="problem" role="alert">
        {error}
      </p>
    );
  if (!changes || changes.task !== taskId) return <p className="empty">Reading the changes…</p>;
  const file = files.find((f) => f.path === chosen) ?? files.find((f) => focus?.endsWith(`/${f.path}`)) ?? files[0];
  const status = new Map(changes.files.map((f) => [f.path, STATUS[f.status] ?? f.status]));
  return (
    <div className="review-files">
      <p className="note">{SOURCE[changes.source]}</p>
      {!file ? (
        <p className="empty">No differences.</p>
      ) : (
        <>
          <ul className="file-list" aria-label="Changed files">
            {files.map((f) => (
              <li key={f.path}>
                <button type="button" aria-current={f === file ? "true" : undefined} onClick={() => setChosen(f.path)}>
                  <code>{f.path}</code>
                  <span>
                    {status.get(f.path)} <b className="plus">+{f.added}</b> <b className="minus">−{f.removed}</b>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <pre className="diff" aria-label={`Changes in ${file.path}`} tabIndex={0}>
            {file.lines.map((line, i) => (
              <span key={i} className={line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : line.startsWith("@@") ? "hunk" : ""}>
                {line}
                {"\n"}
              </span>
            ))}
          </pre>
        </>
      )}
      {changes.truncated && <p className="note">The rest is cut off; open the files to see it.</p>}
    </div>
  );
}

/** What was asked, what the reviewers said, every file, then Approve or Send back. */
export function Review({ task, busy }: { task: Task; busy: boolean }) {
  return (
    <div className="review">
      <p>
        <b>{task.title}</b> <span className="who">by the {task.agent}, task {task.id}</span>
      </p>
      {task.risks.length > 0 && task.status !== "done" && <p className="risk">Check carefully: {task.risks.join(", ")}</p>}
      {task.review && (
        <details className="fold">
          <summary>{task.review.verdict === "pass" ? "Review passed" : "Review asked for changes"}</summary>
          {Object.entries(task.review.findings).map(([reviewer, findings]) => (
            <p key={reviewer}>
              {reviewer}: {findings}
            </p>
          ))}
        </details>
      )}
      {task.summary && (
        <details className="fold" open={!task.commit}>
          <summary>{task.agent}'s report</summary>
          <p>{task.summary}</p>
        </details>
      )}
      {task.ignored.length > 0 && (
        <p className="problem">
          Your .gitignore hides these from Git, so they are not shown below. Approving still copies them:{" "}
          {task.ignored.join(", ")}
        </p>
      )}
      <Files taskId={task.id} version={task.status} />
      <div className="decide">
        {task.status === "done" ? <p className="ok">In your files, not committed.</p> : <TaskActions task={task} busy={busy} />}
      </div>
    </div>
  );
}
