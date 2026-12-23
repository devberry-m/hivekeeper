import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { PROJECT, STATES, getProjects, searchTickets, type Found, type Project } from "./api.ts";
import { useModal } from "./use-modal.ts";

export interface Action {
  /** What kind of thing it is. Actions with the same one are shown together. */
  group: string;
  title: string;
  /** Shown before the title, and searched too. */
  id?: string;
  hint?: string;
  run: () => void;
}

const PAUSE = 120;
const PER_GROUP = 8;

const open = (key: string, id = "") => { location.href = `/p/${key}/${id && `#${id}`}`; };

/** Opens with Ctrl+K anywhere. Returns whether it is open, and a way to change that. */
export function usePalette(): [boolean, (open: boolean) => void] {
  const [shown, show] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      show(true);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  return [shown, show];
}

export function PaletteButton({ show }: { show: () => void }) {
  return <button class="palette-button" onClick={show}>Jump to <span><kbd>Ctrl</kbd> <kbd>K</kbd></span></button>;
}

/** Type a few letters of anything: a view, a project, a ticket here or a word in a ticket somewhere else. */
export function Palette({ actions, close }: { actions: Action[]; close: () => void }) {
  const dialog = useModal();
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [projects, setProjects] = useState<Project[]>([]);
  /** What the server found, and for what. */
  const [found, setFound] = useState<{ query: string; items: Found[] }>({ query: "", items: [] });

  useEffect(() => {
    dialog.current!.querySelector("input")!.focus();
    getProjects().then(setProjects, () => {});
  }, []);
  useEffect(() => {
    setAt(0);
    if (!query.trim()) return setFound({ query, items: [] });
    let current = true;
    const timer = setTimeout(() => searchTickets(query).then((value) => { if (current) setFound({ query, items: value }); }, () => {}), PAUSE);
    return () => { current = false; clearTimeout(timer); };
  }, [query]);

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const fits = (text: string) => words.every((word) => text.toLowerCase().includes(word));
    const here = [
      ...actions,
      ...projects.filter((project) => project.key !== PROJECT).map((project): Action => ({
        group: "Projects", title: project.name, hint: project.waiting ? `${project.waiting} for you` : project.root, run: () => open(project.key),
      })),
    ].filter((action) => fits(`${action.id ?? ""} ${action.title} ${action.group}`));
    const known = new Set(here.map((action) => action.id).filter(Boolean));
    // Until the server has answered, only those of its last results that suit the new words as well.
    const results = found.query === query ? found.items : found.items.filter((item) => fits(`${item.id} ${item.title} ${item.text}`));
    const elsewhere = results.filter((item) => item.project.key !== PROJECT || !known.has(item.id)).map((item): Action => ({
      group: item.project.key === PROJECT ? "In the text of tickets" : `In ${item.project.name}`, id: item.id, title: item.title,
      hint: item.text || STATES.find((state) => state.id === item.state)?.label, run: () => open(item.project.key, item.id),
    }));
    // Groups in the order their first entry appears, each cut short so the next one is in reach.
    return [...Map.groupBy([...here, ...elsewhere], (action) => action.group)].map(([name, entries]) => ({ name, entries: entries.slice(0, PER_GROUP) }));
  }, [actions, projects, found, query]);
  const flat = shown.flatMap((group) => group.entries);
  const chosen = Math.min(at, flat.length - 1);

  useEffect(() => list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }), [chosen]);

  const run = (action: Action | undefined) => {
    if (!action) return;
    dialog.current?.close();
    action.run();
  };
  let index = -1;
  return (
    <dialog ref={dialog} class="palette" tabIndex={-1} aria-label="Jump to" onClose={close}
      onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}
      onKeyDown={(event) => {
        const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        if (step && flat.length) setAt((chosen + step + flat.length) % flat.length);
        else if (event.key === "Enter") run(flat[chosen]);
        else return;
        event.preventDefault();
      }}
    >
      <input type="text" placeholder="A ticket, a project, a word" aria-label="Jump to" value={query} role="combobox" aria-expanded="true" aria-controls="palette-list"
        aria-activedescendant={flat.length ? `palette-${chosen}` : undefined} onInput={(event) => setQuery(event.currentTarget.value)} />
      <div ref={list} class="palette-list" id="palette-list" role="listbox">
        {shown.map((group) => (
          <section key={group.name} role="group" aria-label={group.name}>
            <h3>{group.name}</h3>
            {group.entries.map((action) => {
              const mine = ++index;
              return (
                <div key={`${action.id}${action.title}`} id={`palette-${mine}`} class="palette-entry" role="option" aria-selected={mine === chosen}
                  onMouseMove={() => setAt(mine)} onClick={() => run(action)}>
                  {action.id && <span class="id">{action.id}</span>}
                  <span class="palette-title">{action.title}</span>
                  {action.hint && <span class="palette-hint">{action.hint}</span>}
                </div>
              );
            })}
          </section>
        ))}
        {!flat.length && <p class="empty">{found.query === query ? "Nothing by that name" : "Looking"}</p>}
      </div>
    </dialog>
  );
}
