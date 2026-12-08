// Beside a room: the real file changes of whoever is working in it.
import type { VillageEvent } from "../data";
import { Files } from "../Diff";
import { workOf } from "../plans";

export type Bench = { room: string; name: string; here: boolean };

export function Workbench({ bench, events, demo, close }: { bench: Bench; events: VillageEvent[]; demo: boolean; close: () => void }) {
  const { name, here } = bench;
  const work = demo ? null : workOf(events, name);
  const newest = events.filter((e) => e.agent === name).at(-1)?.id;
  return (
    <section className="panel output workbench" aria-label={`${name}'s changes`}>
      <header>
        <div>
          <h2>{name}'s work</h2>
          <p className={here ? "now working" : "now"}>
            {work ? `Task ${work.task}. ` : ""}
            {here ? "Working here now" : "Stepped out"}
          </p>
        </div>
        <button type="button" className="close" onClick={close} aria-label="Close">
          ×
        </button>
      </header>
      <div className="changes">
        {work ? (
          <Files key={work.task} taskId={work.task} live={here} version={newest} focus={work.file} />
        ) : (
          <p className="empty">
            {demo ? "In a real run the file changes appear here. The demo story has no files." : "No file changes yet."}
          </p>
        )}
      </div>
    </section>
  );
}
