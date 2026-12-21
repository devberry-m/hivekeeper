import { useMemo, useState } from "preact/hooks";
import { getSection } from "../../src/sections.ts";
import { PRIORITIES, STATES, ago, type Priority, type ReviewSummary, type State, type Ticket } from "./api.ts";
import { Agent, waitingOn } from "./app.tsx";
import { InlineMarkdown, Markdown } from "./markdown.tsx";

interface Props {
  ticket: Ticket;
  tickets: Ticket[];
  reviews: ReviewSummary[];
  apply: (id: string, patch: object) => Promise<boolean>;
  open: (id: string) => void;
  close: () => void;
}

export function TicketPanel({ ticket, tickets, reviews, apply, open, close }: Props) {
  /** Holds the text and the version it was based on, so a newer version on disk is noticed on save. */
  const [draft, setDraft] = useState<{ title: string; text: string; rev: string } | null>(null);
  const [note, setNote] = useState("");
  const send = (patch: object) => apply(ticket.id, patch);
  const handoff = ticket.handoff;
  const rest = useMemo(() => {
    const shownElsewhere = new Set(["What", "Acceptance criteria", "Handoff", "Log"].map((name) => name.toLowerCase()));
    return sectionNames(ticket.body).filter((name) => !shownElsewhere.has(name.toLowerCase()));
  }, [ticket.body]);
  const what = getSection(ticket.body, "What");
  const waiting = waitingOn(ticket, tickets);

  const save = async () => {
    if (!draft) return;
    if (draft.text !== ticket.body || draft.rev !== ticket.rev) {
      if (!(await send({ body: { text: draft.text, rev: draft.rev } }))) return;
    }
    if (draft.title.trim() && draft.title !== ticket.title && !(await send({ fields: { title: draft.title.trim() } }))) return;
    setDraft(null);
  };

  return (
    <aside class="panel" aria-label={`${ticket.id} ${ticket.title}`}>
      <div class="panel-top">
        <span class="id">{ticket.id}</span>
        <span class="spacer" />
        {!draft && <button onClick={() => setDraft({ title: ticket.title, text: ticket.body, rev: ticket.rev })}>Edit</button>}
        <button onClick={close} aria-label="Close ticket">Close</button>
      </div>

      {draft ? (
        <form class="editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <label>Title<input value={draft.title} onInput={(event) => setDraft({ ...draft, title: event.currentTarget.value })} /></label>
          <label>Text (Markdown)
            <textarea rows={24} value={draft.text} onInput={(event) => setDraft({ ...draft, text: event.currentTarget.value })} />
          </label>
          <div class="row"><button class="primary">Save</button><button type="button" onClick={() => setDraft(null)}>Cancel</button></div>
        </form>
      ) : (
        <>
          <h2>{ticket.title}</h2>
          <div class="fields">
            <label>State
              <select value={ticket.state} onChange={(event) => void send({ state: event.currentTarget.value as State })}>
                {STATES.map((state) => <option key={state.id} value={state.id}>{state.label}</option>)}
              </select>
            </label>
            <label>Priority
              <select value={ticket.priority} onChange={(event) => void send({ fields: { priority: event.currentTarget.value as Priority } })}>
                {PRIORITIES.map((priority) => <option key={priority}>{priority}</option>)}
              </select>
            </label>
          </div>

          {ticket.claimed_by && (
            <p class="claim">
              <Agent name={ticket.claimed_by} /> <time>claimed {ago(ticket.claimed_at)}</time>
              <button class="quiet" onClick={() => void send({ release: true })}>Release</button>
            </p>
          )}
          {ticket.depends_on.length > 0 && (
            <p class="depends">Depends on {ticket.depends_on.map((id) => (
              <button key={id} class="link" onClick={() => open(id)}>{id}{waiting.includes(id) ? "" : " ✓"}</button>
            ))}</p>
          )}

          {reviews.length > 0 && (
            <section>
              <h3>Reviews</h3>
              {reviews.map((item) => (
                <p key={item.id}>
                  <button class="link" onClick={() => open(`review/${item.id}`)}>{item.title}</button>{" "}
                  <span class="muted">{item.finished ? "finished" : `${item.answered} of ${item.total} answered`}</span>
                </p>
              ))}
            </section>
          )}

          {handoff && <section class="handoff"><h3>Handoff</h3><Markdown text={handoff} /></section>}

          {what && <section><h3>What</h3><Markdown text={what} /></section>}

          {ticket.criteria.length > 0 && (
            <section>
              <h3>Acceptance criteria</h3>
              <ul class="criteria">{ticket.criteria.map((item, index) => (
                <li key={index}><label>
                  <input type="checkbox" checked={item.done} onChange={(event) => void send({ check: { index, done: event.currentTarget.checked } })} />
                  <InlineMarkdown text={item.text} />
                </label></li>
              ))}</ul>
            </section>
          )}

          {rest.map((name) => (
            <section key={name}><h3>{name}</h3><Markdown text={getSection(ticket.body, name)} /></section>
          ))}

          <section>
            <h3>Log</h3>
            <form class="row" onSubmit={(event) => {
              event.preventDefault();
              if (note.trim()) void send({ note }).then((saved) => saved && setNote(""));
            }}>
              <input value={note} placeholder="Leave a note for whoever works on this" aria-label="Note" onInput={(event) => setNote(event.currentTarget.value)} />
              <button>Add</button>
            </form>
            <ol class="log">{[...ticket.log].reverse().map((entry, index) => (
              <li key={ticket.log.length - index}><Agent name={entry.actor} /> <time title={new Date(entry.at).toLocaleString()}>{ago(entry.at)}</time><p>{entry.text}</p></li>
            ))}</ol>
          </section>
          <p class="path"><code>{ticket.file}</code></p>
        </>
      )}
    </aside>
  );
}

function sectionNames(body: string): string[] {
  let fenced = false;
  return body.split("\n").flatMap((line) => {
    if (/^ {0,3}(```|~~~)/.test(line)) fenced = !fenced;
    const name = fenced ? undefined : /^##\s+(.+)$/.exec(line)?.[1]?.trim();
    return name ? [name] : [];
  });
}
