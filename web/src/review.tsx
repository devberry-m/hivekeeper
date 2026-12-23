import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { isAnswered, reviewProgress, VERDICTS, type Pin } from "../../src/types.ts";
import {
  ago, fileUrl, getReview, plural, type Answer, type Answers, type Deck, type OpenedReview, type Picture, type ReviewItem, type ReviewSummary, type Verdict,
} from "./api.ts";
import { Agent } from "./app.tsx";
import { Duel, ENOUGH } from "./duel.tsx";
import { Focus } from "./focus.tsx";
import { LastTime, lastTime, type Last } from "./last-time.tsx";
import { PageCard, PageDialog } from "./live-page.tsx";
import { Markdown } from "./markdown.tsx";
import { Compare, Zoom } from "./picture.tsx";
import { PinList } from "./pins.tsx";
import { NO_ANSWER, useAnswers } from "./use-answers.ts";
import { Versus, type Contender } from "./versus.tsx";

export const VERDICT_LABEL: Record<Verdict, string> = { pick: "Pick", shortlist: "Shortlist", tweak: "Tweak", reject: "Reject" };

type Filter = "all" | "unanswered" | "commented" | Verdict;
const FILTERS: [Filter, string][] = [
  ["all", "All"], ["unanswered", "Unanswered"], ["pick", "Picks"], ["shortlist", "Shortlist"], ["tweak", "Tweaks"], ["reject", "Rejected"], ["commented", "Commented"],
];
/** Up to here everything is easy to find without filters, or a list of sections. */
const FEW_ITEMS = 6;
const FEW_SECTIONS = 3;

type Section = Deck["sections"][number];
const cardId = (item: string) => `item-${item}`;
/** Comparisons and documents need the whole width. */
const isWide = (item: ReviewItem) => item.compare.length > 0 || item.doc !== "";
/** Wide items sit in a row of their own, so the others can share the full width between them. */
const rows = (items: ReviewItem[]) => items.reduce<ReviewItem[][]>((all, item) => {
  const row = all.at(-1);
  if (row && !isWide(item) && !isWide(row[0]!)) row.push(item);
  else all.push([item]);
  return all;
}, []);
/** Every picture of these items, named so that two of them can be told apart in a list. */
const contenders = (items: ReviewItem[]): Contender[] => items.flatMap((item) => {
  const pictures = [...item.images, ...item.compare];
  return pictures.map((picture, index) => ({ ...picture, name: pictures.length > 1 ? `${item.title}: ${picture.label || index + 1}` : item.title }));
});
/** Options that can be put up against each other in pairs: all pictures, or all text. */
const contest = ({ items }: Section) => items.length >= ENOUGH && (items.every((item) => item.images.length) || items.every((item) => item.text && !item.images.length && !isWide(item) && !item.pages.length && !item.media.length));
/** The first two pictures to show: of the same item if it has several, or else of the first two items. */
const opponents = (pictures: Contender[]): [number, number] => [0, Math.min(1, pictures.length - 1)];
const sectionId = (index: number) => `section-${index}`;

export function ReviewList({ reviews, open }: { reviews: ReviewSummary[]; open: (id: string) => void }) {
  if (!reviews.length) {
    return <p class="empty">No reviews yet. When an agent wants you to choose between options or look at something, it shows up here.</p>;
  }
  const newest = [...reviews].sort((a, b) => b.created.localeCompare(a.created));
  const groups = [["Waiting for you", newest.filter((item) => !item.finished)], ["Finished", newest.filter((item) => item.finished)]] as const;
  return (
    <div class="review-list">
      {groups.map(([name, items]) => items.length > 0 && (
        <section key={name}>
          <h2>{name} <span class="count">{items.length}</span></h2>
          <ul>{items.map((item) => <ReviewRow key={item.id} review={item} open={() => open(item.id)} />)}</ul>
        </section>
      ))}
    </div>
  );
}

function ReviewRow({ review, open }: { review: ReviewSummary; open: () => void }) {
  return (
    <li class={review.finished ? "finished" : ""} onClick={open}>
      <Cover review={review} />
      <div>
        <button class="card-title">{review.title}</button>
        <p class="about">{review.finished && review.picked.length ? <><span class="verdict-name pick">Picked</span> {review.picked.join(", ")}</> : review.about}</p>
        <p class="claim">{review.round > 1 && <span class="round">Round {review.round}</span>}<Agent name={review.author} /> <time>{ago(review.created)}</time> <span class="id">{review.ticket}</span></p>
      </div>
      {!review.finished && <span class="muted">{review.answered} of {review.total}</span>}
    </li>
  );
}

/** The first picture of a review. */
export function Cover({ review }: { review: ReviewSummary }) {
  return review.cover ? <img class="cover" src={fileUrl(review.id, review.cover)} alt="" loading="lazy" /> : null;
}

interface PageProps {
  id: string;
  version: number;
  /** Another review that waits for an answer. */
  next: ReviewSummary | undefined;
  openTicket: (id: string) => void;
  openReview: (id: string) => void;
}

export function ReviewPage({ id, version, ...rest }: PageProps) {
  const [loaded, setLoaded] = useState<OpenedReview | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    getReview(id).then((review) => current && (setLoaded(review), setError("")), (problem: Error) => current && setError(problem.message));
    return () => { current = false; };
  }, [id, version]);
  if (!loaded) return <div class="review"><p class="empty">{error}</p></div>;
  return <OpenReview loaded={loaded} {...rest} />;
}

function OpenReview({ loaded, next, openTicket, openReview }: { loaded: OpenedReview } & Omit<PageProps, "id" | "version">) {
  const { deck, docs, previous, round } = loaded;
  const before = lastTime(previous);
  const { answers, change, flush, state, error } = useAnswers(deck.id, loaded.answers, new Set(deck.sections.flatMap((section) => section.items.map((item) => item.id))));
  const [filter, setFilter] = useState<{ name: Filter; ids: Set<string> | null }>({ name: "all", ids: null });
  const [zoom, setZoom] = useState<{ item: ReviewItem; pictures: Picture[]; index: number } | null>(null);
  const [trying, setTrying] = useState<{ item: ReviewItem; start: number } | null>(null);
  const [duel, setDuel] = useState<Section | null>(null);
  const [versus, setVersus] = useState<{ pictures: Contender[]; start: [number, number] } | null>(null);
  /** The item the focus view opened on, or empty while it is closed. */
  const [focus, setFocus] = useState("");
  const items = deck.sections.flatMap((section) => section.items);
  const of = (item: string) => answers.items[item] ?? NO_ANSWER;
  const { answered, total, unanswered } = reviewProgress(deck.sections, answers);
  const fits = (name: Filter, id: string, answer: Answer) =>
    name === "all" || (name === "unanswered" ? unanswered.has(id) : name === "commented" ? answer.comment.trim() !== "" || !!answer.pins?.length : answer.verdict === name);

  /** The list is fixed when a filter is chosen, so a card never disappears while it is being answered. */
  const choose = (name: Filter) =>
    setFilter({ name, ids: name === "all" ? null : new Set(items.filter((item) => fits(name, item.id, of(item.id))).map((item) => item.id)) });
  const shown = (item: ReviewItem) => !filter.ids || filter.ids.has(item.id);
  const jump = (target: string) => {
    if (filter.ids) setFilter({ name: "all", ids: null });
    requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView({ block: "start" }));
  };
  const answer = (section: Section, item: ReviewItem, edit: Partial<Answer>, typing = false) => {
    const edits: Record<string, Partial<Answer>> = { [item.id]: edit };
    if (section.choice && edit.verdict === "pick") {
      for (const other of section.items) if (other.id !== item.id && of(other.id).verdict === "pick") edits[other.id] = { verdict: "" };
    }
    change({ items: edits }, typing);
  };
  const first = [...unanswered][0] ?? items[0]!.id;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "f" || event.ctrlKey || event.metaKey || event.altKey || (event.target as HTMLElement).closest("input, textarea, select, dialog")) return;
      event.preventDefault();
      setFocus(first);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [first]);
  const pinning = (item: ReviewItem) => ({
    pins: of(item.id).pins ?? [],
    set: (pins: Pin[], typing = false) => change({ items: { [item.id]: { pins } } }, typing),
    leave: () => void flush(),
  });
  const finish = (
    <button class={answers.finished ? "" : "primary"} onClick={() => change({ finished: !answers.finished })}>
      {answers.finished ? "Reopen" : "Finish review"}
    </button>
  );

  return (
    <div class="review">
      <div class="review-bar">
        <Pips deck={deck} answers={answers} jump={jump} />
        <span class="muted">{answered} of {total} answered</span>
        <span class="spacer" />
        <span class={state === "failed" ? "offline" : "muted"} role="status">
          {state === "failed" ? `Not saved, trying again: ${error}` : state === "saving" ? "Saving" : answers.updated ? "Saved" : ""}
        </span>
        <button onClick={() => setFocus(first)}>One at a time <kbd>F</kbd></button>
        {finish}
      </div>

      <div class="review-body">
        {deck.sections.length > FEW_SECTIONS && <Contents deck={deck} answers={answers} jump={jump} />}
        <div class="review-main">
          <header>
            <h2>{deck.title}</h2>
            <p class="claim">
              <Agent name={deck.author} /> <time>{ago(deck.created)}</time>
              {deck.ticket && <button class="link" onClick={() => openTicket(deck.ticket)}>{deck.ticket}</button>}
              {previous && <span>Round {round}, after <button class="link" onClick={() => openReview(previous.deck.id)}>{previous.deck.title}</button></span>}
            </p>
            {deck.intro && <Markdown text={deck.intro} />}
            {items.length > FEW_ITEMS && (
              <div class="filters" role="group" aria-label="Show">
                {FILTERS.map(([name, label]) => {
                  const count = items.filter((item) => fits(name, item.id, of(item.id))).length;
                  return (count > 0 || filter.name === name) && (
                    <button key={name} aria-pressed={filter.name === name} onClick={() => choose(name)}>{label} <span class="count">{count}</span></button>
                  );
                })}
              </div>
            )}
          </header>

          {deck.sections.map((section, index) => {
            const visible = section.items.filter(shown);
            if (!visible.length) return null;
            const pictures = contenders(section.items);
            const chosen = section.choice ? section.items.some((item) => of(item.id).verdict === "pick") : false;
            return (
              <section key={index} id={sectionId(index)}>
                {(section.title || section.choice || pictures.length > 1) && (
                  <h3>{section.title || (section.choice ? "Choose one" : "")}{section.choice && section.title && <span class="hint">{chosen ? "Chosen" : "Choose one"}</span>}
                    <span class="spacer" />
                    {contest(section) && <button onClick={() => setDuel(section)}>This or that</button>}
                    {pictures.length > 1 && <button class="compare-start" onClick={() => setVersus({ pictures, start: opponents(pictures) })}>Compare pictures</button>}
                  </h3>
                )}
                {section.intro && <Markdown text={section.intro} />}
                {rows(visible).map((row) => <div key={row[0]!.id} class={`items ${chosen ? "chosen" : ""}`}>
                  {row.map((item) => (
                    <Item
                      key={item.id} single={!!section.choice} deck={deck.id} item={item} doc={docs[item.doc]} answer={of(item.id)}
                      set={(edit, typing) => answer(section, item, edit, typing)} leave={() => void flush()}
                      zoom={(pictures, at) => setZoom({ item, pictures, index: at })} tryOut={(start) => setTrying({ item, start })}
                      last={before.get(item.id)} compare={(pictures, start) => setVersus({ pictures, start })}
                    />
                  ))}
                </div>)}
              </section>
            );
          })}
          {filter.ids?.size === 0 && <p class="empty">Nothing here. <button class="link" onClick={() => choose("all")}>Show all</button></p>}

          <section class="wrap-up">
            <h3>{answers.finished ? "What the agent reads" : "Before you finish"}</h3>
            <div class="wrap-up-sides">
              <Summary deck={deck} answers={answers} unanswered={unanswered} jump={jump} />
              <label>Anything about the review as a whole
                <Grow rows={3} value={answers.notes} set={(notes) => change({ notes }, true)} leave={() => void flush()} label="Notes on the whole review" />
              </label>
            </div>
            <div class="row wrap">
              {finish}
              {answers.finished && next && <button class="primary" onClick={() => openReview(next.id)}>Next: {next.title}</button>}
            </div>
            <p class="muted">
              {answers.finished
                ? "Finished. Agents can see that you're done, and you can still change your answers."
                : "Answers save as you go. Finishing tells the agent you're done; you don't have to answer everything."}
            </p>
          </section>
        </div>
      </div>
      {focus && (
        <Focus deck={deck} docs={docs} first={focus} unanswered={unanswered} of={of} answer={answer} leave={() => void flush()}
          progress={<Pips deck={deck} answers={answers} />} pinning={pinning} before={before} compare={(pictures, start) => setVersus({ pictures, start })} zoom={(item, pictures, index) => setZoom({ item, pictures, index })}
          close={(last) => { setFocus(""); jump(cardId(last)); }} />
      )}
      {trying && <PageDialog deck={deck.id} title={trying.item.title} pages={trying.item.pages} start={trying.start} close={() => setTrying(null)} />}
      {duel && <Duel deck={deck.id} title={duel.title || deck.title} items={duel.items} pick={(item) => answer(duel, item, { verdict: "pick" })} close={() => setDuel(null)} />}
      {versus && <Versus deck={deck.id} {...versus} close={() => setVersus(null)} />}
      {zoom && <Zoom deck={deck.id} pictures={zoom.pictures} index={zoom.index} pinning={pinning(zoom.item)} close={() => setZoom(null)} />}
    </div>
  );
}

/** One cell for each question, in the colour of its answer. */
function Pips({ deck, answers, jump }: { deck: Deck; answers: Answers; jump?: (target: string) => void }) {
  const questions = deck.sections.flatMap((section, index) => {
    if (!section.choice) return section.items.map((item) => ({ target: cardId(item.id), title: item.title, answer: answers.items[item.id] }));
    const picked = section.items.find((item) => answers.items[item.id]?.verdict === "pick");
    return [{ target: sectionId(index), title: section.title || deck.title, answer: picked && answers.items[picked.id] }];
  });
  return (
    <div class="pips">
      {questions.map(({ target, title, answer }) => {
        const state = !isAnswered(answer) ? "" : answer!.verdict || "said";
        const word = !state ? "no answer yet" : state === "said" ? "answered" : VERDICT_LABEL[state as Verdict].toLowerCase();
        return <button key={target} class={`pip ${state}`} title={`${title}: ${word}`} aria-label={`${title}: ${word}`} disabled={!jump} onClick={() => jump?.(target)} />;
      })}
    </div>
  );
}

function Contents({ deck, answers, jump }: { deck: Deck; answers: Answers; jump: (target: string) => void }) {
  const [current, setCurrent] = useState(0);
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    const page = list.current!.closest(".review")!;
    const look = () => {
      const tops = deck.sections.map((_, index) => document.getElementById(sectionId(index))?.getBoundingClientRect().top ?? Infinity);
      setCurrent(Math.max(0, tops.findLastIndex((top) => top < page.getBoundingClientRect().top + 160)));
    };
    look();
    page.addEventListener("scroll", look, { passive: true });
    return () => page.removeEventListener("scroll", look);
  }, [deck.id, deck.sections.length]);
  return (
    <nav ref={list} class="contents" aria-label="Sections">
      {deck.sections.map((section, index) => {
        const count = reviewProgress([section], answers);
        return (
          <button key={index} class="quiet" aria-current={index === current ? "true" : undefined} onClick={() => jump(sectionId(index))}>
            {section.title || `Part ${index + 1}`}
            <span class="count">{count.answered}/{count.total}</span>
          </button>
        );
      })}
    </nav>
  );
}

function Summary({ deck, answers, unanswered, jump }: { deck: Deck; answers: Answers; unanswered: Set<string>; jump: (target: string) => void }) {
  const items = deck.sections.flatMap((section) => section.items);
  const line = (key: string, name: string, chosen: ReviewItem[], target = (item: ReviewItem) => cardId(item.id)) => chosen.length > 0 && (
    <p key={key}><span class={`verdict-name ${key}`}>{name}</span>
      <span>{chosen.map((item) => <button key={item.id} class="link" onClick={() => jump(target(item))}>{item.title}</button>)}</span>
    </p>
  );
  const verdict = (id: string) => answers.items[id]?.verdict;
  const open = deck.sections.flatMap((section, index) => section.choice
    ? (unanswered.has(section.items[0]!.id) ? [{ ...section.items[0]!, title: section.title || deck.title, section: index }] : [])
    : section.items.filter((item) => unanswered.has(item.id)).map((item) => ({ ...item, section: -1 })));
  return (
    <div class="summary">
      {VERDICTS.map((name) => line(name, VERDICT_LABEL[name], items.filter((item) => verdict(item.id) === name)))}
      {line("said", "Only rated or commented", items.filter((item) => isAnswered(answers.items[item.id]) && !verdict(item.id)))}
      {open.length > 0 && (
        <p><span class="verdict-name">No answer</span>
          <span>{open.map((item) => <button key={item.id} class="link quiet" onClick={() => jump(item.section < 0 ? cardId(item.id) : sectionId(item.section))}>{item.title}</button>)}</span>
        </p>
      )}
    </div>
  );
}

interface ItemProps {
  single: boolean;
  deck: string;
  item: ReviewItem;
  doc: string | undefined;
  answer: Answer;
  set: (edit: Partial<Answer>, typing?: boolean) => void;
  leave: () => void;
  zoom: (pictures: Picture[], index: number) => void;
  tryOut: (page: number) => void;
  last: Last | undefined;
  compare: (pictures: Contender[], start: [number, number]) => void;
}

function Item({ single, deck, item, doc, answer, set, leave, zoom, tryOut, last, compare }: ItemProps) {
  const [view, setView] = useState(0);
  const picture = item.images[view];
  return (
    <article id={cardId(item.id)} class={`item ${answer.verdict} ${isWide(item) ? "wide" : ""}`} aria-label={item.title}>
      <h4>{item.title}</h4>
      {item.compare.length === 2 && <Compare deck={deck} before={item.compare[0]!} after={item.compare[1]!} zoom={(index) => zoom(item.compare, index)} />}
      {picture && (
        <>
          <button class="picture" aria-label={`Enlarge ${picture.label || item.title}`} onClick={() => zoom(item.images, view)}>
            <img src={fileUrl(deck, picture.src)} alt={picture.label || item.title} loading="lazy" />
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
      {item.pages.map((page, index) => <PageCard key={page.src} deck={deck} page={page} open={() => tryOut(index)} />)}
      {item.media.map((clip) => <Clip key={clip.src} deck={deck} clip={clip} title={item.title} />)}
      {item.text && <Markdown text={item.text} />}
      {doc !== undefined && <Doc text={doc} />}
      <LastTime item={item} last={last} compare={compare} />
      <PinList item={item} pins={answer.pins ?? []} open={zoom} />
      <AnswerControls single={single} title={item.title} answer={answer} set={set} leave={leave} />
    </article>
  );
}

export function AnswerControls({ single, title, answer, set, leave }: { title: string } & Pick<ItemProps, "single" | "answer" | "set" | "leave">) {
  return (
    <div class="answer">
      {single ? (
        <button class="pick choice" aria-pressed={answer.verdict === "pick"} onClick={() => set({ verdict: answer.verdict === "pick" ? "" : "pick" })}>
          {answer.verdict === "pick" ? "Picked" : "Pick this one"}
        </button>
      ) : (
        <div class="answer-row">
          <div class="verdicts" role="group" aria-label="Verdict">
            {VERDICTS.map((verdict) => (
              <button key={verdict} class={verdict} aria-pressed={answer.verdict === verdict}
                onClick={() => set({ verdict: answer.verdict === verdict ? "" : verdict })}>{VERDICT_LABEL[verdict]}</button>
            ))}
          </div>
          <div class="stars" role="group" aria-label="Rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} class={n <= answer.stars ? "on" : ""} aria-pressed={n === answer.stars} aria-label={`${n} of 5`}
                onClick={() => set({ stars: answer.stars === n ? 0 : n })}>★</button>
            ))}
          </div>
        </div>
      )}
      <Grow rows={1} value={answer.comment} set={(comment) => set({ comment }, true)} leave={leave} label={`Comment on ${title}`} placeholder="Add a comment" />
    </div>
  );
}

/** A text box that is as tall as its text. */
export function Grow({ value, set, leave, label, rows, placeholder }: { value: string; set: (text: string) => void; leave: () => void; label: string; rows: number; placeholder?: string }) {
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const area = box.current!;
    area.style.height = "auto";
    if (area.scrollHeight > area.clientHeight) area.style.height = `${area.scrollHeight + area.offsetHeight - area.clientHeight}px`;
  }, [value]);
  return <textarea ref={box} class="grow" rows={rows} value={value} placeholder={placeholder} aria-label={label} onInput={(event) => set(event.currentTarget.value)} onBlur={leave} />;
}

/** Long documents start folded, so the answer below them is never far away. */
function Doc({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (!open) setLong(box.current!.scrollHeight > box.current!.clientHeight + 4); }, [text, open]);
  return (
    <div class={`doc ${open ? "open" : ""} ${long ? "long" : ""}`}>
      <div ref={box} class="doc-text"><Markdown text={text} /></div>
      {long && <button class="quiet" onClick={() => setOpen(!open)}>{open ? "Fold" : `Read all of it, ${plural(text.trim().split(/\s+/).length, "word")}`}</button>}
    </div>
  );
}

export function Clip({ deck, clip, title }: { deck: string; clip: Picture; title: string }) {
  const player = { src: fileUrl(deck, clip.src), controls: true, preload: "metadata", "aria-label": clip.label || title } as const;
  return (
    <figure class="clip">
      {clip.label && <figcaption>{clip.label}</figcaption>}
      {/\.(mp4|webm)$/i.test(clip.src) ? <video {...player} playsInline /> : <audio {...player} />}
    </figure>
  );
}
