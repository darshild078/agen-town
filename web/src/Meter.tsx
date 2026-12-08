import type { Meter, Usage } from "./data";

const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const tokens = (u: Usage) => u.input_tokens + u.output_tokens;

/** Everything the village has used, always in view. Click it for the split. */
export function TokenMeter({ meter }: { meter: Meter }) {
  const rows: [string, Usage][] = [["Last 24 hours", meter.day], ["All time", meter.total], ...Object.entries(meter.agents)];
  return (
    <details className="meter">
      <summary>
        <b>{short.format(tokens(meter.total))}</b> tokens
        <span>{short.format(tokens(meter.day))} in 24 h</span>
      </summary>
      <div>
        <table>
          <thead>
            <tr>
              <th scope="col">Used by</th>
              <th scope="col">New input</th>
              <th scope="col">Re-read</th>
              <th scope="col">Output</th>
              <th scope="col">Runs</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, u]) => (
              <tr key={name}>
                <th scope="row">{name}</th>
                <td>{short.format(u.input_tokens - u.cached_tokens)}</td>
                <td>{short.format(u.cached_tokens)}</td>
                <td>{short.format(u.output_tokens)}</td>
                <td>{u.runs}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Re-read tokens come from cache and count for far less. At API list prices this would be $
          {meter.total.cost_usd.toFixed(2)}; your Pro plan is not billed per token.
        </p>
      </div>
    </details>
  );
}
