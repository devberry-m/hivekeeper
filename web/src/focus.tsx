import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { VERDICTS } from "../../src/types.ts";
import { fileUrl, type Answer, type Deck, type Picture, type ReviewItem, type Verdict } from "./api.ts";
import { LastTime, type Last } from "./last-time.tsx";
import { LivePage } from "./live-page.tsx";
import { Markdown } from "./markdown.tsx";
import { Compare, Stage } from "./picture.tsx";
import { PinLayer, PinList, type Pinning } from "./pins.tsx";
import { AnswerControls, Clip } from "./review.tsx";
import { useModal } from "./use-modal.ts";
import type { Contender } from "./versus.tsx";

type Section = Deck["sections"][number];
type View = { name: string; picture?: Picture; body?: ComponentChildren };

interface Props {
  deck: Deck;
  docs: Record<string, string>;
  /** Where to start. */
  first: string;
  /** Items without an answer. */
  unanswered: Set<string>;
  of: (item: string) => Answer;
  answer: (section: Section, item: ReviewItem, edit: Partial<Answer>, typing?: boolean) => void;
  leave: () => void;
  pinning: (item: ReviewItem) => Pinning;
  /** What was said about each item in the round before. */
  before: Map<string, Last>;
  compare: (pictures: Contender[], start: [number, number]) => void;
  zoom: (item: ReviewItem, pictures: Picture[], index: number) => void;
  /** The progress cells, given what a click on one should do. */
  progress: ComponentChildren;
  close: (last: string) => void;
}

const KEYS: Record<string, Verdict> = { p: "pick", s: "shortlist", t: "tweak", r: "reject" };

/** One item at a time, as large as the screen allows, and a key for everything. */
export function Focus({ deck, docs, first, unanswered, of, answer, leave, pinning, before, compare, zoom, progress, close }: Props) {
  const dialog = useModal();
  const strip = useRef<HTMLDivElement>(null);
  const items = deck.sections.flatMap((section) => section.items.map((item) => ({ section, item })));
  const [place, setAt] = useState(Math.max(0, items.findIndex(({ item }) => item.id === first)));
  // An agent may take items out while this is open.
  const at = Math.min(place, items.length - 1);
  const [chosen, setView] = useState(0);
  const [adding, setAdding] = useState(false);
  const { section, item } = items[at]!;
  const single = !!section.choice;
  const current = of(item.id);
  const doc = docs[item.doc];
  /** Everything there is to look at, one after the other. */
  const views: View[] = [
    ...item.images.map((picture, index) => ({ name: picture.label || (item.images.length > 1 ? String(index + 1) : "Picture"), picture })),
    ...(item.compare.length === 2 ? [{ name: "Compare", body: <div class="exhibit-text"><Compare deck={deck.id} before={item.compare[0]!} after={item.compare[1]!} zoom={(index) => zoom(item, item.compare, index)} /></div> }] : []),
    ...(item.pages.length ? [{ name: item.pages.length > 1 ? "Pages" : "Page", body: <LivePage deck={deck.id} pages={item.pages} /> }] : []),
    ...(doc !== undefined ? [{ name: "Document", body: <div class="exhibit-text"><Markdown text={doc} /></div> }] : []),
    ...(item.media.length ? [{ name: item.media.length > 1 ? "Clips" : "Clip", body: <div class="exhibit-text">{item.media.map((clip) => <Clip key={clip.src} deck={deck.id} clip={clip} title={item.title} />)}</div> }] : []),
  ];
  const view = Math.min(chosen, Math.max(0, views.length - 1));
  const picture = views[view]?.picture;
  const set = (edit: Partial<Answer>, typing = false) => answer(section, item, edit, typing);
  const go = (to: number) => {
    setAt(Math.min(items.length - 1, Math.max(0, to)));
    setView(0);
    setAdding(false);
  };
  const nextOpen = () => {
    const order = [...items.keys()].map((step) => (at + 1 + step) % items.length);
    const found = order.find((index) => unanswered.has(items[index]!.item.id));
    if (found !== undefined) go(found);
  };

  useEffect(() => strip.current?.children[at]?.scrollIntoView({ block: "nearest", inline: "center" }), [at]);

  const onKey = (event: KeyboardEvent) => {
    const typing = (event.target as HTMLElement).closest("textarea, input");
    if (typing) {
      // Out of the comment first, and only then out of this view.
      if (event.key === "Escape") { event.preventDefault(); (event.target as HTMLElement).blur(); dialog.current?.focus(); }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const verdict = KEYS[event.key.toLowerCase()];
    if (event.key === "ArrowRight") go(at + 1);
    else if (event.key === "ArrowLeft") go(at - 1);
    else if (event.key === "ArrowDown" && views.length > 1) setView((view + 1) % views.length);
    else if (event.key === "ArrowUp" && views.length > 1) setView((view + views.length - 1) % views.length);
    else if (verdict && (!single || verdict === "pick")) set({ verdict: current.verdict === verdict ? "" : verdict });
    else if (/^[0-5]$/.test(event.key) && !single) set({ stars: Number(event.key) });
    else if (event.key.toLowerCase() === "c") dialog.current?.querySelector<HTMLElement>(".answer textarea")?.focus();
    else if (event.key.toLowerCase() === "u") nextOpen();
    else if (event.key.toLowerCase() === "n" && picture) setAdding(!adding);
    else return;
    event.preventDefault();
  };

  return (
    <dialog ref={dialog} class="focus" tabIndex={-1} aria-label={item.title} onClose={() => close(item.id)} onKeyDown={onKey}>
      <div class="zoom-bar">
        {progress}
        <span class="muted">{at + 1} of {items.length}</span>
        <span class="spacer" />
        <button onClick={nextOpen} disabled={!unanswered.size}>Next unanswered <kbd>U</kbd></button>
        <button class="primary" onClick={() => dialog.current?.close()}>Back to all</button>
      </div>
      <div class="focus-main">
        <div class="exhibit" key={item.id}>
          {picture ? <Stage key={picture.src} deck={deck.id} picture={picture} class="zoomable" onClick={() => zoom(item, item.images, view)}>
              <PinLayer src={picture.src} {...pinning(item)} adding={adding} placed={() => setAdding(false)} />
            </Stage>
            : views[view]?.body ?? <div class="exhibit-text large"><Markdown text={item.text} /></div>}
          <button class="turn before" aria-label="Previous item" disabled={at === 0} onClick={() => go(at - 1)} />
          <button class="turn after" aria-label="Next item" disabled={at === items.length - 1} onClick={() => go(at + 1)} />
        </div>
        <aside class="focus-side">
          {(section.title || single) && <p class="muted">{section.title}{single && <span class="hint"> Choose one</span>}</p>}
          <h2>{item.title}</h2>
          {views.length > 1 && (
            <div class="filters" role="group" aria-label="What to look at">
              {views.map(({ name }, index) => <button key={index} aria-pressed={index === view} onClick={() => setView(index)}>{name}</button>)}
            </div>
          )}
          {item.text && views.length > 0 && <Markdown text={item.text} />}
          <LastTime item={item} last={before.get(item.id)} compare={compare} />
          {picture && <button class="pin-start" aria-pressed={adding} onClick={() => setAdding(!adding)}>{adding ? "Click the spot on the picture" : "Pin a note on the picture"} <kbd>N</kbd></button>}
          <PinList item={item} pins={current.pins ?? []} open={(pictures, index) => (pictures === item.images ? setView(index) : zoom(item, pictures, index))} />
          <AnswerControls single={single} title={item.title} answer={current} set={set} leave={leave} />
          <dl class="keys">
            <div><dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Previous, next</dd></div>
            {views.length > 1 && <div><dt><kbd>↑</kbd> <kbd>↓</kbd></dt><dd>The rest of this item</dd></div>}
            {single ? <div><dt><kbd>P</kbd></dt><dd>Pick</dd></div> : <>
              <div><dt>{Object.keys(KEYS).map((key) => <kbd key={key}>{key.toUpperCase()}</kbd>)}</dt><dd>{VERDICTS.join(", ")}</dd></div>
              <div><dt><kbd>1</kbd> to <kbd>5</kbd></dt><dd>Stars</dd></div>
            </>}
            <div><dt><kbd>C</kbd></dt><dd>Comment, <kbd>Esc</kbd> to leave it</dd></div>
          </dl>
        </aside>
      </div>
      <div ref={strip} class="strip">
        {items.map(({ item: entry }, index) => {
          const cover = entry.images[0] ?? entry.compare[1];
          return (
            <button key={entry.id} class={`frame ${of(entry.id).verdict}`} aria-current={index === at ? "true" : undefined} onClick={() => go(index)} title={entry.title}>
              {cover ? <img src={fileUrl(deck.id, cover.src)} alt="" loading="lazy" /> : <span>{entry.title}</span>}
            </button>
          );
        })}
      </div>
    </dialog>
  );
}
