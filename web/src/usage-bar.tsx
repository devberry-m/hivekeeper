import { useEffect, useState } from "preact/hooks";
import { percent } from "../../src/types.ts";
import { ago, getUsage, until, type Usage } from "./api.ts";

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
  const [detail, show] = useState<{ plan: string; limit: string } | null>(null);
  if (!usage || (!usage.plans.length && !usage.hints.length)) return null;

  const names = new Set(usage.plans.flatMap(plan => plan.windows.map(limit => limit.name)));
  const columns = [...new Set(["5-hour", "Weekly", "Weekly Fable", ...names])].filter(name => names.has(name));
  const active = names.has(selected) ? selected : columns[0];
  const label = (name: string) => name === "Weekly Fable" ? "Fable weekly" : name;
  const current = usage.plans.find(plan => plan.name === detail?.plan);
  const limit = current?.windows.find(entry => entry.name === detail?.limit);
  return (
    <footer class="usage" aria-label="Plan usage">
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
                  {entry ? <button class={`window ${(used ?? 0) >= 90 ? "full" : (used ?? 0) >= 70 ? "high" : ""}`}
                    aria-label={`${plan.name} ${label(name)} used: ${value}. Show details`} aria-haspopup="dialog"
                    onClick={() => show({ plan: plan.name, limit: name })}>
                    {used !== null && <meter min={0} max={100} value={used} aria-hidden="true" />}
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
        <p>Updated {ago(current.read)} · {new Date(current.read).toLocaleString()}</p>
        <form method="dialog"><button>Close</button></form>
      </dialog>}
    </footer>
  );
}
