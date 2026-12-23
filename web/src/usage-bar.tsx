import { useEffect, useState } from "preact/hooks";
import { pace, percent } from "../../src/types.ts";
import { ago, getUsage, plural, until, type Usage, type UsageWindow } from "./api.ts";

const FOLDED = "hivekeeper-usage-folded";

export function UsageBar() {
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    let timer: number;
    let stopped = false;
    const load = async () => {
      clearTimeout(timer);
      let wait = 60_000;
      if (!document.hidden) {
        try {
          const next = await getUsage();
          if (!stopped) setUsage(next);
          if (next.refreshing) wait = 3000;
        } catch {
          // The board already says when its server is gone.
        }
      }
      if (!stopped) timer = window.setTimeout(() => void load(), wait);
    };
    const onShow = () => { if (!document.hidden) void load(); };
    void load();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);

  const [selected, select] = useState("5-hour");
  const [folded, setFolded] = useState(() => localStorage.getItem(FOLDED) === "yes");
  const fold = (value: boolean) => { localStorage.setItem(FOLDED, value ? "yes" : ""); setFolded(value); };
  const [detail, show] = useState<{ plan: string; limit: string } | null>(null);
  if (!usage || (!usage.plans.length && !usage.hints.length)) return null;

  const names = new Set(usage.plans.flatMap(plan => plan.windows.map(limit => limit.name)));
  const columns = [...new Set(["5-hour", "Weekly", "Weekly Fable", ...names])].filter(name => names.has(name));
  const active = names.has(selected) ? selected : columns[0];
  const label = (name: string) => name === "Weekly Fable" ? "Fable weekly" : name;
  const current = usage.plans.find(plan => plan.name === detail?.plan);
  const limit = current?.windows.find(entry => entry.name === detail?.limit);
  // The same button in the same place both ways, so it can be pressed again without moving.
  const arrow = (
    <button class="quiet fold" onClick={() => fold(!folded)} aria-expanded={!folded}
      aria-label="Plan usage table" title={folded ? "Show the whole table" : "Minimize"}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d={folded ? "M3 10.5l5-5 5 5" : "M3 5.5l5 5 5-5"} /></svg>
    </button>
  );
  if (folded) {
    return (
      <footer class="usage folded" aria-label="Plan usage" onClick={() => fold(false)}>
        {arrow}
        <div class="plans">
          {usage.plans.map((plan) => <span key={plan.name}><strong>{plan.name}</strong>
            {plan.windows.map((entry) => entry.used !== null && <span key={entry.name} class={`window ${tone(entry.used)}`} title={`${label(entry.name)}: ${percent(entry.used)}`}><Meter window={entry} /></span>)}
          </span>)}
          {usage.hints.length > 0 && <span class="muted" title={usage.hints.join("\n")}>{plural(usage.hints.length, "note")}</span>}
        </div>
      </footer>
    );
  }
  return (
    <footer class="usage" aria-label="Plan usage">
      {arrow}
      {columns.length > 0 && <>
        <div class="limit-switch" role="group" aria-label="Usage window">
          {columns.map(name => <button key={name} aria-pressed={active === name} onClick={() => select(name)}>
            {name === "Weekly Fable" ? "Fable" : name}
          </button>)}
        </div>
        <table aria-label="Plan usage">
          <thead><tr><th scope="col">Plan</th>
            {columns.map(name => <th key={name} scope="col" class={active === name ? "current" : ""}>{label(name)}</th>)}
          </tr></thead>
          <tbody>{usage.plans.map(plan => (
            <tr key={plan.name}>
              <th scope="row">{plan.name}
                {Date.now() - Date.parse(plan.read) > 6 * 60_000 && <small>Stale · {ago(plan.read)}</small>}
              </th>
              {columns.map(name => {
                const entry = plan.windows.find(window => window.name === name);
                const used = entry?.used ?? null;
                const value = used === null ? "Unknown" : percent(used);
                return <td key={name} class={active === name ? "current" : ""}>
                  {entry ? <button class={`window ${tone(used ?? 0)}`}
                    aria-label={`${plan.name} ${label(name)} used: ${value}. Show details`} aria-haspopup="dialog"
                    onClick={() => show({ plan: plan.name, limit: name })}>
                    {used !== null && <Meter window={entry} />}
                    <b>{value}</b>
                  </button> : <span aria-label="Not applicable">—</span>}
                </td>;
              })}
            </tr>
          ))}</tbody>
        </table>
      </>}
      {usage.hints.map(hint => <p key={hint}>{hint}</p>)}
      {current && limit && <dialog aria-labelledby="limit-title" ref={node => { if (node && !node.open) node.showModal(); }}
        onClose={() => show(null)}>
        <h3 id="limit-title">{current.name} · {label(limit.name)}</h3>
        <p>{limit.used === null ? "Usage unknown" : percent(limit.used) + " used"}</p>
        <p>{limit.resets ? `Resets in ${until(limit.resets)} · ${new Date(limit.resets).toLocaleString()}` : "No reset time available"}</p>
        <Forecast window={limit} />
        <p>Updated {ago(current.read)} · {new Date(current.read).toLocaleString()}</p>
        <form method="dialog"><button>Close</button></form>
      </dialog>}
    </footer>
  );
}

const tone = (used: number) => (used >= 90 ? "full" : used >= 70 ? "high" : "");

/** What is used, with a mark where it would be if it were used evenly until the reset. */
function Meter({ window }: { window: UsageWindow }) {
  const now = pace(window);
  return (
    <span class="meter">
      <meter min={0} max={100} value={window.used ?? 0} aria-hidden="true" />
      {now && <i style={{ left: `${now.passed}%` }} title={`${percent(now.passed)} of the time has passed`} />}
    </span>
  );
}

function Forecast({ window }: { window: UsageWindow }) {
  const now = pace(window);
  if (!now) return null;
  return (
    <p>{percent(now.passed)} of the time has passed. {now.expected === null ? "Too early to say how far it goes"
      : now.out ? <strong class="offline">At this pace it runs out in {until(now.out)}</strong>
      : <strong>At this pace about {percent(Math.max(0, 100 - now.expected))} is left over</strong>}
    </p>
  );
}
