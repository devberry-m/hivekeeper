import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { fileUrl, type Picture } from "./api.ts";
import { nameOf } from "./picture.tsx";
import { useModal } from "./use-modal.ts";

const SIZES = [["Phone", 390, 780], ["Tablet", 820, 1100], ["Desktop", 1440, 900]] as const;
const DESKTOP = 2;

/**
 * A page can ask for the keyboard at any time, also while someone is typing next to it. It only keeps it when
 * they clicked on the page or got there with Tab. Otherwise the keyboard goes back to where it was.
 */
function useKeyboardGuard(frame: RefObject<HTMLIFrameElement | null>) {
  useEffect(() => {
    let last = document.activeElement;
    let tab = false;
    const onKey = (event: KeyboardEvent) => { tab = event.type === "keydown" && event.key === "Tab"; };
    const onFocus = () => { if (document.activeElement !== frame.current) last = document.activeElement; };
    // Firefox names the frame as the active element only a moment after the window lost the keyboard.
    const onBlur = () => void setTimeout(() => {
      const page = frame.current;
      if (!page || document.activeElement !== page || page.matches(":hover") || tab) return;
      const back = last?.isConnected && last !== document.body ? last : page.closest("dialog");
      if (back) (back as HTMLElement).focus();
      else page.blur();
    });
    addEventListener("keydown", onKey, true);
    addEventListener("keyup", onKey, true);
    addEventListener("focusin", onFocus);
    addEventListener("blur", onBlur);
    return () => {
      removeEventListener("keydown", onKey, true);
      removeEventListener("keyup", onKey, true);
      removeEventListener("focusin", onFocus);
      removeEventListener("blur", onBlur);
    };
  }, []);
}

/** A page at the size of a real screen, scaled down to the room there is. It runs, but can't reach anything outside itself. */
function Screen({ deck, page, size, round = 0, small = false }: { deck: string; page: Picture; size: number; round?: number; small?: boolean }) {
  const room = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  useKeyboardGuard(frame);
  const [scale, setScale] = useState(0);
  const [, width, height] = SIZES[size]!;
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => entry && setScale(Math.min(1, entry.contentRect.width / width, entry.contentRect.height / height)));
    observer.observe(room.current!);
    return () => observer.disconnect();
  }, [size]);
  return (
    <div ref={room} class="screen">
      <div style={{ width: `${width * scale}px`, height: `${height * scale}px` }}>
        <iframe ref={frame} key={round} tabIndex={small ? -1 : undefined} src={fileUrl(deck, page.src)} title={nameOf(page, "Page")} sandbox="allow-scripts" loading="lazy"
          style={{ width: `${width}px`, height: `${height}px`, transform: `scale(${scale})` }} />
      </div>
    </div>
  );
}

/** On a card: a small, running copy that opens the large one. */
export function PageCard({ deck, page, open }: { deck: string; page: Picture; open: () => void }) {
  return (
    <div class="page-card">
      <Screen deck={deck} page={page} size={DESKTOP} small />
      <button onClick={open} aria-label={`Try ${nameOf(page, "the page")}`}><span>Try it</span></button>
    </div>
  );
}

/** With a choice of screens, and a way to start over. */
export function LivePage({ deck, pages, start = 0 }: { deck: string; pages: Picture[]; start?: number }) {
  const [at, setAt] = useState(start);
  const [size, setSize] = useState(DESKTOP);
  const [round, setRound] = useState(0);
  return (
    <div class="live-page">
      <div class="row wrap">
        {pages.length > 1 && (
          <div class="filters" role="group" aria-label="Pages">
            {pages.map((page, index) => <button key={index} aria-pressed={index === at} onClick={() => setAt(index)}>{nameOf(page)}</button>)}
          </div>
        )}
        <span class="spacer" />
        <div class="filters" role="group" aria-label="Screen">
          {SIZES.map(([name], index) => <button key={name} aria-pressed={index === size} onClick={() => setSize(index)}>{name}</button>)}
        </div>
        <button onClick={() => setRound(round + 1)}>Start over</button>
      </div>
      <Screen key={pages[at]!.src} deck={deck} page={pages[at]!} size={size} round={round} />
    </div>
  );
}

export function PageDialog({ deck, title, pages, start, close }: { deck: string; title: string; pages: Picture[]; start: number; close: () => void }) {
  const dialog = useModal();
  return (
    <dialog ref={dialog} class="zoom" tabIndex={-1} onClose={close} aria-label={title}>
      <div class="zoom-bar"><span>{title}</span><span class="spacer" /><button class="primary" onClick={() => dialog.current?.close()}>Close</button></div>
      <LivePage deck={deck} pages={pages} start={start} />
    </dialog>
  );
}
