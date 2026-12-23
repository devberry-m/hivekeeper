import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { Activity } from "./activity.tsx";
import {
  ApiError, EVENTS, STATES, ago, getBoard, getPublic, patchTicket, quietFor, shortActor, startAgent, vendor, type AgentTool, type Board, type Change, type PublicSide, type ReviewSummary, type State, type Ticket,
} from "./api.ts";
import { NewTicket } from "./new-ticket.tsx";
import { Notices, useTab } from "./notices.tsx";
import { Palette, PaletteButton, usePalette, type Action } from "./palette.tsx";
import { ProjectPicker } from "./projects.tsx";
import { PublicPage, Sides, onlyInDev } from "./public-side.tsx";
import { Cover, ReviewList, ReviewPage } from "./review.tsx";
import { TicketPanel } from "./ticket-panel.tsx";
import { ThemePicker } from "./theme.tsx";
import { UsageBar } from "./usage-bar.tsx";

const DONE_LIMIT = 15;
/** Other branches change without touching the files this page is told about. */
const LOOK_AGAIN = 30_000;

export interface Toast {
  text: string;
  tone: "note" | "error";
}

export function App() {
  const [board, setBoard] = useState<Board | null>(null);
  const [live, setLive] = useState(true);
  const [view, setView] = useState<"board" | "reviews" | "activity" | "public">("board");
  const [side, setSide] = useState<PublicSide | null>(null);
  const [query, setQuery] = useState("");
  const [showDropped, setShowDropped] = useState(false);
  const [creating, setCreating] = useState(false);
  const [jumping, setJumping] = usePalette();
  const [toast, setToast] = useState<Toast | null>(null);
  const [selected, select] = useSelected();
  /** Goes up with every change on disk, so an open review knows to look again. */
  const [version, setVersion] = useState(0);
  const search = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      setBoard(await getBoard());
      setVersion((value) => value + 1);
      setSide(await getPublic());
    } catch (error) {
      setToast({ text: (error as Error).message, tone: "error" });
    }
  }, []);

  useEffect(() => {
    const events = new EventSource(EVENTS);
    // Fires on every reconnect too, which catches up on anything missed while disconnected.
    events.onopen = () => {
      setLive(true);
      void refresh();
    };
    events.addEventListener("change", () => void refresh());
    events.onerror = () => setLive(false);
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, LOOK_AGAIN);
    return () => { clearInterval(timer); events.close(); };
  }, [refresh]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.tone === "error" ? 9000 : 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Escape closes the project list first, and nothing behind it.
      if (document.querySelector(":popover-open")) return;
      const target = event.target as HTMLElement;
      if (event.key === "Escape" && !creating && !selected.startsWith("review/") && !target.closest("textarea, dialog")) return select("");
      if (event.ctrlKey || event.metaKey || event.altKey || target.closest("input, textarea, select, dialog")) return;
      if (event.key === "/") {
        event.preventDefault();
        search.current?.focus();
      } else if (event.key === "n") {
        event.preventDefault();
        setCreating(true);
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [creating, select, selected]);

  /** Sends a change, shows its warnings and refreshes. Resolves to whether it worked. */
  const apply = useCallback(
    async (id: string, patch: object): Promise<boolean> => {
      try {
        const { warnings }: Change = await patchTicket(id, patch);
        setToast(warnings.length ? { text: `${id}: ${warnings.join("; ")}`, tone: "note" } : null);
        await refresh();
        return true;
      } catch (error) {
        const conflict = error instanceof ApiError && error.status === 409;
        setToast({
          text: conflict ? `${(error as Error).message}. Your text is still in the editor; copy it, cancel, and edit again.` : (error as Error).message,
          tone: "error",
        });
        return false;
      }
    },
    [refresh],
  );

  const start = useCallback(async (id: string, tool: AgentTool) => {
    try {
      await startAgent(id, tool.id);
      setToast({ text: `Opened ${tool.name} on ${id} in a terminal`, tone: "note" });
      await refresh();
    } catch (error) {
      setToast({ text: (error as Error).message, tone: "error" });
    }
  }, [refresh]);

  const tickets = board?.tickets ?? [];
  /** What this branch has, then what only other branches have. */
  const everywhere = useMemo(() => {
    const here = new Set(tickets.map((ticket) => ticket.id));
    return [...tickets, ...(board?.elsewhere ?? []).filter((ticket) => !here.has(ticket.id))];
  }, [board]);
  const ahead = useMemo(() => new Map((board?.elsewhere ?? []).map((ticket) => [ticket.id, ticket])), [board]);
  const inDev = useMemo(() => onlyInDev(side), [side]);
  const visible = useMemo(() => everywhere.filter((ticket) => matches(ticket, query)), [everywhere, query]);
  const reviews = board?.reviews ?? [];
  const openReviews = reviews.filter((item) => !item.finished);
  const reviewId = selected.startsWith("review/") ? selected.slice("review/".length) : "";
  const go = (next: typeof view) => {
    setView(next);
    if (reviewId) select("");
  };
  const tab = (id: typeof view, label: string) => (
    <button aria-current={(reviewId ? "reviews" : view) === id ? "page" : undefined} onClick={() => go(id)}>{label}</button>
  );
  const actions = (): Action[] => [
    { group: "Go to", title: "Board", run: () => go("board") },
    { group: "Go to", title: "Reviews", hint: openReviews.length ? `${openReviews.length} open` : "", run: () => go("reviews") },
    { group: "Go to", title: "Activity", run: () => go("activity") },
    ...(side ? [{ group: "Go to", title: "What is public", hint: side.public.version, run: () => go("public") }] : []),
    { group: "Go to", title: "All projects", run: () => { location.href = "/all"; } },
    { group: "Go to", title: "New ticket", hint: "N", run: () => setCreating(true) },
    ...openReviews.map((item) => ({ group: "Reviews", title: item.title, hint: `${item.answered} of ${item.total}`, run: () => select(`review/${item.id}`) })),
    // What is going on first, what is finished last.
    ...["doing", "review", "ready", "backlog", "done", "dropped"].flatMap((state) => everywhere.filter((ticket) => ticket.state === state)).map((ticket) => ({
      group: "Tickets", id: ticket.id, title: ticket.title, hint: STATES.find((state) => state.id === ticket.state)?.label ?? "", run: () => { setView("board"); select(ticket.id); },
    })),
  ];
  const current = everywhere.find((ticket) => ticket.id === selected);
  const dropped = everywhere.filter((ticket) => ticket.state === "dropped").length;

  useTab(board?.project.name ?? "", openReviews.length + tickets.filter((ticket) => ticket.state === "review").length);

  return (
    <>
      <header class="sidebar">
        <Brand />
        {board && <ProjectPicker name={board.project.name} />}
        {side && <Sides side={side} current={view === "public" && !reviewId} open={() => go("public")} />}
        <button class="primary" onClick={() => setCreating(true)}>New ticket</button>
        <nav class="tabs" aria-label="Views">
          {tab("board", "Board")}
          {tab("reviews", openReviews.length ? `Reviews (${openReviews.length})` : "Reviews")}
          {tab("activity", "Activity")}
        </nav>
        <PaletteButton show={() => setJumping(true)} />
        {!reviewId && <input
          ref={search} type="search" placeholder="Filter  /" aria-label="Filter tickets" value={query}
          onInput={(event) => setQuery(event.currentTarget.value)}
        />}
        <span class="spacer" />
        {!live && <span class="offline" role="status">Disconnected, retrying</span>}
        <Notices />
        <ThemePicker />
      </header>

      <div class="page">
        {board && board.problems.length > 0 && (
          <details class="problems">
            <summary>{board.problems.length === 1 ? "1 ticket file needs attention" : `${board.problems.length} ticket files need attention`}</summary>
            <ul>{board.problems.map((item) => <li key={item.file + item.message}><code>{item.file}</code> {item.message}</li>)}</ul>
          </details>
        )}

        <div class="workspace">
          {reviewId && <ReviewPage key={reviewId} id={reviewId} version={version} next={openReviews.find((item) => item.id !== reviewId)} openReview={(id) => select(`review/${id}`)} openTicket={(id) => { setView("board"); select(id); }} />}
          <main hidden={reviewId !== ""}>
            {board && view === "reviews" && <ReviewList reviews={reviews} open={(id) => select(`review/${id}`)} />}
            {board && view === "activity" && <Activity tickets={visible} open={select} />}
            {board && view === "public" && side && <PublicPage side={side} tickets={everywhere} open={select} />}
            {board && view === "board" && (
              <>
                <div class="board">
                  {STATES.filter((state) => state.id !== "dropped" || showDropped).map((state) => (
                    <Column
                      key={state.id} state={state} tickets={visible.filter((ticket) => ticket.state === state.id)}
                      all={tickets} ahead={ahead} dev={state.id === "done" ? inDev : NONE} filtered={query.trim() !== ""} selected={selected} open={select}
                      move={(id) => void apply(id, { state: state.id })}
                    >
                      {state.id === "review" && openReviews.length > 0 && openReviews.map((item) => (
                        <ReviewCard key={item.id} review={item} open={() => select(`review/${item.id}`)} />
                      ))}
                    </Column>
                  ))}
                </div>
                {(dropped > 0 || showDropped) && (
                  <button class="quiet" onClick={() => setShowDropped(!showDropped)}>
                    {showDropped ? "Hide dropped tickets" : `Show dropped tickets (${dropped})`}
                  </button>
                )}
              </>
            )}
          </main>
          {current && (
            <TicketPanel key={current.id} ticket={current} ahead={ahead.get(current.id)} tickets={tickets} reviews={reviews.filter((item) => item.ticket === current.id)} apply={apply} start={start} open={select} close={() => select("")} />
          )}
        </div>

        {!reviewId && <UsageBar />}
      </div>

      {jumping && <Palette actions={actions()} close={() => setJumping(false)} />}
      {creating && (
        <NewTicket
          close={() => setCreating(false)}
          created={(id) => { setCreating(false); void refresh().then(() => select(id)); }}
        />
      )}
      <div class="toasts" role="status">
        {toast && <button class={`toast ${toast.tone}`} title="Dismiss" onClick={() => setToast(null)}>{toast.text}</button>}
      </div>
    </>
  );
}

/** The open ticket lives in the address, so it survives a reload and can be linked to. */
function useSelected(): [string, (id: string) => void] {
  const read = () => decodeURIComponent(location.hash.slice(1));
  const [id, setId] = useState(read);
  useEffect(() => {
    const onHash = () => setId(read());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  const select = useCallback((next: string) => {
    history.replaceState(null, "", next ? `#${next}` : location.pathname);
    setId(next);
  }, []);
  return [id, select];
}

function matches(ticket: Ticket, query: string): boolean {
  const haystack = [ticket.id, ticket.title, ticket.description, ticket.milestone, ticket.claimed_by, ticket.priority, ticket.branch, ...ticket.tags]
    .join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

const NONE = new Set<string>();
const RANK = { urgent: 0, high: 1, medium: 2, low: 3 };
const lastChange = (ticket: Ticket) => ticket.log.at(-1)?.at ?? ticket.updated;

interface ColumnProps {
  state: { id: State; label: string; empty: string };
  tickets: Ticket[];
  all: Ticket[];
  /** Newer copies on other branches, by id. */
  ahead: Map<string, Ticket>;
  /** Finished here, but not public yet. */
  dev: Set<string>;
  filtered: boolean;
  selected: string;
  open: (id: string) => void;
  move: (id: string) => void;
  /** Shown above the tickets, and counted with them. */
  children?: ComponentChildren;
}

function Column({ state, tickets, all, ahead, dev, filtered, selected, open, move, children }: ColumnProps) {
  const extra = Array.isArray(children) ? children.length : 0;
  const [over, setOver] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const closed = state.id === "done" || state.id === "dropped";
  const sorted = [...tickets].sort((a, b) =>
    closed
      ? lastChange(b).localeCompare(lastChange(a))
      : RANK[a.priority] - RANK[b.priority] || a.id.localeCompare(b.id, "en", { numeric: true }),
  );
  const shown = closed && !expanded ? sorted.slice(0, DONE_LIMIT) : sorted;
  return (
    <section
      class={`column ${state.id} ${over ? "over" : ""} ${tickets.length + extra ? "" : "none"}`} aria-label={state.label}
      onDragOver={(event) => { event.preventDefault(); setOver(true); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(false); }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const id = event.dataTransfer?.getData("text/plain") ?? "";
        const ticket = all.find((item) => item.id === id);
        if (ticket && ticket.state !== state.id) move(id);
      }}
    >
      <h2>{state.label} <span class="count">{tickets.length + extra}</span></h2>
      <div class="cards">
        {children}
        {shown.map((ticket) => <Card key={ticket.id} ticket={ticket} ahead={ahead.get(ticket.id)} dev={dev.has(ticket.id)} all={all} active={ticket.id === selected} open={open} />)}
        {tickets.length + extra === 0 && <p class="empty">{filtered ? "No matches" : state.empty}</p>}
        {shown.length < sorted.length && (
          <button class="quiet" onClick={() => setExpanded(true)}>Show {sorted.length - shown.length} more</button>
        )}
      </div>
    </section>
  );
}

function Card({ ticket, ahead, dev, all, active, open }: { ticket: Ticket; ahead: Ticket | undefined; dev: boolean; all: Ticket[]; active: boolean; open: (id: string) => void }) {
  const done = ticket.criteria.filter((item) => item.done).length;
  const closed = ticket.state === "done" || ticket.state === "dropped";
  const waiting = closed ? [] : waitingOn(ticket, all);
  return (
    <article
      class={`card ${active ? "active" : ""} ${ticket.branch ? "away" : ""}`} draggable={!ticket.branch}
      onDragStart={(event) => event.dataTransfer?.setData("text/plain", ticket.id)}
      onClick={() => open(ticket.id)}
    >
      <div class="card-top">
        <span class="id">{ticket.id}</span>
        {!closed && ticket.priority !== "medium" && <span class={`priority ${ticket.priority}`}>{ticket.priority}</span>}
        {dev && <span class="side-tag dev" title="Done, but not public yet">DEV</span>}
        {ticket.criteria.length > 0 && <span class="progress" title="Acceptance criteria met">{done}/{ticket.criteria.length}</span>}
      </div>
      <button class="card-title" aria-expanded={active}>{ticket.title}</button>
      {ticket.criteria.length > 0 && !closed && done > 0 && (
        <div class="bar"><span style={{ width: `${(done / ticket.criteria.length) * 100}%` }} /></div>
      )}
      {ahead && <p class="branch">{ahead.state === ticket.state || ticket.branch ? "" : `${STATES.find((state) => state.id === ahead.state)?.label} `}on {ahead.branch}</p>}
      {waiting.length > 0 && <p class="waiting">Waits on {waiting.join(", ")}</p>}
      {ticket.claimed_by && (
        <p class="claim"><Agent name={ticket.claimed_by} />{" "}
          {quietFor(ticket) > 0 ? <span class="quiet-claim">quiet, last active {ago(ticket.log.at(-1)?.at ?? ticket.claimed_at)}</span> : <time>{ago(ticket.claimed_at)}</time>}
        </p>
      )}
      {ticket.tags.length > 0 && <p class="tags">{ticket.tags.map((tag) => <span key={tag}>{tag}</span>)}</p>}
    </article>
  );
}

function ReviewCard({ review, open }: { review: ReviewSummary; open: () => void }) {
  return (
    <article class="card review-card" onClick={open}>
      <div class="card-top"><span class="id">Review{review.ticket && ` for ${review.ticket}`}</span><span class="progress">{review.answered}/{review.total}</span></div>
      <Cover review={review} />
      <button class="card-title">{review.title}</button>
      <p class="claim"><Agent name={review.author} /> <time>{ago(review.created)}</time></p>
    </article>
  );
}

export function waitingOn(ticket: Ticket, all: Ticket[]): string[] {
  return ticket.depends_on.filter((id) => {
    const state = all.find((item) => item.id === id)?.state;
    return state !== "done" && state !== "dropped";
  });
}

/** The way to the page of all projects. */
export function Brand({ here = false }: { here?: boolean }) {
  return (
    <a class="brand" href="/all" title="All projects" aria-current={here ? "page" : undefined}>
      <img src="/icon.svg" alt="" width="26" height="26" />
      <span>Hivekeeper</span>
    </a>
  );
}

export function Agent({ name }: { name: string }) {
  return <span class={`agent ${vendor(name)}`} title={name}>{shortActor(name)}</span>;
}
