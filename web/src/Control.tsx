// The owner's desk: pick a project folder, write a goal, and see what the village is busy with.
import { type FormEvent, useEffect, useState } from "react";
import { act, type FolderInfo, get, type Job } from "./api";

const LAST_FOLDER = "village.folder";

export function GoalForm({ busy, sent }: { busy: boolean; sent?: () => void }) {
  const [path, setPath] = useState(() => localStorage.getItem(LAST_FOLDER) ?? "");
  const [goal, setGoal] = useState("");
  const [folder, setFolder] = useState<FolderInfo | null>(null);
  const [browsing, setBrowsing] = useState<FolderInfo | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);

  // Check the folder as it is typed, so problems show before anything is spent.
  useEffect(() => {
    if (!path.trim()) return setFolder(null);
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      get<FolderInfo>(`/api/folders?path=${encodeURIComponent(path)}`, abort.signal)
        .then((info) => (setFolder(info), setError("")))
        .catch((e) => abort.signal.aborted || (setFolder(null), setError(e.message)));
    }, 300);
    return () => (window.clearTimeout(timer), abort.abort());
  }, [path]);

  const browse = (where = "") =>
    get<FolderInfo>(`/api/folders?path=${encodeURIComponent(where)}`)
      .then(setBrowsing)
      .catch((e) => setError(e.message));

  const choose = (where: string) => {
    setPath(where);
    setBrowsing(null);
  };

  const makeRepository = async () => {
    setSending(true);
    try {
      setFolder(await act<FolderInfo>("/api/folders/git-init", { path }));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSending(true);
    try {
      await act("/api/plans", { workspace: path, goal });
      localStorage.setItem(LAST_FOLDER, path);
      setGoal("");
      setError("");
      sent?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const ready = folder && !folder.problem && goal.trim() && !busy && !sending;
  return (
    <form className="goal-form" onSubmit={submit}>
      <div className="field">
        <label htmlFor="folder">Project folder</label>
        <div className="row">
          <input
            id="folder"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="C:\Projects\my-app"
            spellCheck={false}
            autoComplete="off"
          />
          <button type="button" onClick={() => (browsing ? setBrowsing(null) : browse(folder?.path ?? path))}>
            {browsing ? "Close" : "Browse"}
          </button>
        </div>
        {browsing && (
          <div className="browser">
            <p>
              <code>{browsing.path}</code>
            </p>
            <div className="row">
              {browsing.parent && (
                <button type="button" onClick={() => browse(browsing.parent!)}>
                  Up one folder
                </button>
              )}
              <button type="button" onClick={() => choose(browsing.path)}>
                Use this folder
              </button>
            </div>
            <ul>
              {browsing.folders.length === 0 && <li className="empty">No folders inside.</li>}
              {browsing.folders.map((name) => (
                <li key={name}>
                  <button type="button" className="link" onClick={() => browse(`${browsing.path}/${name}`)}>
                    {name}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {folder && !folder.problem && (
          <p className="ok">
            {folder.repos.length
              ? `Ready: ${folder.repos.join(" and ")}. The agents see only these repositories, not other files here.`
              : "Ready: a clean Git repository."}
          </p>
        )}
        {folder?.problem && (
          <p className="problem">
            {folder.problem}{" "}
            {!folder.is_git && folder.problem.startsWith("This folder is not") && (
              <button type="button" onClick={makeRepository} disabled={sending}>
                Make it a Git repository
              </button>
            )}
          </p>
        )}
        {folder?.problem?.startsWith("This folder is not") && (
          <p className="note">
            That commits everything in the folder as it is now, so the village can show and undo its own changes. Files
            listed in a .gitignore are left out.
          </p>
        )}
      </div>
      <div className="field">
        <label htmlFor="goal">What should the village do?</label>
        <textarea
          id="goal"
          rows={3}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="Add a function that turns titles into URL slugs, with tests."
        />
      </div>
      <div className="row">
        <button type="submit" className="primary" disabled={!ready}>
          {sending ? "Sending…" : "Ask the Chief to plan it"}
        </button>
        {busy && <span className="note">Wait until the current work finishes, or stop it.</span>}
      </div>
      {error && (
        <p className="problem" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function JobBar({ current, last }: { current: Job | null; last: Job | null }) {
  const [error, setError] = useState("");
  const stop = () => act("/api/stop").catch((e) => setError(e.message));
  if (current)
    return (
      <div className="job busy" role="status">
        <span className="pulse" aria-hidden="true" />
        {current.kind === "plan" ? "The Chief is planning your goal…" : `Running plan ${current.plan_id}…`}
        <button type="button" onClick={stop}>
          Stop
        </button>
        {error && <span className="problem">{error}</span>}
      </div>
    );
  if (last)
    return (
      <div className={last.ok ? "job" : "job failed"} role="status">
        {last.kind === "plan" ? "Planning" : `Plan ${last.plan_id}`}: {last.message}
      </div>
    );
  return null;
}
