import { useEffect, useRef, useState } from "preact/hooks";
import { getOverview } from "./api.ts";

const KEY = "hivekeeper-notices";
/** Browsers slow this down to about once a minute in a tab that isn't shown. */
const EVERY = 20_000;
const ICON = "/icon.svg";

const marked = (count: number) => `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path d="M16 2l12 7v14l-12 7L4 23V9z" fill="#f5b83d"/><path d="M16 9l6 3.5v7L16 23l-6-3.5v-7z" fill="#15171d"/>'
  + `<circle cx="23" cy="9" r="9" fill="#e5484d"/><text x="23" y="13.2" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="700" fill="#fff">${count > 9 ? "9+" : count}</text></svg>`)}`;

/** What the tab says: how many things wait for the user, in its title and on its icon. */
export function useTab(name: string, waiting: number) {
  useEffect(() => {
    if (name) document.title = `${waiting ? `(${waiting}) ` : ""}${name} · Hivekeeper`;
    document.querySelector<HTMLLinkElement>("link[rel=icon]")!.href = waiting ? marked(waiting) : ICON;
  }, [name, waiting]);
}

/** Says so on the desktop when something in any project starts to wait for the user. Off until they turn it on. */
export function Notices() {
  const [on, setOn] = useState(() => localStorage.getItem(KEY) === "on" && "Notification" in window && Notification.permission === "granted");
  const [blocked, setBlocked] = useState(false);
  /** The address of everything that was waiting, and the project it is in. */
  const known = useRef<Map<string, string> | null>(null);

  useEffect(() => {
    if (!on) return;
    known.current = null;
    const look = async () => {
      const surveys = await getOverview();
      const waiting = surveys.flatMap(({ project, waiting }) => waiting.map((entry) => ({ ...entry, project, address: `/p/${project.key}/#${entry.link}` })));
      const now = new Map(waiting.map(({ address, project }) => [address, project.key]));
      for (const { address, ...entry } of waiting) {
        // The first look only learns what is there already.
        if (!known.current || known.current.has(address)) continue;
        // The same tag from several open tabs shows up once.
        const notice = new Notification(entry.title, { body: `${entry.project.name} is waiting for you`, tag: address, icon: ICON });
        notice.onclick = () => { focus(); location.href = address; notice.close(); };
      }
      // A project that couldn't be read for a moment still has everything it had.
      const read = new Set(surveys.filter(({ project }) => !project.problem).map(({ project }) => project.key));
      for (const [address, key] of known.current ?? []) if (!read.has(key)) now.set(address, key);
      known.current = now;
    };
    const quietly = () => void look().catch(() => {});
    quietly();
    const timer = setInterval(quietly, EVERY);
    return () => clearInterval(timer);
  }, [on]);

  if (!("Notification" in window)) return null;
  const toggle = async () => {
    const next = !on && (await Notification.requestPermission()) === "granted";
    setBlocked(!on && !next);
    localStorage.setItem(KEY, next ? "on" : "");
    setOn(next);
  };
  return (
    <button class="notices" aria-pressed={on} onClick={() => void toggle()} title="A desktop notification when something in any project waits for you">
      {blocked ? "Blocked by the browser" : on ? "Notifications on" : "Notify me"}
    </button>
  );
}
