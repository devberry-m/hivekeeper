import { useState } from "preact/hooks";
import type { ReviewItem } from "./api.ts";
import { Markdown } from "./markdown.tsx";
import { Stage } from "./picture.tsx";
import { useModal } from "./use-modal.ts";

/** Fewer than this is a comparison, not a contest. */
export const ENOUGH = 3;

function shuffled<T>(list: T[]): T[] {
  const left = [...list];
  return list.map(() => left.splice(Math.floor(Math.random() * left.length), 1)[0]!);
}

/** Two options at a time. The winner stays where it is and meets the next one, until all have been seen. */
export function Duel({ deck, title, items, pick, close }: { deck: string; title: string; items: ReviewItem[]; pick: (item: ReviewItem) => void; close: () => void }) {
  const dialog = useModal();
  // Mixed, so the first option of the list has no head start.
  const [order, setOrder] = useState(() => shuffled(items));
  const [pair, setPair] = useState<[number, number]>([0, 1]);
  const [past, setPast] = useState<[number, number][]>([]);
  const [winner, setWinner] = useState(-1);
  const met = past.length + 1;

  const choose = (side: 0 | 1) => {
    const next = met + 1;
    setPast([...past, pair]);
    if (next >= order.length) return setWinner(pair[side]);
    setPair(side ? [next, pair[1]] : [pair[0], next]);
  };
  const back = () => {
    if (!past.length) return;
    setPair(past.at(-1)!);
    setPast(past.slice(0, -1));
    setWinner(-1);
  };
  const again = () => {
    setOrder(shuffled(items));
    setPair([0, 1]);
    setPast([]);
    setWinner(-1);
  };
  const show = (item: ReviewItem) => (
    item.images[0] ? <Stage key={item.id} deck={deck} picture={item.images[0]} /> : <div class="duel-text"><Markdown text={item.text} /></div>
  );

  const won = order[winner];
  return (
    <dialog ref={dialog} class="zoom duel" tabIndex={-1} onClose={close} aria-label={`This or that: ${title}`}
      onKeyDown={(event) => {
        if (event.key === "Backspace") back();
        else if (won) return;
        else if (event.key === "ArrowLeft") choose(0);
        else if (event.key === "ArrowRight") choose(1);
        else return;
        event.preventDefault();
      }}
    >
      <div class="zoom-bar">
        <span>{title}</span>
        <span class="muted">{won ? "Done" : `Pair ${met} of ${order.length - 1}`}</span>
        <span class="spacer" />
        <button onClick={back} disabled={!past.length}>Back <kbd>⌫</kbd></button>
        <button onClick={() => dialog.current?.close()}>Close</button>
      </div>
      {won ? (
        <div class="won">
          <h2>{won.title}</h2>
          {show(won)}
          <div class="row"><button class="primary" onClick={() => { pick(won); dialog.current?.close(); }}>Pick {won.title}</button><button onClick={again}>Go again</button></div>
        </div>
      ) : (
        <div class="duel-sides">
          {([0, 1] as const).map((side) => {
            const item = order[pair[side]]!;
            return (
              <button key={side} class="duel-side" onClick={() => choose(side)}>
                {show(item)}
                <span class="duel-name">{side ? "" : <kbd>←</kbd>} {item.title} {side ? <kbd>→</kbd> : ""}</span>
              </button>
            );
          })}
        </div>
      )}
    </dialog>
  );
}
