import { useEffect, useState } from "preact/hooks";
import { fileUrl, type Picture } from "./api.ts";
import { useModal } from "./use-modal.ts";

export interface Contender extends Picture {
  /** What it is called in the two lists. */
  name: string;
  /** The review it belongs to, if that is another one. */
  deck?: string;
}

const MODES = [["side", "Side by side"], ["slide", "Slider"], ["blink", "Blink"], ["difference", "Difference"]] as const;
type Mode = (typeof MODES)[number][0];
const HINT: Record<Mode, string> = {
  side: "Scroll or double-click to zoom, drag to move. Both follow.",
  slide: "Drag across the picture. Scroll to zoom.",
  blink: "What jumps is what changed. Space holds it still.",
  difference: "Black is the same in both. Anything that glows changed.",
};
const BLINK = 700;
const LARGEST = 12;
const WHOLE = { scale: 1, x: 0, y: 0 };

/** Any two pictures of a review against each other. */
export function Versus({ deck, pictures, start, close }: { deck: string; pictures: Contender[]; start: [number, number]; close: () => void }) {
  const dialog = useModal();
  const [pair, setPair] = useState(start);
  const [mode, setMode] = useState<Mode>("side");
  const [view, setView] = useState(WHOLE);
  const [split, setSplit] = useState(50);
  const [second, setSecond] = useState(false);
  const [held, setHeld] = useState(false);
  const [a, b] = [pictures[pair[0]]!, pictures[pair[1]]!];

  useEffect(() => {
    if (mode !== "blink" || held) return;
    const timer = setInterval(() => setSecond((value) => !value), BLINK);
    return () => clearInterval(timer);
  }, [mode, held]);

  /** Keeps the spot under the pointer where it is. Offsets are in shares of the pane, so both panes can use them. */
  const zoom = (event: MouseEvent, by: number) => {
    event.preventDefault();
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const at = { x: (event.clientX - box.left) / box.width - 0.5, y: (event.clientY - box.top) / box.height - 0.5 };
    setView((now) => {
      const scale = Math.min(LARGEST, Math.max(1, now.scale * by));
      if (scale === 1) return WHOLE;
      const grown = scale / now.scale;
      return { scale, x: at.x - (at.x - now.x) * grown, y: at.y - (at.y - now.y) * grown };
    });
  };
  const drag = (event: PointerEvent) => {
    const pane = event.currentTarget as HTMLElement;
    if (!pane.hasPointerCapture(event.pointerId)) return;
    const box = pane.getBoundingClientRect();
    if (mode === "slide") setSplit(Math.min(100, Math.max(0, ((event.clientX - box.left) / box.width) * 100)));
    else if (view.scale > 1) setView((now) => ({ ...now, x: now.x + event.movementX / box.width, y: now.y + event.movementY / box.height }));
  };
  const pane = {
    onWheel: (event: WheelEvent) => zoom(event, Math.exp(-event.deltaY * (event.deltaMode ? 0.05 : 0.002))),
    onPointerDown: (event: PointerEvent) => { event.preventDefault(); (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); drag(event); },
    onPointerMove: drag,
    onDblClick: (event: MouseEvent) => (view.scale > 1 ? setView(WHOLE) : zoom(event, 3)),
  };
  const image = (picture: Contender, extra = "") => (
    <img src={fileUrl(picture.deck ?? deck, picture.src)} alt={picture.name} draggable={false} class={extra}
      style={{ transform: `translate(${view.x * 100}%, ${view.y * 100}%) scale(${view.scale})` }} />
  );
  const choose = (side: 0 | 1) => (
    <label class={`side-pick ${side ? "b" : "a"} ${mode === "blink" && second === !!side ? "now" : ""}`}>{side ? "B" : "A"}
      <select value={pair[side]} aria-label={side ? "Second picture" : "First picture"} onChange={(event) => {
        const to = Number(event.currentTarget.value);
        const other = pair[side ? 0 : 1];
        // Choosing the picture on the other side swaps them.
        setPair(side ? [other === to ? pair[1] : pair[0], to] : [to, other === to ? pair[0] : pair[1]]);
      }}>
        {pictures.map((picture, index) => <option key={index} value={index}>{picture.name}</option>)}
      </select>
    </label>
  );

  return (
    <dialog ref={dialog} class="zoom versus" tabIndex={-1} onClose={close} aria-label="Compare two pictures"
      onKeyDown={(event) => {
        if ((event.target as HTMLElement).closest("select, input")) return;
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        const picked = MODES[Number(event.key) - 1];
        if (step) {
          let to = pair[1];
          do to = (to + step + pictures.length) % pictures.length; while (to === pair[0]);
          setPair([pair[0], to]);
        } else if (picked) setMode(picked[0]);
        else if (event.key === " " && mode === "blink") { event.preventDefault(); setHeld(!held); }
      }}
    >
      <div class="zoom-bar">
        {choose(0)}{choose(1)}
        <span class="spacer" />
        <div class="filters" role="group" aria-label="How">
          {MODES.map(([name, label], index) => <button key={name} aria-pressed={mode === name} onClick={() => setMode(name)}>{label} <kbd>{index + 1}</kbd></button>)}
        </div>
        <button onClick={() => setView(WHOLE)} disabled={view.scale === 1}>Whole picture</button>
        <button class="primary" onClick={() => dialog.current?.close()}>Close</button>
      </div>
      <div class={`panes ${mode}`}>
        {mode === "side" && <><div class="pane a" {...pane}>{image(a)}</div><div class="pane b" {...pane}>{image(b)}</div></>}
        {mode === "slide" && (
          <div class="pane" {...pane}>
            {image(b)}
            <div class="cut" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>{image(a)}</div>
            <span class="divider" style={{ left: `${split}%` }} />
          </div>
        )}
        {mode === "blink" && <div class="pane" {...pane}>{image(a)}{image(b, second ? "" : "hidden")}</div>}
        {mode === "difference" && <div class="pane" {...pane}>{image(a)}{image(b, "minus")}</div>}
      </div>
      <p class="versus-hint muted">{HINT[mode]}</p>
    </dialog>
  );
}
