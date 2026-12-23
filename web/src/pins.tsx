import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Picture, Pin, ReviewItem } from "../../src/types.ts";
import { Grow } from "./review.tsx";

export interface Pinning {
  /** All notes on the item, whichever of its pictures they are on. Their place in this list is their number. */
  pins: Pin[];
  set: (pins: Pin[], typing?: boolean) => void;
  leave: () => void;
}

/** Notes pinned on a picture. Goes inside a Stage, so it covers the picture exactly. */
export function PinLayer({ src, pins, set, leave, adding, placed }: Pinning & { src: string; adding: boolean; placed: () => void }) {
  /** The note being written: one of `pins`, or the draft, which joins them with its first letter. */
  const [open, setOpen] = useState(-1);
  const [draft, setDraft] = useState<Pin | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const current = pins[open] ?? (open >= 0 ? draft : null);

  // By place as well: when an empty note goes away, the next one takes over its number.
  useLayoutEffect(() => { if (open >= 0) layer.current?.querySelector("textarea")?.focus(); }, [open, current?.x, current?.y]);

  const place = (event: MouseEvent) => {
    event.stopPropagation();
    if (!adding) return close();
    const box = layer.current!.getBoundingClientRect();
    const share = (at: number, start: number, length: number) => Math.round(Math.min(100, Math.max(0, ((at - start) / length) * 100)) * 10) / 10;
    setDraft({ src, x: share(event.clientX, box.left, box.width), y: share(event.clientY, box.top, box.height), text: "" });
    setOpen(pins.length);
    placed();
  };
  const write = (text: string) => {
    if (pins[open]) set(pins.map((pin, index) => (index === open ? { ...pin, text } : pin)), true);
    else if (draft && text) set([...pins, { ...draft, text }], true);
  };
  const remove = () => {
    if (pins[open]) set(pins.filter((_, index) => index !== open));
    setOpen(-1);
    setDraft(null);
  };
  const close = () => {
    if (open < 0) return;
    if (!pins[open]?.text.trim()) return remove();
    setOpen(-1);
    setDraft(null);
    leave();
  };
  const turnTo = (index: number) => {
    // Closing an empty note removes it, and those after it move up.
    const removed = open >= 0 && pins[open]?.text.trim() === "";
    close();
    if (index !== open) setOpen(removed && open < index ? index - 1 : index);
  };

  const shown = [...pins.entries()].filter(([, pin]) => pin.src === src);
  if (draft && !pins[open]) shown.push([open, draft]);
  return (
    <div ref={layer} class={`pins ${adding ? "adding" : ""} ${open >= 0 ? "writing" : ""}`} onClick={place}>
      {shown.map(([index, pin]) => (
        <button key={index} class="pin" style={{ left: `${pin.x}%`, top: `${pin.y}%` }} aria-pressed={index === open} aria-label={`Note ${index + 1}: ${pin.text}`} title={pin.text}
          onClick={(event) => { event.stopPropagation(); turnTo(index); }}>{index + 1}</button>
      ))}
      {current && current.src === src && (
        <div class="pin-note" style={{ left: `clamp(0px, calc(${current.x}% - 130px), calc(100% - 260px))`, ...(current.y < 60 ? { top: `calc(${current.y}% + 18px)` } : { bottom: `calc(${100 - current.y}% + 18px)` }) }}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            const done = event.key === "Escape" || (event.key === "Enter" && !event.shiftKey);
            if (done) { event.preventDefault(); close(); layer.current?.closest("dialog")?.focus(); }
            event.stopPropagation();
          }}>
          <Grow rows={2} value={current.text} set={write} leave={leave} label={`Note ${open + 1}`} placeholder="What about this spot?" />
          <div class="row"><button class="quiet" onClick={remove}>Remove</button><span class="spacer" /><button onClick={close}>Done</button></div>
        </div>
      )}
    </div>
  );
}

/** The notes of an item as text, each a way to its picture. */
export function PinList({ item, pins, open }: { item: ReviewItem; pins: Pin[]; open: (pictures: Picture[], index: number) => void }) {
  return pins.length === 0 ? null : (
    <ol class="pin-list">
      {pins.map((pin, number) => {
        const pictures = [item.images, item.compare].find((list) => list.some(({ src }) => src === pin.src));
        return (
          <li key={number}>
            <button class="quiet" disabled={!pictures} title={pictures ? "" : "Its picture is no longer in the review"}
              onClick={() => open(pictures!, pictures!.findIndex(({ src }) => src === pin.src))}><span class="pin">{number + 1}</span>{pin.text}</button>
          </li>
        );
      })}
    </ol>
  );
}
