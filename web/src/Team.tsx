// One bar for the whole team: who is busy, with which file, and what each has used.
import type { AgentInfo } from "./api";
import type { Meter } from "./data";
import { VILLAGERS } from "./village/map";

export const color = (name: string) => VILLAGERS[name]?.color ?? "#3b4a8c"; // the Chief has no house

const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

function doing(a: AgentInfo) {
  if (!a.working) return "free";
  if (a.last?.type === "TOOL_EXECUTED") {
    const file = String(a.last.payload.target ?? "").split(/[\\/]/).pop();
    if (file) return file;
  }
  return a.task ? `task ${a.task.id}` : "planning";
}

export function Team({ agents, meter, selected, open }: { agents: AgentInfo[]; meter: Meter | null; selected: string | null; open: (name: string) => void }) {
  return (
    <nav className="team" aria-label="Villagers">
      {agents.map((a) => {
        const used = meter?.agents[a.name];
        return (
          <button
            key={a.name}
            type="button"
            className={a.working ? "working" : ""}
            aria-pressed={selected === a.name}
            onClick={() => open(a.name)}
            title={used ? `${short.format(used.input_tokens + used.output_tokens)} tokens used` : "No runs yet"}
          >
            <i style={{ background: color(a.name) }} aria-hidden="true" />
            <b>{a.name}</b>
            <span className="doing">{doing(a)}</span>
            <small>{used ? `${short.format(used.input_tokens + used.output_tokens)} tokens` : "no runs yet"}</small>
          </button>
        );
      })}
    </nav>
  );
}
