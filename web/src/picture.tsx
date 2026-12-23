import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { fileUrl, type Picture } from "./api.ts";
import { PinLayer, type Pinning } from "./pins.tsx";
import { useModal } from "./use-modal.ts";

/** Small pictures may grow a little to be seen, but not until they blur. */
const GROW = 2;
/** What a drawing gets that doesn't say how large it is. */
const UNSIZED = { width: 1600, height: 1000 };

const sizeOf = ({ naturalWidth: width, naturalHeight: height }: HTMLImageElement) => (width && height ? { width, height } : UNSIZED);

export const nameOf = (picture: Picture, fallback = "Picture") => picture.label || picture.src.split("/").at(-1) || fallback;

/** One picture, as large as its surroundings allow. `children` are drawn over it and share its exact box. */
export function Stage({ deck, picture, actual = false, onClick, class: extra = "", children }: {
  deck: string;
  picture: Picture;
  /** Show it pixel for pixel, and scroll. */
  actual?: boolean;
  onClick?: (event: MouseEvent) => void;
  class?: string;
  children?: ComponentChildren;
}) {
  const room = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [missing, setMissing] = useState(false);
  const [space, setSpace] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => entry && setSpace({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(room.current!);
    return () => observer.disconnect();
  }, []);
  const drawing = /\.svg$/i.test(picture.src);
  const scale = natural ? Math.min(space.width / natural.width, space.height / natural.height, drawing ? Infinity : GROW) : 0;
  const size = natural && (actual ? natural : { width: natural.width * scale, height: natural.height * scale });
  return (
    <div ref={room} class={`stage ${actual ? "actual" : ""} ${extra}`}>
      {missing ? <p class="empty">Can't show {nameOf(picture)}</p> : <div class="stage-picture" style={size ? { width: `${size.width}px`, height: `${size.height}px` } : { visibility: "hidden" }} onClick={onClick}>
        <img src={fileUrl(deck, picture.src)} alt={nameOf(picture)} draggable={false}
          onLoad={(event) => setNatural(sizeOf(event.currentTarget))} onError={() => setMissing(true)} />
        {children}
      </div>}
    </div>
  );
}

export function Zoom({ deck, pictures, index, close, pinning }: { deck: string; pictures: Picture[]; index: number; close: () => void; pinning: Pinning }) {
  const dialog = useModal();
  const [at, setAt] = useState(index);
  const [actual, setActual] = useState(false);
  const [adding, setAdding] = useState(false);
  const step = (by: number) => setAt((value) => (value + by + pictures.length) % pictures.length);
  const picture = pictures[at]!;
  return (
    <dialog ref={dialog} class="zoom" tabIndex={-1} onClose={close} aria-label={nameOf(picture)}
      onKeyDown={(event) => {
        if (pictures.length > 1 && event.key === "ArrowLeft") step(-1);
        if (pictures.length > 1 && event.key === "ArrowRight") step(1);
        if (event.key === "n") setAdding(!adding);
      }}
    >
      <div class="zoom-bar">
        <span>{nameOf(picture)}</span>
        <span class="spacer" />
        {pictures.length > 1 && <><span class="muted">{at + 1} of {pictures.length}</span><button onClick={() => step(-1)}>Previous</button><button onClick={() => step(1)}>Next</button></>}
        <button aria-pressed={adding} onClick={() => setAdding(!adding)}>{adding ? "Click the spot" : "Pin a note"} <kbd>N</kbd></button>
        <button aria-pressed={actual} onClick={() => setActual(!actual)}>Actual size</button>
        <button class="primary" onClick={() => dialog.current?.close()}>Close</button>
      </div>
      <Stage key={picture.src} deck={deck} picture={picture} actual={actual} onClick={() => setActual(!actual)} class="zoomable">
        <PinLayer src={picture.src} {...pinning} adding={adding} placed={() => setAdding(false)} />
      </Stage>
    </dialog>
  );
}

export function Compare({ deck, before, after, zoom }: { deck: string; before: Picture; after: Picture; zoom: (index: number) => void }) {
  const [split, setSplit] = useState(50);
  const [natural, setNatural] = useState(UNSIZED);
  const names = [before.label || "Before", after.label || "After"] as const;
  const follow = (event: PointerEvent) => {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setSplit(Math.min(100, Math.max(0, ((event.clientX - box.left) / box.width) * 100)));
  };
  return (
    <div class="compare">
      <div class="curtain" style={{ width: `min(100%, ${Math.max(natural.width * GROW, 620)}px, var(--tall, 46vh) * ${natural.width / natural.height})` }}
        onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); follow(event); }}
        onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) follow(event); }}
      >
        <img src={fileUrl(deck, after.src)} alt={names[1]} draggable={false} onLoad={(event) => setNatural(sizeOf(event.currentTarget))} />
        <img src={fileUrl(deck, before.src)} alt={names[0]} draggable={false} class="over" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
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
