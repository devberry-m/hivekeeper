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

  if (!usage || (!usage.plans.length && !usage.hints.length)) return null;
  return (
    <footer class="usage" aria-label="Plan usage">
      {usage.plans.map((plan) => (
        <div key={plan.name} class="plan">
          <strong>{plan.name}</strong>
          {plan.windows.map((window) => (
            <span key={window.name} class={`window ${(window.used ?? 0) >= 90 ? "full" : (window.used ?? 0) >= 70 ? "high" : ""}`}
              title={window.resets ? `Resets ${new Date(window.resets).toLocaleString()}` : "This window hasn't started"}>
              {window.name}
              <meter min={0} max={100} value={window.used ?? 0} aria-label={`${plan.name} ${window.name} used`} />
              <b>{window.used === null ? "unknown" : percent(window.used)}</b>
              {window.resets && <span>resets in {until(window.resets)}</span>}
            </span>
          ))}
          <span>read {ago(plan.read)}</span>
        </div>
      ))}
      {usage.hints.map((hint) => <span key={hint}>{hint}</span>)}
    </footer>
  );
}
