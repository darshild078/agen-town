import { useEffect, useState } from "react";
import { type AgentInfo, get, type Job } from "./api";

export type Task = {
  id: number;
  title: string;
  brief: string;
  status: string;
  phase: "testing" | "reviewing" | null;
  retries: number;
  agent: string | null;
  profession: string | null;
  depends_on: number[];
  summary: string | null;
  commit: string | null;
  review: { verdict: string; findings: Record<string, string> } | null;
  risks: string[];
  merge_problem: string | null;
  outcome: string | null;
  ignored: string[];
  tests: { passed: boolean; output: string } | null;
  usage: Record<string, Usage>;
};
export type Usage = { runs: number; input_tokens: number; cached_tokens: number; output_tokens: number; cost_usd: number };
export type Meter = { total: Usage; day: Usage; agents: Record<string, Usage> };
export type Plan = {
  id: number;
  goal: string;
  workspace: string;
  base_branch: string | null;
  approved: boolean;
  created: string;
  usage: Usage;
  tasks: Task[];
};
export type VillageEvent = {
  id: number;
  task_id: number | null;
  agent: string | null;
  type: string;
  payload: Record<string, any>;
  at: string;
};

const FEED_LENGTH = 200;

/** The saved events, live. Plans are re-read whenever something new happens. */
export function useVillage() {
  const [events, setEvents] = useState<VillageEvent[]>([]);
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let socket: WebSocket;
    let retry: number;
    let last = 0;
    let closed = false;
    const connect = () => {
      const scheme = location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${scheme}://${location.host}/ws/events?after=${last}`);
      socket.onopen = () => setConnected(true);
      socket.onmessage = (message) => {
        const batch: VillageEvent[] = JSON.parse(message.data);
        last = batch[batch.length - 1].id;
        setEvents((old) => [...old, ...batch].slice(-FEED_LENGTH));
      };
      socket.onclose = () => {
        setConnected(false);
        if (!closed) retry = window.setTimeout(connect, 2000);
      };
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(retry);
      socket.close();
    };
  }, []);

  const newest = events.length ? events[events.length - 1].id : 0;
  const [job, setJob] = useState<{ current: Job | null; last: Job | null }>({ current: null, last: null });
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [meter, setMeter] = useState<Meter | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    // Failures are ignored: the connection notice already says the village is unreachable.
    get<Plan[]>("/api/plans", abort.signal).then(setPlans).catch(() => {});
    get<typeof job>("/api/job", abort.signal).then(setJob).catch(() => {});
    get<AgentInfo[]>("/api/agents", abort.signal).then(setAgents).catch(() => {});
    get<Meter>("/api/usage", abort.signal).then(setMeter).catch(() => {});
    return () => abort.abort();
  }, [newest, connected]);

  return { events, plans: plans ?? [], loaded: plans !== null, connected, job, agents, meter };
}
