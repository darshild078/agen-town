import { useEffect, useState } from "react";

export type Task = {
  id: number;
  title: string;
  brief: string;
  status: string;
  retries: number;
  agent: string | null;
  profession: string | null;
  depends_on: number[];
  summary: string | null;
  commit: string | null;
  review: { verdict: string; findings: Record<string, string> } | null;
  risks: string[];
};
export type Plan = {
  id: number;
  goal: string;
  approved: boolean;
  usage: { runs: number; output_tokens: number; cost_usd: number };
  tasks: Task[];
};
export type VillageEvent = {
  id: number;
  task_id: number | null;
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
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/plans", { signal: abort.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
      .then(setPlans)
      .catch(() => {}); // the connection notice already says the village is unreachable
    return () => abort.abort();
  }, [newest, connected]);

  return { events, plans: plans ?? [], loaded: plans !== null, connected };
}
