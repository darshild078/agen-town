// Talking to the village server. Changes carry the X-Village header, which only this dashboard sends.

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  if (!response.ok) throw new Error(await reason(response));
  return response.json();
}

export async function act<T = unknown>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-village": "1" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await reason(response));
  return response.json();
}

async function reason(response: Response) {
  try {
    const { detail } = await response.json();
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) return detail.map((d) => d.msg).join("; "); // a form value FastAPI refused
  } catch {
    // not JSON: fall through
  }
  return `The server answered ${response.status}.`;
}

export type Job = { kind: "plan" | "run"; plan_id: number | null; started: string; finished: string | null; ok: boolean | null; message: string };
export type AgentInfo = {
  name: string;
  version: number;
  profession: string;
  model: string;
  tools: string[];
  can_write: boolean;
  skills: { name: string; installed: boolean }[];
  working: boolean;
  task: { id: number; title: string; status: string } | null;
  last: { type: string; payload: Record<string, any> } | null;
};
export type FolderInfo = { path: string; parent: string | null; folders: string[]; problem: string | null; is_git: boolean; repos: string[] };
export type Changes = {
  source: "branch" | "merged" | "workspace" | "none";
  files: { status: string; path: string; committed: boolean }[];
  diff: string;
  truncated: boolean;
};
