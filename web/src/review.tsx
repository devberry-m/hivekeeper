import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { VERDICTS } from "../../src/types.ts";
import {
  ago, getReview, pictureUrl, type Answer, type Deck, type Picture, type Review, type ReviewItem, type ReviewSummary, type Verdict,
} from "./api.ts";
import { Agent } from "./app.tsx";
import { Markdown } from "./markdown.tsx";
import { NO_ANSWER, useAnswers } from "./use-answers.ts";

const VERDICT_LABEL: Record<Verdict, string> = { pick: "Pick", shortlist: "Shortlist", tweak: "Needs a tweak", reject: "Reject" };

type Filter = "all" | "unanswered" | "commented" | Verdict;
const FILTERS: [Filter, string][] = [
  ["all", "All"], ["unanswered", "Unanswered"], ["pick", "Picks"], ["shortlist", "Shortlist"], ["tweak", "Tweaks"], ["commented", "Commented"],
];

const answeredBy = (answer: Answer) => answer.stars > 0 || answer.verdict !== "" || answer.comment.trim() !== "";
const itemsOf = (deck: Deck) => deck.sections.flatMap((section) => section.items);
const cardId = (item: string) => `item-${item}`;

export function ReviewList({ reviews, open }: { reviews: ReviewSummary[]; open: (id: string) => void }) {
  if (!reviews.length) {
    return <p class="empty">No reviews yet. When an agent wants you to choose between options or look at something, it shows up here.</p>;
  }
  return (
    <ul class="review-list">
      {[...reviews].sort((a, b) => Number(!!a.finished) - Number(!!b.finished) || b.created.localeCompare(a.created)).map((item) => (
        <li key={item.id}>
          <button class="link" onClick={() => open(item.id)}>{item.title}</button>
          <span class="muted">{item.finished ? "Finished" : `${item.answered} of ${item.total} answered`}</span>
          <span class="muted"><Agent name={item.author} /> <time>{ago(item.created)}</time> {item.ticket}</span>
        </li>
      ))}
    </ul>
  );
}

type Loaded = Review & { docs: Record<string, string> };

export function ReviewPage({ id, version, openTicket }: { id: string; version: number; openTicket: (id: string) => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    getReview(id).then((review) => current && (setLoaded(review), setError("")), (problem: Error) => current && setError(problem.message));
    return () => { current = false; };
  }, [id, version]);
  if (!loaded) return <div class="review"><p class="empty">{error}</p></div>;
  return <OpenReview loaded={loaded} openTicket={openTicket} />;
}

function OpenReview({ loaded, openTicket }: { loaded: Loaded; openTicket: (id: string) => void }) {
  const { deck, docs } = loaded;
  const { answers, change, flush, state, error } = useAnswers(deck.id, loaded.answers);
  const [filter, setFilter] = useState<{ name: Filter; ids: Set<string> | null }>({ name: "all", ids: null });
  const [zoom, setZoom] = useState<{ pictures: Picture[]; index: number } | null>(null);
  const items = itemsOf(deck);
  const of = (item: string) => answers.items[item] ?? NO_ANSWER;
  const answered = items.filter((item) => answeredBy(of(item.id)));
  const fits = (name: Filter, answer: Answer) =>
    name === "all" || (name === "unanswered" ? !answeredBy(answer) : name === "commented" ? answer.comment.trim() !== "" : answer.verdict === name);

  /** The list is fixed when a filter is chosen, so a card never disappears while it is being answered. */
  const choose = (name: Filter) =>
    setFilter({ name, ids: name === "all" ? null : new Set(items.filter((item) => fits(name, of(item.id))).map((item) => item.id)) });
  const shown = (item: ReviewItem) => !filter.ids || filter.ids.has(item.id);
  const jump = (target: string) => {
    if (filter.ids) setFilter({ name: "all", ids: null });
    requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView({ block: "start" }));
  };
  const finish = (
    <button class={answers.finished ? "" : "primary"} onClick={() => change({ finished: !answers.finished })}>
      {answers.finished ? "Reopen" : "Finish review"}
    </button>
  );

  return (
    <div class="review">
      <div class="review-bar">
        <strong>{answered.length} of {items.length} answered</strong>
        <div class="filters" role="group" aria-label="Show">
          {FILTERS.map(([name, label]) => <button key={name} aria-pressed={filter.name === name} onClick={() => choose(name)}>{label}</button>)}
        </div>
        <span class="spacer" />
        <span class={state === "failed" ? "offline" : "muted"} role="status">
          {state === "failed" ? `Not saved, trying again: ${error}` : state === "saving" ? "Saving" : answers.updated ? "Saved" : ""}
        </span>
        {finish}
      </div>

      <div class="review-body">
        {deck.sections.length > 1 && (
          <nav class="contents" aria-label="Sections">
            {deck.sections.map((section, index) => (
              <button key={index} class="quiet" onClick={() => jump(`section-${index}`)}>
                {section.title || `Part ${index + 1}`}
                <span class="count">{section.items.filter((item) => answeredBy(of(item.id))).length}/{section.items.length}</span>
              </button>
            ))}
          </nav>
        )}
        <div class="review-main">
          <header>
            <h2>{deck.title}</h2>
            <p class="claim">
              <Agent name={deck.author} /> <time>{ago(deck.created)}</time>
              {deck.ticket && <button class="link" onClick={() => openTicket(deck.ticket)}>{deck.ticket}</button>}
            </p>
            {deck.intro && <Markdown text={deck.intro} />}
          </header>

          {deck.sections.map((section, index) => {
            const visible = section.items.filter(shown);
            if (!visible.length) return null;
            return (
              <section key={index} id={`section-${index}`}>
                {section.title && <h3>{section.title}</h3>}
                {section.intro && <Markdown text={section.intro} />}
                <div class="items">
                  {visible.map((item) => (
                    <Item
                      key={item.id} deck={deck.id} item={item} doc={docs[item.doc]} answer={of(item.id)}
                      set={(next, typing) => change({ items: { [item.id]: next } }, typing)} leave={() => void flush()}
                      zoom={(pictures, at) => setZoom({ pictures, index: at })}
                    />
                  ))}
                </div>
              </section>
            );
          })}
          {filter.ids?.size === 0 && <p class="empty">Nothing here. <button class="link" onClick={() => choose("all")}>Show all</button></p>}

          <section class="wrap-up">
            <h3>Overall</h3>
            <label>Anything that applies to the whole review
              <textarea rows={4} value={answers.notes} onInput={(event) => change({ notes: event.currentTarget.value }, true)} onBlur={() => void flush()} />
            </label>
            {VERDICTS.map((verdict) => {
              const chosen = items.filter((item) => of(item.id).verdict === verdict);
              return chosen.length > 0 && (
                <p key={verdict}><span class={`verdict-name ${verdict}`}>{VERDICT_LABEL[verdict]}</span>{" "}
                  {chosen.map((item) => <button key={item.id} class="link" onClick={() => jump(cardId(item.id))}>{item.title}</button>)}
                </p>
              );
            })}
            <div class="row">{finish}</div>
            <p class="muted">
              {answers.finished
                ? "Finished. Agents can see that you're done, and you can still change your answers."
                : "Answers save as you go. Finishing tells the agent you're done; you don't have to answer everything."}
            </p>
          </section>
        </div>
      </div>
      {zoom && <Zoom deck={deck.id} {...zoom} close={() => setZoom(null)} />}
    </div>
  );
}

interface ItemProps {
  deck: string;
  item: ReviewItem;
  doc: string | undefined;
  answer: Answer;
  set: (next: Partial<Answer>, typing?: boolean) => void;
  leave: () => void;
  zoom: (pictures: Picture[], index: number) => void;
}

function Item({ deck, item, doc, answer, set, leave, zoom }: ItemProps) {
  const [view, setView] = useState(0);
  const picture = item.images[view];
  return (
    <article id={cardId(item.id)} class={`item ${answer.verdict} ${item.compare.length || item.doc ? "wide" : ""}`} aria-label={item.title}>
      <h4>{item.title}</h4>
      {item.compare.length === 2 && <Compare deck={deck} before={item.compare[0]!} after={item.compare[1]!} zoom={(index) => zoom(item.compare, index)} />}
      {picture && (
        <>
          <button class="picture" aria-label={`Enlarge ${picture.label || item.title}`} onClick={() => zoom(item.images, view)}>
            <img src={pictureUrl(deck, picture.src)} alt={picture.label || item.title} loading="lazy" />
          </button>
          {item.images.length > 1 && (
            <div class="filters" role="group" aria-label="Pictures">
              {item.images.map((entry, index) => (
                <button key={index} aria-pressed={index === view} onClick={() => setView(index)}>{entry.label || index + 1}</button>
              ))}
            </div>
          )}
        </>
      )}
      {item.text && <Markdown text={item.text} />}
      {doc !== undefined && <div class="doc" tabIndex={0}><Markdown text={doc} /></div>}
      <div class="answer">
        <div class="stars" role="group" aria-label="Rating">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} class={n <= answer.stars ? "on" : ""} aria-pressed={n === answer.stars} aria-label={`${n} of 5`}
              onClick={() => set({ stars: answer.stars === n ? 0 : n })}>★</button>
          ))}
        </div>
        <div class="verdicts" role="group" aria-label="Verdict">
          {VERDICTS.map((verdict) => (
            <button key={verdict} class={verdict} aria-pressed={answer.verdict === verdict}
              onClick={() => set({ verdict: answer.verdict === verdict ? "" : verdict })}>{VERDICT_LABEL[verdict]}</button>
          ))}
        </div>
        <textarea rows={2} placeholder="Comment" aria-label={`Comment on ${item.title}`} value={answer.comment}
          onInput={(event) => set({ comment: event.currentTarget.value }, true)} onBlur={leave} />
      </div>
    </article>
  );
}

function Compare({ deck, before, after, zoom }: { deck: string; before: Picture; after: Picture; zoom: (index: number) => void }) {
  const [split, setSplit] = useState(50);
  const names = [before.label || "Before", after.label || "After"] as const;
  const follow = (event: PointerEvent) => {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setSplit(Math.min(100, Math.max(0, ((event.clientX - box.left) / box.width) * 100)));
  };
  return (
    <div class="compare">
      <div class="curtain"
        onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); follow(event); }}
        onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) follow(event); }}
      >
        <img src={pictureUrl(deck, after.src)} alt={names[1]} draggable={false} />
        <img src={pictureUrl(deck, before.src)} alt={names[0]} draggable={false} class="over" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
        <span class="divider" style={{ left: `${split}%` }} />
      </div>
      <div class="compare-row">
        <button class="quiet" onClick={() => zoom(0)}>{names[0]}</button>
        <input type="range" min="0" max="100" value={split} aria-label={`Compare ${names[0]} and ${names[1]}`} onInput={(event) => setSplit(Number(event.currentTarget.value))} />
        <button class="quiet" onClick={() => zoom(1)}>{names[1]}</button>
      </div>
    </div>
  );
}

function Zoom({ deck, pictures, index, close }: { deck: string; pictures: Picture[]; index: number; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [at, setAt] = useState(index);
  const [full, setFull] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);
  const step = (by: number) => setAt((value) => (value + by + pictures.length) % pictures.length);
  const picture = pictures[at]!;
  const src = useMemo(() => pictureUrl(deck, picture.src), [deck, picture.src]);
  return (
    <dialog ref={dialog} class="zoom" onClose={close} aria-label={picture.label || "Picture"}
      onKeyDown={(event) => {
        if (pictures.length > 1 && event.key === "ArrowLeft") step(-1);
        if (pictures.length > 1 && event.key === "ArrowRight") step(1);
      }}
    >
      <div class="zoom-bar">
        <span>{picture.label || picture.src.split("/").at(-1)}</span>
        <span class="spacer" />
        {pictures.length > 1 && <><button onClick={() => step(-1)}>Previous</button><button onClick={() => step(1)}>Next</button></>}
        <button aria-pressed={full} onClick={() => setFull(!full)}>Actual size</button>
        <button class="primary" onClick={() => dialog.current?.close()}>Close</button>
      </div>
      <div class={`zoom-stage ${full ? "full" : ""}`}><img src={src} alt={picture.label} onClick={() => setFull(!full)} /></div>
    </dialog>
  );
}
